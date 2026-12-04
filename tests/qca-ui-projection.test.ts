// Shared QCA projection contract tests. Fixtures mirror the captured Forward
// wire shapes (content blocks, event_delta frames, stop_reason objects) so the
// reducer is exercised against real data, not idealized stand-ins.
import { expect, test } from "bun:test"
import type {
  QcaBot, QcaBotCreate, QcaCatalogView, QcaConversation, QcaCredentialState,
  QcaEvent, QcaHistory, QcaNotificationState, QcaSession,
} from "../src/qca-ui/model.ts"
import type { QcaEventSink, QcaGateway } from "../src/qca-ui/gateway.ts"
import {
  applyEvent, applyEvents, initProjection, normalizeQcaEvent,
  projectBots, projectConversation, projectSession,
} from "../src/qca-ui/projection.ts"

const sessionId = "sess_chat"
const bot: QcaBot = {
  id: "bot-research", region: "global", templateId: "tmpl_research", identityId: "idn_me",
  name: "Research", description: "Finds things", accent: "#27BD51",
}
const session = (over: Partial<QcaSession> = {}): QcaSession => ({
  id: sessionId, botId: bot.id, title: "Chat", status: "idle", updatedAt: 0, preview: "", outcome: "unknown", ...over,
})
test("image-only messages keep adapter previews without exposing raw Forward image data", () => {
  const image = { id: "b".repeat(64), width: 100, height: 200 }
  const rawEvent = raw("image", "agent.message", { content: [{ type: "image", source: { url: "https://private.example/image" } }] })
  const event = normalizeQcaEvent(rawEvent)!
  expect(event.images).toBeUndefined()
  const sparse = applyEvent(initProjection(session()), event)
  const rich = applyEvent(sparse, { ...event, images: [image, { ...image, id: "https://private.example/image" }] })
  expect(rich.conversation.messages).toEqual([
    { id: event.id, role: "agent", text: "", at: event.at, streaming: false, images: [image] },
  ])
  expect(rich.conversation.preview).toBe("Image")
  expect(rich.conversation.cursor).toBe(sparse.conversation.cursor)
})

const at = (second: number) => `2026-11-23T10:00:${String(second).padStart(2, "0")}Z`
const raw = (id: string, type: string, fields: Record<string, unknown> = {}) => ({
  id: `evt_${id}`, session_id: sessionId, type, processed_at: at(0), ...fields,
})
const content = (text: string) => [{ type: "text", text }]
const ev = (id: string, type: string, fields: Record<string, unknown> = {}): QcaEvent => {
  const event = normalizeQcaEvent(raw(id, type, fields))
  if (!event) throw new Error(`fixture did not normalize: ${type}`)
  return event
}
const delta = (frameId: string, parentId: string, text: string, second = 0) =>
  ev(frameId, "event_delta", { event_id: `evt_${parentId}`, processed_at: at(second), delta: { type: "content_delta", index: 0, content: { type: "text", text } } })
const idle = (id: string, stopReason?: string, second = 0) =>
  ev(id, "session.status_idle", { processed_at: at(second), ...(stopReason ? { stop_reason: { type: stopReason } } : {}) })
const toolUse = (id: string, permission?: string) =>
  ev(id, "agent.tool_use", { name: "Bash", input: { command: "pwd" }, ...(permission ? { evaluated_permission: permission } : {}) })

// --- normalization of captured Forward shapes -------------------------------

test("normalizes a captured agent.message into joined text and a parsed timestamp", () => {
  const event = normalizeQcaEvent(raw("m1", "agent.message", { content: [{ type: "text", text: "Hello " }, { type: "text", text: "world" }] }))
  expect(event).toEqual({ id: "evt_m1", sessionId, type: "agent.message", at: Date.parse(at(0)), text: "Hello world" })
})

test("normalizes an event_delta frame into a parent-referencing text delta", () => {
  const event = delta("d1", "m1", "Hel")
  expect(event.delta).toEqual({ eventId: "evt_m1", text: "Hel" })
})

test("drops thinking deltas and unreadable frames instead of guessing", () => {
  expect(normalizeQcaEvent(raw("d1", "event_delta", { event_id: "evt_m1", delta: { type: "content_delta", index: 0, content: { type: "thinking", thinking: "hmm" } } }))).toBeUndefined()
  expect(normalizeQcaEvent(raw("d2", "event_delta", { delta: { type: "content_delta" } }))).toBeUndefined()
  expect(normalizeQcaEvent(null)).toBeUndefined()
  expect(normalizeQcaEvent({ id: "evt_x", type: "agent.message" })).toBeUndefined()
  expect(normalizeQcaEvent([1, 2])).toBeUndefined()
})

