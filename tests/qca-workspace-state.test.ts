// Task 3: the shared workspace's pure state reducer and selectors. No DOM, no
// gateway: every behavior here is what the UI is allowed to decide on its own.
// The gateway fixture lives only in the UI smoke; these tests exercise the real
// reducer with real normalized events through the real projection.
import { describe, expect, mock, test } from "bun:test"
import * as realReactModule from "react"
import * as realCapacitorModule from "@capacitor/core"
import type { QcaBot, QcaCatalogView, QcaEvent, QcaSession } from "../src/qca-ui/model.ts"
import type { A2aBot } from "../src/qca-ui/a2a-model.ts"
import type { AgentBackend, LoggedRunEvent, RunEvent, RunView } from "../vendor/voxloom-agent-client/src/types.ts"
import { accentInk } from "../src/qca-ui/accent.ts"
import {
  a2aEventsOf, a2aReconcileEvents, a2aSessionOfRun,
  canSend, filterBotRows, initialWorkspace, isoTime, layoutOf, relativeTime, useQcaWorkspace, visibleBotRows, workspaceInitial, workspaceReducer,
  type WorkspaceAction, type WorkspaceApi, type WorkspaceGateway, type WorkspaceState,
} from "../src/qca-ui/useQcaWorkspace.ts"

// Copies, because mock.module changes a module's namespace in place: restoring the namespace itself would leave the
// mock behind for whichever test file runs next.
const realReact = { ...realReactModule }
const realCapacitor = { ...realCapacitorModule }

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
  test("filtering precomputed rows preserves order and matches the full selector", () => {
    const state = loaded()
    const rows = visibleBotRows(state)
    expect(filterBotRows(rows, "  ")).toBe(rows)
    for (const search of ["beta", "  AT WORK ", "talk sess_alpha", "preview of sess_beta", "no matches"]) {
      expect(filterBotRows(rows, search)).toEqual(visibleBotRows({ ...state, search }))
    }
    expect(rows.map(row => row.bot.name)).toEqual(["Beta", "Alpha"])
  })
  test("a phone search hit opens the exact session even when the list reloads with a newer one", () => {
    const older = session("sess_earlier", "qca-alpha", 500)
    const latest = session("sess_alpha", "qca-alpha", 2_000)
    const state = run(loaded(), { type: "viewport", width: 390 }, { type: "back" },
      { type: "search", value: "earlier" },
      { type: "sessions", botId: "qca-alpha", rows: [latest, older] },
      { type: "openConversation", botId: "qca-alpha", sessionId: older.id },
      { type: "sessions", botId: "qca-alpha", rows: [latest, older] })
    expect(state).toMatchObject({ selectedBotId: "qca-alpha", selectedSessionId: older.id, phoneScreen: "chat", search: "earlier" })
    expect(run(state, { type: "openConversation", botId: "qca-beta", sessionId: older.id })).toBe(state)
    const switched = run(state, { type: "region", region: "cn" })
    expect(run(switched, { type: "openConversation", botId: "qca-alpha", sessionId: older.id })).toBe(switched)
  })
  test("a reopened chat keeps its cached text while blocking stale sends until history returns", () => {
    const state = run(loaded(),
      { type: "openConversation", botId: "qca-alpha", sessionId: "sess_alpha" },
      { type: "openConversation", botId: "qca-beta", sessionId: "sess_beta" })
    expect(state.conversations.sess_beta?.projection?.conversation.messages.at(-1)?.text).toBe("hi there")
    expect(canSend(state, "sess_beta")).toBe(false)
  })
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
  test("a failed refresh settles its loading flag and later history updates the home preview", () => {
    const stale = run(loaded(),
      { type: "refresh", sessionId: "sess_beta" },
      { type: "historyError", sessionId: "sess_beta", message: "offline" })
    expect(stale.conversations.sess_beta).toMatchObject({ load: "ready", stale: true, error: "offline" })
    expect(canSend(stale, "sess_beta")).toBe(false)
    const fresh = run(stale, { type: "history", sessionId: "sess_beta", session: session("sess_beta", "qca-beta", 9_000), events: [
      ev("evt_latest", "sess_beta", "agent.message", { text: "Recovered reply", at: 12_000 }),
      ev("evt_end", "sess_beta", "session.status_idle", { stopReason: "end_turn", at: 12_001 }),
    ] })
    expect(visibleBotRows(fresh)[0]?.latest).toMatchObject({ preview: "Recovered reply", outcome: "complete", updatedAt: 12_001 })
  })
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
  test("a send acknowledged while away clears only the matching original draft", () => {
    const away = run(loaded(), { type: "draft", sessionId: "sess_beta", text: "send this" },
      { type: "region", region: "cn" }, { type: "draft", sessionId: "sess_beta", text: "send this" },
      { type: "sentWhileAway", region: "global", sessionId: "sess_beta", text: "send this" })
    expect(away.drafts.sess_beta).toBe("send this")
    expect(run(away, { type: "region", region: "global" }).drafts.sess_beta).toBe("")
    const edited = run(away, { type: "draft", sessionId: "sess_beta", text: "next message" },
      { type: "sentWhileAway", region: "cn", sessionId: "sess_beta", text: "send this" })
    expect(edited.drafts.sess_beta).toBe("next message")
  })
  test("same-id text drafts are private to each region and disconnect forgets only that account", () => {
    const china = run(loaded(),
      { type: "draft", sessionId: "sess_beta", text: "Global draft" },
      { type: "region", region: "cn" })
    expect(china.drafts.sess_beta).toBeUndefined()
    const back = run(china,
      { type: "draft", sessionId: "sess_beta", text: "China draft" },
      { type: "region", region: "global" })
    expect(back.drafts.sess_beta).toBe("Global draft")
    const disconnected = run(back, { type: "disconnected", region: "cn" }, { type: "region", region: "cn" })
    expect(disconnected.drafts.sess_beta).toBeUndefined()
    expect(run(disconnected, { type: "region", region: "global" }).drafts.sess_beta).toBe("Global draft")
  })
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
    // Deterministic gates: the test decides exactly when the stream opens and
    // when the listener registration fails — no timed sleep races the report.
    let failListener!: (error: Error) => void
    let openStream!: () => void
    const listenerGate = new Promise<never>((_, reject) => { failListener = reject })
    const attachGate = new Promise<void>(resolve => { openStream = resolve })
    mock.module("@capacitor/core", () => ({
      registerPlugin: () => ({
        addListener: () => listenerGate,
        attach: () => attachGate,
        detach: () => Promise.resolve(),
      }),
    }))
    try {
      const { mobileGateway } = await import("../src/mobile/gateway.ts")
      const reports: Array<{ sessionId: string; message: string } | undefined> = []
      const off = mobileGateway(failure => reports.push(failure)).attach("sess_x", undefined, () => {})
      openStream()
      failListener(new Error("listener boom"))
      // Both outcomes are now queued microtasks; yielding once lets them run.
      await Promise.resolve()
      await Promise.resolve()
      off()
      const live = reports.filter(entry => entry !== undefined)
      expect(live.length).toBeGreaterThan(0)
      expect(live[live.length - 1]?.sessionId).toBe("sess_x")
      expect(live[live.length - 1]?.message).toMatch(/listener boom|Live updates/u)
    } finally {
      // The mock must not leak into later tests in this process.
      mock.module("@capacitor/core", () => realCapacitor)
    }
  })
})

// ---------------------------------------------------------------- A2A (mobile-A2A plan, Task 4)

