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
  const creating = useRef(false)

  const requestModel = useCallback(async (target: { botId: string; origin: AddModelOrigin }, send: () => ReturnType<typeof window.flybots.addModel>) => {
    try {
      const r = await send()
      if (r.ok && r.value.status === "awaiting_key") pending.current = { changeId: r.value.changeId, origin: target.origin }
      dispatch(r.ok ? { type: "submitted", outcome: r.value } : { type: "submit_failed", error: r.error })
    } catch {
      dispatch({ type: "submit_failed", error: { code: "unavailable", message: "Could not start model setup. Check that VoxLoom is running and try again." } })
    } finally {
      creating.current = false
    }
  }, [])

  const openTOne = useCallback((botId: string, origin: AddModelOrigin) => {
    if (creating.current || pending.current !== null) return
    creating.current = true
    dispatch({ type: "open", botId, origin, preset: "t-one" })
    void requestModel({ botId, origin }, () => window.flybots.connectTOne(botId))
  }, [requestModel])

  const open = useCallback(async (botId: string, origin: AddModelOrigin) => {
    dispatch({ type: "open", botId, origin })
    const r = await window.flybots.modelSpec(botId)
    dispatch(r.ok ? { type: "spec_loaded", outcome: r.value } : { type: "spec_failed", error: r.error })
  }, [])

  const submit = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "form" || creating.current) return
    creating.current = true
    dispatch({ type: "submit" })
    await requestModel(state, () => state.preset === "t-one" ? window.flybots.connectTOne(state.botId) : window.flybots.addModel(state.botId, valuesOf(state)))
  }, [requestModel])

  /** The secure window ended for a Change: the dialog that made it learns how, and its opener learns when a model was added. Returns true if it belonged to this hook. */
  const secureEnded = useCallback((ended: SecureEndedView): boolean => {
    dispatch({ type: "secure_ended", ended })
    const mine = pending.current
    if (mine === null || mine.changeId !== ended.changeId) return false
    pending.current = null
    if (ended.status === "applied") opts.current.onAdded(ended.model ?? null, mine.origin)
    return true
  }, [])

  return { dialog, dispatch, open, openTOne, submit, secureEnded, close: () => dispatch({ type: "close" }) }
}