test("normalizes the idle stop_reason object to its type string", () => {
  expect(idle("i1", "requires_action").stopReason).toBe("requires_action")
  expect(idle("i2").stopReason).toBeUndefined()
})

// --- idle is never success by itself ----------------------------------------

test("an idle session without events projects unknown, never complete", () => {
  const view = projectConversation(session(), [])
  expect(view.outcome).toBe("unknown")
  expect(view.messages).toEqual([])
  expect(view.cursor).toBeUndefined()
  expect(view.preview).toBe("")
})

test("idle without a stop_reason stays unknown", () => {
  expect(projectConversation(session(), [idle("i1")]).outcome).toBe("unknown")
})

test("idle with an unrecognized stop_reason stays unknown", () => {
  expect(projectConversation(session(), [idle("i1", "max_tokens")]).outcome).toBe("unknown")
})

test("idle with end_turn projects complete", () => {
  const view = projectConversation(session(), [
    ev("u1", "user.message", { content: content("Hi") }),
    ev("m1", "agent.message", { content: content("Hello!") }),
    idle("i1", "end_turn"),
  ])
  expect(view.outcome).toBe("complete")
})

test("idle with error projects failed", () => {
  expect(projectConversation(session(), [idle("i1", "error")]).outcome).toBe("failed")
})

// --- running, rescheduling, errors -------------------------------------------

test("running and rescheduling sessions project running before any event", () => {
  expect(projectConversation(session({ status: "running" }), []).outcome).toBe("running")
  expect(projectConversation(session({ status: "rescheduling" }), []).outcome).toBe("running")
  expect(projectConversation(session({ status: "canceling" }), []).outcome).toBe("running")
})

test("a running status event overrides a stale complete outcome", () => {
  const view = projectConversation(session(), [idle("i1", "end_turn"), ev("r1", "session.status_running")])
  expect(view.outcome).toBe("running")
  expect(view.status).toBe("running")
})

test("a retryable session.error keeps the turn running; a final one fails with its reason", () => {
  const retrying = normalizeQcaEvent(raw("e1", "session.error", { error: { code: "overloaded", retry_status: { type: "retrying" } } }))
  expect(projectConversation(session({ status: "running" }), [retrying!]).outcome).toBe("running")
  const fatal = normalizeQcaEvent(raw("e2", "session.error", { message: "Model request failed", error: { code: "model_error" } }))
  const view = projectConversation(session({ status: "running" }), [fatal!])
  expect(view.outcome).toBe("failed")
  expect(view.error).toContain("Model request failed")
})

// --- terminated / deleted -----------------------------------------------------

test("terminated and deleted sessions project unavailable and drop pending actions", () => {
  for (const type of ["session.status_terminated", "session.deleted"]) {
    const view = projectConversation(session(), [toolUse("call", "ask"), idle("i1", "requires_action"), ev("t1", type)])
    expect(view.outcome).toBe("unavailable")
    expect(view.pendingTool).toBeUndefined()
  }
  expect(projectConversation(session({ status: "terminated" }), []).outcome).toBe("unavailable")
})

// --- cancellation --------------------------------------------------------------

test("idle after a user.interrupt projects cancelled, not complete or unknown", () => {
  const view = projectConversation(session(), [
    ev("u1", "user.message", { content: content("Long task") }),
    ev("r1", "session.status_running"),
    ev("c1", "user.interrupt"),
    idle("i1"),
  ])
  expect(view.outcome).toBe("cancelled")
  expect(view.status).toBe("idle")
})

test("an explicit cancelled stop_reason projects cancelled and clears the pending tool", () => {
  const view = projectConversation(session(), [toolUse("call", "ask"), idle("i1", "requires_action"), idle("i2", "cancelled")])
  expect(view.outcome).toBe("cancelled")
  expect(view.pendingTool).toBeUndefined()
})

test("an explicit end_turn after an interrupt still projects complete", () => {
  const view = projectConversation(session(), [ev("c1", "user.interrupt"), idle("i1", "end_turn")])
  expect(view.outcome).toBe("complete")
})

test("a new turn clears the interrupt marker so a later bare idle is unknown again", () => {
  const view = projectConversation(session(), [
    ev("c1", "user.interrupt"), idle("i1"),
    ev("u2", "user.message", { content: content("Again") }), idle("i2"),
  ])
  expect(view.outcome).toBe("unknown")
})

// --- deduplication and ordering ------------------------------------------------

