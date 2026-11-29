// Task 3: the shared workspace's pure state reducer and selectors. No DOM, no
// gateway: every behavior here is what the UI is allowed to decide on its own.
// The gateway fixture lives only in the UI smoke; these tests exercise the real
// reducer with real normalized events through the real projection.
import { describe, expect, mock, test } from "bun:test"
import type { QcaBot, QcaCatalogView, QcaEvent, QcaSession } from "../src/qca-ui/model.ts"
import { accentInk } from "../src/qca-ui/accent.ts"
import {
  canSend, initialWorkspace, isoTime, layoutOf, relativeTime, visibleBotRows, workspaceInitial, workspaceReducer,
  type WorkspaceAction, type WorkspaceState,
} from "../src/qca-ui/useQcaWorkspace.ts"

const bot = (id: string, name: string, accent = "#e8590c"): QcaBot => ({
  id, region: "global", templateId: `tpl_${id}`, identityId: `idn_${id}`, name, description: `${name} at work`, accent,
})
const session = (id: string, botId: string, updatedAt: number, over: Partial<QcaSession> = {}): QcaSession => ({
  id, botId, title: `Talk ${id}`, status: "idle", updatedAt, preview: `preview of ${id}`, outcome: "complete", ...over,
})
const catalog = (bots: QcaBot[]): QcaCatalogView => ({
  region: "global", bots,
  identities: [{ id: "idn_a", name: "Owner" }], environments: [{ id: "env_a", name: "Default" }],
  fetchedAt: 1_000,
})
const ev = (id: string, sessionId: string, type: string, over: Partial<QcaEvent> = {}): QcaEvent => ({
  id, sessionId, type, at: 1_000, ...over,
})

function run(state: WorkspaceState, ...actions: WorkspaceAction[]): WorkspaceState {
  return actions.reduce(workspaceReducer, state)
}

/** A workspace with two bots, one session each, the newest bot's session open and history loaded. */
function loaded(): WorkspaceState {
  const bots = [bot("qca-alpha", "Alpha"), bot("qca-beta", "Beta", "#1971c2")]
  const alpha = session("sess_alpha", "qca-alpha", 2_000)
  const beta = session("sess_beta", "qca-beta", 9_000)
  return run(
    initialWorkspace,
    { type: "viewport", width: 1280 },
    { type: "catalog", view: catalog(bots) },
    { type: "sessions", botId: "qca-alpha", rows: [alpha] },
    { type: "sessions", botId: "qca-beta", rows: [beta] },
    { type: "selectBot", botId: "qca-beta" },
    { type: "selectSession", sessionId: "sess_beta" },
    { type: "history", sessionId: "sess_beta", session: beta, events: [
      ev("evt_1", "sess_beta", "user.message", { text: "hello", at: 1_100 }),
      ev("evt_2", "sess_beta", "agent.message", { text: "hi there", at: 1_200 }),
      ev("evt_3", "sess_beta", "session.status_idle", { stopReason: "end_turn", at: 1_300 }),
    ] },
  )
}

describe("bot selection", () => {
  test("selecting a bot marks its sessions loading and opens the chat level on phone", () => {
    const state = run(loaded(), { type: "viewport", width: 500 }, { type: "selectBot", botId: "qca-alpha" })
    expect(state.selectedBotId).toBe("qca-alpha")
    expect(state.phoneScreen).toBe("chat")
    expect(state.sessionsByBot["qca-alpha"]?.load).toBe("loading")
    expect(state.selectedSessionId).toBeUndefined()
  })
  test("loaded sessions auto-open the most recent conversation", () => {
    const older = session("sess_old", "qca-alpha", 1_000)
    const newer = session("sess_new", "qca-alpha", 5_000)
    const state = run(loaded(), { type: "selectBot", botId: "qca-alpha" }, { type: "sessions", botId: "qca-alpha", rows: [older, newer] })
    expect(state.selectedSessionId).toBe("sess_new")
    expect(state.conversations["sess_new"]?.load).toBe("loading")
  })
  test("sessions arriving for another bot never steal the open conversation", () => {
    const state = run(loaded(), { type: "sessions", botId: "qca-alpha", rows: [session("sess_x", "qca-alpha", 99_000)] })
    expect(state.selectedSessionId).toBe("sess_beta")
  })
  test("history loads messages and establishes the end_turn outcome", () => {
    const state = loaded()
    const entry = state.conversations["sess_beta"]
    expect(entry?.load).toBe("ready")
    expect(entry?.projection?.conversation.messages.map(m => m.text)).toEqual(["hello", "hi there"])
    expect(entry?.projection?.conversation.outcome).toBe("complete")
  })
})

