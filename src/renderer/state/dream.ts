// The Dream report card of an Agent's own conversation (design 2026-11-25-group-chat.md section 4): state and selectors, pure. Effects are in
// hooks/use-dream.ts. Everything drawn comes from the structured report (`DreamReportView`); nothing is read from model message text (design D9).
import { undecidedCandidates, type DreamCandidateView, type DreamReportView, type DreamSectionView } from "../../shared/group-memory.ts"

export interface DreamState {
  /** Which Agent the state is about (`bot\0owner\0agent`): another Agent starts from nothing. */
  key: string
  status: "idle" | "loading" | "ready" | "failed"
  report: DreamReportView | null
  error: string | null
  /** A decision is on its way. */
  busy: boolean
  /** The engine's refusal of one candidate's decision, in words. */
  notes: Record<string, string>
  /** The owner decided something on THIS report in this window: the card stays to show how it went (probation, confirmed) until it is closed. */
  touched: boolean
  /** The card was closed after deciding: it comes back with the next report. */
  closed: boolean
  /** Group ids whose candidates are listed in full ("Review"). */
  expanded: string[]
  /** What the owner set for "May be used in groups" on a confirmed entry in this window, by entry id (the report does not carry it). */
  shareable: Record<string, string | null>
  shareErrors: Record<string, string>
}

export const emptyDream = (key = ""): DreamState => ({ key, status: "idle", report: null, error: null, busy: false, notes: {}, touched: false, closed: false, expanded: [], shareable: {}, shareErrors: {} })

export type DreamAction =
  | { type: "reset"; key: string }
  | { type: "loading"; key: string }
  | { type: "loaded"; key: string; report: DreamReportView | null }
  | { type: "failed"; key: string; error: string }
  | { type: "busy"; key: string; busy: boolean }
  | { type: "decided"; key: string; report: DreamReportView | null; results: ReadonlyArray<{ candidateId: string; ok: boolean; error?: string | undefined }> }
  | { type: "refused"; key: string; error: string }
  | { type: "toggle"; groupId: string }
  | { type: "close" }
  | { type: "shared"; entryId: string; shareable: string | null }
  | { type: "share_failed"; entryId: string; error: string }

export function dreamReducer(state: DreamState, action: DreamAction): DreamState {
  if (action.type === "reset") return action.key === state.key ? state : emptyDream(action.key)
  if (action.type === "toggle") return { ...state, expanded: state.expanded.includes(action.groupId) ? state.expanded.filter((id) => id !== action.groupId) : [...state.expanded, action.groupId] }
  if (action.type === "close") return { ...state, closed: true }
  if (action.type === "shared") { const { [action.entryId]: _gone, ...shareErrors } = state.shareErrors; return { ...state, shareable: { ...state.shareable, [action.entryId]: action.shareable }, shareErrors } }
  if (action.type === "share_failed") return { ...state, shareErrors: { ...state.shareErrors, [action.entryId]: action.error } }
  // Everything below answers a read or a call made for one Agent: an answer for another Agent (the owner moved on) is dropped.
  if (action.key !== state.key) return state
  switch (action.type) {
    case "loading": return state.status === "idle" || state.status === "failed" ? { ...state, status: "loading", error: null } : state
    case "loaded": {
      // A new report is a new morning: what was decided and closed belongs to the old one.
      const fresh = action.report?.reportId !== state.report?.reportId
      return { ...state, status: "ready", report: action.report, error: null, ...(fresh ? { touched: false, closed: false, notes: {}, expanded: [] } : {}) }
    }
    case "failed": return { ...state, status: state.report === null ? "failed" : "ready", error: action.error }
    case "busy": return { ...state, busy: action.busy }
    case "decided": {
      const notes: Record<string, string> = {}
      for (const result of action.results) if (!result.ok && result.error !== undefined) notes[result.candidateId] = result.error
      return { ...state, busy: false, error: null, notes, report: action.report ?? state.report, touched: state.touched || action.results.some((result) => result.ok) }
    }
    case "refused": return { ...state, busy: false, error: action.error }
  }
}

export interface DreamRow { section: DreamSectionView; waiting: DreamCandidateView[]; settled: DreamCandidateView[] }

/**
 * The groups the card speaks of: those with something still waiting for the owner; and, once the owner has decided on this report in this window
 * (until the card is closed), those with something decided, so that "on probation" and "confirmed" can be seen and acted on.
 */
export function dreamRows(state: DreamState): DreamRow[] {
  const report = state.report
  if (report === null) return []
  const waitingIds = new Set(undecidedCandidates(report).map((item) => item.candidate.candidateId))
  return report.sections.flatMap((section): DreamRow[] => {
    const waiting = section.candidates.filter((candidate) => waitingIds.has(candidate.candidateId))
    const settled = section.candidates.filter((candidate) => candidate.state !== "proposed")
    if (waiting.length > 0) return [{ section, waiting, settled }]
    return state.touched && !state.closed && settled.length > 0 ? [{ section, waiting, settled }] : []
  })
}

/** The card is drawn when a group has something waiting, or the owner is looking at how a decision went. */
export const dreamVisible = (state: DreamState): boolean => dreamRows(state).length > 0
