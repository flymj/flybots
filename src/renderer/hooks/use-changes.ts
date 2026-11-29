import { useCallback, useEffect, useRef } from "react"
import type { ChangeView, PlacedView } from "../../shared/model.ts"
import type { ChangeCardActions } from "../components/ChangeCard.tsx"
import type { ChangesAction } from "../state/changes.ts"

const FOCUS_REFRESH_MIN_MS = 5_000

/**
 * The inbox of Changes and the card's two calls. The inbox is read when the bot is selected, when the window gains focus
 * (at most every few seconds), after a run that reported Changes, and on request: there is no timer polling the server.
 * `supported` is false for an A2A bot and for a server without `changes`: nothing is called then.
 */
export function useChanges(options: { botId: string | null; supported: boolean; /** The server takes owner-typed values in the secure-input window (`changeFields`): the card then offers it. */ secure?: boolean; dispatch(action: ChangesAction): void; /** A decision came back from the server (whatever it was). */ onDecided?(change: ChangeView): void; /** "Create on <machine>" created an Agent on another machine: select it and open its setup conversation. */ onPlaced?(placed: PlacedView, navigation: number | undefined): void; navigation?(): number }): { refresh(): Promise<void>; actions: ChangeCardActions } {
  const { botId, supported, secure, dispatch, onDecided, onPlaced } = options
  const last = useRef(0)
  const refresh = useCallback(async (): Promise<void> => {
    if (botId === null || !supported) return
    last.current = Date.now()
    dispatch({ type: "inbox_loading" })
    const r = await window.flybots.changes(botId)
    dispatch(r.ok ? { type: "inbox_loaded", changes: r.value } : { type: "inbox_failed", error: r.error })
  }, [botId, supported, dispatch])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (!supported) return
    const onFocus = (): void => { if (Date.now() - last.current >= FOCUS_REFRESH_MIN_MS) void refresh() }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [supported, refresh])

  const actions: ChangeCardActions = {
    decide: (entry, decision, where) => {
      if (botId === null) return
      const id = entry.change.changeId
      const intent = options.navigation?.()
      dispatch({ type: "busy", id, action: decision })
      // The digest is the one this card showed: if the Change was re-frozen since, the server refuses and the outcome carries the new one.
      void window.flybots.decideChange(botId, id, { decision, digest: entry.change.digest, ...(where === undefined ? {} : { where }) }).then((r) => {
        if (r.ok) { dispatch({ type: "outcome", id, outcome: r.value }); onDecided?.(r.value.change); if (r.value.status === "placed") onPlaced?.(r.value.placed, intent) }
        else { dispatch({ type: "failed", id, error: r.error }); if (r.error.code === "not_found") void refresh() }
      })
    },
    undo: (entry) => {
      if (botId === null) return
      const id = entry.change.changeId
      dispatch({ type: "busy", id, action: "undo" })
      void window.flybots.undoChange(botId, id).then((r) => {
        if (r.ok) dispatch({ type: "outcome", id, outcome: r.value })
        else { dispatch({ type: "failed", id, error: r.error }); if (r.error.code === "not_found") void refresh() }
      })
    },
    dismissNotice: (entry) => dispatch({ type: "dismiss_notice", id: entry.change.changeId }),
    ...(secure === true ? {
      openSecure: (entry) => {
        if (botId === null) return
        const id = entry.change.changeId
        void window.flybots.openSecureInput(botId, id).then((r) => {
          if (!r.ok) { dispatch({ type: "failed", id, error: r.error }); if (r.error.code === "not_found") void refresh() } else if (r.value.status === "busy") dispatch({ type: "failed", id, error: { code: "busy", message: r.value.message } })
        })
      },
    } : {}),
  }
  return { refresh, actions }
}
