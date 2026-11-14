// Runs in the sandboxed preload context and exposes a small typed API as `window.flybots`. It adds no logic of its own
// beyond picking channel names: the main process validates everything again, because anything in the renderer can call
// `ipcRenderer` through this bridge with arbitrary values.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"
import { CHANNELS, EVENT_STATUS_CHANGED, OPAQUE_ID, runChannel, type FlybotsApi, type InvokeChannel } from "../shared/ipc.ts"
import type { AppStatus, Result, RunStreamMessage } from "../shared/model.ts"

const call = <T>(channel: InvokeChannel, payload?: unknown): Promise<Result<T>> =>
  ipcRenderer.invoke(channel, payload).catch(() => ({ ok: false, error: { code: "unavailable", message: "The app's main process did not answer." } }))

const api: FlybotsApi = {
  status: () => call(CHANNELS.appStatus),
  bots: () => call(CHANNELS.botsList),
  agents: (botId) => call(CHANNELS.agentsList, { botId }),
  conversations: (botId) => call(CHANNELS.conversationsList, { botId }),
  conversationRuns: (botId, conversationId) => call(CHANNELS.conversationsRuns, { botId, conversationId }),
  startRun: (botId, input) => call(CHANNELS.runsStart, { botId, ...input }),
  getRun: (botId, runId) => call(CHANNELS.runsGet, { botId, runId }),
  attachRun: (botId, runId) => call(CHANNELS.runsAttach, { botId, runId }),
  reply: (botId, runId, input) => call(CHANNELS.runsReply, { botId, runId, ...input }),
  approve: (botId, runId, approvalId, input) => call(CHANNELS.runsApprove, { botId, runId, approvalId, ...input }),
  cancel: (botId, runId) => call(CHANNELS.runsCancel, { botId, runId }),
  openExternal: (url) => call(CHANNELS.openExternal, { url }),
  openConsole: () => call(CHANNELS.openConsole),
  retrySidecar: () => call(CHANNELS.sidecarRetry),
  onStatus(listener) {
    const wrapped = (_event: IpcRendererEvent, status: AppStatus): void => listener(status)
    ipcRenderer.on(EVENT_STATUS_CHANGED, wrapped)
    return () => { ipcRenderer.removeListener(EVENT_STATUS_CHANGED, wrapped) }
  },
  onRun(runId, listener) {
    // The page chooses the run id, so it may only name a channel of the run-id shape, never an arbitrary one.
    if (!OPAQUE_ID.test(runId)) return () => undefined
    const channel = runChannel(runId)
    const wrapped = (_event: IpcRendererEvent, message: RunStreamMessage): void => listener(message)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  },
}

contextBridge.exposeInMainWorld("flybots", api)
