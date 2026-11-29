import { expect, spyOn, test } from "bun:test"
import { checkAgentUrl } from "../src/shared/agent-url.ts"
import { A2aBot } from "../src/main/a2a-bots.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { qoderSetupRequest } from "../src/renderer/state/qoder-setup.ts"
import { qcaProfile } from "../src/main/qca.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { secureDeps } from "./fakes.ts"

const template = "https://api.qoder.com/api/v1/forward/templates/tmpl_example"
const card = template + "/a2a/agent-card.json?identity_id=idn_example"
const rpc = template + "/a2a?identity_id=idn_example"

test("only the official Forward card can carry the identity selector", () => {
  expect(checkAgentUrl(card).ok).toBe(true)
  for (const url of [card + "&key=x", card + "#x", card.replace("api.qoder.com", "other.test"), card.replace("idn_example", "../x")]) {
    expect(checkAgentUrl(url).ok).toBe(false)
  }
  expect(() => qcaProfile({ VOXLOOM_QCA_PAT: "test", VOXLOOM_QCA_ENDPOINT: "https://other.test" }, undefined, [])).toThrow("official Qoder")
})

test("Qoder card and RPC use the selected identity, bearer and A2A 1.0", async () => {
  const urls: string[] = []
  class Keys extends BotKeyStore { override get() { return "test" } }
  let turns = 0
  const bot = new A2aBot({ id: "bot", name: "Test", agentUrl: card }, { keys: new Keys("", { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" }), fetch: async (input, init) => {
    urls.push(String(input))
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer test")
    expect(headers.get("a2a-version")).toBe("1.0")
    expect(init?.redirect).toBe("error")
    if (String(input) === card) return Response.json({
      name: "Flybots QCA", description: "Project work", skills: [{ id: "risks", name: "Risks", description: "Read the supplied report", tags: ["project", 123], examples: ["What changed?"] }, { id: "risks", name: "Duplicate", description: "Ignored" }], supportedInterfaces: ["0.3", "1.0"].map(protocolVersion => ({ url: rpc, protocolBinding: "JSONRPC", protocolVersion })),
    })
    const message = JSON.parse(String(init?.body)).params.message
    expect(message.contextId).toBe(turns === 0 ? undefined : "server-context")
    turns++
    return Response.json({ jsonrpc: "2.0", id: turns, result: { task: { id: "task" + turns, contextId: "server-context", status: { state: "TASK_STATE_SUBMITTED" } } } })
  } })
  const backend = await bot.backend()
  const [agent] = await backend.agents()
  expect(agent?.publicProfile).toEqual({
    description: "Project work",
    skills: [{ id: "risks", name: "Risks", description: "Read the supplied report", tags: ["project"], examples: ["What changed?"] }],
  })
  for (const input of ["first", "second"]) await backend.startRun({ agent: agent!, input, conversation: "local-thread" })
  expect(urls).toEqual([card, rpc, rpc])
})

test("chat setup extracts the requested name and leaves ordinary conversation alone", () => {
  expect(qoderSetupRequest("帮我连 Qoder，建一个项目助手")).toEqual({ name: "项目助手" })
  expect(qoderSetupRequest("帮我连 Qoder，建一个项目助手，帮我从周报里找风险")).toEqual({ name: "项目助手", purpose: "从周报里找风险" })
  expect(qoderSetupRequest("请帮我再建一个 QCA 发布助手")).toEqual({ name: "发布助手" })
  for (const text of ["怎么连 Qoder？", "不要帮我连接 Qoder，建一个助手", "帮我建一个关于 Qoder 的报告", "帮我建一个助手"]) {
    expect(qoderSetupRequest(text)).toBeNull()
  }
})

test("the secure window validates once, saves for the selected region, and cancellation discards a pending validation", async () => {
  const { secure, shell } = secureDeps(new BackendRegistry([]))
  const saved = new Map<string, string>()
  class Keys extends BotKeyStore {
    override get(id: string) { return saved.get(id) }
    override has(id: string) { return saved.has(id) }
  }
  const keys = new Keys("", { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" })
  const global = qcaProfile({}, keys, [], "global")
  const china = qcaProfile({}, keys, [], "cn")
  expect(global.current).toThrow("secure token window")
  const pat = "test-only-opaque-value"
  let validations = 0
  secure.openQoder(global.region, async value => { expect(value).toBe(pat); validations++ }, value => saved.set(global.slot, value))
  const request = secure.view()!
  expect(request.purpose).toBe("qoder_pat")
  expect(await secure.submit(request.requestId, { pat })).toEqual({ status: "done" })
  expect(validations).toBe(1)
  expect(saved.get(global.slot)).toBe(pat)
  expect(global.current().catalog).toBeFunction()
  expect(china.current).toThrow("secure token window")
  expect(JSON.stringify([request, shell.ended])).not.toContain(pat)
  const pending = Promise.withResolvers<void>()
  secure.openQoder(china.region, () => pending.promise, value => saved.set(china.slot, value))
  const id = secure.view()!.requestId
  const submission = secure.submit(id, { pat })
  secure.cancel(id)
  pending.resolve()
  await expect(submission).rejects.toThrow()
  expect(saved.has(china.slot)).toBe(false)
})

test("new Qoder assistants publish the confirmed purpose and example on their A2A card", async () => {
  const inputs: unknown[] = []
  const remote = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const route = new URL(String(url)).pathname.split("/").at(-1)
    if (init?.method === "POST") {
      inputs.push(JSON.parse(String(init.body)))
      return Response.json({ id: "tmpl_created", name: "项目助手" })
    }
    if (route === "tmpl_created") return Response.json({ id: route, name: "项目助手", a2a: { enabled: true } })
    const row = route === "identities" ? { id: "idn_selected", name: "Test identity" }
      : route === "environments" ? { id: "env_selected", name: "Test environment" } : null
    return Response.json({ data: row ? [row] : [] })
  }, { preconnect: () => undefined }))
  try {
    const value = await qcaProfile({ VOXLOOM_QCA_PAT: "test" }, undefined, []).current().setup({
      name: "项目助手", identity: "idn_selected", environment: "env_selected", submission: "setup-test",
      purpose: "从提交的周报中识别风险", example: "这份周报里有哪些风险？",
    }, {
      keyStorageAvailable: () => true,
      connectQca: async input => ({ id: "created", kind: "a2a", name: input.name, capabilities: null, removable: true, hasKey: true }),
    })
    expect(value.name).toBe("项目助手")
    expect(inputs).toEqual([{
      name: "项目助手", environment_id: "env_selected", model: "auto", system: expect.stringContaining("Flybots"),
      a2a: {
        enabled: true, description: "从提交的周报中识别风险",
        skills: [{ id: "primary", name: "项目助手", description: "从提交的周报中识别风险", examples: ["这份周报里有哪些风险？"] }],
      },
    }])
  } finally {
    remote.mockRestore()
  }
})

