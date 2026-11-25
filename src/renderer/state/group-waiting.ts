// What the group view holds for the turns parked for its owner (the approval dock and the question): one entry per waiting grant, read
// from main (`groups.waiting.get`), decided through `groups.waiting.decide` / `reply`. Pure: the effects are in hooks/use-group-waiting.ts.
import type { AgentTarget } from "../../shared/ipc.ts"
import type { GroupWaitingView } from "../../shared/groups.ts"
import type { IpcError } from "../../shared/model.ts"
import type { WaitingTurn } from "./groups.ts"

export interface WaitEntry {
  status: "loading" | "ready" | "failed"
  view?: GroupWaitingView
  /** A decision or an answer is on its way. */
  busy: boolean
  /** What went wrong, shown on the entry (a read that failed, a decision the engine refused). */
  error?: IpcError
  /** The decision was sent and the turn has not ended or moved on yet. */
  sent: boolean
}
export type WaitEntries = Record<number, WaitEntry>

export type WaitAction =
  | { type: "loading"; grantSeq: number }
  | { type: "view"; grantSeq: number; view: GroupWaitingView }
  | { type: "failed"; grantSeq: number; error: IpcError }
  | { type: "busy"; grantSeq: number; busy: boolean }
  /** A decision or answer was refused: keep the view, show the sentence. */
  | { type: "refused"; grantSeq: number; error: IpcError }
  /** Keep only the entries of these grants (a turn that ended is gone). */
  | { type: "prune"; grants: readonly number[] }

export function waitReducer(entries: WaitEntries, action: WaitAction): WaitEntries {
  switch (action.type) {
    case "loading": return entries[action.grantSeq] === undefined ? { ...entries, [action.grantSeq]: { status: "loading", busy: false, sent: false } } : entries
    case "view": {
      const sent = action.view.kind === "approval" ? action.view.approvals.length === 0 : action.view.question === null
      return { ...entries, [action.grantSeq]: { status: "ready", view: action.view, busy: false, sent } }
    }
    case "failed": return { ...entries, [action.grantSeq]: { status: "failed", error: action.error, busy: false, sent: false } }
    case "busy": { const known = entries[action.grantSeq]; return known === undefined ? entries : { ...entries, [action.grantSeq]: { ...known, busy: action.busy } } }
    case "refused": { const known = entries[action.grantSeq]; return known === undefined ? entries : { ...entries, [action.grantSeq]: { ...known, busy: false, error: action.error } } }
    case "prune": return Object.fromEntries(Object.entries(entries).filter(([key]) => action.grants.includes(Number(key)))) as WaitEntries
  }
}

/** What the dock shows for one wait. */
export type DockRow =
  | { kind: "loading"; wait: WaitingTurn }
  | { kind: "approval"; wait: WaitingTurn; entry: WaitEntry }
  | { kind: "question"; wait: WaitingTurn; entry: WaitEntry; text: string }
  | { kind: "sent"; wait: WaitingTurn; entry: WaitEntry }
  | { kind: "failed"; wait: WaitingTurn; entry: WaitEntry }

/**
 * The rows of the dock, in grant order. An approval is shown (a loading row until read); once the engine reports nothing left to decide, a quiet
 * "sent" row stays until the turn ends. A question shows its text from the run. A read that failed shows its sentence.
 */
export function dockRows(waits: readonly WaitingTurn[], entries: WaitEntries): DockRow[] {
  return [...waits].sort((a, b) => a.grantSeq - b.grantSeq).map((wait): DockRow => {
    const entry = entries[wait.grantSeq]
    if (entry === undefined || entry.status === "loading") return { kind: "loading", wait }
    if (entry.status === "failed") return { kind: "failed", wait, entry }
    if (entry.sent) return { kind: "sent", wait, entry }
    return wait.kind === "input" ? { kind: "question", wait, entry, text: entry.view?.question ?? "" } : { kind: "approval", wait, entry }
  })
}

export const waitRef = (wait: WaitingTurn): { agent: AgentTarget; grantSeq: number } => ({ agent: wait.agent, grantSeq: wait.grantSeq })