const peer: A2aBot = {
  id: "a2a-peer", kind: "a2a", name: "Peer", host: "peer.example",
  agentUrl: "https://peer.example/a2a/agents/helper", description: "A remote helper", streaming: true, state: "ready",
}
const a2aSession = (id: string, updatedAt: number, over: Partial<QcaSession> = {}): QcaSession =>
  session(id, "a2a-peer", updatedAt, { outcome: "unknown", preview: "", ...over })
const logged = (readSeq: number, event: Record<string, unknown>): LoggedRunEvent =>
  ({ readSeq, at: 6_000 + readSeq, event: event as RunEvent })
const runView = (over: Partial<RunView> = {}): RunView => ({
  taskId: "task-1", status: "running", revision: 1, title: "go", input: "go",
  agent: { ref: "peer.example/helper", ownerAccountId: "peer.example", agentId: "helper", revision: 1 },
  createdAt: 1_000, revokedAt: null, question: null, result: null,
  attention: null, attentionSource: null, team: null, collaboration: null,
  approvals: [], selfApprovals: [], mcpApprovals: [], cancellationRequested: false, conversation: null, ...over,
})

/** An imported A2A bot selected, with one local conversation opened and reconciled empty. */
function a2aLoaded(): WorkspaceState {
  const fresh = a2aSession("a2a-sess", 5_000)
  return run(
    initialWorkspace,
    { type: "viewport", width: 1280 },
    { type: "catalog", view: catalog([bot("qca-alpha", "Alpha")]) },
    { type: "a2aBots", bots: [peer] },
    { type: "selectBot", botId: "a2a-peer" },
    { type: "createSessionStarted", botId: "a2a-peer" },
    { type: "newConversation", session: fresh },
    { type: "a2aReconcile", sessionId: "a2a-sess", session: fresh, events: [] },
  )
}

/** A send acknowledged by the vendored backend, before any stream event. */
function a2aSent(): WorkspaceState {
  const accepted = ev("a2a:task-1:user", "a2a-sess", "user.message", { text: "go", at: 6_000 })
  return run(a2aLoaded(),
    { type: "draft", sessionId: "a2a-sess", text: "go" },
    { type: "sendStarted", sessionId: "a2a-sess", submission: "sub-a2a", sentText: "go" },
    { type: "sendOk", sessionId: "a2a-sess", session: a2aSession("a2a-sess", 6_000, { status: "running", outcome: "running" }), acceptedMessage: accepted },
    { type: "a2aRunStarted", sessionId: "a2a-sess", runId: "task-1", revision: 1 },
  )
}

describe("a2a bots in the shared Bots list", () => {
  test("A2A drafts and search hits survive both switching and disconnecting Qoder", () => {
    const moved = run(a2aLoaded(),
      { type: "draft", sessionId: "a2a-sess", text: "A2A draft" },
      { type: "region", region: "cn" }, { type: "disconnected", region: "cn" }, { type: "back" },
      { type: "openConversation", botId: "a2a-peer", sessionId: "a2a-sess" })
    expect(moved.phoneScreen).toBe("chat")
    expect(moved.drafts["a2a-sess"]).toBe("A2A draft")
  })
  test("a2a bots merge into the rows with their kind badge and are searchable by host", () => {
    const state = a2aLoaded()
    const rows = visibleBotRows(state)
    const row = rows.find(item => item.bot.id === "a2a-peer")
    expect(row?.a2a?.kind).toBe("a2a")
    expect(row?.bot.name).toBe("Peer")
    expect(rows.some(item => item.bot.id === "qca-alpha" && item.a2a === undefined)).toBe(true)
    const byHost = run(state, { type: "search", value: "peer.example" })
    expect(visibleBotRows(byHost).map(item => item.bot.id)).toEqual(["a2a-peer"])
  })
  test("a2a rows list even when the QCA catalog failed, and keep the problem visible", () => {
    const broken: A2aBot = { ...peer, state: "unreachable", problem: "The peer did not answer. Retry or re-import the connection." }
    const state = run(initialWorkspace, { type: "catalogError", message: "offline" }, { type: "a2aBots", bots: [broken] })
    const rows = visibleBotRows(state)
    expect(rows.map(item => item.bot.id)).toEqual(["a2a-peer"])
    expect(rows[0]?.a2a?.state).toBe("unreachable")
    expect(rows[0]?.a2a?.problem).toMatch(/Retry/u)
  })
  test("removing an a2a bot clears its conversations, drafts and selection", () => {
    let state = run(a2aLoaded(), { type: "draft", sessionId: "a2a-sess", text: "keep" })
    state = run(state, { type: "a2aRemoved", botId: "a2a-peer" })
    expect(state.a2a?.bots).toEqual([])
    expect(state.conversations["a2a-sess"]).toBeUndefined()
    expect(state.sessionsByBot["a2a-peer"]).toBeUndefined()
    expect(state.drafts["a2a-sess"]).toBeUndefined()
    expect(state.selectedBotId).toBeUndefined()
    expect(state.selectedSessionId).toBeUndefined()
    expect(state.phoneScreen).toBe("bots")
  })
  test("a region switch keeps a2a bots and their conversations; QCA state still resets", () => {
    const state = run(a2aLoaded(), { type: "region", region: "cn" })
    expect(state.region).toBe("cn")
    expect(state.a2a?.bots.map(item => item.id)).toEqual(["a2a-peer"])
    expect(state.conversations["a2a-sess"]).toBeDefined()
    expect(state.sessionsByBot["a2a-peer"]).toBeDefined()
    expect(state.selectedBotId).toBe("a2a-peer")
    expect(state.catalog.load).toBe("loading")
  })
})

describe("a2a import sheet", () => {
  test("the sheet opens, a failed import keeps it open with the reason, success adds and selects the bot", () => {
    let state = run(a2aLoaded(), { type: "a2aImport", open: true }, { type: "a2aImportStarted" })
    expect(state.a2a?.import).toMatchObject({ open: true, busy: true })
    state = run(state, { type: "a2aImportError", message: "Scanning a QR needs the phone camera." })
    expect(state.a2a?.import.open).toBe(true)
    expect(state.a2a?.import.busy).toBe(false)
    expect(state.a2a?.import.error).toMatch(/phone camera/u)
    const pasted: A2aBot = { ...peer, id: "a2a-pasted", name: "Pasted", host: "paste.example" }
    state = run(state, { type: "a2aImportOk", bot: pasted })
    expect(state.a2a?.import.open).toBe(false)
    expect(state.a2a?.bots.map(item => item.id)).toContain("a2a-pasted")
    expect(state.selectedBotId).toBe("a2a-pasted")
  })
  test("a late import success after the sheet closed adds the bot without stealing the selection", () => {
    const pasted: A2aBot = { ...peer, id: "a2a-late", name: "Late", host: "late.example" }
    let state = run(a2aLoaded(), { type: "a2aImport", open: true }, { type: "a2aImportStarted" }, { type: "a2aImport", open: false })
    state = run(state, { type: "a2aImportOk", bot: pasted })
    expect(state.a2a?.bots.map(item => item.id)).toContain("a2a-late")
    expect(state.a2a?.import).toMatchObject({ open: false, busy: false })
    expect(state.selectedBotId).toBe("a2a-peer")
    expect(state.selectedSessionId).toBe("a2a-sess")
    expect(state.sessionsByBot["a2a-late"]).toBeUndefined()
  })
  test("navigating away mid-import keeps the late success from choosing the bot", () => {
    const pasted: A2aBot = { ...peer, id: "a2a-late", name: "Late", host: "late.example" }
    let state = run(a2aLoaded(), { type: "a2aImport", open: true }, { type: "a2aImportStarted" }, { type: "selectBot", botId: "qca-alpha" })
    state = run(state, { type: "a2aImportOk", bot: pasted })
    expect(state.a2a?.bots.map(item => item.id)).toContain("a2a-late")
    expect(state.selectedBotId).toBe("qca-alpha")
  })
})