test("adopting an existing template checks its detail and custom-tool contracts without writing the template", async () => {
  const id = "tmpl_selected"
  const identity = "idn_selected"
  const envId = "env_selected"
  let detail: Record<string, unknown> = {}
  let postedTools: unknown
  let writes = 0
  const remote = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const resource = new URL(String(url)).pathname.split("/").at(-1)
    if (init?.method === "POST") {
      writes++
      postedTools = JSON.parse(String(init.body)).tools
      detail = { id, name: "Original", a2a: { enabled: true }, tools: postedTools }
      return Response.json({ id, name: "Original" })
    }
    if (resource === id) return Response.json(detail)
    const row = resource === "templates" ? { id, name: "Catalog label", a2a: { enabled: true } }
      : { id: resource === "identities" ? identity : envId, name: "Runtime" }
    return Response.json({ data: [row] })
  }, { preconnect: () => undefined }))
  const api = qcaProfile({ VOXLOOM_QCA_PAT: "test" }, undefined, []).current()
  const checks: Array<{ name: string; agentUrl: string; enroll: boolean; privateTools: boolean }> = []
  const bots = {
    keyStorageAvailable: () => true,
    connectQca: async (input: { name: string; agentUrl: string; enroll: boolean; privateTools: boolean }) => {
      checks.push(input)
      return { id: "saved", kind: "a2a" as const, name: input.name, capabilities: null, removable: true, hasKey: true }
    },
  }
  try {
    await api.setup({ name: "Original", identity, environment: envId, submission: "create-once", managedQca: true }, bots)
    expect(checks.at(-1)?.privateTools).toBe(true)
    const connect = () => api.setup({ template: id, identity, managedQca: true }, bots)
    await connect()
    expect(checks.at(-1)).toMatchObject({ name: "Original", enroll: true, privateTools: true, agentUrl: `https://api.qoder.com/api/v1/forward/templates/${id}/a2a/agent-card.json?identity_id=${identity}` })
    for (const tools of [undefined, [], [{ type: "custom", name: "flybots_agent_call" }], (postedTools as Array<{ type: string; name?: string }>).filter(tool => tool.name !== "flybots_ask_caller")]) {
      detail.tools = tools
      await connect()
      expect(checks.at(-1)?.privateTools).toBe(false)
    }
    const before = checks.length
    detail.id = "tmpl_other"
    await expect(connect()).rejects.toThrow("different template")
    detail.id = id
    detail.a2a = { enabled: false }
    await expect(connect()).rejects.toThrow("active A2A card")
    expect(checks).toHaveLength(before)
    expect(writes).toBe(1)
  } finally { remote.mockRestore() }
})