test("complete events apply exactly once even when pages and streams overlap", () => {
  const message = ev("m1", "agent.message", { content: content("Only once") })
  const view = projectConversation(session(), [message, idle("i1", "end_turn"), message, idle("i1", "end_turn")])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe("Only once")
  expect(view.cursor).toBe("evt_i1")
})

test("out-of-order events display chronologically without losing the cursor", () => {
  const view = projectConversation(session(), [
    ev("m1", "agent.message", { content: content("Answer"), processed_at: at(3) }),
    ev("u1", "user.message", { content: content("Question"), processed_at: at(1) }),
  ])
  expect(view.messages.map(m => m.text)).toEqual(["Question", "Answer"])
  expect(view.cursor).toBe("evt_u1")
})

test("events for another session are ignored entirely", () => {
  const state = initProjection(session())
  const foreign = normalizeQcaEvent({ ...raw("m1", "agent.message", { content: content("elsewhere") }), session_id: "sess_other" })
  expect(applyEvent(state, foreign!)).toBe(state)
})

test("applying events never mutates the previous state", () => {
  const state = initProjection(session())
  const before = JSON.stringify(state.conversation)
  applyEvents(state, [ev("u1", "user.message", { content: content("Hi") }), idle("i1", "end_turn")])
  expect(JSON.stringify(state.conversation)).toBe(before)
})

// --- delta assembly --------------------------------------------------------------

test("delta fragments assemble into one streaming agent message", () => {
  const view = projectConversation(session({ status: "running" }), [delta("d1", "m1", "Hel"), delta("d2", "m1", "lo")])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]).toMatchObject({ id: "evt_m1", role: "agent", text: "Hello", streaming: true })
})

test("the final buffered agent.message replaces its deltas without duplicating", () => {
  const view = projectConversation(session(), [
    delta("d1", "m1", "Hel"), delta("d2", "m1", "lo wrld"),
    ev("m1", "agent.message", { content: content("Hello world") }),
    idle("i1", "end_turn"),
  ])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]).toMatchObject({ id: "evt_m1", text: "Hello world", streaming: false })
})

test("a late delta after the final message never reopens or appends to it", () => {
  const view = projectConversation(session(), [
    delta("d1", "m1", "Hel"),
    ev("m1", "agent.message", { content: content("Hello") }),
    delta("d3", "m1", "!!!"),
  ])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe("Hello")
  expect(view.messages[0]?.streaming).toBe(false)
})

test("a replayed delta frame with its own id is not appended twice", () => {
  const frame = delta("d1", "m1", "Hel")
  const view = projectConversation(session(), [frame, frame, delta("d2", "m1", "lo")])
  expect(view.messages[0]?.text).toBe("Hello")
})

test("delta frames that share the parent event id still append in order", () => {
  const view = projectConversation(session(), [delta("m1", "m1", "Hel"), delta("m1", "m1", "lo")])
  expect(view.messages[0]?.text).toBe("Hello")
})

// --- unknown events ---------------------------------------------------------------

test("unknown event types advance the cursor without inventing content or outcomes", () => {
  const view = projectConversation(session(), [
    idle("i1", "end_turn"),
    ev("x1", "span.model_request_end", { is_error: false, model_usage: { credits: 0.42 } }),
  ])
  expect(view.outcome).toBe("complete")
  expect(view.messages).toEqual([])
  expect(view.cursor).toBe("evt_x1")
})

// --- tools, confirmations, steps ---------------------------------------------------

test("a built-in tool asking for confirmation projects waiting with the pending tool", () => {
  const view = projectConversation(session(), [toolUse("call", "ask"), idle("i1", "requires_action")])
  expect(view.outcome).toBe("waiting")
  expect(view.pendingTool).toMatchObject({ toolUseId: "evt_call", name: "Bash", kind: "builtin", status: "waiting" })
  expect(view.pendingTool?.input).toEqual({ command: "pwd" })
  expect(view.steps).toHaveLength(1)
})

test("allowing the pending tool clears the card, resolves the step and resumes running", () => {
  const view = projectConversation(session(), [
    toolUse("call", "ask"), idle("i1", "requires_action"),
    ev("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", result: "allow" }),
    ev("r1", "session.status_running"),
    ev("tr1", "agent.tool_result", { tool_use_id: "evt_call", content: content("/workspace") }),
    ev("m1", "agent.message", { content: content("Done") }),
    idle("i2", "end_turn"),
  ])
  expect(view.outcome).toBe("complete")
  expect(view.pendingTool).toBeUndefined()
  expect(view.steps[0]?.tool).toMatchObject({ status: "done", result: "/workspace" })
})

