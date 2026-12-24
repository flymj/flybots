// The Change card's state and the inbox, as pure functions (tested without a DOM). A Change is shown from its structured
// fields only (design D9); the reducer holds what the server last said about each one and what the user is doing to it.
import type { ApprovalView, ChangeActionOutcome, ChangeView, IpcError, PlacementView, StandingScopeView } from "../../shared/model.ts"
import { standingClassDenied } from "../../shared/model.ts"
import { hasAnswer } from "./answer-stream.ts"
import { isTerminalTurn, type ChatState, type Turn } from "./chat.ts"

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
    case "failed": return { title: "Failed", next: "Nothing was changed. Ask the Agent again." }
    case "undone": return { title: "Undone", next: "The Agent is back to how it was before this change." }
    case "unknown": return { title: "In a state this version of Flybots does not know", next: "Ask the Agent again, or update Flybots." }
  }
}

/** Where the server cannot take the value in Flybots (no `changeFields`): the explanation stays, with the way out. */
export const NEEDS_INPUT_TEXT = "This Change needs a value that only you can type, and this VoxLoom cannot take it in Flybots (it needs Agent API 1.4.3: update it with voxloom update)."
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

// ---------------------------------------------------------------- standing approvals (design D5)

/** The exact scope the third action ("Approve & always allow this kind") would cover, or null when it must not be offered. */
export function standingOffer(change: ChangeView): StandingScopeView | null {
  if (change.state !== "pending" || change.fields.length > 0 || change.standingEligible !== true) return null
  const scope = change.standingScope
  return scope === undefined || standingClassDenied(scope.toolClass) ? null : scope
}

/** The same offer for a host approval; a console-only one, DWS physical gate, or external_send/destructive MCP call cannot become standing. */
export function approvalStandingOffer(item: ApprovalView): StandingScopeView | null {
  if (item.consoleOnly || item.standingEligible !== true) return null
  if (item.detail?.kind === "mcp_tool" && (item.detail.server === "dws" || item.detail.reason === "external_send" || item.detail.reason === "destructive")) return null
  const scope = item.standingScope
  return scope === undefined || standingClassDenied(scope.toolClass) ? null : scope
}

/** What the card says after the standing rule was created: the scope, and where it is undone. */
export const standingCreatedText = (scope: StandingScopeView): string =>
  `From now on, ${scope.toolClass} for ${scope.agentName ?? scope.agentId} is approved automatically. Revoke it any time in Settings → Standing approvals.`
/** What it says when the rule could not be created: the change itself was approved, and the way out. */
export const standingFailedText = (message: string): string =>
  `This one was approved, but the always-allow rule was not created: ${message} Approve each one for now, or try again.`

// ---------------------------------------------------------------- placement (a proposal to create an Agent on a named machine)

/**
 * What the card offers for a proposal that names a machine. `there`: another machine Flybots runs (primary "Create on <machine>", and
 * "Create here instead"). `unknown`: no such machine ("Create here instead" and Reject). null: no machine is named, or it is this one:
 * the card is the ordinary one.
 */
export type PlacementChoice = { kind: "there"; machine: string } | { kind: "unknown"; name: string }
export function placementChoice(placement: PlacementView | undefined): PlacementChoice | null {
  if (placement === undefined || placement.target === "here") return null
  return placement.target === "unknown" ? { kind: "unknown", name: placement.name } : { kind: "there", machine: placement.target.name }
}
/** What the card says about it, in words (the Agent's name is the proposer's, when the card knows it). */
export function placementSentence(choice: PlacementChoice, agentName?: string): string {
  const who = agentName === undefined || agentName === "" ? "The Agent" : agentName
  return choice.kind === "there"
    ? `${who} asked to create this Agent on ${choice.machine}.`
    : `${who} asked to create this Agent on “${choice.name}”, but Flybots runs no machine by that name. You can create it here instead, or reject it.`
}
/** After "Create on <machine>": where the Agent is, and what is left to do. */
export const placedText = (machine: string, rejected: boolean, message?: string): string =>
  rejected ? `Created on ${machine}. It is in that machine's Agent list; its setup conversation is open.` : (message ?? `Created on ${machine}, but the request here is still waiting; reject it.`)

