import { describe, expect, test } from "bun:test"
import type { BotView, ChangeView, RunViewModel } from "../src/shared/model.ts"
import { appReducer, initialState } from "../src/renderer/state/app-state.ts"
import { cardKind, changesReducer, entryFor, formatExpiry, initialChanges, isExpired, needsAnswer, pendingCount, settledState, settledText, type ChangesState } from "../src/renderer/state/changes.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import { managementHeader, pausedNote } from "../src/renderer/state/management.ts"

const change = (partial: Partial<ChangeView> = {}): ChangeView => ({
  changeId: "chg-1", affects: null, origin: "model", summary: "Change the instructions", items: [{ label: "Instructions", action: "change", before: "a", after: "b" }], fields: [], tier: "confirm",
  state: "pending", digest: "d1", createdAt: 1_000, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, ...partial,
})
const NOW = 100_000
const run = (changes: ChangeView[] = [], partial: Partial<RunViewModel> = {}): RunViewModel => ({ runId: "r1", status: "running", revision: 1, title: "", input: "hi", question: null, resultText: null, approvals: [], cancellationRequested: false, conversation: "c1", createdAt: 1, changes, ...partial })

describe("card kinds", () => {
  test("pending is confirm; with fields it is needs input; past expiry it is settled as expired", () => {
    expect(cardKind(change(), NOW)).toBe("confirm")
    expect(cardKind(change({ fields: [{ name: "k", label: "Key", secret: true }] }), NOW)).toBe("needs_input")
    expect(cardKind(change({ expiresAt: NOW }), NOW)).toBe("settled")
    expect(settledState(change({ expiresAt: NOW }), NOW)).toBe("expired")
    expect(isExpired(change({ expiresAt: 0 }), NOW)).toBe(false)
  })

  test("applied is a receipt, an undone one is settled as undone", () => {
    expect(cardKind(change({ state: "applied", undoable: true }), NOW)).toBe("receipt")
    expect(cardKind(change({ state: "applied", undoneAt: 5 }), NOW)).toBe("settled")
    expect(settledState(change({ state: "applied", undoneAt: 5 }), NOW)).toBe("undone")
  })

  test("approved, rejected, expired, stale, failed and unknown states are settled and worded plainly", () => {
    for (const state of ["approved", "rejected", "expired", "stale", "failed"] as const) {
      expect(cardKind(change({ state }), NOW)).toBe("settled")
      expect(settledState(change({ state }), NOW)).toBe(state)
    }
    expect(settledState(change({ state: "unknown" }), NOW)).toBe("unknown")
    expect(settledText("stale").next).toContain("Ask the Agent again")
    expect(settledText("expired").title).toBe("Expired")
    expect(settledText("unknown").next).toContain("update Flybots")
  })

  test("only a Change that waits for the reader is a card; applied and settled ones are a trace", () => {
    expect(needsAnswer("confirm")).toBe(true)
    expect(needsAnswer("needs_input")).toBe(true)
    expect(needsAnswer("receipt")).toBe(false)
    expect(needsAnswer("settled")).toBe(false)
    for (const view of [change(), change({ fields: [{ name: "k", label: "Key", secret: true }] }), change({ state: "applied", undoable: true }), change({ state: "rejected" }), change({ expiresAt: NOW })]) {
      const kind = cardKind(view, NOW)
      expect(needsAnswer(kind)).toBe(kind === "confirm" || kind === "needs_input")
    }
  })

  test("expiry text", () => {
    expect(formatExpiry(NOW + 90_000, NOW)).toContain("in 2 min")
    expect(formatExpiry(NOW - 1, NOW)).toContain("Expired at")
    expect(formatExpiry(0, NOW)).toBe("")
  })
})