test("denying a tool marks its step failed with the denial reason", () => {
  const view = projectConversation(session(), [
    toolUse("call", "ask"), idle("i1", "requires_action"),
    ev("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", result: "deny", deny_message: "Too risky" }),
    idle("i2", "end_turn"),
  ])
  expect(view.pendingTool).toBeUndefined()
  expect(view.steps[0]?.tool).toMatchObject({ status: "failed", result: "Too risky" })
})

test("an unsupported custom tool stays visibly blocked, never fabricated as done", () => {
  const view = projectConversation(session(), [
    ev("call", "agent.custom_tool_use", { name: "flybots_ask_caller", input: { question: "which repo?" } }),
    idle("i1", "requires_action"),
  ])
  expect(view.outcome).toBe("waiting")
  expect(view.pendingTool).toMatchObject({ toolUseId: "evt_call", name: "flybots_ask_caller", kind: "custom", status: "blocked" })
})

test("a failed tool result marks the step failed", () => {
  const view = projectConversation(session(), [
    toolUse("call"),
    ev("tr1", "agent.tool_result", { tool_use_id: "evt_call", content: content("permission denied"), is_error: true }),
  ])
  expect(view.steps[0]?.tool).toMatchObject({ status: "failed", result: "permission denied" })
})

// --- session and bot list projections ----------------------------------------------

test("projectSession carries the projected outcome, preview, status and latest timestamp", () => {
  const view = projectConversation(session({ updatedAt: 5 }), [
    ev("u1", "user.message", { content: content("Find the risk"), processed_at: at(1) }),
    ev("m1", "agent.message", { content: content("Risk   found\nin module A"), processed_at: at(2) }),
    idle("i1", "end_turn", 3),
  ])
  const projected = projectSession(session({ updatedAt: 5 }), view)
  expect(projected.outcome).toBe("complete")
  expect(projected.status).toBe("idle")
  expect(projected.preview).toBe("Risk found in module A")
  expect(projected.updatedAt).toBe(Date.parse(at(3)))
})

test("an empty conversation keeps the server-provided preview", () => {
  const cached = session({ preview: "Cached answer", updatedAt: 50 })
  expect(projectSession(cached, projectConversation(cached, [])).preview).toBe("Cached answer")
})

test("long previews are collapsed and bounded", () => {
  const view = projectConversation(session(), [ev("m1", "agent.message", { content: content("word ".repeat(200)) })])
  expect(view.preview.length).toBeLessThanOrEqual(140)
  expect(view.preview).not.toContain("\n")
})

test("a delta to a non-tail message leaves the tail preview untouched", () => {
  const view = projectConversation(session(), [
    delta("m1", "m1", "First answer"),
    ev("m2", "agent.message", { content: content("Tail   message\nhere"), processed_at: at(1) }),
    delta("m1", "m1", " more", 2),
    idle("i1", "end_turn", 3),
  ])
  expect(view.messages.map(m => m.text)).toEqual(["First answer more", "Tail   message\nhere"])
  expect(view.preview).toBe("Tail message here")
})

test("a delta to a non-tail streaming message keeps the streaming tail's incremental preview", () => {
  const view = projectConversation(session(), [
    delta("m2", "m2", "Tail   stream", 1),
    delta("m1", "m1", "Earlier"),
    delta("m2", "m2", "\ncontinues", 2),
  ])
  expect(view.messages.map(m => m.text)).toEqual(["Earlier", "Tail   stream\ncontinues"])
  expect(view.preview).toBe("Tail stream continues")
})

test("bots sort by their most recent session and carry its outcome; session-less bots come last", () => {
  const quiet: QcaBot = { ...bot, id: "bot-quiet", templateId: "tmpl_quiet", name: "Quiet" }
  const busy: QcaBot = { ...bot, id: "bot-busy", templateId: "tmpl_busy", name: "Busy" }
  const rows = projectBots([quiet, bot, busy], [
    { ...session(), id: "sess_a", botId: bot.id, updatedAt: 20, outcome: "complete" },
    { ...session(), id: "sess_b1", botId: busy.id, updatedAt: 10, outcome: "complete" },
    { ...session(), id: "sess_b2", botId: busy.id, updatedAt: 30, outcome: "waiting" },
  ])
  expect(rows.map(row => row.bot.id)).toEqual(["bot-busy", "bot-research", "bot-quiet"])
  expect(rows[0]?.latest).toMatchObject({ id: "sess_b2", outcome: "waiting" })
  expect(rows[2]?.latest).toBeUndefined()
})

// --- gateway contract wiring ---------------------------------------------------------