describe("a2a conversation: send, stream, reconcile, question", () => {
  test("an answer is scoped to its session, run and question and survives reopening only the same question", () => {
    const sessionId = "a2a-sess"
    const answer = { type: "a2aAnswerDraft", sessionId, runId: "task-1", question: "Which branch?", text: "  feature  " } as const
    const asking = run(a2aSent(),
      { type: "a2aEvents", sessionId, events: [], question: answer.question }, answer,
      { type: "selectSession", sessionId: "other" })
    expect(asking.conversations.other?.a2a).toBeUndefined()
    expect(asking.drafts[sessionId]).toBe("")
    const reopened = run(asking, { type: "selectSession", sessionId },
      { type: "a2aReconcile", sessionId, session: a2aSession(sessionId, 7_000), events: [], question: answer.question },
      { type: "a2aEvents", sessionId, events: [], seq: 7 })
    expect(reopened.conversations[sessionId]?.a2a?.answerDraft).toBe(answer.text)
    const changed = run(reopened, { type: "a2aEvents", sessionId, events: [], question: "Which tag?" }, answer)
    expect(changed.conversations[sessionId]?.a2a?.answerDraft).toBeUndefined()
    const replaced = run(reopened, { type: "a2aRunStarted", sessionId, runId: "task-2", revision: 1 },
      { type: "a2aEvents", sessionId, events: [], question: answer.question }, answer)
    expect(replaced.conversations[sessionId]?.a2a?.answerDraft).toBeUndefined()
    const removed = run(reopened, { type: "a2aRemoved", botId: "a2a-peer" }, answer)
    expect(removed.conversations[sessionId]).toBeUndefined()
  })
  test("A2A receipts start the next turn immediately without waiting for a nonexistent echo", () => {
    const state = run(a2aSent(),
      { type: "a2aEvents", sessionId: "a2a-sess", events: [
        ev("trace", "a2a-sess", "session.stage", { text: "Earlier progress" }),
        ev("done", "a2a-sess", "session.status_idle", { stopReason: "end_turn" }),
      ] },
      { type: "sendStarted", sessionId: "a2a-sess", submission: "sub-next", sentText: "next" },
      { type: "sendOk", sessionId: "a2a-sess", session: a2aSession("a2a-sess", 7_000),
        acceptedMessage: ev("a2a:task-2:user", "a2a-sess", "user.message", { text: "next", at: 8_000 }) })
    const entry = state.conversations["a2a-sess"]
    expect(entry?.projection?.conversation.trace).toBeUndefined()
    expect(entry?.acceptedMessages).toBeUndefined()
    expect(entry?.session).toMatchObject({ preview: "next", updatedAt: 8_000 })
  })
  test("a recovered final answer replaces the interrupted bubble, even when the last delta had all the text", () => {
    const completed = runView({ status: "completed", revision: 3, result: { text: "the answer", completedAt: 9_000 } })
    for (const delta of ["the ", "the answer"]) {
      const interrupted = run(a2aSent(), {
        type: "a2aEvents", sessionId: "a2a-sess",
        events: a2aEventsOf("a2a-sess", "task-1", logged(1, { kind: "body.delta", outputId: "out1", delta })),
      })
      const held = interrupted.conversations["a2a-sess"]?.projection?.conversation.messages ?? []
      const resumed = run(interrupted, {
        type: "a2aReconcile", sessionId: "a2a-sess", session: a2aSessionOfRun(a2aSession("a2a-sess", 6_000), completed),
        events: a2aReconcileEvents("a2a-sess", completed, held),
      })
      const messages = resumed.conversations["a2a-sess"]?.projection?.conversation.messages
      expect(messages?.map(message => message.text)).toEqual(["go", "the answer"])
      expect(messages?.at(-1)?.streaming).toBe(false)
    }
  })
  test("send records the run; committed bodies and the terminal fold through the projection", () => {
    let state = a2aSent()
    expect(state.conversations["a2a-sess"]?.a2a?.runId).toBe("task-1")
    expect(state.conversations["a2a-sess"]?.projection?.conversation.messages.at(-1)?.text).toBe("go")
    const frames = [
      logged(1, { kind: "status", code: "running" }),
      logged(2, { kind: "body.commit", outputId: "out1", text: "the answer" }),
      logged(3, { kind: "terminal", code: "completed", resultOutputId: "out1" }),
    ]
    for (const frame of frames) {
      state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: a2aEventsOf("a2a-sess", "task-1", frame), seq: frame.readSeq })
    }
    const conversation = state.conversations["a2a-sess"]?.projection?.conversation
    expect(conversation?.messages.map(message => message.text)).toEqual(["go", "the answer"])
    expect(conversation?.outcome).toBe("complete")
    expect(state.conversations["a2a-sess"]?.a2a?.lastSeq).toBe(3)
    expect(canSend(state, "a2a-sess")).toBe(true)
  })
  test("stages become the live trace and body deltas stream into the committed answer", () => {
    let state = a2aSent()
    for (const frame of [
      logged(1, { kind: "status", code: "running" }),
      logged(2, { kind: "stage", code: "run_started" }),
      logged(3, { kind: "stage", code: "tool_batch" }),
      logged(4, { kind: "body.delta", outputId: "out1", delta: "the " }),
      logged(5, { kind: "body.delta", outputId: "out1", delta: "answer" }),
    ]) state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: a2aEventsOf("a2a-sess", "task-1", frame), seq: frame.readSeq })
    let conversation = state.conversations["a2a-sess"]?.projection?.conversation
    expect(conversation?.trace?.map(line => line.text)).toEqual(["Started", "Running tools"])
    const streaming = conversation?.messages.at(-1)
    expect(streaming?.text).toBe("the answer")
    expect(streaming?.streaming).toBe(true)
    // The commit finalizes the same body id once; the trace survives until the next turn.
    state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: a2aEventsOf("a2a-sess", "task-1", logged(6, { kind: "body.commit", outputId: "out1", text: "the answer" })), seq: 6 })
    conversation = state.conversations["a2a-sess"]?.projection?.conversation
    expect(conversation?.messages.at(-1)?.streaming).toBe(false)
    expect(conversation?.messages.filter(message => message.text === "the answer")).toHaveLength(1)
    expect(conversation?.trace).toHaveLength(2)
    // A new turn clears the previous trace.
    state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: [{ id: "a2a:task-2:user", sessionId: "a2a-sess", type: "user.message", at: 7_000, text: "again" }] })
    expect(state.conversations["a2a-sess"]?.projection?.conversation.trace).toBeUndefined()
  })
  test("reopen reconcile appends the terminal artifact exactly once (taskId + index dedup)", () => {
    const completed = runView({ status: "completed", revision: 3, result: { text: "the answer", completedAt: 9_000 } })
    let state = a2aSent()
    for (let pass = 0; pass < 2; pass += 1) {
      const held = state.conversations["a2a-sess"]?.projection?.conversation.messages ?? []
      state = run(state, {
        type: "a2aReconcile", sessionId: "a2a-sess", session: a2aSessionOfRun(a2aSession("a2a-sess", 6_000), completed),
        events: a2aReconcileEvents("a2a-sess", completed, held), question: null, revision: completed.revision,
      })
    }
    const conversation = state.conversations["a2a-sess"]?.projection?.conversation
    expect(conversation?.messages.filter(message => message.text === "the answer")).toHaveLength(1)
    expect(conversation?.outcome).toBe("complete")
    expect(state.conversations["a2a-sess"]?.load).toBe("ready")
    expect(canSend(state, "a2a-sess")).toBe(true)
  })
  test("a reconcile after the streamed commit never duplicates the answer", () => {
    let state = a2aSent()
    for (const frame of [
      logged(1, { kind: "status", code: "running" }),
      logged(2, { kind: "body.commit", outputId: "out1", text: "the answer" }),
      logged(3, { kind: "terminal", code: "completed", resultOutputId: "out1" }),
    ]) state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: a2aEventsOf("a2a-sess", "task-1", frame), seq: frame.readSeq })
    const completed = runView({ status: "completed", revision: 3, result: { text: "the answer", completedAt: 9_000 } })
    const held = state.conversations["a2a-sess"]?.projection?.conversation.messages ?? []
    state = run(state, {
      type: "a2aReconcile", sessionId: "a2a-sess", session: a2aSessionOfRun(a2aSession("a2a-sess", 6_000), completed),
      events: a2aReconcileEvents("a2a-sess", completed, held), question: null, revision: 3,
    })
    expect(state.conversations["a2a-sess"]?.projection?.conversation.messages.filter(message => message.text === "the answer")).toHaveLength(1)
  })
  test("a later run with the same answer text appends even when the earlier run streamed it", () => {
    let state = a2aSent()
    for (const frame of [
      logged(1, { kind: "status", code: "running" }),
      logged(2, { kind: "body.commit", outputId: "out1", text: "the answer" }),
      logged(3, { kind: "terminal", code: "completed", resultOutputId: "out1" }),
    ]) state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: a2aEventsOf("a2a-sess", "task-1", frame), seq: frame.readSeq })
    // A second turn whose stream never arrived: the peer answered identically.
    state = run(state,
      { type: "sendStarted", sessionId: "a2a-sess", submission: "sub-a2a-2", sentText: "again" },
      { type: "sendOk", sessionId: "a2a-sess", session: a2aSession("a2a-sess", 10_000, { status: "running", outcome: "running" }), acceptedMessage: ev("a2a:task-2:user", "a2a-sess", "user.message", { text: "again", at: 10_000 }) },
      { type: "a2aRunStarted", sessionId: "a2a-sess", runId: "task-2", revision: 1 })
    const completed = runView({ taskId: "task-2", status: "completed", revision: 3, result: { text: "the answer", completedAt: 12_000 } })
    const held = state.conversations["a2a-sess"]?.projection?.conversation.messages ?? []
    state = run(state, {
      type: "a2aReconcile", sessionId: "a2a-sess", session: a2aSessionOfRun(state.conversations["a2a-sess"]!.session!, completed),
      events: a2aReconcileEvents("a2a-sess", completed, held), question: null, revision: 3,
    })
    const conversation = state.conversations["a2a-sess"]?.projection?.conversation
    expect(conversation?.messages.filter(message => message.text === "the answer")).toHaveLength(2)
    expect(conversation?.outcome).toBe("complete")
    expect(canSend(state, "a2a-sess")).toBe(true)
  })
  test("same-text answers reconciled across two runs both land; repeating one run's reconcile stays once", () => {
    const reconcile = (state: WorkspaceState, view: RunView): WorkspaceState => {
      const held = state.conversations["a2a-sess"]?.projection?.conversation.messages ?? []
      return run(state, {
        type: "a2aReconcile", sessionId: "a2a-sess", session: a2aSessionOfRun(state.conversations["a2a-sess"]!.session!, view),
        events: a2aReconcileEvents("a2a-sess", view, held), question: null, revision: view.revision,
      })
    }
    const first = runView({ taskId: "task-1", status: "completed", revision: 3, result: { text: "the answer", completedAt: 9_000 } })
    let state = a2aSent()
    state = reconcile(reconcile(state, first), first)
    expect(state.conversations["a2a-sess"]?.projection?.conversation.messages.filter(message => message.text === "the answer")).toHaveLength(1)
    state = run(state,
      { type: "sendStarted", sessionId: "a2a-sess", submission: "sub-a2a-2", sentText: "again" },
      { type: "sendOk", sessionId: "a2a-sess", session: a2aSession("a2a-sess", 10_000, { status: "running", outcome: "running" }), acceptedMessage: ev("a2a:task-2:user", "a2a-sess", "user.message", { text: "again", at: 10_000 }) },
      { type: "a2aRunStarted", sessionId: "a2a-sess", runId: "task-2", revision: 1 })
    const second = runView({ taskId: "task-2", status: "completed", revision: 3, result: { text: "the answer", completedAt: 12_000 } })
    state = reconcile(reconcile(state, second), second)
    expect(state.conversations["a2a-sess"]?.projection?.conversation.messages.filter(message => message.text === "the answer")).toHaveLength(2)
  })
  test("INPUT_REQUIRED raises the question card and blocks sending until it is answered", () => {
    let state = a2aSent()
    state = run(state, {
      type: "a2aEvents", sessionId: "a2a-sess",
      events: a2aEventsOf("a2a-sess", "task-1", logged(1, { kind: "status", code: "waiting_for_input" })),
      seq: 1, question: "Which branch should I deploy?",
    })
    expect(state.conversations["a2a-sess"]?.a2a?.question).toBe("Which branch should I deploy?")
    expect(state.conversations["a2a-sess"]?.projection?.conversation.outcome).toBe("waiting")
    expect(canSend(state, "a2a-sess")).toBe(false)
    state = run(state, { type: "a2aEvents", sessionId: "a2a-sess", events: [], question: null })
    expect(state.conversations["a2a-sess"]?.a2a?.question).toBeUndefined()
  })
  test("the adapter maps failed and cancelled terminals honestly", () => {
    const failed = a2aEventsOf("a2a-sess", "task-1", logged(4, { kind: "terminal", code: "failed", reasonCode: "model exploded" }))
    expect(failed[0]).toMatchObject({ type: "session.status_idle", stopReason: "error", text: "model exploded" })
    const cancelled = a2aEventsOf("a2a-sess", "task-1", logged(4, { kind: "terminal", code: "cancelled" }))
    expect(cancelled[0]).toMatchObject({ type: "session.status_idle", stopReason: "cancelled" })
    const state = run(a2aSent(), { type: "a2aEvents", sessionId: "a2a-sess", events: failed, seq: 4 })
    expect(state.conversations["a2a-sess"]?.projection?.conversation.outcome).toBe("failed")
    expect(canSend(state, "a2a-sess")).toBe(true)
  })
  test("a working run reconciles to running and keeps the question from the task snapshot", () => {
    const asking = runView({ status: "waiting_for_input", question: "Which branch?" })
    const session = a2aSessionOfRun(a2aSession("a2a-sess", 6_000), asking)
    expect(session.outcome).toBe("waiting")
    const state = run(a2aSent(), {
      type: "a2aReconcile", sessionId: "a2a-sess", session,
      events: a2aReconcileEvents("a2a-sess", asking, []), question: asking.question, revision: asking.revision,
    })
    expect(state.conversations["a2a-sess"]?.a2a?.question).toBe("Which branch?")
    expect(canSend(state, "a2a-sess")).toBe(false)
  })
})