describe("the card reducer", () => {
  const seen = (...changes: ChangeView[]): ChangesState => changesReducer(initialChanges, { type: "seen", changes })

  test("a pending Change seen on a run view joins the inbox", () => {
    const s = seen(change())
    expect(s.inbox).toEqual(["chg-1"])
    expect(pendingCount(s, NOW)).toBe(1)
    expect(pendingCount(s, 700_000)).toBe(0)
  })

  test("an applied receipt is shown on its turn but is not in the inbox", () => {
    const s = seen(change({ state: "applied", undoable: true }))
    expect(s.inbox).toEqual([])
    expect(entryFor(s, change({ state: "applied" })).change.state).toBe("applied")
  })

  test("approve: busy, then the server's applied Change replaces the card", () => {
    let s = seen(change())
    s = changesReducer(s, { type: "busy", id: "chg-1", action: "approve" })
    expect(s.entries["chg-1"]!.busy).toBe("approve")
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "applied", undoable: true, outcome: "Applied." }) } })
    expect(s.entries["chg-1"]).toMatchObject({ busy: null, notice: null, change: { state: "applied", undoable: true } })
    // The decided Change stays in the inbox until cleared, and no longer counts as waiting.
    expect(s.inbox).toEqual(["chg-1"])
    expect(pendingCount(s, NOW)).toBe(0)
    expect(changesReducer(s, { type: "inbox_clear_settled" }).inbox).toEqual([])
  })

  test("confirmation_mismatch: the card shows the re-frozen Change with a notice, and the new digest is what the next decision quotes", () => {
    let s = seen(change())
    s = changesReducer(s, { type: "busy", id: "chg-1", action: "approve" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "refreshed", reason: "confirmation_mismatch", change: change({ digest: "d2", items: [{ label: "Instructions", action: "change", before: "a", after: "c", text: "full c" }] }) } })
    const entry = s.entries["chg-1"]!
    expect(entry.change.digest).toBe("d2")
    expect(entry.change.state).toBe("pending")
    expect(entry.busy).toBeNull()
    expect(entry.notice).toMatchObject({ kind: "digest_changed" })
    expect(entry.notice!.text).toContain("nothing was applied")
    expect(cardKind(entry.change, NOW)).toBe("confirm")
    expect(changesReducer(s, { type: "dismiss_notice", id: "chg-1" }).entries["chg-1"]!.notice).toBeNull()
  })

  test("revision_conflict on a decision shows the stale state; on an undo it says it cannot be undone any more", () => {
    let s = seen(change())
    s = changesReducer(s, { type: "busy", id: "chg-1", action: "reject" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "refreshed", reason: "revision_conflict", change: change({ state: "stale" }) } })
    expect(s.entries["chg-1"]!.change.state).toBe("stale")
    expect(s.entries["chg-1"]!.notice!.text).toContain("changed in the meantime")
    let u = seen(change({ state: "applied", undoable: true }))
    u = changesReducer(u, { type: "busy", id: "chg-1", action: "undo" })
    u = changesReducer(u, { type: "outcome", id: "chg-1", outcome: { status: "refreshed", reason: "revision_conflict", change: change({ state: "applied", undoable: false }) } })
    expect(u.entries["chg-1"]!.change.undoable).toBe(false)
    expect(u.entries["chg-1"]!.notice!.text).toContain("cannot be undone any more")
  })

  test("a failed call keeps the card, clears busy and says what happened", () => {
    let s = seen(change())
    s = changesReducer(s, { type: "busy", id: "chg-1", action: "approve" })
    s = changesReducer(s, { type: "failed", id: "chg-1", error: { code: "unavailable", message: "VoxLoom is not running." } })
    expect(s.entries["chg-1"]).toMatchObject({ busy: null, notice: { kind: "error" }, change: { state: "pending" } })
    expect(s.entries["chg-1"]!.notice!.text).toContain("(unavailable)")
  })

  test("a stale fetch never moves a decided Change back to waiting or an undone one back to undoable", () => {
    let s = seen(change())
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "rejected" }) } })
    s = changesReducer(s, { type: "seen", changes: [change()] })
    expect(s.entries["chg-1"]!.change.state).toBe("rejected")
    let u = seen(change({ state: "applied", undoable: true }))
    u = changesReducer(u, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "applied", undoable: false, undoneAt: 9 }) } })
    u = changesReducer(u, { type: "inbox_loaded", changes: [change({ state: "applied", undoable: true })] })
    expect(u.entries["chg-1"]!.change.undoneAt).toBe(9)
  })

  test("inbox: loading, loaded newest first, failed with the reason; the server's list drops what is no longer pending", () => {
    let s = changesReducer(initialChanges, { type: "inbox_loading" })
    expect(s.inboxStatus).toBe("loading")
    s = changesReducer(s, { type: "inbox_loaded", changes: [change({ changeId: "a", createdAt: 1 }), change({ changeId: "b", createdAt: 5, origin: "app" })] })
    expect(s).toMatchObject({ inboxStatus: "ready", inbox: ["b", "a"] })
    s = changesReducer(s, { type: "inbox_loaded", changes: [change({ changeId: "b", createdAt: 5 })] })
    expect(s.inbox).toEqual(["b"])
    s = changesReducer(s, { type: "inbox_failed", error: { code: "unsupported", message: "too old" } })
    expect(s).toMatchObject({ inboxStatus: "failed", inboxError: { code: "unsupported" }, inbox: ["b"] })
  })

  test("Changes from other conversations and with no run are listed like any other", () => {
    const s = changesReducer(initialChanges, { type: "inbox_loaded", changes: [change({ changeId: "x", runId: "other-run" }), change({ changeId: "y", origin: "app" })] })
    expect(s.inbox.sort()).toEqual(["x", "y"])
    expect(s.entries["y"]!.change.runId).toBeUndefined()
  })
})