test("a typed in-memory gateway drives the real projection and detach stops delivery", async () => {
  const sinks = new Set<QcaEventSink>()
  const frames = [
    raw("u1", "user.message", { content: content("Hi") }),
    raw("d1", "event_delta", { event_id: "evt_m1", delta: { type: "content_delta", index: 0, content: { type: "text", text: "Hel" } } }),
    raw("m1", "agent.message", { content: content("Hello") }),
    raw("i1", "session.status_idle", { stop_reason: { type: "end_turn" } }),
  ]
  const history: QcaHistory = { sessionId, events: [], hasMore: false }
  const credential: QcaCredentialState = { region: "global", state: "connected" }
  const notifications: QcaNotificationState = { state: "unavailable", detail: "Relay not configured" }
  const create: QcaBotCreate = { region: "global", name: "Research", purpose: "Finds things", identityId: "idn_me", environmentId: "env_1", submission: "create-1" }
  const catalog: QcaCatalogView = { region: "global", bots: [bot], identities: [{ id: "idn_me", name: "Me" }], environments: [{ id: "env_1", name: "Cloud" }], fetchedAt: 1 }
  const gateway: QcaGateway = {
    credentialState: async () => credential,
    connect: async () => credential,
    disconnect: async () => ({ region: "global", state: "missing" }),
    catalog: async () => catalog,
    createBot: async input => { expect(input).toEqual(create); return bot },
    sessions: async () => [session()],
    session: async () => session(),
    history: async () => history,
    createSession: async () => session(),
    send: async () => session({ status: "running", outcome: "running" }),
    confirm: async () => session(),
    cancel: async () => session(),
    attach: (_sessionId, _after, onEvent) => {
      sinks.add(onEvent)
      return () => { sinks.delete(onEvent) }
    },
    notificationState: async () => notifications,
    registerNotifications: async () => notifications,
    unregisterNotifications: async () => notifications,
  }
  expect(await gateway.createBot(create)).toEqual(bot)
  let state = initProjection(await gateway.session({ sessionId }))
  const detach = gateway.attach(sessionId, history.lastEventId, event => { state = applyEvent(state, event) })
  for (const frame of frames.slice(0, 3)) {
    const event = normalizeQcaEvent(frame)
    for (const sink of sinks) sink(event!)
  }
  expect(state.conversation.messages).toHaveLength(2)
  expect(state.conversation.messages[1]?.text).toBe("Hello")
  detach()
  for (const sink of sinks) sink(normalizeQcaEvent(frames[3])!)
  const view: QcaConversation = state.conversation
  // The idle/end_turn frame never reached the reducer after detach.
  expect(view.outcome).toBe("running")
  expect(sinks.size).toBe(0)
})
// --- Task 1 review fixes: append-only deltas, error reasons, confirmations ----
//
// The reducer is the normal live append path: parent-id deltas always append
// (identical chunks are legitimate model output), own-id frames deduplicate by
// ID, and reconnect recovery belongs to the adapter — history rebuild from the
// durable cursor first, then Last-Event-ID resume — never to text-equality
// guessing here.

test("legitimately repeated parent-id chunks all append: ha ha ha stays hahaha", () => {
  const view = projectConversation(session(), [delta("m1", "m1", "ha"), delta("m1", "m1", "ha"), delta("m1", "m1", "ha")])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe("hahaha")
})

test("legitimately repeated own-id chunks with distinct frame ids all append", () => {
  const view = projectConversation(session(), [delta("d1", "m1", "ha"), delta("d2", "m1", "ha"), delta("d3", "m1", "ha")])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe("hahaha")
})

test("repeated markdown separator chunks are preserved verbatim", () => {
  const view = projectConversation(session(), [
    delta("m1", "m1", "Above\n"), delta("m1", "m1", "\n---\n"), delta("m1", "m1", "\n---\n"), delta("m1", "m1", "Below"),
  ])
  expect(view.messages[0]?.text).toBe("Above\n\n---\n\n---\nBelow")
})

test("re-fed parent-id frames append again: replay recovery is the adapter's job, not the reducer's", () => {
  const first = delta("m1", "m1", "Hel")
  const second = delta("m1", "m1", "lo")
  const view = projectConversation(session(), [first, second, first, second])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe("HelloHello")
})

test("interleaved parent-id deltas assemble per parent without cross-contamination", () => {
  const view = projectConversation(session(), [
    delta("m1", "m1", "Ha"), delta("m2", "m2", "Ha", 1),
    delta("m1", "m1", "Ha"), delta("m2", "m2", "Ha", 1),
  ])
  expect(view.messages.map(m => m.text)).toEqual(["HaHa", "HaHa"])
})