describe("mobile gateway a2a surface", () => {
  test("a2a bots, paste and remove travel the plugin; the backend is the vendored client over the shim", async () => {
    const calls: Array<{ method: string; input: Record<string, unknown> }> = []
    const card = { name: "Peer", version: "1", capabilities: { streaming: true }, supportedInterfaces: [{ protocolBinding: "JSONRPC", url: "https://peer.example/a2a/agents/helper", protocolVersion: "1.0" }] }
    mock.module("@capacitor/core", () => ({
      registerPlugin: () => ({
        a2aBots: (input: Record<string, unknown>) => { calls.push({ method: "a2aBots", input }); return Promise.resolve({ bots: [peer] }) },
        a2aPaste: (input: Record<string, unknown>) => { calls.push({ method: "a2aPaste", input }); return Promise.resolve({ bot: peer }) },
        a2aRemove: (input: Record<string, unknown>) => { calls.push({ method: "a2aRemove", input }); return Promise.resolve() },
        a2aRequest: (input: Record<string, unknown>) => {
          calls.push({ method: "a2aRequest", input })
          return Promise.resolve({ status: 200, headers: { "content-type": "application/json" }, bodyBase64: Buffer.from(JSON.stringify(card)).toString("base64") })
        },
      }),
    }))
    try {
      const { mobileGateway } = await import("../src/mobile/gateway.ts")
      const gateway = mobileGateway()
      expect(await gateway.a2aBots?.()).toEqual([peer])
      expect(await gateway.a2aPaste?.()).toEqual({ bot: peer })
      await gateway.a2aRemove?.({ botId: "a2a-peer" })
      expect(calls.find(entry => entry.method === "a2aRemove")?.input).toEqual({ botId: "a2a-peer" })
      const backend = await gateway.a2aBackend?.({ botId: "a2a-peer" })
      expect(backend).toBeDefined()
      const meta = await backend!.meta()
      expect(meta.backend).toBe("a2a")
      const request = calls.find(entry => entry.method === "a2aRequest")?.input
      expect(request).toMatchObject({ botId: "a2a-peer", path: "/.well-known/agent-card.json", method: "GET" })
      expect(JSON.stringify(calls)).not.toContain("authorization")
    } finally {
      // The mock must not leak into later tests in this process.
      mock.module("@capacitor/core", () => realCapacitor)
    }
  })
})

