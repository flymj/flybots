// The Change card's state and the inbox, as pure functions (tested without a DOM). A Change is shown from its structured
// fields only (design D9); the reducer holds what the server last said about each one and what the user is doing to it.
import type { ChangeActionOutcome, ChangeView, IpcError } from "../../shared/model.ts"

/** What the card looks like. `needs_input` is a typed place for Changes with `fields`: this version cannot collect them (F5). */
export type ChangeCardKind = "receipt" | "confirm" | "needs_input" | "settled"
export type SettledState = "approved" | "rejected" | "expired" | "stale" | "failed" | "undone" | "unknown"

/** A pending Change past its expiry is expired here too: the server's clock is the authority, but its answer may still be on the way. */
export const isExpired = (change: ChangeView, now: number): boolean => change.state === "pending" && change.expiresAt > 0 && now >= change.expiresAt

export function cardKind(change: ChangeView, now: number): ChangeCardKind {
  if (change.state === "pending") return isExpired(change, now) ? "settled" : change.fields.length > 0 ? "needs_input" : "confirm"
  if (change.state === "applied") return change.undoneAt !== null ? "settled" : "receipt"
  return "settled"
}

/** Only a Change that asks the reader something is a card; one that is applied or settled is a trace at the right. */
export const needsAnswer = (kind: ChangeCardKind): boolean => kind === "confirm" || kind === "needs_input"

export function settledState(change: ChangeView, now: number): SettledState {
  if (isExpired(change, now)) return "expired"
  if (change.state === "applied") return "undone"
  if (change.state === "approved" || change.state === "rejected" || change.state === "expired" || change.state === "stale" || change.state === "failed") return change.state
  return "unknown"
}

/** The server's state in plain words, with what the user can do. The server's own `outcome` line is shown next to it, never replaced by it. */
export function settledText(state: SettledState): { title: string; next: string } {
  switch (state) {
    case "approved": return { title: "Approved", next: "VoxLoom has accepted it; it has not reported it as applied yet." }
    case "rejected": return { title: "Rejected", next: "Nothing was changed." }
    case "expired": return { title: "Expired", next: "Nothing was changed. Ask the Agent again if you still want it." }
    case "stale": return { title: "Out of date", next: "The Agent changed after this was proposed, so nothing was applied. Ask the Agent again." }
    case "failed": return { title: "Failed", next: "Nothing was changed. Ask the Agent again, or look at the Agent in the VoxLoom Console." }
    case "undone": return { title: "Undone", next: "The Agent is back to how it was before this change." }
    case "unknown": return { title: "In a state this version of Flybots does not know", next: "Open the VoxLoom Console to see it, or update Flybots." }
  }
}

/** Where the server cannot take the value in Flybots (no `changeFields`): the explanation stays, with the way out. */
export const NEEDS_INPUT_TEXT = "This Change needs a value that only you can type, and this VoxLoom cannot take it in Flybots (it needs Agent API 1.4.3: update it with voxloom update). Make the change in the VoxLoom Console instead."
/** Where it can: the value is typed in a separate window. */
export const NEEDS_INPUT_SECURE_TEXT = "This Change needs a value that only you can type, such as an API key. You enter it in a separate window that the chat never sees."

export function formatExpiry(expiresAt: number, now: number): string {
  if (!(expiresAt > 0)) return ""
  const left = expiresAt - now
  const at = new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  if (left <= 0) return `Expired at ${at}`
  const minutes = Math.ceil(left / 60_000)
  return `Expires at ${at} (in ${minutes} min)`
}

// ---------------------------------------------------------------- state

export type ChangeBusy = "approve" | "reject" | "undo"
export type ChangeNotice = { kind: "digest_changed" | "moved" | "error"; text: string }
export interface ChangeEntry { change: ChangeView; busy: ChangeBusy | null; notice: ChangeNotice | null }

export interface ChangesState {
  entries: Record<string, ChangeEntry>
  /** What the inbox lists, newest first: the server's pending Changes, and those decided here until cleared. */
  inbox: string[]
  inboxStatus: "idle" | "loading" | "ready" | "failed"
  inboxError: IpcError | null
}

export const initialChanges: ChangesState = { entries: {}, inbox: [], inboxStatus: "idle", inboxError: null }

export type ChangesAction =
  | { type: "inbox_loading" }
  | { type: "inbox_loaded"; changes: readonly ChangeView[] }
  | { type: "inbox_failed"; error: IpcError }
  | { type: "inbox_clear_settled" }
  /** Changes seen on a run view: shown on their turn, and pending ones join the inbox. */
  | { type: "seen"; changes: readonly ChangeView[] }
  | { type: "busy"; id: string; action: ChangeBusy }
  | { type: "outcome"; id: string; outcome: ChangeActionOutcome }
  | { type: "failed"; id: string; error: IpcError }
  | { type: "dismiss_notice"; id: string }
  | { type: "reset" }

