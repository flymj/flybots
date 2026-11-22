import { expect, test } from "bun:test"
import type { AgentRef, LoggedRunEvent } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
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