describe("new conversation", () => {
  test("a created session is selected and ready for its first message", () => {
    const fresh = session("sess_fresh", "qca-beta", 10_000, { outcome: "unknown", preview: "" })
    const state = run(loaded(), { type: "createSessionStarted", botId: fresh.botId }, { type: "newConversation", session: fresh })
    expect(state.selectedSessionId).toBe("sess_fresh")
    expect(state.sessionsByBot["qca-beta"]?.rows.some(row => row.id === "sess_fresh")).toBe(true)
    const withHistory = run(state, { type: "history", sessionId: "sess_fresh", session: fresh, events: [] })
    expect(canSend(withHistory, "sess_fresh")).toBe(true)
  })
  test("a sessions read that races the creation never drops the open conversation's row", () => {
    const fresh = session("sess_fresh", "qca-beta", 10_000, { outcome: "unknown", preview: "" })
    let state = run(loaded(), { type: "createSessionStarted", botId: fresh.botId }, { type: "newConversation", session: fresh })
    state = run(state, { type: "sessions", botId: "qca-beta", rows: [session("sess_beta", "qca-beta", 9_000)] })
    expect(state.selectedSessionId).toBe("sess_fresh")
    expect(state.sessionsByBot["qca-beta"]?.rows.some(row => row.id === "sess_fresh")).toBe(true)
  })

  test("a late creation updates its own bot and survives only the list read that overlapped it", () => {
    const origin = "qca-beta"
    const fresh = session("sess_fresh", origin, 10_000)
    const beta = session("sess_beta", origin, 9_000)
    let state = run(loaded(),
      { type: "createSessionStarted", botId: origin },
      { type: "selectBot", botId: "qca-alpha" },
      { type: "sessions", botId: "qca-alpha", rows: [session("sess_alpha", "qca-alpha", 2_000)] },
      { type: "newConversation", session: fresh },
      { type: "sessions", botId: origin, rows: [beta], createdDuringRead: new Set([fresh.id]) })
    expect(state.selectedBotId).toBe("qca-alpha")
    expect(state.selectedSessionId).toBe("sess_alpha")
    expect(state.sessionsByBot[origin]?.rows.map(row => row.id)).toContain(fresh.id)
    state = run(state, { type: "sessions", botId: origin, rows: [beta] })
    expect(state.sessionsByBot[origin]?.rows).toEqual([beta])
  })

  test("manual session selection on the same bot takes priority over a late creation", () => {
    const origin = "qca-beta"
    const manual = session("sess_manual", origin, 3_000)
    const fresh = session("sess_fresh", origin, 10_000)
    const state = run(loaded(),
      { type: "sessions", botId: origin, rows: [manual] },
      { type: "createSessionStarted", botId: origin },
      { type: "selectSession", sessionId: manual.id },
      { type: "newConversation", session: fresh })
    expect(state.selectedSessionId).toBe(manual.id)
    expect(state.sessionsByBot[origin]?.rows.map(row => row.id)).toContain(fresh.id)
  })

  test("re-entering a bot on phone opens its cached default if the list loaded after Back", () => {
    const target = "qca-alpha"
    const existing = session("sess_alpha", target, 5_000)
    const state = run(loaded(), { type: "viewport", width: 500 },
      { type: "selectBot", botId: target }, { type: "back" },
      { type: "sessions", botId: target, rows: [existing] })
    expect(state.selectedSessionId).toBeUndefined()
    expect(state.phoneScreen).toBe("bots")
    const returned = run(state, { type: "selectBot", botId: target })
    expect(returned.selectedSessionId).toBe(existing.id)
    expect(returned.phoneScreen).toBe("chat")
  })

  test("the phone stays at Bots when creation completes after Back", () => {
    const origin = "qca-beta"
    const state = run(loaded(), { type: "viewport", width: 500 },
      { type: "createSessionStarted", botId: origin }, { type: "back" },
      { type: "newConversation", session: session("sess_fresh", origin, 10_000) })
    expect(state.phoneScreen).toBe("bots")
    expect(state.selectedSessionId).toBe("sess_beta")
  })

  for (const succeeds of [true, false]) {
    test(`returning to a bot defaults to its older conversation when the pending create ${succeeds ? "succeeds" : "fails"}`, () => {
      const origin = "qca-beta"
      const existing = session("sess_beta", origin, 9_000)
      const fresh = session("sess_fresh", origin, 10_000)
      const state = run(loaded(),
        { type: "createSessionStarted", botId: origin },
        { type: "selectBot", botId: "qca-alpha" },
        { type: "selectBot", botId: origin },
        { type: "sessions", botId: origin, rows: succeeds ? [existing, fresh] : [existing] },
        succeeds ? { type: "newConversation", session: fresh } : { type: "createSessionError", botId: origin, message: "Timed out." })
      expect(state.selectedSessionId).toBe(existing.id)
      expect(state.sessionCreations[origin]).toEqual(succeeds ? undefined : { status: "failed", message: "Timed out." })
      expect(state.sessionCreations["qca-alpha"]).toBeUndefined()
    })
  }

  test("a late first conversation stays unselected until explicitly opened on phone", () => {
    const origin = "qca-alpha"
    const fresh = session("sess_fresh", origin, 5_000)
    const state = run(loaded(),
      { type: "viewport", width: 500 }, { type: "selectBot", botId: origin },
      { type: "sessions", botId: origin, rows: [] },
      { type: "createSessionStarted", botId: origin }, { type: "back" },
      { type: "selectBot", botId: origin }, { type: "newConversation", session: fresh })
    expect(state.selectedSessionId).toBeUndefined()
    expect(state.sessionsByBot[origin]?.rows).toEqual([fresh])
    expect(run(state, { type: "selectSession", sessionId: fresh.id }).selectedSessionId).toBe(fresh.id)
  })

  test("a region switch discards a pending creation even if the current region returns to the original region", () => {
    const origin = "qca-beta"
    const state = run(loaded(),
      { type: "createSessionStarted", botId: origin },
      { type: "region", region: "cn" }, { type: "region", region: "global" },
      { type: "newConversation", session: session("sess_fresh", origin, 10_000) })
    expect(state.sessionsByBot[origin]).toBeUndefined()
    expect(state.selectedSessionId).toBeUndefined()
  })

})

