// Electron entry point. Everything that needs the `electron` module lives here; the logic it wires together is plain
// TypeScript under src/main and src/shared (tested without Electron): settings, keys, bots, shortcut rules, tray model.
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from "electron"
import { readFileSync } from "node:fs"
import { CHANNELS, EVENT_OPEN_CONVERSATION, EVENT_QUICK_SHOWN, EVENT_STATUS_CHANGED, surfaceOfUrl, type InvokeChannel } from "../shared/ipc.ts"
import type { OpenTarget } from "../shared/model.ts"
import { createCore, type Core } from "./core.ts"
import type { DesktopHooks } from "./desktop.ts"
import { BotKeyStore, type SafeStorageLike } from "./key-store.ts"
import { appPaths } from "./paths.ts"
import { clampQuickHeight, QUICK_MIN_HEIGHT, QUICK_WIDTH, quickBounds } from "./quick-window.ts"
import type { RunSink } from "./runs.ts"
import { denyNavigation, secureWebPreferences } from "./secure-window.ts"
import { effectiveShortcut, fileSettingsIo, readSettings, resolveDataDir } from "./settings.ts"
import { ShortcutManager } from "./shortcut.ts"
import { closeDecision, trayMenuModel, trayTooltip, type TrayAction } from "./tray-model.ts"

// A test or a second profile can point the app at its own user-data directory.
if (process.env.FLYBOTS_USER_DATA !== undefined && process.env.FLYBOTS_USER_DATA !== "") app.setPath("userData", process.env.FLYBOTS_USER_DATA)

// One instance per user: a second launch only brings the first window forward.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

const paths = appPaths(app.getAppPath())
const userData = app.getPath("userData")
let mainWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

const settingsFile = paths.settingsFile(userData)
const settings = readSettings(settingsFile)
const dataDir = resolveDataDir(settings, process.env)

/** Electron's safeStorage, except that Linux's plain-text fallback ("basic_text", no keyring) does not count as secure. */
const secureStorage: SafeStorageLike = {
  isEncryptionAvailable: () => {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text") return false
    return true
  },
  encryptString: (plain) => safeStorage.encryptString(plain),
  decryptString: (cipher) => safeStorage.decryptString(cipher),
}

const openExternal = (url: string): void => { void shell.openExternal(url) }

// ---------------------------------------------------------------- the desktop shell the handlers talk to

const shortcuts = new ShortcutManager(
  { register: (accelerator, callback) => globalShortcut.register(accelerator, callback), unregister: (accelerator) => globalShortcut.unregister(accelerator) },
  () => toggleQuick(),
  () => core.refreshStatus(),
)

const desktop: DesktopHooks = {
  shortcut: () => shortcuts.status,
  applyShortcut: (accelerator) => shortcuts.apply(accelerator),
  hideQuick: () => hideQuick(),
  resizeQuick: (height) => resizeQuick(height),
  showMain: () => { showMain(); hideQuick() },
  openInFlybots: (target) => openInFlybots(target),
  async confirmBinaryChange(path) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: ["Use this binary", "Cancel"], defaultId: 1, cancelId: 1, title: "Change the VoxLoom binary", message: "Flybots will start this program the next time it launches:", detail: path }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
}

const core: Core = createCore({
  sidecar: { binSetting: settings.voxloomBin, dataDir, env: process.env },
  appVersion: app.getVersion(),
  settingsIo: fileSettingsIo(settingsFile),
  keyStore: new BotKeyStore(paths.botKeysFile(userData), secureStorage),
  clipboard: { readText: () => clipboard.readText() },
  desktop,
  // Only http(s) URLs reach here (validated in src/shared/ipc.ts); the system browser opens them, never this app.
  openExternal: (url) => shell.openExternal(url),
  log: (message, error) => console.error(`[flybots] ${message}: ${error instanceof Error ? error.name : "error"}`),
})

/** What a run stream writes to: one renderer, gone when its WebContents is destroyed. */
function sinkFor(contents: WebContents): RunSink {
  return { send: (channel, message) => { if (contents.isDestroyed()) return false; contents.send(channel, message); return true } }
}
const sinks = new WeakMap<WebContents, RunSink>()

function createWindow(options: Electron.BrowserWindowConstructorOptions, page: string): BrowserWindow {
  const win = new BrowserWindow({ ...options, show: false, webPreferences: secureWebPreferences(paths.preload) })
  const contents = win.webContents
  const sink = sinkFor(contents)
  sinks.set(contents, sink)
  denyNavigation(contents, openExternal)
  // A closed or reloaded renderer stops the streams it was listening to.
  contents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) core.runs.detach(sink) })
  win.on("closed", () => core.runs.detach(sink))
  void win.loadFile(page)
  return win
}

// ---------------------------------------------------------------- chat window

function createMainWindow(): BrowserWindow {
  const win = createWindow({ width: 1100, height: 760, minWidth: 720, minHeight: 480, title: "Flybots" }, paths.rendererIndex)
  win.once("ready-to-show", () => win.show())
  win.on("close", (event) => {
    const decision = closeDecision({ trayAvailable: tray !== null, quitting })
    if (decision === "hide") { event.preventDefault(); win.hide() } else if (decision === "quit") app.quit()
  })
  win.on("closed", () => { if (mainWindow === win) mainWindow = null })
  return win
}

function showMain(): BrowserWindow {
  if (mainWindow === null || mainWindow.isDestroyed()) mainWindow = createMainWindow()
  const win = mainWindow
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return win
}