test("interleaved own-id deltas assemble per parent and repeated chunks survive", () => {
  const view = projectConversation(session(), [
    delta("d1", "m1", "ok"), delta("d2", "m2", "ok", 1),
    delta("d3", "m1", "ok"), delta("d4", "m2", "ok", 1),
  ])
  expect(view.messages.map(m => m.text)).toEqual(["okok", "okok"])
})

test("the final agent.message replaces repeated-chunk deltas in place", () => {
  const view = projectConversation(session(), [
    delta("m1", "m1", "ha"), delta("m1", "m1", "ha"), delta("m1", "m1", "ha"),
    ev("m1", "agent.message", { content: content("hahaha") }),
    idle("i1", "end_turn"),
  ])
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]).toMatchObject({ id: "evt_m1", text: "hahaha", streaming: false })
  expect(view.cursor).toBe("evt_i1")
})

test("a replayed own-id frame is dropped by id and never moves the cursor backwards", () => {
  const first = delta("d1", "m1", "Hel")
  const state = applyEvents(initProjection(session()), [first, delta("d2", "m1", "lo", 1)])
  const replayed = applyEvent(state, first)
  expect(replayed).toBe(state)
  expect(replayed.conversation.messages[0]?.text).toBe("Hello")
  expect(replayed.conversation.cursor).toBe("evt_d2")
})

test("a replayed own-id frame after the final message changes nothing, cursor included", () => {
  const late = delta("d3", "m1", "!!!", 2)
  const state = applyEvents(initProjection(session()), [
    delta("d1", "m1", "Hel"), ev("m1", "agent.message", { content: content("Hello"), processed_at: at(1) }), late,
  ])
  expect(state.conversation.cursor).toBe("evt_d3")
  const replayed = applyEvent(state, late)
  expect(replayed).toBe(state)
  expect(replayed.conversation.messages[0]?.text).toBe("Hello")
  expect(replayed.conversation.cursor).toBe("evt_d3")
})

test("idle with stop_reason error carries the reason message into conversation.error", () => {
  const event = normalizeQcaEvent(raw("i1", "session.status_idle", { stop_reason: { type: "error", message: "Model context overflowed" } }))
  expect(event?.stopReason).toBe("error")
  const view = projectConversation(session(), [event!])
  expect(view.outcome).toBe("failed")
  expect(view.error).toContain("Model context overflowed")
})

test("idle with stop_reason error extracts the nested error detail", () => {
  const event = normalizeQcaEvent(raw("i1", "session.status_idle", { stop_reason: { type: "error", error: { message: "Upstream unavailable", code: "upstream_error" } } }))
  const view = projectConversation(session(), [event!])
  expect(view.outcome).toBe("failed")
  expect(view.error).toContain("Upstream unavailable")
})

test("idle with a bare stop_reason error still fails with an explicit fallback reason", () => {
  const view = projectConversation(session(), [idle("i1", "error")])
  expect(view.outcome).toBe("failed")
  expect(typeof view.error).toBe("string")
  expect(view.error!.length).toBeGreaterThan(0)
})

test("an invalid tool confirmation normalizes to an envelope-only event, never a fabricated resolution", () => {
  for (const fields of [{ result: "maybe" }, {}, { result: null }, { result: "" }, { result: "ALLOW" }, { tool_use_id: "", result: "allow" }]) {
    const event = normalizeQcaEvent(raw("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", ...fields }))
    expect(event).toEqual({ id: "evt_cf1", sessionId, type: "user.tool_confirmation", at: Date.parse(at(0)) })
  }
  const view = projectConversation(session(), [
    toolUse("call", "ask"), idle("i1", "requires_action"),
    ev("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", result: "maybe" }),
  ])
  expect(view.steps[0]?.tool.status).toBe("waiting")
  expect(view.pendingTool).toMatchObject({ toolUseId: "evt_call", status: "waiting" })
  expect(view.cursor).toBe("evt_cf1")
})

test("history paging advances past an invalid confirmation instead of stalling on it", () => {
  const view = projectConversation(session(), [
    ev("u1", "user.message", { content: content("Hi") }),
    ev("cfBad", "user.tool_confirmation", { result: "perhaps" }),
    ev("m1", "agent.message", { content: content("Done") }),
    idle("i1", "end_turn"),
  ])
  expect(view.cursor).toBe("evt_i1")
  expect(view.outcome).toBe("complete")
  expect(view.steps).toEqual([])
})

