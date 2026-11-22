import { expect, test } from "bun:test"
import type { AgentRef, LoggedRunEvent } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { collabGrants } from "../src/main/collab-grants.ts"
import type { BotKeyStore } from "../src/main/key-store.ts"
import { managedQcaBackend } from "../src/main/qca-collaboration.ts"
import type { BotRecord } from "../src/main/settings.ts"
import { SettingsStore, memorySettingsIo } from "../src/main/settings.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import { toRunView } from "../src/main/project.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

test("a failed managed Qoder turn preserves its diagnostic in the terminal and history", async () => {
  const diagnostic = "Qoder reported an error: Model provider request failed (HTTP 400, code=invalid_json_schema, param=tools[39].parameters)"
  const upstreamError = "Model provider request failed (HTTP 400, code=invalid_json_schema, param=tools[39].parameters)"
  const connectionId = "qca-test"
  const sessionId = "sess_test"
  const workspaceId = "workspace-test"
  const parent: AgentRef = { ownerAccountId: "owner-test", agentId: "parent-test" }
  const settings = new SettingsStore(memorySettingsIo())
  const bots: BotRecord[] = [{
    id: connectionId, name: "Qoder", managedQca: true,
    agentUrl: `https://api.qoder.com/api/v1/forward/templates/tmpl_test/a2a/agent-card.json?identity_id=idn_test`,
  }]
  const writes: string[] = []
  const requests: string[] = []
  const local = Object.assign(new FakeBackend(), {
    meta: async () => ({ backend: "agent-api" as const, product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { managedCloudParents: true } }),
    agents: async () => [{
      ref: `${parent.ownerAccountId}/${parent.agentId}`, ...parent, revision: 1, name: "Parent", access: "owner" as const,
      serviceProfile: "personal" as const, kind: "local" as const, enabled: true, callable: { submitTask: true, getTask: true, update: true },
      managedCloudParent: { workspaceId },
    }],
    admitManagedCloudParent: async () => ({ taskId: "parent-task", expiresAt: Date.now() + 60_000 }),
    invokeManagedCloudParent: async () => ({ result_text: "unreachable" }),
    finishManagedCloudParent: async () => undefined,
  })
  const registry = new BackendRegistry([new FakeBot("voxloom", local)])
  const ordinary = new FakeBackend()
  ordinary.agents = async () => { throw Error("A managed Qoder turn must not enumerate remote Agents.") }
  const cloud = managedQcaBackend(bots[0]!, ordinary, {
    registry, owner: () => parent.ownerAccountId,
    keys: { get: () => "test-only-token" } as unknown as BotKeyStore,
    confirm: async () => true,
    history: { read: () => "{}", write: text => { writes.push(text) } },
    grants: collabGrants(new SettingsStore(memorySettingsIo())),
  })

  const originalFetch = globalThis.fetch
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    requests.push(`${init?.method ?? "GET"} ${url}`)
    if (url.endsWith("/sessions") && init?.method === "POST") {
      return Response.json({ id: sessionId, identity_id: "idn_test", template: { id: "tmpl_test" } })
    }
    if (url.endsWith("/events") && init?.method === "POST") return Response.json({ id: sessionId })
    if (url.includes("/events?")) {
      return Response.json({ data: [
        { id: "evt_request", session_id: sessionId, type: "user.message", content: [{ type: "text", text: "Ask the test agent" }] },
        { id: "evt_error", session_id: sessionId, type: "session.error", message: upstreamError },
      ] })
    }
    if (url.endsWith("/cancel")) return Response.json({ id: sessionId })
    return new Response(`Unexpected synthetic Qoder request: ${url}`, { status: 500 })
  }, { preconnect: originalFetch.preconnect })
  try {
    const run = await cloud.startRun({ agent: parent, input: "Ask the test agent", idempotencyKey: "qca-task" })
    for (let attempt = 0; attempt < 100 && run.status === "running"; attempt++) {
      await Bun.sleep(10)
      Object.assign(run, await cloud.getRun(run.taskId))
    }
    expect(run.status).toBe("failed")
    const streamed: LoggedRunEvent[] = []
    for await (const entry of cloud.events(run.taskId)) streamed.push(entry)
    const terminal = streamed.find(entry => entry.event.kind === "terminal")
    expect(terminal?.event, requests.join("\n")).toMatchObject({ kind: "terminal", code: "failed", reasonCode: "qca_session_failed", modelFailureLine: diagnostic })
    const view = toRunView(run)
    let chat = chatReducer(emptyChat, { type: "sending", key: "test", input: "Ask the test agent" })
    chat = chatReducer(chat, { type: "started", key: "test", run: view })
    chat = chatReducer(chat, { type: "event", runId: view.runId, event: terminal! })
    expect(chat.turns[0]?.failure).toEqual({ code: "failed", reasonCode: "qca_session_failed", modelFailureLine: diagnostic })
    expect(writes.at(-1)).toContain(diagnostic)
    expect(writes.at(-1)).not.toContain("test-only-token")
  } finally {
    globalThis.fetch = originalFetch
  }
})