// ---------------------------------------------------------------- opening the secure window without a click

/**
 * The Change whose secure window should open now, or null: one of a run in this conversation that is still waiting for the answer.
 * `opened` holds those it was opened for already, so closing the window is respected and the card is the way back.
 */
export function changeToOpen(turns: readonly Turn[], opened: ReadonlySet<string>, now: number): ChangeView | null {
  return turns.filter((turn) => !isTerminalTurn(turn.status)).flatMap((turn) => turn.run?.changes ?? [])
    .find((change) => change.opensInput === true && !opened.has(change.changeId) && cardKind(change, now) === "needs_input") ?? null
}

// ---------------------------------------------------------------- state

export type ChangeBusy = "approve" | "reject" | "approve_always" | "undo"
export type ChangeNotice = { kind: "digest_changed" | "moved" | "error" | "standing" | "standing_failed" | "placed" | "placed_incomplete"; text: string }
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
      // approve_always: say what creating the standing rule did (design D5). A failure never hides the applied Change.
      if (outcome.status === "done" && outcome.standing !== undefined) {
        notice = outcome.standing.status === "created"
          ? { kind: "standing", text: standingCreatedText(outcome.standing.scope) }
          : { kind: "standing_failed", text: standingFailedText(outcome.standing.message) }
      }
      if (outcome.status === "placed") {
        notice = outcome.placed.rejected
          ? { kind: "placed", text: placedText(outcome.placed.machine, true) }
          : { kind: "placed_incomplete", text: placedText(outcome.placed.machine, false, outcome.placed.message) }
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

// ---------------------------------------------------------------- what waits for the reader

/** One thing a conversation waits on the reader for: a run paused on approvals, or a Change that asks to be confirmed or given a value. */
export type PendingAsk = { kind: "approval"; turn: Turn; /** Approvals of the run that are Changes with a card of their own. */ asChanges: ReadonlySet<string> } | { kind: "change"; entry: ChangeEntry }

/**
 * Whether a turn's pending Changes should be shown to the reader yet.
 * Unlike a blocking host approval (`turn.status === "waiting_approval"`), a Change is non-blocking: the Agent
 * proposes it mid-turn and writes its explanation (for example, what format to paste into the secure window) in
 * the remainder of the same turn. Holding pending Changes while the turn is still starting or running — or while
 * a finished run's stream has not yet delivered its reply text — ensures the reader sees the Agent's message
 * before the approval dock or card pops up.
 */
export function turnReadyForPendingChanges(turn: Turn): boolean {
  if (turn.status === "starting" || turn.status === "running") return false
  if (isTerminalTurn(turn.status) && !turn.streamEnded && Boolean(turn.run?.resultText) && !hasAnswer(turn.answer)) return false
  return true
}

/**
 * Everything the conversation waits on the reader for, oldest first: this is what the dock above the composer shows, so the
 * history holds no card. `changes` is null where the window has no Changes (an A2A bot, quick ask).
 */
export function pendingAsks(chat: ChatState, changes: ChangesState | null, now: number): PendingAsk[] {
  const asks: PendingAsk[] = []
  const seen = new Set<string>()
  for (const turn of chat.turns) {
    const asChanges = new Set<string>()
    if (turn.status === "waiting_approval") asks.push({ kind: "approval", turn, asChanges })
    if (changes === null || !turnReadyForPendingChanges(turn)) continue
    for (const change of turn.run?.changes ?? []) {
      if (seen.has(change.changeId)) continue
      seen.add(change.changeId)
      const entry = entryFor(changes, change)
      if (needsAnswer(cardKind(entry.change, now))) { asks.push({ kind: "change", entry }); asChanges.add(change.changeId) }
    }
  }
  return asks
}

/** A run that waits only for its Changes asks nothing beyond them: their cards are the question. */
export const onlyChanges = (approvals: readonly { approvalId: string }[], asChanges: ReadonlySet<string>): boolean => approvals.length > 0 && approvals.every((item) => asChanges.has(item.approvalId))