// ---------------------------------------------------------------- A2A foreground reconcile (Task 4 spec)
// The REAL hook runs here on a minimal synchronous React harness (fake hooks
// installed with mock.module, the real module restored afterwards) against fake
// document/window surfaces. No browser: the foreground wiring itself is what
// these tests prove — a visible page or a regained focus reconciles the open
// a2a run exactly once through the existing refresh path, a hidden page never
// does, repeat foregrounds never duplicate the answer, QCA is untouched, and
// unmount removes every listener.

type HarnessSlot =
  | { kind: "ref"; ref: { current: unknown } }
  | { kind: "reducer"; state: unknown; dispatch: (action: unknown) => void }
  | { kind: "callback"; fn: unknown; deps: readonly unknown[] }
  | { kind: "effect"; fn: () => unknown; deps: readonly unknown[]; cleanup: (() => void) | undefined; pending: boolean }

/** Just enough React to run one hook: stable refs/callbacks, dep-checked effects, synchronous re-render on dispatch. */
function createHookHarness() {
  const slots: HarnessSlot[] = []
  let cursor = 0
  let rendering = false
  let dirty = false
  let unmounted = false
  let component: () => void = () => {}
  const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean =>
    a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const render = (): void => {
    rendering = true
    try {
      do {
        dirty = false
        cursor = 0
        component()
        for (const slot of slots) {
          if (slot.kind !== "effect" || !slot.pending) continue
          slot.pending = false
          slot.cleanup?.()
          const cleanup = slot.fn()
          slot.cleanup = typeof cleanup === "function" ? cleanup as () => void : undefined
        }
      } while (dirty && !unmounted)
    } finally {
      rendering = false
    }
  }
  const schedule = (): void => {
    if (unmounted) return
    if (rendering) dirty = true
    else render()
  }
  const react = {
    useRef: (initial: unknown): { current: unknown } => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "ref") return held.ref
      const slot = { kind: "ref" as const, ref: { current: initial } }
      slots[index] = slot
      return slot.ref
    },
    useReducer: (reducer: (state: unknown, action: unknown) => unknown, arg: unknown, init: (arg: unknown) => unknown): [unknown, (action: unknown) => void] => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "reducer") return [held.state, held.dispatch]
      const slot = { kind: "reducer" as const, state: init(arg), dispatch: (_action: unknown): void => {} }
      slot.dispatch = (action: unknown): void => { slot.state = reducer(slot.state, action); schedule() }
      slots[index] = slot
      return [slot.state, slot.dispatch]
    },
    useCallback: (fn: unknown, deps: readonly unknown[]): unknown => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "callback" && sameDeps(held.deps, deps)) return held.fn
      slots[index] = { kind: "callback", fn, deps }
      return fn
    },
    useEffect: (fn: () => unknown, deps: readonly unknown[]): void => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "effect" && sameDeps(held.deps, deps)) return
      slots[index] = { kind: "effect", fn, deps, cleanup: held?.kind === "effect" ? held.cleanup : undefined, pending: true }
    },
  }
  return {
    react,
    mount: (fn: () => void): void => { component = fn; render() },
    unmount: (): void => {
      unmounted = true
      for (const slot of slots) if (slot.kind === "effect") slot.cleanup?.()
    },
  }
}

/** A fake document/window pair that records listeners and fires them by hand. */
function fakeForegroundSurface() {
  const make = () => {
    const listeners = new Map<string, Set<() => void>>()
    return {
      addEventListener: (type: string, listener: () => void): void => {
        let set = listeners.get(type)
        if (set === undefined) { set = new Set(); listeners.set(type, set) }
        set.add(listener)
      },
      removeEventListener: (type: string, listener: () => void): void => { listeners.get(type)?.delete(listener) },
      fire: (type: string): void => { for (const listener of [...(listeners.get(type) ?? [])]) listener() },
      listenerCount: (): number => { let total = 0; for (const set of listeners.values()) total += set.size; return total },
    }
  }
  return { doc: { ...make(), visibilityState: "visible" }, win: make() }
}

