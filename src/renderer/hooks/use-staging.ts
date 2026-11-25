// Files waiting in one composer (a group's, or an ordinary conversation's): choose, paste, drop, remove, mark private, and how far each upload is.
// Everything is a call to the main process; the page keeps handles and words. Switching conversation drops what was not sent.
import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import type { StageResultView, StagedView } from "../../shared/attachments.ts"
import type { Result } from "../../shared/model.ts"
import { emptyStaging, progressReducer, stagingReducer, type ProgressMap } from "../state/attachments.ts"

export interface Staging {
  staged: StagedView[]
  problems: string[]
  busy: boolean
  progress: ProgressMap
  choose(): Promise<void>
  paste(): Promise<void>
  drop(files: ReadonlyArray<{ readonly name: string }>): Promise<void>
  remove(handle: string): void
  setPrivate(handle: string, value: boolean): void
  dismissProblems(): void
  /** The message was handed over: the composer empties; the staged files are dropped by the main process once the post is accepted. Returns what was staged. */
  handOver(): StagedView[]
}

/** `scope`: `group:<groupId>` or `run:<conversationId>`; null: nothing can be attached here. */
export function useStaging(scope: string | null): Staging {
  const [state, dispatch] = useReducer(stagingReducer, emptyStaging)
  const [progress, setProgress] = useState<ProgressMap>({})
  const live = useRef(state)
  live.current = state
  const scopeRef = useRef(scope)
  scopeRef.current = scope

  useEffect(() => window.flybots.onAttachProgress((view) => setProgress((map) => progressReducer(map, view))), [])
  // What is still in the composer when it goes (another conversation was opened) is dropped, one by one: files already handed over keep waiting for their post.
  useEffect(() => {
    if (scope === null) return
    let mounted = true
    void window.flybots.attachList(scope).then((result) => { if (mounted && result.ok) dispatch({ type: "listed", staged: result.value }) })
    return () => { mounted = false; for (const item of live.current.staged) void window.flybots.attachRemove(item.handle) }
  }, [scope])

  const take = useCallback(async (call: () => Promise<Result<StageResultView>>): Promise<void> => {
    if (scopeRef.current === null) return
    dispatch({ type: "busy", busy: true })
    try {
      const result = await call()
      if (result.ok) { if (result.value.cancelled !== true) dispatch({ type: "added", result: result.value }) }
      else dispatch({ type: "problem", text: result.error.message })
    } finally { dispatch({ type: "busy", busy: false }) }
  }, [])
  const choose = useCallback(() => take(() => window.flybots.attachChoose(scopeRef.current!)), [take])
  const paste = useCallback(() => take(() => window.flybots.attachPaste(scopeRef.current!)), [take])
  const drop = useCallback((files: ReadonlyArray<{ readonly name: string }>) => take(() => window.flybots.attachDrop(scopeRef.current!, files)), [take])
  const remove = useCallback((handle: string) => { dispatch({ type: "removed", handle }); void window.flybots.attachRemove(handle) }, [])
  const setPrivate = useCallback((handle: string, value: boolean) => {
    void window.flybots.attachPrivate(handle, value).then((result) => { if (result.ok) dispatch({ type: "updated", view: result.value }); else dispatch({ type: "problem", text: result.error.message }) })
  }, [])
  const dismissProblems = useCallback(() => dispatch({ type: "dismiss_problems" }), [])
  const handOver = useCallback((): StagedView[] => { const items = live.current.staged; dispatch({ type: "handed_over" }); return items }, [])
  return { staged: state.staged, problems: state.problems, busy: state.busy, progress, choose, paste, drop, remove, setPrivate, dismissProblems, handOver }
}