test("a tool result without a usable tool_use_id survives as an envelope-only event", () => {
  const event = normalizeQcaEvent(raw("tr1", "agent.tool_result", { content: content("orphan output") }))
  expect(event).toEqual({ id: "evt_tr1", sessionId, type: "agent.tool_result", at: Date.parse(at(0)) })
  const view = projectConversation(session(), [toolUse("call", "allow"), event!])
  expect(view.steps[0]?.tool.status).toBe("running")
  expect(view.cursor).toBe("evt_tr1")
})

test("deny without a deny_message shows a default denial reason and marks the step failed", () => {
  const view = projectConversation(session(), [
    toolUse("call", "ask"), idle("i1", "requires_action"),
    ev("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", result: "deny" }),
  ])
  expect(view.steps[0]?.tool.status).toBe("failed")
  expect(typeof view.steps[0]?.tool.result).toBe("string")
  expect(view.steps[0]?.tool.result!.toLowerCase()).toContain("denied")
  expect(view.pendingTool).toBeUndefined()
})

test("a retrying session.error clears a stale error from an earlier failure", () => {
  const fatal = normalizeQcaEvent(raw("e1", "session.error", { message: "Model request failed", error: { code: "model_error" } }))
  const retry = normalizeQcaEvent(raw("e2", "session.error", { error: { code: "overloaded", retry_status: { type: "retrying" } } }))
  const view = projectConversation(session({ status: "running" }), [fatal!, retry!])
  expect(view.outcome).toBe("running")
  expect(view.error).toBeUndefined()
})

test("a builtin tool without evaluated_permission waits instead of guessing allow", () => {
  const view = projectConversation(session(), [toolUse("call"), idle("i1", "requires_action")])
  expect(view.outcome).toBe("waiting")
  expect(view.pendingTool).toMatchObject({ toolUseId: "evt_call", kind: "builtin", status: "waiting" })
})

test("an mcp tool without evaluated_permission waits with a pending tool", () => {
  const view = projectConversation(session(), [
    ev("call", "agent.mcp_tool_use", { name: "search", mcp_server_name: "docs", input: { q: "x" } }),
    idle("i1", "requires_action"),
  ])
  expect(view.outcome).toBe("waiting")
  expect(view.pendingTool).toMatchObject({ toolUseId: "evt_call", kind: "mcp", status: "waiting", server: "docs" })
})

test("an explicit evaluated_permission allow still runs without waiting", () => {
  const view = projectConversation(session(), [toolUse("call", "allow"), idle("i1", "requires_action")])
  expect(view.steps[0]?.tool.status).toBe("running")
  expect(view.pendingTool).toBeUndefined()
})

test("a new user turn clears a previous turn's error", () => {
  const fatal = normalizeQcaEvent(raw("e1", "session.error", { message: "Model request failed" }))
  const view = projectConversation(session(), [fatal!, ev("u2", "user.message", { content: content("Try again") })])
  expect(view.outcome).toBe("running")
  expect(view.error).toBeUndefined()
})

// --- immutability covers the deduplication sets --------------------------------

test("applying events never mutates earlier states' sets, messages or steps", () => {
  const s0 = initProjection(session())
  const s1 = applyEvent(s0, ev("u1", "user.message", { content: content("Hi") }))
  const s2 = applyEvent(s1, delta("d1", "m1", "Hel"))
  const s3 = applyEvent(s2, idle("i1", "end_turn"))
  expect(s0.applied.size).toBe(0)
  expect(s0.frames.size).toBe(0)
  expect(s1.applied.has("evt_u1")).toBe(true)
  expect(s1.applied.has("evt_i1")).toBe(false)
  expect(s1.frames.size).toBe(0)
  expect(s2.frames.has("evt_d1")).toBe(true)
  expect(s2.applied.has("evt_i1")).toBe(false)
  expect(s1.conversation.messages).toHaveLength(1)
  expect(s2.conversation.messages).toHaveLength(2)
  expect([...s3.applied]).toEqual(["evt_u1", "evt_i1"])
  expect([...s2.frames]).toEqual(["evt_d1"])
})

test("branching from an older state never leaks ids between branches", () => {
  const base = applyEvent(initProjection(session()), ev("u1", "user.message", { content: content("Hi") }))
  const left = applyEvent(base, idle("i1", "end_turn"))
  const right = applyEvent(base, idle("i2", "cancelled"))
  expect(left.applied.has("evt_i2")).toBe(false)
  expect(right.applied.has("evt_i1")).toBe(false)
  expect(base.applied.has("evt_i1")).toBe(false)
  expect(base.applied.has("evt_i2")).toBe(false)
})

// --- long streaming folds stay correct and stable -------------------------------