function openInFlybots(target: OpenTarget): void {
  const win = showMain()
  hideQuick()
  const send = (): void => { if (!win.isDestroyed()) win.webContents.send(EVENT_OPEN_CONVERSATION, target) }
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send); else send()
}

// ---------------------------------------------------------------- quick-ask window

function createQuickWindow(): BrowserWindow {
  const win = createWindow({
    width: QUICK_WIDTH, height: QUICK_MIN_HEIGHT, minWidth: QUICK_WIDTH, maxWidth: QUICK_WIDTH, minHeight: QUICK_MIN_HEIGHT,
    frame: false, alwaysOnTop: true, skipTaskbar: true, minimizable: false, maximizable: false, fullscreenable: false, title: "Flybots quick ask",
  }, paths.quickIndex)
  // Closing it (Alt+F4) only hides it: a run keeps going and the window is there again at the next shortcut press.
  win.on("close", (event) => { if (!quitting) { event.preventDefault(); win.hide() } })
  win.on("closed", () => { if (quickWindow === win) quickWindow = null })
  return win
}

function quickIsVisible(): boolean { return quickWindow !== null && !quickWindow.isDestroyed() && quickWindow.isVisible() }

function showQuick(): void {
  if (quickWindow === null || quickWindow.isDestroyed()) quickWindow = createQuickWindow()
  const win = quickWindow
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  win.setBounds(quickBounds(area, win.getBounds().height))
  win.show()
  win.focus()
  win.webContents.send(EVENT_QUICK_SHOWN)
}

function hideQuick(): void { if (quickWindow !== null && !quickWindow.isDestroyed()) quickWindow.hide() }
function toggleQuick(): void { if (quickIsVisible()) hideQuick(); else showQuick() }

function resizeQuick(height: number): void {
  const win = quickWindow
  if (win === null || win.isDestroyed()) return
  const bounds = win.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const next = clampQuickHeight(height, area)
  if (next !== bounds.height) win.setBounds({ ...bounds, height: next })
}

// ---------------------------------------------------------------- tray

function trayAction(action: TrayAction): void {
  if (action === "show") showMain()
  else if (action === "quick") showQuick()
  else app.quit()
}

function refreshTray(): void {
  if (tray === null || tray.isDestroyed()) return
  const status = core.status()
  const template: MenuItemConstructorOptions[] = trayMenuModel(status).map((item) => {
    if (item.kind === "separator") return { type: "separator" }
    if (item.kind === "info") return { label: item.label, enabled: false }
    return { label: item.label, enabled: item.enabled, click: () => trayAction(item.action) }
  })
  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(trayTooltip(status))
}

/** A tray, or null where the session cannot show one (the app then behaves as before: closing the window quits). */
function createTray(): Tray | null {
  try {
    const icons = paths.trayIcons(process.platform)
    const image = nativeImage.createFromPath(icons.small)
    if (image.isEmpty()) return null
    image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(icons.large) })
    if (icons.template) image.setTemplateImage(true)
    const created = new Tray(image)
    created.on("click", () => showMain())
    return created
  } catch { return null }
}

// ---------------------------------------------------------------- IPC

function registerIpc(): void {
  for (const channel of Object.values(CHANNELS) as InvokeChannel[]) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, payload: unknown) => {
      // Only the app's own two pages may call: not a subframe, not another URL. Which page it is decides what is served.
      const surface = event.senderFrame === event.sender.mainFrame ? surfaceOfUrl(event.senderFrame?.url.split("#")[0], { main: paths.rendererUrl, quick: paths.quickUrl }) : null
      if (surface === null) return { ok: false, error: { code: "not_granted", message: "This page may not call the app." } }
      return core.handlers[channel](payload, { sink: sinks.get(event.sender) ?? sinkFor(event.sender), surface })
    })
  }
}

if (singleInstance) {
  app.on("second-instance", () => { showMain() })
  app.on("activate", () => { showMain() })

  void app.whenReady().then(() => {
    // The page asks for nothing: camera, notifications, clipboard-read and the rest are all refused.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    registerIpc()
    core.onStatus((status) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(EVENT_STATUS_CHANGED, status)
      refreshTray()
    })
    mainWindow = createMainWindow()
    quickWindow = createQuickWindow()
    tray = createTray()
    refreshTray()
    shortcuts.apply(effectiveShortcut(settings))
    if (process.env.FLYBOTS_E2E === "1") {
      // Test hooks for the headless end-to-end run (`bun run e2e`): the same code the shortcut and the tray menu call.
      ;(globalThis as { __flybots?: unknown }).__flybots = {
        toggleQuick, showMain, trayAction, hasTray: () => tray !== null, quickVisible: quickIsVisible,
        quickBounds: () => quickWindow?.getBounds() ?? null, shortcut: () => shortcuts.status, mainVisible: () => mainWindow?.isVisible() === true,
        keyStorage: () => secureStorage.isEncryptionAvailable(),
      }
    }
    void core.start().catch((error) => console.error("[flybots] sidecar start failed", error instanceof Error ? error.name : "error"))
  })

  // Hiding to the tray keeps windows alive; without a tray the main window's close already quit the app.
  app.on("window-all-closed", () => { if (tray === null) app.quit() })

  // Quit once the sidecar we started (if any) is stopped. An attached VoxLoom is left running.
  app.on("before-quit", (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    shortcuts.dispose()
    void core.stop().finally(() => app.exit(0))
  })
}
