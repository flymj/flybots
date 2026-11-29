// The effects of the two bundle dialogs: the IPC calls, and dropping the main process's copy of a chosen file when the
// dialog closes. The state machines are in state/bundles.ts.
import { useCallback, useReducer, useRef } from "react"
import type { BundleImportView } from "../../shared/model.ts"
import { exportReducer, importReducer, pendingHandle, type ExportDialog, type ImportState } from "../state/bundles.ts"

export function useBundles(options: { onImported(result: BundleImportView, botId: string, navigation: number): void }) {
  const [exporting, dispatchExport] = useReducer(exportReducer, null)
  const [importing, dispatchImport] = useReducer(importReducer, null)
  // The latest import state, readable from callbacks that outlive a render.
  const latest = useRef<ImportState>(null)
  latest.current = importing
  const onImported = useRef(options.onImported)
  onImported.current = options.onImported

  const openExport = useCallback((botId: string, agent: ExportDialog["agent"]) => dispatchExport({ type: "open", botId, agent }), [])

  const saveExport = useCallback(async (dialog: ExportDialog) => {
    dispatchExport({ type: "saving" })
    const r = await window.flybots.exportAgent({ botId: dialog.botId, agent: { ownerAccountId: dialog.agent.ownerAccountId, agentId: dialog.agent.agentId }, memory: dialog.memory, knowledge: dialog.knowledge })
    if (r.ok) dispatchExport({ type: "result", outcome: r.value }); else dispatchExport({ type: "failed", error: r.error })
  }, [])

  const importNavigation = useRef(0)
  const startImport = useCallback(async (botId: string, navigation = importNavigation.current) => {
    importNavigation.current = navigation
    dispatchImport({ type: "start", botId })
    const r = await window.flybots.importPreview(botId)
    if (r.ok) dispatchImport({ type: "previewed", outcome: r.value }); else dispatchImport({ type: "preview_failed", error: r.error })
  }, [])

  const confirmImport = useCallback(async () => {
    const state = latest.current
    if (state === null || state.step !== "plan" || state.file === null) return
    const { handle, plan } = state.file
    const navigation = importNavigation.current
    dispatchImport({ type: "confirming" })
    const r = await window.flybots.importConfirm(handle, plan.confirm)
    if (!r.ok) { dispatchImport({ type: "confirm_failed", error: r.error }); return }
    dispatchImport({ type: "confirmed", outcome: r.value })
    if (r.value.status === "imported") onImported.current(r.value.result, state.botId, navigation)
  }, [])

  /** Closing drops the file main still holds for a plan that was never confirmed. */
  const closeImport = useCallback(() => {
    const handle = pendingHandle(latest.current)
    if (handle !== null) void window.flybots.importCancel(handle)
    dispatchImport({ type: "close" })
  }, [])

  return { exporting, importing, openExport, saveExport, closeExport: () => dispatchExport({ type: "close" }), dispatchExport, startImport, confirmImport, closeImport }
}
