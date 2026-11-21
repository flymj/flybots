import { expect, test } from "bun:test"
import { checkAgentUrl } from "../src/shared/agent-url.ts"
import { A2aBot } from "../src/main/a2a-bots.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { qoderSetupName } from "../src/renderer/state/qoder-setup.ts"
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
      name: "Flybots QCA", supportedInterfaces: ["0.3", "1.0"].map(protocolVersion => ({ url: rpc, protocolBinding: "JSONRPC", protocolVersion })),
    })
    const message = JSON.parse(String(init?.body)).params.message
    expect(message.contextId).toBe(turns === 0 ? undefined : "server-context")
    turns++
    return Response.json({ jsonrpc: "2.0", id: turns, result: { task: { id: "task" + turns, contextId: "server-context", status: { state: "TASK_STATE_SUBMITTED" } } } })
  } })
  const backend = await bot.backend()
  const [agent] = await backend.agents()
  for (const input of ["first", "second"]) await backend.startRun({ agent: agent!, input, conversation: "local-thread" })
  expect(urls).toEqual([card, rpc, rpc])
})

test("chat setup extracts the requested name and leaves ordinary conversation alone", () => {
  expect(qoderSetupName("帮我连 Qoder，建一个项目助手")).toBe("项目助手")
  expect(qoderSetupName("请帮我再建一个 QCA 发布助手")).toBe("发布助手")
  for (const text of ["怎么连 Qoder？", "不要帮我连接 Qoder，建一个助手", "帮我建一个关于 Qoder 的报告", "帮我建一个助手"]) {
    expect(qoderSetupName(text)).toBeNull()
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