/** What a newer fetch may change: never a finished Change back to waiting, never an undone one back to undoable. */
function newer(existing: ChangeView | undefined, incoming: ChangeView): ChangeView {
  if (existing === undefined) return incoming
  if (incoming.state === "pending" && existing.state !== "pending") return existing
  if (existing.undoneAt !== null && incoming.undoneAt === null) return existing
  return incoming
}

function upsert(entries: Record<string, ChangeEntry>, change: ChangeView): Record<string, ChangeEntry> {
  const existing = entries[change.changeId]
  const next = newer(existing?.change, change)
  if (existing !== undefined && existing.change === next) return entries
  return { ...entries, [change.changeId]: { change: next, busy: existing?.busy ?? null, notice: existing?.notice ?? null } }
}

const newestFirst = (entries: Record<string, ChangeEntry>, ids: readonly string[]): string[] =>
  [...new Set(ids)].sort((a, b) => (entries[b]?.change.createdAt ?? 0) - (entries[a]?.change.createdAt ?? 0))

const text = (error: IpcError): string => `${error.message} (${error.code})`

export function changesReducer(state: ChangesState, action: ChangesAction): ChangesState {
  switch (action.type) {
    case "reset": return initialChanges
    case "inbox_loading": return { ...state, inboxStatus: "loading" }
    case "inbox_failed": return { ...state, inboxStatus: "failed", inboxError: action.error }
    case "inbox_loaded": {
      let entries = state.entries
      for (const change of action.changes) entries = upsert(entries, change)
      // What was decided here stays listed (it shows its outcome) until cleared; what the server no longer lists as pending and was not decided here is gone.
      const keptSettled = state.inbox.filter((id) => entries[id] !== undefined && entries[id]!.change.state !== "pending")
      const listed = action.changes.filter((change) => entries[change.changeId]!.change.state === "pending").map((change) => change.changeId)
      return { entries, inbox: newestFirst(entries, [...listed, ...keptSettled]), inboxStatus: "ready", inboxError: null }
    }
    case "inbox_clear_settled": return { ...state, inbox: state.inbox.filter((id) => state.entries[id]?.change.state === "pending") }
    case "seen": {
      let entries = state.entries
      for (const change of action.changes) entries = upsert(entries, change)
      const pending = action.changes.filter((change) => entries[change.changeId]!.change.state === "pending").map((change) => change.changeId)
      if (entries === state.entries && pending.every((id) => state.inbox.includes(id))) return state
      return { ...state, entries, inbox: newestFirst(entries, [...state.inbox, ...pending]) }
    }
    case "busy": {
      const entry = state.entries[action.id]
      return entry === undefined ? state : { ...state, entries: { ...state.entries, [action.id]: { ...entry, busy: action.action, notice: null } } }
    }
    case "outcome": {
      const entry = state.entries[action.id]
      if (entry === undefined) return state
      const { outcome } = action
      let notice: ChangeNotice | null = null
      if (outcome.status === "refreshed") {
        const undoing = entry.busy === "undo"
        notice = outcome.reason === "confirmation_mismatch"
          ? { kind: "digest_changed", text: "This Change was updated after you opened it, so nothing was applied. Read what it says now, then approve or reject it." }
          : undoing
            ? { kind: "moved", text: "This cannot be undone any more: the Agent has changed since. Nothing was changed." }
            : { kind: "moved", text: "The Agent changed in the meantime, so the decision was not applied. This is how the Change stands now." }
      }
      // The server's answer replaces what was shown, whatever its state: this is what it says now.
      const entries = { ...state.entries, [action.id]: { change: outcome.change, busy: null, notice } }
      return { ...state, entries }
    }
    case "failed": {
      const entry = state.entries[action.id]
      return entry === undefined ? state : { ...state, entries: { ...state.entries, [action.id]: { ...entry, busy: null, notice: { kind: "error", text: text(action.error) } } } }
    }
    case "dismiss_notice": {
      const entry = state.entries[action.id]
      return entry === undefined || entry.notice === null ? state : { ...state, entries: { ...state.entries, [action.id]: { ...entry, notice: null } } }
    }
  }
}

/** How many Changes wait for the owner: pending, not past their expiry. */
export const pendingCount = (state: ChangesState, now: number): number =>
  state.inbox.filter((id) => { const change = state.entries[id]?.change; return change !== undefined && change.state === "pending" && !isExpired(change, now) }).length

/** The entry a card shows: the store's latest word, or the run view's own when the store has not seen it yet. */
export const entryFor = (state: ChangesState, change: ChangeView): ChangeEntry => state.entries[change.changeId] ?? { change, busy: null, notice: null }