/** One completed task snapshot behind a counting getRun; QCA reads are counted too. */
function foregroundFixture() {
  const gets: string[] = []
  const historyReads: string[] = []
  const completed = runView({ status: "completed", revision: 3, result: { text: "the answer", completedAt: 9_000 } })
  const backend = {
    getRun: async (id: string): Promise<RunView> => { gets.push(id); return completed },
    agents: async (): Promise<never[]> => [],
    events: async function* (): AsyncGenerator<LoggedRunEvent> {},
  } as unknown as AgentBackend
  const gateway: WorkspaceGateway = {
    credentialState: async ({ region }) => ({ region, state: "missing" }),
    connect: async ({ region }) => ({ region, state: "missing" }),
    disconnect: async ({ region }) => ({ region, state: "missing" }),
    catalog: async ({ region }) => ({ region: region ?? "global", bots: [bot("qca-alpha", "Alpha")], identities: [], environments: [], fetchedAt: 1_000 }),
    createBot: async () => { throw new Error("not used in this test") },
    sessions: async ({ botId }) => botId === "qca-alpha" ? [session("sess_alpha", "qca-alpha", 2_000)] : [],
    session: async ({ sessionId }) => session(sessionId, "qca-alpha", 2_000),
    history: async ({ sessionId }) => { historyReads.push(sessionId); return { sessionId, events: [], hasMore: false } },
    createSession: async () => { throw new Error("not used in this test") },
    send: async () => { throw new Error("not used in this test") },
    confirm: async () => { throw new Error("not used in this test") },
    cancel: async () => { throw new Error("not used in this test") },
    attach: () => () => {},
    notificationState: async () => ({ state: "unavailable" }),
    registerNotifications: async () => ({ state: "unavailable" }),
    unregisterNotifications: async () => ({ state: "unavailable" }),
    a2aBots: async () => [peer],
    a2aBackend: async () => backend,
  }
  return { gateway, gets, historyReads }
}

/** Lets the hook's async gateway chains settle between synchronous steps. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0)) }

type ForegroundContext = {
  api: () => WorkspaceApi
  gets: string[]
  historyReads: string[]
  doc: { visibilityState: string; fire: (type: string) => void; listenerCount: () => number }
  win: { fire: (type: string) => void; listenerCount: () => number }
  unmount: () => void
}

/** Mounts the real hook with an imported peer and one open local conversation holding a started run. */
async function withForegroundWorkspace(scenario: (context: ForegroundContext) => Promise<void>, extraGateway: Partial<WorkspaceGateway> = {}): Promise<void> {
  const { doc, win } = fakeForegroundSurface()
  const globals = globalThis as Record<string, unknown>
  const saved = { document: globals.document, window: globals.window }
  globals.document = doc
  globals.window = win
  const harness = createHookHarness()
  mock.module("react", () => ({ ...realReact, ...harness.react }))
  const fixture = foregroundFixture()
  const gateway: WorkspaceGateway = { ...fixture.gateway, ...extraGateway }
  let api: WorkspaceApi | undefined
  try {
    harness.mount(() => { api = useQcaWorkspace(gateway) })
    await settle()
    api!.dispatch({ type: "selectBot", botId: "a2a-peer" })
    api!.dispatch({ type: "createSessionStarted", botId: "a2a-peer" })
    api!.dispatch({ type: "newConversation", session: a2aSession("a2a-sess", 5_000) })
    await settle()
    api!.dispatch({ type: "a2aRunStarted", sessionId: "a2a-sess", runId: "task-1", revision: 1 })
    await scenario({ api: () => api!, gets: fixture.gets, historyReads: fixture.historyReads, doc, win, unmount: harness.unmount })
  } finally {
    harness.unmount()
    mock.module("react", () => realReact)
    if (saved.document === undefined) delete globals.document
    else globals.document = saved.document
    if (saved.window === undefined) delete globals.window
    else globals.window = saved.window
  }
}

describe("workspace recovery", () => {
  test("waking after a network move refreshes an unreachable peer once and keeps the active draft", async () => {
    let reads = 0
    await withForegroundWorkspace(async ({ api, doc, win }) => {
      expect(api().state.a2a?.bots[0]?.state).toBe("unreachable")
      api().dispatch({ type: "draft", sessionId: "a2a-sess", text: "Keep this draft" })
      doc.visibilityState = "hidden"
      win.fire("focus")
      expect(reads).toBe(1)
      doc.visibilityState = "visible"
      doc.fire("visibilitychange")
      win.fire("focus")
      await settle()
      expect(reads).toBe(2)
      expect(api().state.a2a?.bots[0]?.state).toBe("ready")
      expect(api().state.selectedSessionId).toBe("a2a-sess")
      expect(api().state.drafts["a2a-sess"]).toBe("Keep this draft")
      win.fire("focus")
      await settle()
      expect(reads).toBe(2)
    }, { a2aBots: async () => ++reads === 1 ? [{ ...peer, state: "unreachable", problem: "Offline" }] : [peer] })
  })

  test("a failed catalog reloads on reconnect without reloading an already healthy list", async () => {
    let calls = 0
    await withForegroundWorkspace(async ({ api, win }) => {
      expect(api().state.catalog.error).toBe("Offline")
      win.fire("online")
      await settle()
      expect(api().state.catalog.load).toBe("ready")
      expect(api().state.catalog.error).toBeUndefined()
      win.fire("online")
      await settle()
      expect(calls).toBe(2)
    }, {
      credentialState: async ({ region }) => ({ region, state: "connected" }),
      catalog: async () => {
        if (++calls === 1) throw new Error("Offline")
        return catalog([bot("qca-alpha", "Alpha")])
      },
    })
  })
  test("startup checks both regions and chooses the only connected account", async () => {
    await withForegroundWorkspace(async ({ api }) => {
      expect(api().state.credentials.global?.state).toBe("missing")
      expect(api().state.credentials.cn?.state).toBe("connected")
      expect(api().state.region).toBe("cn")
      expect(api().state.catalog.view?.region).toBe("cn")
      api().dispatch({ type: "region", region: "global" })
      await settle()
      expect(api().state.region).toBe("global")
    }, { credentialState: async ({ region }) => ({ region, state: region === "global" ? "missing" : "connected" }) })
  })

  test("going online retries failed history once, keeps drafts, and leaves a healthy stream alone", async () => {
    let reads = 0
    let attaches = 0
    await withForegroundWorkspace(async ({ api, win, doc }) => {
      api().dispatch({ type: "openConversation", botId: "qca-alpha", sessionId: "sess_alpha" })
      await settle()
      expect(api().state.conversations.sess_alpha?.load).toBe("error")
      expect(attaches).toBe(0)
      api().dispatch({ type: "draft", sessionId: "sess_alpha", text: "unsent" })
      win.fire("online")
      win.fire("focus")
      doc.fire("visibilitychange")
      await settle()
      expect(api().state.conversations.sess_alpha?.load).toBe("ready")
      expect(api().state.drafts.sess_alpha).toBe("unsent")
      expect(attaches).toBe(1)
      win.fire("online")
      await settle()
      expect(reads).toBe(2)
    }, {
      history: async ({ sessionId }) => {
        if (++reads === 1) throw new Error("Offline")
        return { sessionId, events: [ev("evt_end", sessionId, "session.status_idle", { stopReason: "end_turn" })], lastEventId: "evt_end", hasMore: false }
      },
      attach: () => { attaches += 1; return () => {} },
    })
  })

  test("disconnect prevents a late page from continuing history and reopening the account", async () => {
    let resume!: () => void
    const pending = new Promise<void>(resolve => { resume = resolve })
    let reads = 0
    await withForegroundWorkspace(async ({ api }) => {
      api().dispatch({ type: "openConversation", botId: "qca-alpha", sessionId: "sess_alpha" })
      api().dispatch({ type: "draft", sessionId: "sess_alpha", text: "before disconnect" })
      await settle()
      api().disconnect("global")
      await settle()
      resume()
      await settle()
      expect(reads).toBe(1)
      expect(api().state.selectedSessionId).toBeUndefined()
      expect(api().state.catalog.view).toBeUndefined()
      expect(api().state.conversations.sess_alpha).toBeUndefined()
      expect(api().state.drafts.sess_alpha).toBeUndefined()
      expect(api().state.conversations["a2a-sess"]).toBeDefined()
    }, { history: async ({ sessionId }) => {
      reads++
      await pending
      return { sessionId, events: [], lastEventId: "evt_1", hasMore: true }
    } })
  })

  test("a decision needs a fresh selected conversation and the exact pending tool", async () => {
    const sessionId = "sess_alpha"
    const calls: string[] = []
    const events = [
      ev("evt_tool", sessionId, "agent.tool_use", { tool: { toolUseId: "tool-a", status: "waiting", kind: "builtin", name: "Search", input: {} } }),
      ev("evt_idle", sessionId, "session.status_idle", { stopReason: "requires_action" }),
    ]
    await withForegroundWorkspace(async ({ api }) => {
      api().dispatch({ type: "openConversation", botId: "qca-alpha", sessionId })
      await settle()
      api().confirm(sessionId, "another-tool", "deny")
      api().dispatch({ type: "refresh", sessionId })
      api().confirm(sessionId, "tool-a", "allow")
      await settle()
      api().dispatch({ type: "historyError", sessionId, message: "Offline" })
      api().confirm(sessionId, "tool-a", "deny")
      expect(calls).toEqual([])
      api().dispatch({ type: "refresh", sessionId })
      await settle()
      api().confirm(sessionId, "tool-a", "allow")
      api().confirm(sessionId, "tool-a", "deny")
      expect(calls).toEqual(["allow"])
    }, {
      history: async () => ({ sessionId, events, hasMore: false, lastEventId: "evt_idle" }),
      confirm: async ({ decision }) => { calls.push(decision); return session(sessionId, "qca-alpha", 3_000) },
    })
  })

  test("an A2A answer survives failure, cannot submit stale or loading, and clears independently on success", async () => {
    const completed = runView({ status: "completed", revision: 3, result: { text: "done", completedAt: 9_000 } })
    const calls: string[] = []
    const sessionId = "a2a-sess"
    const question = "Ready?"
    await withForegroundWorkspace(async ({ api }) => {
      api().dispatch({ type: "draft", sessionId, text: "yes" })
      api().dispatch({ type: "a2aEvents", sessionId, events: [], question })
      api().dispatch({ type: "a2aAnswerDraft", sessionId, runId: "task-1", question, text: "yes" })
      api().dispatch({ type: "historyError", sessionId, message: "Disconnected" })
      api().a2aReply!(sessionId)
      api().dispatch({ type: "refresh", sessionId })
      api().a2aReply!(sessionId)
      await settle()
      expect(calls).toEqual([])
      api().a2aReply!(sessionId)
      await settle()
      expect(calls).toEqual(["yes"])
      expect(api().state.conversations[sessionId]?.a2a?.answerDraft).toBe("yes")
      expect(api().state.conversations[sessionId]?.actionError).toBe("Try again")
      api().a2aReply!(sessionId)
      await settle()
      expect(calls).toEqual(["yes", "yes"])
      expect(api().state.conversations[sessionId]?.a2a?.question).toBeUndefined()
      expect(api().state.conversations[sessionId]?.a2a?.answerDraft).toBeUndefined()
      expect(api().state.drafts[sessionId]).toBe("yes")
    }, { a2aBackend: async () => ({
      getRun: async () => calls.length === 2 ? completed : runView({ status: "waiting_for_input", question }),
      events: async function* () {},
      reply: async (_id: string, { message }: { message: string }) => {
        calls.push(message)
        if (calls.length === 1) throw new Error("Try again")
        return completed
      },
    } as unknown as AgentBackend) })
  })
})