describe("the app state", () => {
  test("a run view with Changes feeds the store; the chat keeps its turn", () => {
    let s = appReducer(initialState, { type: "chat", conversationId: "c1", action: { type: "sending", key: "k", input: "hi" } })
    s = appReducer(s, { type: "chat", conversationId: "c1", action: { type: "started", key: "k", run: run([change()]), management: { asked: true } } })
    expect(s.changes.inbox).toEqual(["chg-1"])
    expect(s.chats["c1"]!.turns[0]!.management).toEqual({ asked: true })
    s = appReducer(s, { type: "chat", conversationId: "c1", action: { type: "end", runId: "r1", run: run([change({ state: "applied" })]), error: null } })
    expect(s.changes.entries["chg-1"]!.change.state).toBe("applied") // a run view that says it moved on (decided elsewhere) wins; the reverse is covered above
  })

  test("switching bot clears the inbox but keeps the cards' states", () => {
    let s = appReducer(initialState, { type: "change", action: { type: "inbox_loaded", changes: [change()] } })
    s = appReducer(s, { type: "bots", bots: [{ id: "voxloom", kind: "voxloom", name: "V", capabilities: null, removable: false, hasKey: false }] })
    s = appReducer(s, { type: "select_bot", id: "other" })
    expect(s.changes.inbox).toEqual([])
    expect(s.changes.entries["chg-1"]).toBeDefined()
  })

  test("the management switches are plain state", () => {
    expect(appReducer(initialState, { type: "management_off", off: ["c1"] }).managementOff).toEqual(["c1"])
  })
})

describe("management in the header and on a turn", () => {
  const voxloom = (management: boolean): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management, changes: management, hostApprovals: management, librarySkills: management, changeFields: management, activity: false, models: false }, removable: false, hasKey: false })
  const a2a: BotView = { id: "p", kind: "a2a", name: "Peer", capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true, bundles: false, management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, models: false }, removable: true, hasKey: false }

  test("default on; off when the conversation is in the list", () => {
    expect(managementHeader(voxloom(true), [], "c1")).toEqual({ kind: "switch", on: true })
    expect(managementHeader(voxloom(true), ["c1"], "c1")).toEqual({ kind: "switch", on: false })
    expect(managementHeader(voxloom(true), ["c2"], "c1")).toEqual({ kind: "switch", on: true })
  })

  test("an old server shows the reason, an A2A bot shows nothing, an unknown capability says nothing wrong", () => {
    expect(managementHeader(voxloom(false), [], "c1")).toMatchObject({ kind: "unavailable" })
    expect((managementHeader(voxloom(false), [], "c1") as { reason: string }).reason).toContain("newer VoxLoom")
    expect(managementHeader(a2a, [], "c1")).toEqual({ kind: "none" })
    expect(managementHeader({ ...voxloom(true), capabilities: null }, [], "c1")).toEqual({ kind: "none" })
    expect(managementHeader(null, [], "c1")).toEqual({ kind: "none" })
    expect(managementHeader(voxloom(true), [], null)).toEqual({ kind: "none" })
  })

  test("paused notes: context, upload and old server say why; a switch the user turned off needs no note", () => {
    expect(pausedNote({ asked: false, reason: "context" })).toContain("Management paused for this message")
    expect(pausedNote({ asked: false, reason: "upload" })).toContain("paused")
    expect(pausedNote({ asked: false, reason: "old_server" })).toContain("newer VoxLoom")
    expect(pausedNote({ asked: false, reason: "switch_off" })).toBeNull()
    expect(pausedNote({ asked: false, reason: "quick_ask" })).toBeNull()
    expect(pausedNote({ asked: true })).toBeNull()
    expect(pausedNote(null)).toBeNull()
  })

  test("a started turn remembers what main decided; history turns do not know", () => {
    let chat = chatReducer(emptyChat, { type: "sending", key: "k", input: "hi" })
    chat = chatReducer(chat, { type: "started", key: "k", run: run(), management: { asked: false, reason: "context" } })
    expect(chat.turns[0]!.management).toEqual({ asked: false, reason: "context" })
    const history = chatReducer(emptyChat, { type: "history", turns: [{ input: "x", run: run() }] })
    expect(history.turns[0]!.management).toBeNull()
  })
})