// A successful synthetic collaboration: one tool call whose result needs egress approval, then a final reply.
function collabFixture(grants: ReturnType<typeof collabGrants>, confirm: (title: string, detail: string, button: string) => Promise<boolean>) {
  const parent: AgentRef = { ownerAccountId: "owner-test", agentId: "parent-test" }
  const bots: BotRecord[] = [{ id: "qca-test", name: "Qoder", managedQca: true,
    agentUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_test/a2a/agent-card.json?identity_id=idn_test" }]
  const accepts: string[] = []
  const local = Object.assign(new FakeBackend(), {
    meta: async () => ({ backend: "agent-api" as const, product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { managedCloudParents: true } }),
    agents: async () => [{ ref: `${parent.ownerAccountId}/${parent.agentId}`, ...parent, revision: 1, name: "Parent", access: "owner" as const,
      serviceProfile: "personal" as const, kind: "local" as const, enabled: true, callable: { submitTask: true, getTask: true, update: true },
      managedCloudParent: { workspaceId: "workspace-test" } }],
    admitManagedCloudParent: async () => ({ taskId: "parent-task", expiresAt: Date.now() + 60_000 }),
    invokeManagedCloudParent: async () => ({ reason: "egress_approval_required" }),
    reviewManagedCloudResult: async () => ({ result_text: "49" }),
    acceptManagedCloudResult: async (tool: { toolUseId: string }) => { accepts.push(tool.toolUseId); return { state: "completed", result_text: "49" } },
    finishManagedCloudParent: async () => undefined,
  })
  const registry = new BackendRegistry([new FakeBot("voxloom", local)])
  const cloud = managedQcaBackend(bots[0]!, new FakeBackend(), {
    registry, owner: () => parent.ownerAccountId,
    keys: { get: () => "test-only-token" } as unknown as BotKeyStore,
    confirm, history: { read: () => "{}", write: () => undefined }, grants,
  })
  const queue = [
    { id: "evt_request", session_id: "sess_test", type: "user.message", content: [{ type: "text", text: "Ask the test agent" }] },
    { id: "evt_tool", session_id: "sess_test", type: "agent.custom_tool_use", name: "flybots_agent_call", input: { operation: "submit", args: { message: "hi" } } },
    { id: "evt_answer", session_id: "sess_test", type: "agent.message", content: [{ type: "text", text: "49" }] },
    { id: "evt_idle", session_id: "sess_test", type: "session.status_idle", stop_reason: { type: "end_turn" } },
  ]
  let served = 0
  const fetchImpl = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/sessions") && init?.method === "POST") return Response.json({ id: "sess_test", identity_id: "idn_test", template: { id: "tmpl_test" } })
    if (url.endsWith("/events") && init?.method === "POST") return Response.json({ id: "sess_test" })
    if (url.includes("/events?")) { const page = queue.slice(served); served = queue.length; return Response.json({ data: page }) }
    if (url.endsWith("/cancel")) return Response.json({ id: "sess_test" })
    return new Response(`Unexpected synthetic Qoder request: ${url}`, { status: 500 })
  }, { preconnect: globalThis.fetch.preconnect })
  const turn = async () => {
    served = 0
    const run = await cloud.startRun({ agent: parent, input: "Ask the test agent", idempotencyKey: crypto.randomUUID() })
    for (let attempt = 0; attempt < 300 && run.status === "running"; attempt++) { await Bun.sleep(5); Object.assign(run, await cloud.getRun(run.taskId)) }
    return run
  }
  return { cloud, turn, accepts, fetchImpl, botId: bots[0]!.id }
}

test("one standing authorization covers later turns and their egress; revoking brings the prompts back", async () => {
  const store = new SettingsStore(memorySettingsIo())
  const grants = collabGrants(store)
  const titles: string[] = []
  const f = collabFixture(grants, async (title) => { titles.push(title); return true })
  const originalFetch = globalThis.fetch
  globalThis.fetch = f.fetchImpl as typeof fetch
  try {
    expect((await f.turn()).status).toBe("completed")
    expect(titles).toEqual(["授权 QCA ↔ VoxLoom 双向协作？"])
    expect(f.accepts.length).toBe(1)
    expect((await f.turn()).status).toBe("completed")
    expect(titles.length).toBe(1)
    expect(f.accepts.length).toBe(2)
    grants.revoke()
    expect((await f.turn()).status).toBe("completed")
    expect(titles.length).toBe(2)
    expect(f.accepts.length).toBe(3)
  } finally { globalThis.fetch = originalFetch }
})

test("without a standing grant each turn and each egress result is confirmed separately", async () => {
  const titles: string[] = []
  const silent = { has: () => false, remember: () => undefined, revoke: () => undefined }
  const f = collabFixture(silent, async (title) => { titles.push(title); return true })
  const originalFetch = globalThis.fetch
  globalThis.fetch = f.fetchImpl as typeof fetch
  try {
    expect((await f.turn()).status).toBe("completed")
    expect(titles).toEqual(["授权 QCA ↔ VoxLoom 双向协作？", "将助手答复发送给 Qoder？"])
  } finally { globalThis.fetch = originalFetch }
})