describe("a2a foreground reconcile (Task 4 spec)", () => {
  test("becoming visible reconciles the open run once, even when focus arrives with it", async () => {
    await withForegroundWorkspace(async ({ api, gets, doc, win }) => {
      expect(gets).toEqual([])
      doc.visibilityState = "visible"
      doc.fire("visibilitychange")
      win.fire("focus")
      await settle()
      expect(gets).toEqual(["task-1"])
      const entry = api().state.conversations["a2a-sess"]
      expect(entry?.load).toBe("ready")
      expect(entry?.projection?.conversation.messages.filter(message => message.text === "the answer")).toHaveLength(1)
      expect(entry?.session?.outcome).toBe("complete")
    })
  })
  test("focus alone reconciles, and a repeat foreground never duplicates the answer", async () => {
    await withForegroundWorkspace(async ({ api, gets, win }) => {
      win.fire("focus")
      await settle()
      win.fire("focus")
      await settle()
      expect(gets).toEqual(["task-1", "task-1"])
      expect(api().state.conversations["a2a-sess"]?.projection?.conversation.messages.filter(message => message.text === "the answer")).toHaveLength(1)
    })
  })
  test("a hidden page never reconciles", async () => {
    await withForegroundWorkspace(async ({ gets, doc, win }) => {
      doc.visibilityState = "hidden"
      doc.fire("visibilitychange")
      win.fire("focus")
      await settle()
      expect(gets).toEqual([])
    })
  })
  test("unmount removes the listeners; later foregrounds reconcile nothing", async () => {
    await withForegroundWorkspace(async ({ gets, doc, win, unmount }) => {
      unmount()
      expect(doc.listenerCount()).toBe(0)
      expect(win.listenerCount()).toBe(0)
      doc.fire("visibilitychange")
      win.fire("focus")
      await settle()
      expect(gets).toEqual([])
    })
  })
  test("a selected QCA conversation is untouched by foreground events", async () => {
    await withForegroundWorkspace(async ({ api, gets, historyReads, doc, win }) => {
      api().dispatch({ type: "selectBot", botId: "qca-alpha" })
      api().dispatch({ type: "selectSession", sessionId: "sess_alpha" })
      await settle()
      const reads = historyReads.length
      expect(reads).toBeGreaterThan(0)
      doc.fire("visibilitychange")
      win.fire("focus")
      await settle()
      expect(gets).toEqual([])
      expect(historyReads.length).toBe(reads)
    })
  })
})

describe("a2a import navigation guard (hook)", () => {
  for (const method of ["scan", "paste"] as const) {
    test(`a native PM ${method} opens its contact without losing an existing draft`, async () => {
      const open = async () => ({ pmOpened: true as const, contactId: "pm-contact" })
      await withForegroundWorkspace(async ({ api }) => {
        api().dispatch({ type: "draft", sessionId: "a2a-sess", text: "keep this" })
        api().dispatch({ type: "a2aImport", open: true })
        api().a2aImport?.(method)
        await settle()
        expect(api().state.a2a?.import).toEqual({ open: false, busy: false })
        expect(api().state.a2a?.bots.some(bot => bot.id === "pm:pm-contact" && bot.pm)).toBe(true)
        expect(api().state.selectedBotId).toBe("pm:pm-contact")
        expect(api().state.drafts["a2a-sess"]).toBe("keep this")
      }, { a2aScan: open, a2aPaste: open, pmChat: async () => ({ contacts: [{ id: "pm-contact", name: "PM", fingerprint: "f", state: "active", status: "Ready" }] }) })
    })
  }
  test("refreshing the selected peer resumes its existing task and preserves the draft", async () => {
    await withForegroundWorkspace(async ({ api }) => {
      api().dispatch({ type: "draft", sessionId: "a2a-sess", text: "continue here" })
      api().dispatch({ type: "a2aImport", open: true })
      api().a2aImport?.("paste")
      await settle()
      expect(api().state.selectedSessionId).toBe("a2a-sess")
      expect(api().state.sessionsByBot[peer.id]?.rows.map(row => row.id)).toEqual(["a2a-sess"])
      expect(api().state.drafts["a2a-sess"]).toBe("continue here")
    }, { a2aPaste: async () => ({ bot: peer }) })
  })
  test("a paste that resolves after Back adds the bot without selecting it or opening a conversation", async () => {
    const pasted: A2aBot = { ...peer, id: "a2a-late", name: "Late", host: "late.example" }
    let resolvePaste!: (result: { bot: A2aBot }) => void
    const pasteGate = new Promise<{ bot: A2aBot }>(resolve => { resolvePaste = resolve })
    await withForegroundWorkspace(async ({ api }) => {
      api().dispatch({ type: "a2aImport", open: true })
      api().a2aImport?.("paste")
      await settle()
      expect(api().state.a2a?.import).toMatchObject({ open: true, busy: true })
      api().dispatch({ type: "back" }) // closes the sheet and navigates away
      resolvePaste({ bot: pasted })
      await settle()
      expect(api().state.a2a?.bots.map(item => item.id)).toContain("a2a-late")
      expect(api().state.a2a?.import).toMatchObject({ open: false, busy: false })
      expect(api().state.selectedBotId).toBe("a2a-peer")
      expect(api().state.selectedSessionId).toBe("a2a-sess")
      expect(api().state.sessionsByBot["a2a-late"]).toBeUndefined()
    }, { a2aPaste: () => pasteGate })
  })
})

