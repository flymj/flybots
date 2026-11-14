// Electron entry point. Everything that needs the `electron` module lives here; the logic it wires together is plain
// TypeScript under src/main and src/shared (tested without Electron).
import { app, BrowserWindow, ipcMain, session, shell, type IpcMainInvokeEvent, type WebContents } from "electron"
import { CHANNELS, EVENT_STATUS_CHANGED, isTrustedSenderUrl, type InvokeChannel } from "../shared/ipc.ts"
import { createCore } from "./core.ts"
import { appPaths } from "./paths.ts"
import type { RunSink } from "./runs.ts"
import { readSettings, resolveDataDir } from "./settings.ts"

// A test or a second profile can point the app at its own user-data directory.
if (process.env.FLYBOTS_USER_DATA !== undefined && process.env.FLYBOTS_USER_DATA !== "") app.setPath("userData", process.env.FLYBOTS_USER_DATA)

// One instance per user: a second launch only brings the first window forward.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

const paths = appPaths(app.getAppPath())
let window: BrowserWindow | null = null
let quitting = false

const settings = readSettings(paths.settingsFile(app.getPath("userData")))
const dataDir = resolveDataDir(settings, process.env)
const core = createCore({
  sidecar: { binSetting: settings.voxloomBin, dataDir, env: process.env },
  appVersion: app.getVersion(),
  // Only http(s) URLs reach here (validated in src/shared/ipc.ts); the system browser opens them, never this app.
  openExternal: (url) => shell.openExternal(url),
  log: (message, error) => console.error(`[flybots] ${message}: ${error instanceof Error ? error.name : "error"}`),
})

/** What a run stream writes to: one renderer, gone when its WebContents is destroyed. */
function sinkFor(contents: WebContents): RunSink {
  return { send: (channel, message) => { if (contents.isDestroyed()) return false; contents.send(channel, message); return true } }
}
const sinks = new WeakMap<WebContents, RunSink>()

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 720, minHeight: 480, show: false, title: "Flybots",
    webPreferences: {
      preload: paths.preload,
      contextIsolation: true, // the page cannot reach the preload's or Electron's objects
      nodeIntegration: false, // the page has no `require`
      sandbox: true, // the renderer process runs in the Chromium sandbox
      webSecurity: true,
      spellcheck: false,
      allowRunningInsecureContent: false,
    },
  })
  const contents = win.webContents
  const sink = sinkFor(contents)
  sinks.set(contents, sink)
  // The page must not leave the app: no navigation, no new windows. http(s) links go to the system browser.
  contents.on("will-navigate", (event) => event.preventDefault())
  contents.on("will-redirect", (event) => event.preventDefault())
  contents.on("will-attach-webview", (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") void shell.openExternal(parsed.href)
    } catch { /* not a URL: ignored */ }
    return { action: "deny" }
  })
  win.once("ready-to-show", () => win.show())
  // A closed or reloaded renderer stops the streams it was listening to.
  contents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) core.runs.detach(sink) })
  win.on("closed", () => { core.runs.detach(sink); if (window === win) window = null })
  void win.loadFile(paths.rendererIndex)
  return win
}

function registerIpc(): void {
  for (const channel of Object.values(CHANNELS) as InvokeChannel[]) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, payload: unknown) => {
      // Only the app's own page may call: not a subframe, not another URL.
      if (!isTrustedSenderUrl(event.senderFrame?.url.split("#")[0], paths.rendererUrl) || event.senderFrame !== event.sender.mainFrame) {
        return { ok: false, error: { code: "not_granted", message: "This page may not call the app." } }
      }
      return core.handlers[channel](payload, { sink: sinks.get(event.sender) ?? sinkFor(event.sender) })
    })
  }
}

if (singleInstance) {
  app.on("second-instance", () => { if (window !== null) { if (window.isMinimized()) window.restore(); window.focus() } })

  void app.whenReady().then(() => {
    // The page asks for nothing: camera, notifications, clipboard-read and the rest are all refused.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    registerIpc()
    core.onStatus((status) => { for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(EVENT_STATUS_CHANGED, status) })
    window = createWindow()
    void core.start().catch((error) => console.error("[flybots] sidecar start failed", error instanceof Error ? error.name : "error"))
  })

  app.on("window-all-closed", () => app.quit())

  // Quit once the sidecar we started (if any) is stopped. An attached VoxLoom is left running.
  app.on("before-quit", (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void core.stop().finally(() => app.exit(0))
  })
}

