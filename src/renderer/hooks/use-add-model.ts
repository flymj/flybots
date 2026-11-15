// The effects of the Add a model dialog: the IPC calls. The state machine is in state/add-model.ts; the key is collected by the
// secure-input window the main process opens, never here.
import { useCallback, useReducer, useRef } from "react"
import type { ModelAddedView, SecureEndedView } from "../../shared/model.ts"
import { addModelReducer, valuesOf, type AddModelOrigin, type AddModelState } from "../state/add-model.ts"

export function useAddModel(options: { onAdded(model: ModelAddedView | null, origin: AddModelOrigin): void }) {
  const [dialog, dispatch] = useReducer(addModelReducer, null)
  const latest = useRef<AddModelState>(null)
  latest.current = dialog
  /** The Change this hook made and who asked: kept past closing the dialog, so a model that is added afterwards still reaches its opener. */
  const pending = useRef<{ changeId: string; origin: AddModelOrigin } | null>(null)
  const opts = useRef(options)
  opts.current = options

  const open = useCallback(async (botId: string, origin: AddModelOrigin) => {
    dispatch({ type: "open", botId, origin })
    const r = await window.flybots.modelSpec(botId)
    dispatch(r.ok ? { type: "spec_loaded", outcome: r.value } : { type: "spec_failed", error: r.error })
  }, [])

  const submit = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "form") return
    dispatch({ type: "submit" })
    const r = await window.flybots.addModel(state.botId, valuesOf(state))
    if (r.ok && r.value.status === "awaiting_key") pending.current = { changeId: r.value.changeId, origin: state.origin }
    dispatch(r.ok ? { type: "submitted", outcome: r.value } : { type: "submit_failed", error: r.error })
  }, [])

  /** The secure window ended for a Change: the dialog that made it learns how, and its opener learns when a model was added. */
  const secureEnded = useCallback((ended: SecureEndedView) => {
    dispatch({ type: "secure_ended", ended })
    const mine = pending.current
    if (mine === null || mine.changeId !== ended.changeId) return
    pending.current = null
    if (ended.status === "applied") opts.current.onAdded(ended.model ?? null, mine.origin)
  }, [])

  return { dialog, dispatch, open, submit, secureEnded, close: () => dispatch({ type: "close" }) }
}