describe("the Flybots account in the workspace", () => {
  const botId = "account:me/a"
  const agentBot: A2aBot = { ...peer, id: botId, kind: "account", name: "Home agent" }
  const mainChat: QcaSession = { id: "agent.a", botId, title: "Main chat", status: "idle", updatedAt: 9_000, preview: "", outcome: "complete" }
  const signedIn = { state: "signed_in", server: "Study", username: "mei", bots: [agentBot], sessions: [mainChat] } as const
  const change = { changeId: "c1", state: "pending", expiresAt: Date.now() + 60_000, digest: "digest", summary: "Rename", items: [] }

  /** One conversation whose reads are scripted; the last one repeats. */
  function scripted(reads: RunView[], events: LoggedRunEvent[] = []) {
    const calls: string[] = []
    let at = 0
    const backend = {
      agents: async () => [],
      conversationRuns: async () => { calls.push("read"); const run = reads[Math.min(at++, reads.length - 1)]!; return { runs: [{ input: "hello", run }] } },
      events: async function* () { calls.push("stream"); yield* events },
      decideChange: async (id: string, input: object) => { calls.push(`decide ${id} ${JSON.stringify(input)}`); return change },
    } as unknown as AgentBackend
    return { calls, backend }
  }
  const mount = (backend: AgentBackend, scenario: Parameters<typeof withForegroundWorkspace>[0], extra: Partial<WorkspaceGateway> = {}) => {
    const { gateway } = foregroundFixture()
    return withForegroundWorkspace(scenario, {
      account: async () => ({ ...signedIn, bots: [agentBot], sessions: [mainChat] }),
      a2aBackend: async input => input.botId === botId ? backend : gateway.a2aBackend!(input), ...extra,
    })
  }

  test("an agent opens its main chat from the server, and a change is decided by the digest that was shown", async () => {
    const waiting = runView({ status: "waiting_for_approval", revision: 2, changes: [change] } as unknown as Partial<RunView>)
    const done = runView({ status: "completed", revision: 3, result: { text: "Renamed", completedAt: 9_000 } })
    const { calls, backend } = scripted([waiting, waiting, done])
    await mount(backend, async ({ api }) => {
      expect(visibleBotRows(api().state).map(row => row.bot.name)).toContain("Home agent")
      api().dispatch({ type: "selectBot", botId })
      await settle()
      expect(api().state.selectedSessionId).toBe("agent.a")
      await new Promise(resolve => setTimeout(resolve, 20))
      const entry = api().state.conversations["agent.a"]!
      expect(entry.projection?.conversation.messages.map(message => message.text)).toEqual(["hello"])
      expect(entry.session).toMatchObject({ title: "Main chat", outcome: "waiting" })
      const ask = entry.a2a!.asks![0]!
      api().accountDecide!("agent.a", { ...ask, id: "not-shown" }, "approve")
      expect(calls.some(call => call.startsWith("decide"))).toBe(false)
      api().accountDecide!("agent.a", ask, "approve")
      await settle()
      expect(calls).toContain('decide c1 {"decision":"approve","digest":"digest"}')
      expect(api().state.conversations["agent.a"]?.projection?.conversation.messages.map(message => message.text)).toEqual(["hello", "Renamed"])
      expect(api().state.conversations["agent.a"]?.a2a?.asks).toEqual([])
    })
  })

  test("a run that still reads as working just after its stream ended is read until it has ended", async () => {
    const running = runView({ status: "running", revision: 1 })
    const { calls, backend } = scripted([running, running, runView({ status: "cancelled", revision: 2 })],
      [{ readSeq: 1, at: 2, event: { kind: "terminal", code: "cancelled" } }])
    await mount(backend, async ({ api }) => {
      api().dispatch({ type: "selectBot", botId })
      await new Promise(resolve => setTimeout(resolve, 400))
      expect(calls).toEqual(["read", "stream", "read", "read"])
      expect(api().state.conversations["agent.a"]?.session?.outcome).toBe("cancelled")
    })
  })

  test("the final answer that the host commits twice is one message", async () => {
    const running = runView({ status: "running", revision: 1, createdAt: 1 })
    const done = runView({ status: "completed", revision: 2, createdAt: 1, result: { text: "Hi", completedAt: 3 } })
    const { backend } = scripted([running, done], [
      { readSeq: 1, at: 2, event: { kind: "body.commit", outputId: "final", text: "Hi" } },
      { readSeq: 2, at: 3, event: { kind: "body.commit", outputId: "result", text: "Hi" } },
      { readSeq: 3, at: 3, event: { kind: "terminal", code: "completed", resultOutputId: "result" } },
    ])
    await mount(backend, async ({ api }) => {
      api().dispatch({ type: "selectBot", botId })
      await settle()
      await settle()
      expect(api().state.conversations["agent.a"]?.projection?.conversation.messages.map(message => message.text)).toEqual(["hello", "Hi"])
    })
  })

  test("signing out takes the account's agents, chats and drafts off the device and leaves imported agents", async () => {
    let out = false
    const { backend } = scripted([runView({ status: "completed" })])
    const saved: string[] = []
    await mount(backend, async ({ api }) => {
      api().dispatch({ type: "selectBot", botId })
      await settle()
      api().dispatch({ type: "draft", sessionId: "agent.a", text: "private" })
      api().accountSignOut!()
      await settle()
      const { state } = api()
      expect(state.a2a?.bots.map(bot => bot.id)).toEqual(["a2a-peer"])
      expect(state.a2a?.account?.view?.state).toBe("signed_out")
      expect(state.conversations["agent.a"]).toBeUndefined()
      expect(state.drafts["agent.a"]).toBeUndefined()
      expect(state.conversations["a2a-sess"]).toBeDefined()
      expect(saved).not.toContain(botId)
    }, {
      account: async () => out ? { state: "signed_out", bots: [], sessions: [] } : { ...signedIn, bots: [agentBot], sessions: [mainChat] },
      accountSignOut: async () => { out = true },
      a2aSaveHistory: async input => { saved.push(input.botId) },
    })
  })
})