describe("drafts", () => {
  test("drafts are kept per session across switching", () => {
    let state = run(loaded(), { type: "draft", sessionId: "sess_beta", text: "unsent thought" })
    state = run(state, { type: "selectSession", sessionId: "sess_alpha" }, { type: "draft", sessionId: "sess_alpha", text: "other draft" })
    state = run(state, { type: "selectSession", sessionId: "sess_beta" })
    expect(state.drafts["sess_beta"]).toBe("unsent thought")
    expect(state.drafts["sess_alpha"]).toBe("other draft")
  })
  test("a running turn keeps the draft writable but never sends it", () => {
    let state = run(loaded(), { type: "event", event: ev("evt_4", "sess_beta", "user.message", { text: "go", at: 2_000 }) })
    expect(state.conversations["sess_beta"]?.projection?.conversation.outcome).toBe("running")
    state = run(state, { type: "draft", sessionId: "sess_beta", text: "while running" })
    expect(state.drafts["sess_beta"]).toBe("while running")
    expect(canSend(state, "sess_beta")).toBe(false)
  })
  test("send success clears only that session's draft; failure keeps it with the reason", () => {
    let state = run(loaded(), { type: "draft", sessionId: "sess_beta", text: "to send" }, { type: "sendStarted", sessionId: "sess_beta", submission: "sub-12345678", sentText: "to send" })
    expect(canSend(state, "sess_beta")).toBe(false) // in flight: no double send
    state = run(state, { type: "sendError", sessionId: "sess_beta", message: "network down" })
    expect(state.drafts["sess_beta"]).toBe("to send")
    expect(state.conversations["sess_beta"]?.actionError).toBe("network down")
    state = run(state, { type: "sendStarted", sessionId: "sess_beta", submission: "sub-12345678", sentText: "to send" },
      { type: "sendOk", sessionId: "sess_beta", session: session("sess_beta", "qca-beta", 12_000, { status: "running", outcome: "running" }) })
    expect(state.drafts["sess_beta"]).toBe("")
    expect(state.conversations["sess_beta"]?.sending).toBeUndefined()
  })
})

describe("send gating", () => {
  test("waiting with a real pending tool blocks sending until it is resolved", () => {
    const state = run(loaded(),
      { type: "event", event: ev("evt_5", "sess_beta", "agent.tool_use", { at: 2_000, tool: { toolUseId: "evt_5", name: "bash", kind: "builtin", input: { command: "ls" }, status: "waiting" } }) },
      { type: "event", event: ev("evt_6", "sess_beta", "session.status_idle", { stopReason: "requires_action", at: 2_100 }) })
    expect(state.conversations["sess_beta"]?.projection?.conversation.outcome).toBe("waiting")
    expect(state.conversations["sess_beta"]?.projection?.conversation.pendingTool?.name).toBe("bash")
    expect(canSend(state, "sess_beta")).toBe(false)
  })
  test("idle alone is not success: an unknown outcome with messages asks for refresh, not a send", () => {
    const state = run(loaded(), { type: "event", event: ev("evt_7", "sess_beta", "session.status_idle", { at: 3_000 }) })
    expect(state.conversations["sess_beta"]?.projection?.conversation.outcome).toBe("unknown")
    expect(canSend(state, "sess_beta")).toBe(false)
  })
  test("cancelled and failed turns stay reusable; unavailable sessions do not", () => {
    const cancelled = run(loaded(), { type: "event", event: ev("evt_8", "sess_beta", "session.status_idle", { stopReason: "cancelled", at: 3_000 }) })
    expect(canSend(cancelled, "sess_beta")).toBe(true)
    const failed = run(loaded(), { type: "event", event: ev("evt_9", "sess_beta", "session.status_idle", { stopReason: "error", text: "model exploded", at: 3_000 }) })
    expect(canSend(failed, "sess_beta")).toBe(true)
    expect(failed.conversations["sess_beta"]?.projection?.conversation.error).toBe("model exploded")
    const gone = run(loaded(), { type: "event", event: ev("evt_10", "sess_beta", "session.status_terminated", { at: 3_000 }) })
    expect(canSend(gone, "sess_beta")).toBe(false)
  })
})