test("5000 own-id deltas assemble exactly, keep running state and never leak into earlier snapshots", () => {
  const count = 5000
  const chunks = Array.from({ length: count }, (_, i) => `t${i} `)
  const frames = chunks.map((text, i) => delta(`d${i}`, "m1", text))
  const expected = chunks.join("")
  const first = applyEvent(initProjection(session({ status: "running" })), frames[0]!)
  const state = applyEvents(first, frames.slice(1))
  const view = state.conversation
  expect(view.messages).toHaveLength(1)
  expect(view.messages[0]?.text).toBe(expected)
  expect(view.messages[0]?.streaming).toBe(true)
  expect(view.outcome).toBe("running")
  expect(view.cursor).toBe("evt_d4999")
  expect(view.preview).toBe(expected.replace(/\s+/gu, " ").trim().slice(0, 140))
  expect(first.frames.has("evt_d4999")).toBe(false)
  expect(first.conversation.messages[0]?.text).toBe("t0 ")
  const finalized = applyEvents(state, [ev("m1", "agent.message", { content: content(expected) }), idle("i1", "end_turn")])
  expect(finalized.conversation.messages[0]?.text).toBe(expected)
  expect(finalized.conversation.messages[0]?.streaming).toBe(false)
  expect(finalized.conversation.outcome).toBe("complete")
  expect(state.conversation.messages[0]?.streaming).toBe(true)
})

test("5000 parent-id deltas with distinct texts stay linear and correct, matching per-event folds", () => {
  const count = 5000
  const frames = Array.from({ length: count }, (_, i) => delta("m1", "m1", `w${i} `))
  const expected = Array.from({ length: count }, (_, i) => `w${i} `).join("")
  const batched = applyEvents(initProjection(session({ status: "running" })), frames)
  let folded = initProjection(session({ status: "running" }))
  for (const frame of frames) folded = applyEvent(folded, frame)
  expect(batched.conversation.messages[0]?.text).toBe(expected)
  expect(batched.conversation).toEqual(folded.conversation)
  expect(batched.conversation.preview).toBe(expected.replace(/\s+/gu, " ").trim().slice(0, 140))
})

test("5000 identical parent-id chunks fold linearly and match per-event folds", () => {
  const count = 5000
  const frames = Array.from({ length: count }, () => delta("m1", "m1", "ha"))
  const expected = "ha".repeat(count)
  const batched = applyEvents(initProjection(session({ status: "running" })), frames)
  let folded = initProjection(session({ status: "running" }))
  for (const frame of frames) folded = applyEvent(folded, frame)
  expect(batched.conversation.messages[0]?.text).toBe(expected)
  expect(batched.conversation).toEqual(folded.conversation)
})

test("batch folding and single-event folding agree on mixed histories", () => {
  const events = [
    ev("u1", "user.message", { content: content("Hi"), processed_at: at(0) }),
    delta("d1", "m1", "Hel", 1), delta("d2", "m1", "lo", 1),
    toolUse("call", "ask"),
    idle("i1", "requires_action", 2),
    ev("cf1", "user.tool_confirmation", { tool_use_id: "evt_call", result: "allow", processed_at: at(3) }),
    ev("tr1", "agent.tool_result", { tool_use_id: "evt_call", content: content("ok"), processed_at: at(4) }),
    ev("m1", "agent.message", { content: content("Hello"), processed_at: at(5) }),
    idle("i2", "end_turn", 6),
  ]
  const batched = applyEvents(initProjection(session()), events)
  let folded = initProjection(session())
  for (const event of events) folded = applyEvent(folded, event)
  expect(batched.conversation).toEqual(folded.conversation)
})

test("session.stage lines form a deduped, bounded trace that a new user turn clears", () => {
  const stage = (id: string, text: string, at: number): QcaEvent => ({ id, sessionId, type: "session.stage", at, text })
  let state = applyEvents(initProjection(session()), [stage("s1", "Started", 1), stage("s2", "Running tools", 2)])
  // A redelivery of the same stage id folds once.
  state = applyEvent(state, stage("s1", "Started", 1))
  expect(state.conversation.trace?.map(line => line.text)).toEqual(["Started", "Running tools"])
  // The trace is bounded.
  for (let index = 0; index < 120; index += 1) state = applyEvent(state, stage(`b${index}`, `step ${index}`, 10 + index))
  expect(state.conversation.trace).toHaveLength(100)
  expect(state.conversation.trace?.at(-1)?.text).toBe("step 119")
  // A new user message clears it.
  state = applyEvent(state, { id: "u2", sessionId, type: "user.message", at: 200, text: "again" })
  expect(state.conversation.trace).toBeUndefined()
})
