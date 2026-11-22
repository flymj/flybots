import { expect, test } from "bun:test"
import { openForwardSession } from "../vendor/voxloom-agent-client/src/index.ts"
import { runQcaForwardTurn } from "../src/main/qca-forward-turn.ts"

const sessionId = "sess_chat"
const event = (id: string, type: string, fields: Record<string, unknown> = {}) => ({ id: `evt_${id}`, session_id: sessionId, type, ...fields })
const content = (text: string) => [{ type: "text", text }]

async function fixture(pages: Record<string, unknown>[][]) {
  const writes: Array<{ path: string; submission: string; body?: unknown }> = []
  const session = await openForwardSession(async (path, init) => {
    if (path === "/sessions") return { id: sessionId, identity_id: "idn_me", template: { id: "tmpl_chat" } }
    if (!init) return { data: pages.shift() ?? [] }
    writes.push({ path, ...init })
    return { id: sessionId }
  }, "idn_me", "tmpl_chat", "create")
  return { session, writes }
}

test("a paused tool turn dispatches once and completes only on end_turn", async () => {
  const call = event("call", "agent.custom_tool_use", { name: "agent_discover", input: { query: "risk" } })
  const done = event("done", "session.status_idle", { stop_reason: { type: "end_turn" } })
  const progress: string[] = []
  const checkpoints: Array<{ id: string; text: string; terminal?: boolean }> = []
  const { session, writes } = await fixture([[
    event("old", "session.status_idle", { stop_reason: { type: "end_turn" } }),
    event("new", "user.message", { content: content("Find risk") }),
    event("draft", "agent.message", { content: content("Looking") }),
    call,
    event("waiting", "session.status_idle", { stop_reason: { type: "requires_action", event_ids: ["evt_call"] } }),
  ], [call, event("reply", "agent.message", { content: content("Risk found") }), done, done]])
  let invocations = 0
  const answer = await runQcaForwardTurn({
    session, submission: "turn-one", text: "Find risk", signal: AbortSignal.timeout(1000), pollMs: 1,
    tools: {
      agent_discover: async ({ eventId, arguments: input }) => {
        invocations++
        expect(eventId).toBe("evt_call")
        expect(input).toEqual({ query: "risk" })
        return { text: "approved" }
      },
    },
    onProgress: text => { progress.push(text) },
    checkpoint: (id, state) => { checkpoints.push({ id, ...state }) },
  })
  expect(answer).toBe("Risk found")
  expect(progress).toEqual(["Looking", "Risk found"])
  expect(invocations).toBe(1)
  expect(checkpoints[0]?.id).toBe("evt_new")
  expect(checkpoints.at(-1)).toEqual({ id: "evt_done", text: "Risk found", terminal: true })
  expect(writes).toEqual([
    { path: `/sessions/${sessionId}/events`, submission: "turn-one", body: { events: [{ type: "user.message", content: content("Find risk") }] } },
    { path: `/sessions/${sessionId}/events`, submission: "result-evt_call", body: { events: [{ type: "user.custom_tool_result", custom_tool_use_id: "evt_call", content: content("approved"), is_error: false }] } },
  ])
})

test("ordinary text and replayed results never dispatch a tool", async () => {
  const { session, writes } = await fixture([[
    event("draft", "agent.message", { content: content('{"name":"discover","input":{}}') }),
    event("call", "agent.custom_tool_use", { name: "discover", input: {} }),
    event("saved", "user.custom_tool_result", { custom_tool_use_id: "evt_call", content: content("already sent") }),
    event("answer", "agent.message", { content: content("Recovered answer") }),
    event("done", "session.status_idle", { stop_reason: { type: "end_turn" } }),
  ]])
  const answer = await runQcaForwardTurn({
    session, submission: "resume", signal: AbortSignal.timeout(1000),
    tools: { discover: () => { throw Error("replayed a handled call") } },
  })
  expect(answer).toBe("Recovered answer")
  expect(writes).toEqual([])
})

test.each([
  ["unregistered tool", { name: "constructor", input: {} }, "does not support"],
  ["non-object input", { name: "discover", input: [] }, "invalid arguments"],
] as const)("rejects %s without calling it or sending its data", async (_, fields, message) => {
  const { session, writes } = await fixture([[event("invalid", "agent.custom_tool_use", fields)]])
  await expect(runQcaForwardTurn({
    session, submission: "resume", signal: AbortSignal.timeout(1000),
    tools: { discover: () => { throw Error("submitted invalid input") } },
  })).rejects.toThrow(message)
  expect(writes).toEqual([])
})

test("abort cancels only the active session and suppresses a late tool result", async () => {
  const abort = new AbortController()
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<{ text: string }>()
  const { session, writes } = await fixture([[event("wait", "agent.custom_tool_use", { name: "discover", input: {} })]])
  const turn = runQcaForwardTurn({
    session, submission: "cancelled-turn", signal: abort.signal,
    tools: { discover: ({ signal }) => {
      expect(signal.aborted).toBe(false)
      started.resolve()
      return pending.promise
    } },
  })
  await started.promise
  abort.abort()
  await expect(turn).rejects.toMatchObject({ name: "AbortError" })
  pending.resolve({ text: "late result" })
  expect(writes).toEqual([{ path: `/sessions/${sessionId}/cancel`, submission: "cancel-cancelled-turn" }])
})

test("an interrupted turn cannot return provisional text as a final answer", async () => {
  const { session } = await fixture([[
    event("draft", "agent.message", { content: content("Working") }),
    event("stopped", "session.status_idle", { stop_reason: { type: "interrupted" } }),
  ]])
  await expect(runQcaForwardTurn({ session, submission: "resume", signal: AbortSignal.timeout(1000), tools: {} }))
    .rejects.toMatchObject({ code: "qca_turn_interrupted" })
})

test("a Qoder session error retains its exact diagnostic", async () => {
  const message = "Model provider request failed (HTTP 400, code=invalid_json_schema, param=tools[39].parameters)"
  const { session } = await fixture([[
    event("reported", "session.error", { message }),
  ]])
  await expect(runQcaForwardTurn({ session, submission: "schema-error", signal: AbortSignal.timeout(1000), tools: {} }))
    .rejects.toMatchObject({ code: "qca_session_failed", message: `Qoder reported an error: ${message}` })
})

test("a retrying Qoder error does not discard an eventual reply", async () => {
  const { session } = await fixture([[
    event("retry", "session.error", { message: "temporary model error", error: { retry_status: { type: "retrying" } } }),
    event("reply", "agent.message", { content: content("Recovered") }),
    event("done", "session.status_idle", { stop_reason: { type: "end_turn" } }),
  ]])
  await expect(runQcaForwardTurn({ session, submission: "retry", signal: AbortSignal.timeout(1000), tools: {}, pollMs: 1 })).resolves.toBe("Recovered")
})

test("an unsupported Qoder tool names the rejected tool", async () => {
  const { session } = await fixture([[
    event("call", "agent.custom_tool_use", { name: "flyclaw", input: {} }),
  ]])
  await expect(runQcaForwardTurn({ session, submission: "unsupported-tool", signal: AbortSignal.timeout(1000), tools: {} }))
    .rejects.toThrow("Qoder called flyclaw, which Flybots does not support.")
})