describe("confirmation and cancellation busy states", () => {
  test("a confirmation in flight disables the card and sending, then reconciles", () => {
    let state = run(loaded(),
      { type: "event", event: ev("evt_11", "sess_beta", "agent.tool_use", { at: 2_000, tool: { toolUseId: "evt_11", name: "bash", kind: "builtin", input: {}, status: "waiting" } }) },
      { type: "event", event: ev("evt_12", "sess_beta", "session.status_idle", { stopReason: "requires_action", at: 2_100 }) })
    state = run(state, { type: "confirmStarted", sessionId: "sess_beta", toolUseId: "evt_11" })
    expect(state.conversations["sess_beta"]?.confirming).toBe("evt_11")
    expect(canSend(state, "sess_beta")).toBe(false)
    state = run(state, { type: "confirmError", sessionId: "sess_beta", message: "refused" })
    expect(state.conversations["sess_beta"]?.confirming).toBeUndefined()
    expect(state.conversations["sess_beta"]?.actionError).toBe("refused")
    state = run(state, { type: "confirmStarted", sessionId: "sess_beta", toolUseId: "evt_11" },
      { type: "confirmOk", sessionId: "sess_beta", session: session("sess_beta", "qca-beta", 13_000) },
      { type: "event", event: ev("evt_13", "sess_beta", "user.tool_confirmation", { at: 2_200, tool: { toolUseId: "evt_11", name: "", kind: "builtin", input: {}, status: "running" } }) },
      { type: "event", event: ev("evt_14", "sess_beta", "session.status_running", { at: 2_300 }) })
    expect(state.conversations["sess_beta"]?.confirming).toBeUndefined()
    expect(state.conversations["sess_beta"]?.projection?.conversation.pendingTool).toBeUndefined()
  })
  test("cancel is busy until the real transition arrives", () => {
    let state = run(loaded(), { type: "event", event: ev("evt_15", "sess_beta", "user.message", { text: "go", at: 2_000 }) })
    state = run(state, { type: "cancelStarted", sessionId: "sess_beta" })
    expect(state.conversations["sess_beta"]?.cancelling).toBe(true)
    expect(canSend(state, "sess_beta")).toBe(false)
    state = run(state, { type: "cancelOk", sessionId: "sess_beta", session: session("sess_beta", "qca-beta", 14_000, { status: "canceling", outcome: "running" }) })
    expect(state.conversations["sess_beta"]?.cancelling).toBeUndefined()
    state = run(state, { type: "event", event: ev("evt_16", "sess_beta", "session.status_idle", { stopReason: "cancelled", at: 2_500 }) })
    expect(canSend(state, "sess_beta")).toBe(true)
  })
})

describe("search", () => {
  test("rows are ordered by latest conversation and filtered locally, case-insensitively", () => {
    const state = loaded()
    expect(visibleBotRows(state).map(row => row.bot.name)).toEqual(["Beta", "Alpha"])
    const named = run(state, { type: "search", value: "ALP" })
    expect(visibleBotRows(named).map(row => row.bot.name)).toEqual(["Alpha"])
    const byPreview = run(state, { type: "search", value: "preview of sess_beta" })
    expect(visibleBotRows(byPreview).map(row => row.bot.name)).toEqual(["Beta"])
    const none = run(state, { type: "search", value: "no such bot" })
    expect(visibleBotRows(none)).toEqual([])
  })
  test("a bot without sessions still lists, after the busy ones", () => {
    const state = run(loaded(), { type: "catalog", view: catalog([bot("qca-alpha", "Alpha"), bot("qca-beta", "Beta"), bot("qca-gamma", "Gamma")]) })
    expect(visibleBotRows(state).map(row => row.bot.name)).toEqual(["Beta", "Alpha", "Gamma"])
  })
})

describe("responsive route", () => {
  test("the three breakpoints are exact", () => {
    expect(layoutOf(390)).toBe("phone")
    expect(layoutOf(759)).toBe("phone")
    expect(layoutOf(760)).toBe("tablet")
    expect(layoutOf(1099)).toBe("tablet")
    expect(layoutOf(1100)).toBe("desktop")
  })
  test("phone back returns to Bots without dropping the draft; inspector closes first", () => {
    let state = run(loaded(), { type: "viewport", width: 390 }, { type: "draft", sessionId: "sess_beta", text: "keep me" }, { type: "inspector", open: true })
    state = run(state, { type: "back" })
    expect(state.inspectorOpen).toBe(false)
    expect(state.phoneScreen).toBe("chat")
    state = run(state, { type: "back" })
    expect(state.phoneScreen).toBe("bots")
    expect(state.drafts["sess_beta"]).toBe("keep me")
    state = run(state, { type: "selectBot", botId: "qca-beta" })
    expect(state.phoneScreen).toBe("chat")
  })
  test("tablet and desktop selection never leaves the list level", () => {
    const tablet = run(loaded(), { type: "viewport", width: 900 }, { type: "selectBot", botId: "qca-alpha" })
    expect(layoutOf(tablet.width)).toBe("tablet")
    expect(tablet.selectedBotId).toBe("qca-alpha")
    expect(tablet.inspectorOpen).toBe(false)
  })
})

