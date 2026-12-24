// The state of files waiting in a composer, how far their upload is, and how a message's pictures are laid out. Pure: the effects (IPC calls, the progress
// subscription) are in hooks/use-staging.ts. The page only ever holds handles, names, sizes and words.
import { formatBytes, type StageResultView, type StagedView, type UploadProgressView } from "../../shared/attachments.ts"

export interface StagingState { staged: StagedView[]; problems: string[]; busy: boolean }
export const emptyStaging: StagingState = { staged: [], problems: [], busy: false }

export type StagingAction =
  | { type: "busy"; busy: boolean }
  | { type: "added"; result: StageResultView }
  | { type: "listed"; staged: StagedView[] }
  | { type: "updated"; view: StagedView }
  | { type: "removed"; handle: string }
  | { type: "problem"; text: string }
  /** The submitted handles leave the composer; main or the group's retry owns them now. */
  | { type: "handed_over"; handles: readonly string[]; clearProblems: boolean }
  | { type: "dismiss_problems" }

export function stagingReducer(state: StagingState, action: StagingAction): StagingState {
  switch (action.type) {
    case "busy": return state.busy === action.busy ? state : { ...state, busy: action.busy }
    case "added": {
      const known = new Set(state.staged.map((item) => item.handle))
      return { ...state, staged: [...state.staged, ...action.result.staged.filter((item) => !known.has(item.handle))], problems: action.result.problems }
    }
    case "listed": {
      const merged = new Map(action.staged.map(file => [file.handle, file]))
      for (const file of state.staged) merged.set(file.handle, file)
      return { ...state, staged: [...merged.values()] }
    }
    case "updated": return { ...state, staged: state.staged.map((item) => (item.handle === action.view.handle ? action.view : item)) }
    case "removed": return { ...state, staged: state.staged.filter((item) => item.handle !== action.handle) }
    case "problem": return { ...state, problems: [action.text] }
    case "handed_over": return {
      ...state, staged: state.staged.filter(file => !action.handles.includes(file.handle)),
      problems: action.clearProblems ? [] : state.problems,
    }
    case "dismiss_problems": return state.problems.length === 0 ? state : { ...state, problems: [] }
  }
}

export type ProgressMap = Readonly<Record<string, { sent: number; total: number }>>
export const progressReducer = (map: ProgressMap, view: UploadProgressView): ProgressMap => {
  if (view.total <= 0 || view.sent < 0) return map
  const next = { ...map, [view.handle]: { sent: Math.min(view.sent, view.total), total: view.total } }
  const handles = Object.keys(next)
  // Bounded: a long session does not accumulate every file it ever sent.
  if (handles.length > 200) delete next[handles[0]!]
  return next
}
export const progressWords = (progress: { sent: number; total: number } | undefined): string | null => (progress === undefined ? null : progress.sent >= progress.total ? "Sent" : `${formatBytes(progress.sent)} of ${formatBytes(progress.total)}`)

/** The picture grid of one message: 1 to 4 tiles, the last one carrying "+N" when there are more than four. */
export interface PictureGrid { layout: 1 | 2 | 3 | 4; tiles: number[]; more: number }
export function pictureGrid(count: number): PictureGrid | null {
  if (!Number.isSafeInteger(count) || count < 1) return null
  const shown = Math.min(count, 4)
  return { layout: shown as 1 | 2 | 3 | 4, tiles: Array.from({ length: shown }, (_, i) => i), more: count - shown }
}

/** What stands for "Save all" of these files among the handles being worked on. */
export const saveAllKey = (handles: readonly string[]): string => `all:${handles.join(",")}`

/** Who may remove a file from a group: the one who posted it, and an admin (the engine decides; this only decides whether the control is offered). */
export const mayRemoveFile = (input: { mine: boolean; admin: boolean }): boolean => input.mine || input.admin

/** A short line about what a person did with a file, for the quiet line under the timeline. */
export interface FileNote { tone: "ok" | "warn"; text: string }