describe("stale and offline projections", () => {
  test("a failed refresh keeps cached content, marks it stale and blocks sending", () => {
    let state = run(loaded(), { type: "historyError", sessionId: "sess_beta", message: "offline" })
    const entry = state.conversations["sess_beta"]
    expect(entry?.projection?.conversation.messages.length).toBe(2)
    expect(entry?.stale).toBe(true)
    expect(entry?.error).toBe("offline")
    expect(canSend(state, "sess_beta")).toBe(false)
    state = run(state, { type: "refresh", sessionId: "sess_beta" })
    expect(state.conversations["sess_beta"]?.load).toBe("loading")
    expect(state.conversations["sess_beta"]?.projection?.conversation.messages.length).toBe(2)
    const beta = session("sess_beta", "qca-beta", 9_000)
    state = run(state, { type: "history", sessionId: "sess_beta", session: beta, events: [
      ev("evt_1", "sess_beta", "user.message", { text: "hello", at: 1_100 }),
      ev("evt_2", "sess_beta", "agent.message", { text: "hi there", at: 1_200 }),
      ev("evt_3", "sess_beta", "session.status_idle", { stopReason: "end_turn", at: 1_300 }),
    ] })
    expect(state.conversations["sess_beta"]?.stale).toBe(false)
    expect(canSend(state, "sess_beta")).toBe(true)
  })
  test("a first load failure is an error state, not fake content", () => {
    const state = run(loaded(), { type: "selectSession", sessionId: "sess_alpha" }, { type: "historyError", sessionId: "sess_alpha", message: "cannot reach Qoder" })
    expect(state.conversations["sess_alpha"]?.load).toBe("error")
    expect(state.conversations["sess_alpha"]?.projection).toBeUndefined()
    expect(canSend(state, "sess_alpha")).toBe(false)
  })
  test("a failed catalog refresh keeps the loaded bots visible with the failure", () => {
    const state = run(loaded(), { type: "catalogError", message: "offline" })
    expect(state.catalog.view?.bots.length).toBe(2)
    expect(state.catalog.error).toBe("offline")
    expect(visibleBotRows(state).length).toBe(2)
  })
})

describe("relative time", () => {
  test("rows show compact recency, then a date", () => {
    const now = Date.UTC(2026, 10, 23, 12, 0, 0)
    expect(relativeTime(now - 20_000, now)).toBe("now")
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m")
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h")
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d")
    expect(relativeTime(Date.UTC(2026, 9, 1), now)).toMatch(/Oct/u)
    expect(relativeTime(0, now)).not.toBe("now")
  })
})

describe("live events keep the home rows honest", () => {
  test("a streamed turn updates the bot row preview and outcome", () => {
    const state = run(loaded(),
      { type: "event", event: ev("evt_20", "sess_beta", "user.message", { text: "status report", at: 20_000 }) },
      { type: "event", event: ev("evt_21", "sess_beta", "event_delta", { at: 20_100, delta: { eventId: "evt_22", text: "all green" } }) })
    const row = state.sessionsByBot["qca-beta"]?.rows.find(item => item.id === "sess_beta")
    expect(row?.preview).toBe("all green")
    expect(row?.outcome).toBe("running")
    expect(row?.updatedAt).toBe(20_100)
  })
  test("events for a session without a loaded projection establish nothing", () => {
    const state = run(loaded(), { type: "event", event: ev("evt_30", "sess_alpha", "agent.message", { text: "ghost", at: 30_000 }) })
    expect(state.conversations["sess_alpha"]).toBeUndefined()
  })
})

describe("late action responses reconcile with the projection (C1)", () => {
  const running = session("sess_beta", "qca-beta", 12_000, { status: "running", outcome: "running" })
  test("stream end_turn first, HTTP running later: the established terminal outcome wins", () => {
    let state = run(loaded(),
      { type: "draft", sessionId: "sess_beta", text: "go" },
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-late", sentText: "go" })
    state = run(state,
      { type: "event", event: ev("evt_50", "sess_beta", "user.message", { text: "go", at: 10_000 }) },
      { type: "event", event: ev("evt_51", "sess_beta", "agent.message", { text: "all done", at: 10_100 }) },
      { type: "event", event: ev("evt_52", "sess_beta", "session.status_idle", { stopReason: "end_turn", at: 10_200 }) },
      { type: "sendOk", sessionId: "sess_beta", session: running })
    expect(state.conversations["sess_beta"]?.sending).toBeUndefined()
    expect(state.conversations["sess_beta"]?.session?.outcome).toBe("complete")
    expect(state.sessionsByBot["qca-beta"]?.rows.find(row => row.id === "sess_beta")?.outcome).toBe("complete")
    expect(canSend(state, "sess_beta")).toBe(true)
  })
  test("sendOk before any stream event still trusts the running response", () => {
    const state = run(loaded(),
      { type: "draft", sessionId: "sess_beta", text: "go" },
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-fast", sentText: "go" },
      { type: "sendOk", sessionId: "sess_beta", session: running })
    expect(state.conversations["sess_beta"]?.session?.outcome).toBe("running")
    expect(canSend(state, "sess_beta")).toBe(false)
    expect(state.drafts["sess_beta"]).toBe("")
  })
  test("a send receipt shows the message immediately and the stream echo folds once", () => {
    const accepted = ev("evt_sent", "sess_beta", "user.message", { text: "go", at: 10_000 })
    const sent = run(loaded(),
      { type: "draft", sessionId: "sess_beta", text: "go" },
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-fast", sentText: "go" },
      { type: "sendOk", sessionId: "sess_beta", session: running, acceptedMessage: accepted })
    const immediate = sent.conversations["sess_beta"]?.projection
    expect(immediate?.conversation.messages.at(-1)?.text).toBe("go")
    expect(immediate?.conversation.cursor).toBe("evt_3")
    expect(immediate?.applied.has(accepted.id)).toBe(false)
    const laggingRead = run(sent, {
      type: "history", sessionId: "sess_beta", session: running, events: [
        ev("evt_3", "sess_beta", "session.status_idle", { at: 1_300, stopReason: "end_turn" }),
      ],
    })
    expect(laggingRead.conversations["sess_beta"]?.projection?.conversation.messages.at(-1)?.text).toBe("go")
    expect(canSend(laggingRead, "sess_beta")).toBe(false)
    const echoed = run(laggingRead, { type: "event", event: accepted }, { type: "event", event: accepted })
    expect(echoed.conversations["sess_beta"]?.projection?.conversation.messages.filter(message => message.id === accepted.id)).toHaveLength(1)
    expect(echoed.conversations["sess_beta"]?.projection?.conversation.cursor).toBe(accepted.id)
    expect(echoed.conversations["sess_beta"]?.acceptedMessages).toEqual([])
  })
  test("an image-only receipt survives a sparse echo and a history refresh", () => {
    const echo = ev("evt_photo", "sess_beta", "user.message", { text: "", at: 10_000 })
    const image = { id: "a".repeat(64), width: 120, height: 80 }
    const acceptedMessage = { ...echo, images: [image] }
    const sending = run(loaded(), { type: "sendStarted", sessionId: "sess_beta", submission: "sub-image", sentText: "" })
    for (const echoFirst of [true, false]) {
      const receipt = { type: "sendOk", sessionId: "sess_beta", session: running, acceptedMessage } as const
      const live = { type: "event", event: echo } as const
      const acknowledged = echoFirst ? run(sending, live, receipt) : run(sending, receipt, live)
      const refreshed = run(acknowledged, {
        type: "history", sessionId: "sess_beta", session: running, events: [echo],
      })
      const projection = refreshed.conversations.sess_beta?.projection
      expect(projection?.conversation.messages).toMatchObject([{ id: echo.id, text: "", images: [image] }])
      expect(projection?.conversation.preview).toBe("Image")
      expect(projection?.conversation.cursor).toBe(echo.id)
    }
  })
  test("a receipt after the assistant answer keeps the established completion and ordering", () => {
    const accepted = ev("evt_sent", "sess_beta", "user.message", { text: "go", at: 10_000 })
    const sent = run(loaded(),
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-late", sentText: "go" },
      { type: "event", event: ev("evt_reply", "sess_beta", "agent.message", { text: "done", at: 10_000 }) },
      { type: "event", event: ev("evt_done", "sess_beta", "session.status_idle", { at: 10_002, stopReason: "end_turn" }) },
      { type: "sendOk", sessionId: "sess_beta", session: running, acceptedMessage: accepted })
    const entry = sent.conversations["sess_beta"]
    expect(entry?.session?.outcome).toBe("complete")
    expect(entry?.session?.preview).toBe("done")
    expect(entry?.projection?.conversation.messages.slice(-2).map(message => message.text)).toEqual(["go", "done"])
    expect(entry?.projection?.conversation.cursor).toBe("evt_done")
  })
  test("requests a fresh history read when a mobile send has no canonical event receipt", () => {
    const state = run(loaded(),
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-fallback", sentText: "go" },
      { type: "sendOk", sessionId: "sess_beta", session: running, reloadAfterSend: true })
    expect(state.conversations["sess_beta"]?.load).toBe("loading")
    expect(state.conversations["sess_beta"]?.reload).toBe(1)
    expect(state.conversations["sess_beta"]?.projection?.conversation.messages.at(-1)?.text).toBe("hi there")
  })
  test("a new draft typed right after send is never cleared by sendOk", () => {
    const state = run(loaded(),
      { type: "draft", sessionId: "sess_beta", text: "first thought" },
      { type: "sendStarted", sessionId: "sess_beta", submission: "sub-draft", sentText: "first thought" },
      { type: "draft", sessionId: "sess_beta", text: "second thought while it sends" },
      { type: "sendOk", sessionId: "sess_beta", session: running })
    expect(state.drafts["sess_beta"]).toBe("second thought while it sends")
  })
  test("a late cancelOk never resurrects a turn the stream already cancelled", () => {
    let state = run(loaded(), { type: "event", event: ev("evt_53", "sess_beta", "user.message", { text: "go", at: 10_000 }) })
    state = run(state,
      { type: "cancelStarted", sessionId: "sess_beta" },
      { type: "event", event: ev("evt_54", "sess_beta", "user.interrupt", { at: 10_100 }) },
      { type: "event", event: ev("evt_55", "sess_beta", "session.status_idle", { stopReason: "cancelled", at: 10_200 }) },
      { type: "cancelOk", sessionId: "sess_beta", session: session("sess_beta", "qca-beta", 12_000, { status: "canceling", outcome: "running" }) })
    expect(state.conversations["sess_beta"]?.cancelling).toBeUndefined()
    expect(state.conversations["sess_beta"]?.session?.outcome).toBe("cancelled")
    expect(canSend(state, "sess_beta")).toBe(true)
  })
  test("a late confirmOk after the streamed end_turn keeps the turn complete", () => {
    let state = run(loaded(),
      { type: "event", event: ev("evt_56", "sess_beta", "agent.tool_use", { at: 10_000, tool: { toolUseId: "evt_56", name: "bash", kind: "builtin", input: {}, status: "waiting" } }) },
      { type: "event", event: ev("evt_57", "sess_beta", "session.status_idle", { stopReason: "requires_action", at: 10_100 }) })
    state = run(state,
      { type: "confirmStarted", sessionId: "sess_beta", toolUseId: "evt_56" },
      { type: "event", event: ev("evt_58", "sess_beta", "user.tool_confirmation", { at: 10_200, tool: { toolUseId: "evt_56", name: "", kind: "builtin", input: {}, status: "running" } }) },
      { type: "event", event: ev("evt_59", "sess_beta", "session.status_running", { at: 10_300 }) },
      { type: "event", event: ev("evt_60", "sess_beta", "agent.message", { text: "finished", at: 10_400 }) },
      { type: "event", event: ev("evt_61", "sess_beta", "session.status_idle", { stopReason: "end_turn", at: 10_500 }) },
      { type: "confirmOk", sessionId: "sess_beta", session: running })
    expect(state.conversations["sess_beta"]?.confirming).toBeUndefined()
    expect(state.conversations["sess_beta"]?.session?.outcome).toBe("complete")
    expect(canSend(state, "sess_beta")).toBe(true)
  })
})

describe("first frame starts at the real viewport (I1)", () => {
  test("the initial state can be seeded at phone width without any DOM", () => {
    const phone = workspaceInitial(390)
    expect(layoutOf(phone.width)).toBe("phone")
    expect(phone.phoneScreen).toBe("bots")
    expect(phone.selectedBotId).toBeUndefined()
    expect(workspaceInitial(1280).width).toBe(1280)
    expect(workspaceInitial(900).width).toBe(900)
  })
})

describe("blocked custom tools (I3)", () => {
  test("a blocked custom tool stays pending, named, and never becomes sendable", () => {
    const state = run(loaded(),
      { type: "event", event: ev("evt_70", "sess_beta", "agent.custom_tool_use", { at: 2_000, tool: { toolUseId: "evt_70", name: "render_chart", kind: "custom", input: { spec: "bar" }, status: "blocked" } }) },
      { type: "event", event: ev("evt_71", "sess_beta", "session.status_idle", { stopReason: "requires_action", at: 2_100 }) })
    const pending = state.conversations["sess_beta"]?.projection?.conversation.pendingTool
    expect(pending?.kind).toBe("custom")
    expect(pending?.status).toBe("blocked")
    expect(pending?.name).toBe("render_chart")
    expect(canSend(state, "sess_beta")).toBe(false)
  })
})

describe("region switching races (I4)", () => {
  test("a catalog read from another region never replaces the active one", () => {
    const state = loaded()
    const cn: QcaCatalogView = { ...catalog([bot("qca-cn", "Yuan", "#c2255c")]), region: "cn" }
    const next = run(state, { type: "catalog", view: cn })
    expect(next).toBe(state)
    expect(next.catalog.view?.region).toBe("global")
  })
  test("switching region resets selection, conversations and the new-bot dialog", () => {
    let state = run(loaded(), { type: "newBot", open: true }, { type: "newBotStarted" })
    state = run(state, { type: "region", region: "cn" })
    expect(state.region).toBe("cn")
    expect(state.selectedBotId).toBeUndefined()
    expect(state.selectedSessionId).toBeUndefined()
    expect(state.conversations).toEqual({})
    expect(state.sessionsByBot).toEqual({})
    expect(state.newBot).toEqual({ open: false, busy: false })
    expect(state.catalog.load).toBe("loading")
    expect(state.phoneScreen).toBe("bots")
  })
})

describe("create bot lifecycle (I5)", () => {
  test("a late create failure never reopens a closed dialog", () => {
    let state = run(loaded(), { type: "newBot", open: true }, { type: "newBotStarted" }, { type: "newBot", open: false })
    state = run(state, { type: "newBotError", message: "too late" })
    expect(state.newBot.open).toBe(false)
    expect(state.newBot.busy).toBe(false)
  })
  test("reopening the dialog mid-create keeps it busy so nothing double-creates", () => {
    const state = run(loaded(), { type: "newBotStarted" }, { type: "newBot", open: false }, { type: "newBot", open: true })
    expect(state.newBot.open).toBe(true)
    expect(state.newBot.busy).toBe(true)
  })
  test("a first-session failure belongs to the new bot and never reopens its dialog", () => {
    const id = "qca-new"
    const state = run(loaded(),
      { type: "newBot", open: true }, { type: "newBotStarted" }, { type: "newBotOk", botId: id },
      { type: "selectBot", botId: "qca-alpha" },
      { type: "createSessionError", botId: id, message: "Timed out." })
    expect(state.newBot).toEqual({ open: false, busy: false })
    expect(state.selectedBotId).toBe("qca-alpha")
    expect(state.sessionCreations["qca-alpha"]).toBeUndefined()
    expect(state.sessionCreations[id]).toEqual({ status: "failed", message: "Timed out." })
  })

  test("an abandoned new bot no longer selects or starts its first conversation", () => {
    const state = run(loaded(),
      { type: "newBot", open: true }, { type: "newBotStarted" }, { type: "newBot", open: false },
      { type: "newBotOk", botId: "qca-new" }, { type: "newBotAborted" })
    expect(state.newBot).toEqual({ open: false, busy: false })
    expect(state.selectedBotId).toBe("qca-beta")
    expect(state.sessionCreations["qca-new"]).toBeUndefined()
  })

  test("an aborted create settles busy without opening anything", () => {
    const state = run(loaded(), { type: "newBotStarted" }, { type: "newBotAborted" })
    expect(state.newBot).toEqual({ open: false, busy: false })
  })
})

describe("invalid timestamps never crash a row (M3)", () => {
  test("relativeTime refuses non-finite and out-of-range values", () => {
    const now = Date.UTC(2026, 10, 23, 12, 0, 0)
    expect(relativeTime(Number.NaN, now)).toBe("—")
    expect(relativeTime(Number.POSITIVE_INFINITY, now)).toBe("—")
    expect(relativeTime(9e15, now)).toBe("—")
    expect(relativeTime(-5, now)).toBe("—")
  })
  test("isoTime returns undefined instead of throwing for invalid values", () => {
    expect(isoTime(Number.NaN)).toBeUndefined()
    expect(isoTime(9e15)).toBeUndefined()
    expect(isoTime(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(isoTime(Date.UTC(2026, 10, 23))).toBe("2026-11-23T00:00:00.000Z")
  })
})

describe("accent contrast (M5)", () => {
  test("light accents get dark ink, dark accents keep white", () => {
    expect(accentInk("#e2a416")).toBe("#241f15") // amber: white-on-amber fails contrast
    expect(accentInk("#f5c542")).toBe("#241f15")
    expect(accentInk("#fff")).toBe("#241f15")
    expect(accentInk("#1971c2")).toBe("#ffffff")
    expect(accentInk("#24211a")).toBe("#ffffff")
    expect(accentInk("not-a-color")).toBe("#ffffff")
  })
})

describe("re-selecting the open bot (M7)", () => {
  test("clicking the already-selected bot keeps the manually chosen conversation", () => {
    const older = session("sess_old", "qca-alpha", 1_000)
    const newer = session("sess_new", "qca-alpha", 5_000)
    let state = run(loaded(), { type: "selectBot", botId: "qca-alpha" }, { type: "sessions", botId: "qca-alpha", rows: [older, newer] })
    expect(state.selectedSessionId).toBe("sess_new")
    state = run(state, { type: "selectSession", sessionId: "sess_old" })
    state = run(state, { type: "selectBot", botId: "qca-alpha" })
    expect(state.selectedSessionId).toBe("sess_old")
  })
  test("phone: re-entering the selected bot returns to the chat level with its session", () => {
    let state = run(loaded(), { type: "viewport", width: 390 }, { type: "back" })
    expect(state.phoneScreen).toBe("bots")
    state = run(state, { type: "selectBot", botId: "qca-beta" })
    expect(state.phoneScreen).toBe("chat")
    expect(state.selectedSessionId).toBe("sess_beta")
  })
})

describe("mobile stream listener failure is perceptible (M6)", () => {
  test("a failed addListener is reported even when attach succeeds", async () => {
    mock.module("@capacitor/core", () => ({
      registerPlugin: () => ({
        addListener: () => Promise.reject(new Error("listener boom")),
        attach: () => Promise.resolve(),
        detach: () => Promise.resolve(),
      }),
    }))
    const { mobileGateway } = await import("../src/mobile/gateway.ts")
    const reports: Array<{ sessionId: string; message: string } | undefined> = []
    const off = mobileGateway(failure => reports.push(failure)).attach("sess_x", undefined, () => {})
    await new Promise(resolve => setTimeout(resolve, 20))
    const live = reports.filter(entry => entry !== undefined)
    off()
    expect(live.length).toBeGreaterThan(0)
    expect(live[live.length - 1]?.sessionId).toBe("sess_x")
    expect(live[live.length - 1]?.message).toMatch(/listener boom|Live updates/u)
  })
})
