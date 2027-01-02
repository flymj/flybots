// Electron entry point. Everything that needs the `electron` module lives here; the logic it wires together is plain
// TypeScript under src/main and src/shared (tested without Electron): settings, keys, bots, shortcut rules, tray model.
import "./runtime-crypto.ts"
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, Tray, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from "electron"
import { createPmDesktop } from "../../vendor/pm-link/desktop.ts"
import { closeInvitationKey, invitationViewer, pmLinkHandler, verifyPmHelper } from "./pm-link.ts"
import { createFlybotsPmHub } from "./pm-hub.ts"
import { legacyPmNetwork } from "./pm-link-policy.ts"
import { NoticeBatch } from "./notice-batch.ts"
import { DEFAULT_VIVARIUM_SOURCE } from "./marketplace.ts"
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { API_MAJOR, API_REVISION } from "../../vendor/voxloom-agent-client/src/index.ts"
import sdkPackage from "../../vendor/voxloom-agent-client/package.json"

import { BLOB_SCHEME } from "../shared/attachments.ts"
import { agentThreadId } from "../shared/agent-thread.ts"
import { CHANNELS, EVENT_ACCOUNT_CHANGED, EVENT_ATTACH_PROGRESS, EVENT_FULLSCREEN_CHANGED, EVENT_OPEN_CONVERSATION, EVENT_PM_HUB, EVENT_PM_HUB_CHAT, EVENT_QUICK_SHOWN, EVENT_SECURE_ENDED, EVENT_SECURE_REQUESTED, EVENT_STATUS_CHANGED, EVENT_THEME_CHANGED, EVENT_UPDATE_CHANGED, surfaceOfUrl, type AppPage, type InvokeChannel } from "../shared/ipc.ts"

import type { OpenTarget, P2pRelaySettings, ProxySettings, SecureEndedView } from "../shared/model.ts"
import { A2A_FILE_EXTENSION, type A2aFiles } from "./a2a-transfer.ts"
import { aboutText, parseBuildInfo } from "./about.ts"
import { A2A_PORT, listA2aHostCandidates, prepareA2aIdentity, resolveA2aPort } from "./a2a-connection.ts"
import { prepareHosting, type A2aHosting } from "./a2a-hosting.ts"
import { A2aLanPublisher, lookupA2aLan } from "./a2a-lan.ts"
import { Autostart, HIDDEN_FLAG, shouldStartHidden } from "./autostart.ts"
import type { AttachmentFiles } from "./attachments.ts"
import { serveBlob } from "./blob-handles.ts"
import { createElectronImageCodec } from "./electron-image-codec.ts"
import { BUNDLE_EXTENSION, readBundleFile, writeBundleFile } from "./bundle-files.ts"
import type { BundleFiles } from "./bundles.ts"
import { bundledChecker, readServerEngines } from "./bundled-voxloom.ts"
import { macAccessibility, withDesktopTools } from "./desktop-tools.ts"
import { AGENT_DESKTOP_FILE } from "../shared/desktop-tools.ts"
import { createCore, type Core } from "./core.ts"
import type { DesktopHooks } from "./desktop.ts"
import { linuxUpdateAction, runPackageUpdate } from "./linux-update.ts"
import { installVerifiedLinuxArchive, ReleaseUpdater } from "./release-updates.ts"
import { installMacUpdate, writableMacBundle } from "./mac-update.ts"
import { applyEnvInPlace, buildFallbackHostEnv, mergeProxyEnv, resolveHostEnv } from "./host-env.ts"
import { BotKeyStore, type SafeStorageLike } from "./key-store.ts"
import { appPaths, LAST_ENGINE_DIRECTORY_FILE, linuxUserData } from "./paths.ts"
import { buildNetworkStorageAdvice, isNetworkSingleInstanceFailure, shouldWarnForSidecarFailure, type NetworkStorageAdvice } from "./network-storage.ts"
import { pagePermissionGranted } from "../shared/page-permissions.ts"
import { EngineDataGuard } from "./engine-data.ts"
import { clampQuickHeight, QUICK_MIN_HEIGHT, QUICK_WIDTH, quickBounds } from "./quick-window.ts"
import type { GroupSink } from "./groups.ts"
import type { RunSink } from "./runs.ts"
import type { GroupStreamView } from "../shared/groups.ts"
import type { RunStreamMessage } from "../shared/model.ts"
import { electronVoiceTransport } from "./voice-electron.ts"
import { denyNavigation, secureWebPreferences } from "./secure-window.ts"
import { DEFAULT_THEME, nativeThemeSource, themeArgument, themeBackground, type Theme, type ThemeSurface } from "../shared/theme.ts"
import { effectiveShortcut, fileCacheIo, fileSettingsIo, openArtifactsEnv, readSettings, rememberA2aPort, resolveDataDir, SettingsStore } from "./settings.ts"
import { backupAppFiles } from "./upgrade-backups.ts"
import { ShortcutManager } from "./shortcut.ts"
import { closeDecision, trayMenuModel, trayTooltip, unreadHint, type TrayAction } from "./tray-model.ts"
import { withUnreadDot } from "./unread-dot.ts"
import { exitWindowFullscreen, FullscreenGuard, isWindowFullscreen, revealWindow } from "./window-state.ts"

let networkStorageNotified = false
function abortWithNetworkStorageBox(advice: NetworkStorageAdvice): never {
  console.error(`[flybots] ${advice.message}\n${advice.detail}`)
  if (process.env.FLYBOTS_E2E !== "1") {
    dialog.showErrorBox(advice.title, `${advice.message}\n\n${advice.detail}`)
  }
  process.exit(1)
}
async function warnNetworkStorageDialog(advice: NetworkStorageAdvice): Promise<void> {
  if (networkStorageNotified || process.env.FLYBOTS_E2E === "1") return
  networkStorageNotified = true
  console.warn(`[flybots] ${advice.message}\n${advice.detail}`)
  const parent = dialogParent()
  const box = {
    type: "warning" as const,
    buttons: ["复制 bash 命令", "复制 csh 命令", "知道了"],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: advice.title,
    message: advice.message,
    detail: advice.detail,
  }
  const answer = parent === undefined ? await dialog.showMessageBox(box) : await dialog.showMessageBox(parent, box)
  if (answer.response === 0) clipboard.writeText(advice.bashCommand)
  else if (answer.response === 1) clipboard.writeText(advice.cshCommand)
}

// Resolve the profile before Electron takes its single-instance lock or loads any application state.
const profileOverride = process.env.FLYBOTS_USER_DATA?.trim()
if (profileOverride !== undefined && profileOverride !== "") {
  try { mkdirSync(profileOverride, { recursive: true, mode: 0o700 }) } catch (error) {
    const advice = buildNetworkStorageAdvice({ userData: profileOverride })
    if (advice !== null) abortWithNetworkStorageBox(advice)
    throw error
  }
  app.setPath("userData", profileOverride)
} else if (process.platform === "linux" && !app.commandLine.hasSwitch("user-data-dir")) {
  const profile = linuxUserData(app.getPath("appData"), app.getPath("userData"))
  try { mkdirSync(profile.path, { recursive: true, mode: 0o700 }) } catch (error) {
    const advice = buildNetworkStorageAdvice({ userData: profile.path })
    if (advice !== null) abortWithNetworkStorageBox(advice)
    throw error
  }
  app.setPath("userData", profile.path)
  if (profile.otherProfile !== undefined) {
    console.warn(`[flybots] Using profile ${profile.path}. A second profile exists at ${profile.otherProfile}. To open it, quit Flybots and set FLYBOTS_USER_DATA to that directory.`)
  }
}

// The image protocol (phase G4): registered before the app is ready, served by `serveBlob` (src/main/blob-handles.ts), allowed only in the chat window's CSP `img-src`.
protocol.registerSchemesAsPrivileged([{ scheme: BLOB_SCHEME, privileges: { secure: true } }])

// One instance per user: a second launch only brings the first window forward.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  const lockMatch = isNetworkSingleInstanceFailure(app.getPath("userData"))
  if (lockMatch !== null) {
    const advice = buildNetworkStorageAdvice({ userData: app.getPath("userData"), detect: () => lockMatch })
    if (advice !== null) abortWithNetworkStorageBox(advice)
  }
  app.quit()
}

const paths = appPaths(app.getAppPath())
const userData = app.getPath("userData")
if (singleInstance && process.platform === "linux") console.info(`[flybots] User data: ${userData}`)
if (singleInstance) {
  const build = readCurrentBuildInfo()
  backupAppFiles(userData, `${app.getVersion()} ${build?.commit ?? ""}`.trim())
}
let mainWindow: BrowserWindow | null = null
let pmLink: ReturnType<typeof createPmDesktop> | null = null
let pmHub: ReturnType<typeof createFlybotsPmHub> | null = null
let invitationWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
let secureWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

const settingsFile = paths.settingsFile(userData)
// Resolve saved engine routing before constructing a sidecar. A broken profile requires recovery, not a fresh engine.
const settings = (() => {
  try { return readSettings(settingsFile) } catch (error) {
    const advice = buildNetworkStorageAdvice({ userData })
    if (advice !== null) abortWithNetworkStorageBox(advice)
    dialog.showErrorBox("Flybots could not load its settings", `${error instanceof Error ? error.message : "Check the Flybots profile and restart."}\n\n${settingsFile}`)
    process.exit(1)
  }
})()

/** The durable profile, for main-process facts the page never writes (the bound A2A share port). */
const settingsStore = new SettingsStore(fileSettingsIo(settingsFile))

// ---------------------------------------------------------------- colour theme
// `nativeTheme.themeSource` makes every `prefers-color-scheme` rule, scrollbar and form control follow the choice; the named
// themes (dracula, nord) also put `data-theme` on <html>, which the preload does (src/preload/preload.ts).
let currentTheme: Theme = settings.theme ?? DEFAULT_THEME
nativeTheme.themeSource = nativeThemeSource(currentTheme)
const surfaces = new WeakMap<BrowserWindow, ThemeSurface>()
const paintedBackgrounds = new WeakMap<BrowserWindow, string>()
const backgroundFor = (surface: ThemeSurface): string => themeBackground(currentTheme, nativeTheme.shouldUseDarkColors, surface)
function paintWindow(win: BrowserWindow, options?: { skipIfFullscreen?: boolean }): void {
  if (win.isDestroyed()) return
  if (options?.skipIfFullscreen && isWindowFullscreen(win)) return
  const color = backgroundFor(surfaces.get(win) ?? "app")
  if (paintedBackgrounds.get(win) === color) return
  paintedBackgrounds.set(win, color)
  win.setBackgroundColor(color)
}
function paintWindows(): void {
  for (const win of BrowserWindow.getAllWindows()) paintWindow(win)
}
function themeChanged(theme: Theme): void {
  currentTheme = theme
  nativeTheme.themeSource = nativeThemeSource(theme)
  paintWindows()
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(EVENT_THEME_CHANGED, theme)
}
// The system's own light/dark flip changes the background a `system` window starts on.
nativeTheme.on("updated", paintWindows)
const dataDir = resolveDataDir(settings, process.env)
let a2aIdentity: A2aHosting | null = null
let issuedThisBoot = false
let restarting: Promise<void> | undefined
const lanPublisher = new A2aLanPublisher()
let sshA2aIdentity: ReturnType<typeof prepareA2aIdentity> = null
let resolvedBaseEnv: Record<string, string | undefined> = buildFallbackHostEnv(process.env)
/** On the engine's PATH from the start; the commands are in it only while the person has them on. */
const desktopToolsBin = join(userData, "desktop-tools", "bin")
const sidecarEnv: Record<string, string | undefined> = {
  ...withDesktopTools(mergeProxyEnv(resolvedBaseEnv, settings.proxy), desktopToolsBin),
  VOXLOOM_NO_WEB_UI: "1",
  VOXLOOM_VIVARIUM_SOURCE: resolvedBaseEnv.FLYBOTS_VIVARIUM_SOURCE || DEFAULT_VIVARIUM_SOURCE,
  ...openArtifactsEnv(settings, process.env),
  ...(settings.p2pRelay?.enabled && settings.p2pRelay.url ? {
    VOXLOOM_P2P_RELAY_URL: settings.p2pRelay.url,
    ...(settings.p2pRelay.certPin ? { VOXLOOM_P2P_RELAY_CERT_PIN: settings.p2pRelay.certPin } : {}),
  } : {}),
}

function syncNetworkIntoSidecarEnv(proxy: ProxySettings | undefined, p2pRelay: P2pRelaySettings | undefined): void {
  const next: Record<string, string | undefined> = {
    ...withDesktopTools(mergeProxyEnv(resolvedBaseEnv, proxy), desktopToolsBin),
    VOXLOOM_NO_WEB_UI: "1",
    VOXLOOM_VIVARIUM_SOURCE: resolvedBaseEnv.FLYBOTS_VIVARIUM_SOURCE || DEFAULT_VIVARIUM_SOURCE,
    ...openArtifactsEnv(readSettings(settingsFile), process.env),
  }
  if (p2pRelay?.enabled && p2pRelay.url) {
    next.VOXLOOM_P2P_RELAY_URL = p2pRelay.url
    if (p2pRelay.certPin) next.VOXLOOM_P2P_RELAY_CERT_PIN = p2pRelay.certPin
  }
  if (a2aIdentity !== null) {
    next.VOXLOOM_PERSONAL_A2A_ORIGIN = a2aIdentity.origin
    next.VOXLOOM_PERSONAL_A2A_CERT = a2aIdentity.cert
    next.VOXLOOM_PERSONAL_A2A_KEY = a2aIdentity.key
  }
  if (sshA2aIdentity !== null) {
    next.VOXLOOM_PERSONAL_SSH_A2A_ORIGIN = sshA2aIdentity.origin
    next.VOXLOOM_PERSONAL_SSH_A2A_CERT = sshA2aIdentity.cert
    next.VOXLOOM_PERSONAL_SSH_A2A_KEY = sshA2aIdentity.key
  }
  applyEnvInPlace(sidecarEnv, next)
}

async function prepareRuntimeEnv(): Promise<void> {
  const currentSettings = readSettings(settingsFile)
  const resolvedEnv = await resolveHostEnv({ baseEnv: process.env })
  if (quitting) return
  resolvedBaseEnv = resolvedEnv
  issuedThisBoot = false
  const a2aEnabled = currentSettings.a2aSharing?.enabled ?? app.isPackaged
  if (a2aEnabled) {
    try {
      const port = await resolveA2aPort(currentSettings.a2aSharing?.port ?? A2A_PORT)
      if (quitting) return
      // The bound port is persisted so an exported connection string survives restarts even when the
      // preferred port is held by another engine and the OS assigned a fallback.
      try { rememberA2aPort(settingsStore, port, a2aEnabled) } catch (error) {
        console.error("[flybots] Could not remember the A2A share port.", error)
      }
      const host = process.env.FLYBOTS_A2A_HOST || currentSettings.a2aSharing?.host
      a2aIdentity = prepareHosting(join(userData, "a2a"), host, port)
    } catch {
      a2aIdentity = null
      console.error("[flybots] Could not prepare the TLS identity for A2A sharing.")
    }
  } else {
    a2aIdentity = null
  }
  try {
    if (sshA2aIdentity === null) {
      const port = await resolveA2aPort(47823)
      if (!quitting) sshA2aIdentity = prepareA2aIdentity(join(userData, "ssh-a2a"), undefined, port, true)
    }
  } catch {
    console.error("[flybots] Could not prepare the TLS identity for SSH Agent collaboration.")
  }
  syncNetworkIntoSidecarEnv(currentSettings.proxy, currentSettings.p2pRelay)
  core.sidecar.setDwsBin(currentSettings.dwsBin)
}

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

/** The installed package's VoxLoom (resources/voxloom), checked against its manifest when first needed. Not looked for when running from source. */
const bundledVoxloom = app.isPackaged ? bundledChecker(join(process.resourcesPath, "voxloom")) : undefined

const dialogParent = (): BrowserWindow | undefined => (mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined)

function restartInstalledLinux(version: string): void {
  if (quitting) return
  const launcher = realpathSync(join(app.getPath("home"), ".local", "bin", "flybots"))
  if (readFileSync(join(dirname(launcher), "FLYBOTS_VERSION"), "utf8").trim() !== version) {
    throw new Error("The installed launcher changed. Check for updates again.")
  }
  accessSync(launcher, constants.X_OK)
  // Keep the user's profile, keyring, display and other launch options. A manual restart opens the window.
  const args = process.argv.slice(1).filter(arg => arg !== HIDDEN_FLAG)
  app.relaunch({ execPath: launcher, args })
  app.quit()
}

function readCurrentBuildInfo(): ReturnType<typeof parseBuildInfo> {
  try { return parseBuildInfo(readFileSync(join(app.getAppPath(), "dist", "build-info.json"), "utf8")) } catch { return null }
}

const canInstallLinuxRelease = app.isPackaged
  && process.platform === "linux"
  && process.arch === "x64"
  && existsSync(join(dirname(process.execPath), "update.py"))
  && existsSync(join(dirname(process.execPath), "install.sh"))

const macBundle = app.isPackaged && process.platform === "darwin" ? writableMacBundle(process.execPath) : null
const releaseUpdater = new ReleaseUpdater({
  publicKey: readFileSync(join(app.getAppPath(), "assets", "update-public.pem"), "utf8"),
  ...(macBundle ? {
    async installMac({ archivePath, version }: { archivePath: string; version: string }) {
      await installMacUpdate(macBundle, archivePath, version, process.argv.slice(1).filter(arg => arg !== HIDDEN_FLAG), () => quitting)
      app.quit()
    },
  } : {}),
  origin: process.env.FLYBOTS_RELEASE_ORIGIN,
  currentVersion: app.getVersion(),
  currentBuild: readCurrentBuildInfo(),
  openExternal,
  async chooseSavePath(defaultFilename) {
    if (quitting) return null
    const parent = dialogParent()
    const options = {
      title: "保存 Flybots 更新包",
      buttonLabel: "下载保存",
      defaultPath: join(app.getPath("downloads"), defaultFilename),
      properties: ["createDirectory" as const, "showOverwriteConfirmation" as const],
    }
    const answer = parent === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options)
    return answer.canceled || !answer.filePath ? null : answer.filePath
  },
  revealFile(path) { shell.showItemInFolder(path) },
  async confirmInstall({ version, currentVersion, notes }) {
    if (quitting) return false
    const parent = dialogParent()
    const detail = [
      `当前版本：v${currentVersion}，新版本：v${version}（已通过 SHA-256 校验）。`,
      ...(notes ? [notes] : []),
      "安装完成后将重启 Flybots，正在运行的本地任务会被中断。",
    ].join("\n\n")
    const options = {
      type: "question" as const,
      title: "安装 Flybots 更新",
      message: `立即安装 Flybots v${version} 并重启？`,
      detail,
      buttons: ["安装并重启", "取消"],
      defaultId: 0,
      cancelId: 1,
    }
    const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
    return !quitting && result.response === 0
  },
  ...(canInstallLinuxRelease ? {
    installLinux: ({ archivePath, version }) => installVerifiedLinuxArchive({ runningDir: dirname(process.execPath), archivePath, version }),
    restartLinux: restartInstalledLinux,
  } : {}),
  onChange(view) {
    if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_UPDATE_CHANGED, view)
  },
})

const checkForUpdates = app.isPackaged && process.platform === "linux" && process.arch === "x64" ? linuxUpdateAction({
  runningVersion: app.getVersion(),
  run: (expected) => runPackageUpdate(join(dirname(process.execPath), "flybots"), expected),
  async notice({ message, detail, action }) {
    if (quitting) return false
    const parent = dialogParent()
    const options = { title: "Flybots updates", message, detail, buttons: action ? [action, "Cancel"] : ["OK"], defaultId: action ? 1 : 0, cancelId: action ? 1 : 0 }
    const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
    return !quitting && action !== undefined && result.response === 0
  },
  restart: restartInstalledLinux,
}) : undefined

function makeTransferFiles(spec: { saveTitle: string; openTitle: string; filterName: string; saveExtensions: string[]; openExtensions: string[]; suffix: string }): BundleFiles {
  return {
    async chooseSavePath(defaultName) {
      const options = {
        title: spec.saveTitle, buttonLabel: "Save", defaultPath: join(app.getPath("documents"), defaultName),
        filters: [{ name: spec.filterName, extensions: spec.saveExtensions }],
        // Linux asks before replacing a file only when told to; macOS and Windows always do.
        properties: ["createDirectory" as const, "showOverwriteConfirmation" as const],
      }
      const parent = dialogParent()
      const answer = parent === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options)
      if (answer.canceled || answer.filePath === "") return null
      // A name typed without the extension gets it; that new name was not the one the dialog confirmed, so it never counts as an agreed overwrite.
      const path = answer.filePath.toLowerCase().endsWith(spec.suffix) ? answer.filePath : `${answer.filePath}${spec.suffix}`
      return { path, exists: path === answer.filePath && existsSync(path) }
    },
    async chooseOpenPath() {
      const options = { title: spec.openTitle, buttonLabel: "Open", properties: ["openFile" as const], filters: [{ name: spec.filterName, extensions: spec.openExtensions }, { name: "All files", extensions: ["*"] }] }
      const parent = dialogParent()
      const answer = parent === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
      return answer.canceled || answer.filePaths[0] === undefined ? null : answer.filePaths[0]
    },
    read: (path, maxBytes) => readBundleFile(path, maxBytes),
    write: (path, bytes, options) => writeBundleFile(path, bytes, options),
  }
}

/**
 * The secure-input window's file dialog, for a `file` field (a credential file): modal over that window, one file, read here by the
 * service (at most 64 KiB, text only). The page never sees the path or the bytes.
 */
const secureFiles: Pick<BundleFiles, "chooseOpenPath" | "read"> = {
  async chooseOpenPath() {
    const options = { title: "Choose a credential file", buttonLabel: "Use this file", properties: ["openFile" as const] }
    const parent = secureWindow !== null && !secureWindow.isDestroyed() ? secureWindow : dialogParent()
    const answer = parent === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
    return answer.canceled || answer.filePaths[0] === undefined ? null : answer.filePaths[0]
  },
  read: (path, maxBytes) => readBundleFile(path, maxBytes),
}

/** Native dialogs and files for Agent bundles. The page never sees a path: these run in this process, on the user's own choice. */
const bundleFiles: BundleFiles = makeTransferFiles({
  saveTitle: "Export Agent", openTitle: "Import Agent", filterName: "Agent bundle",
  saveExtensions: [BUNDLE_EXTENSION.slice(1)], openExtensions: [BUNDLE_EXTENSION.slice(1)], suffix: BUNDLE_EXTENSION,
})

/** Native dialogs and files for `.a2a.json` connections. */
const a2aFiles: A2aFiles = makeTransferFiles({
  saveTitle: "Save A2A Connection", openTitle: "Open A2A Connection", filterName: "Flybots A2A connection",
  saveExtensions: ["json"], openExtensions: ["json"], suffix: A2A_FILE_EXTENSION,
})

/**
 * Files and pictures (phase G4): the native parts, run here on the user's own action. The page never sees a path: a chosen, dropped or saved path stays in
 * this process; a pasted picture is read from the clipboard when asked.
 */
const attachmentFiles: AttachmentFiles = {
  async chooseOpen() {
    const options = { title: "Attach files", buttonLabel: "Attach", properties: ["openFile" as const, "multiSelections" as const] }
    const parent = dialogParent()
    const answer = parent === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
    return answer.canceled || answer.filePaths.length === 0 ? null : answer.filePaths
  },
  async chooseSave(defaultName) {
    const options = { title: "Save file", buttonLabel: "Save", defaultPath: join(app.getPath("downloads"), defaultName), properties: ["createDirectory" as const, "showOverwriteConfirmation" as const] }
    const parent = dialogParent()
    const answer = parent === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options)
    if (answer.canceled || answer.filePath === "") return null
    // Only a file the dialog showed (and asked about) may be replaced.
    return { path: answer.filePath, exists: existsSync(answer.filePath) }
  },
  async confirmOpen(confirmation) {
    const parent = dialogParent()
    const options = { type: "warning" as const, buttons: [confirmation.button, "Cancel"], defaultId: 1, cancelId: 1, title: confirmation.title, message: confirmation.message, detail: confirmation.detail }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  openPath: (path) => shell.openPath(path),
  async clipboardImage() {
    for (const item of await clipboard.read()) {
      if (!item.types.includes("image/png")) continue
      return new Uint8Array(await (await item.getType("image/png")).arrayBuffer())
    }
    return null
  },
}
const imageCodec = createElectronImageCodec()

/** Launch at login: macOS through Electron's login item, Linux through an XDG autostart entry for the installed launcher. */
const autostart = new Autostart({
  platform: process.platform, packaged: app.isPackaged, env: process.env, home: app.getPath("home"), launcher: process.env.FLYBOTS_LAUNCHER,
  loginItem: { getLoginItemSettings: () => app.getLoginItemSettings(), setLoginItemSettings: (settings) => app.setLoginItemSettings(settings) },
  fs: {
    read: (path) => { try { return readFileSync(path, "utf8") } catch { return null } },
    write: (path, text) => { mkdirSync(dirname(path), { recursive: true }); const temp = `${path}.${process.pid}.tmp`; writeFileSync(temp, text, { mode: 0o644 }); renameSync(temp, path); try { chmodSync(path, 0o644) } catch { /* best effort */ } },
    remove: (path) => { try { unlinkSync(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error } },
  },
})

// ---------------------------------------------------------------- the desktop shell the handlers talk to

const shortcuts = new ShortcutManager(
  { register: (accelerator, callback) => globalShortcut.register(accelerator, callback), unregister: (accelerator) => globalShortcut.unregister(accelerator) },
  () => toggleQuick(),
  () => core.refreshStatus(),
)

// Scoped only while the confirmed import runs. Other PM operations share the
// same handler lock, so they cannot observe or replace this captured clipboard.
let pmImportText: string | undefined
const handlePmLink = pmLinkHandler(async command => {
  if (!pmLink) throw new Error("pm_helper_unavailable")
  const snapshot = await pmLink.call(command)
  if (command.op === "disable") closeInvitation()
  return snapshot
}, async ({ message, detail, button }) => {
  const win = mainWindow
  if (!win || win.isDestroyed() || (mainPage !== "local" && mainPage !== "qca")) return false
  const seq = pageSwitchSeq
  const answer = await dialog.showMessageBox(win, {
    title: "Agent links", type: "question", message, detail, buttons: [button, "取消"], cancelId: 1, defaultId: 1,
  })
  return answer.response === 0 && mainWindow === win && !win.isDestroyed() && seq === pageSwitchSeq
}, async (text, run) => {
  pmImportText = text
  try { return await run() } finally { pmImportText = undefined }
})

const desktop: DesktopHooks = {
  ...(checkForUpdates && { checkForUpdates }),
  releaseUpdates: {
    status: () => releaseUpdater.status(),
    check: () => releaseUpdater.check({ silent: false }),
    download: () => releaseUpdater.downloadAndApply(),
    openPage: () => releaseUpdater.openReleasePage(),
  },
  showPlazaNotice(handle, type, open) {
    if (!Notification.isSupported()) return
    const notification = new Notification({ title: "PZone · @" + handle, body: type === "reply" ? "有人回复了你的帖子。点击查看讨论。" : "有人在讨论中提到了你。点击查看。" })
    notification.on("click", open)
    notification.show()
  },
  plazaFiles: makeTransferFiles({
    saveTitle: "Save private PZone recovery backup", openTitle: "Open a PZone recovery backup", filterName: "PZone recovery backup",
    saveExtensions: ["json"], openExtensions: ["json"], suffix: ".json",
  }),
  shortcut: () => shortcuts.status,
  applyShortcut: (accelerator) => shortcuts.apply(accelerator),
  hideQuick: () => hideQuick(),
  resizeQuick: (height) => resizeQuick(height),
  showMain: () => { showMain(); hideQuick() },
  showPage: (page, section) => showPage(page, section),
  pmLink: handlePmLink,
  get pmHub() { return pmHub ?? undefined },
  importPmInvitation: text => handlePmLink.importText(text),
  fullscreenStatus: () => isWindowFullscreen(mainWindow) || fullscreenGuard.guarding,
  exitFullscreen: () => {
    fullscreenGuard.clear()
    exitWindowFullscreen(mainWindow)
    if (mainWindow !== null) sendFullscreen(mainWindow)
  },
  openInFlybots: (target) => openInFlybots(target),
  showSecureInput: () => showSecure(),
  closeSecureInput: () => closeSecure(),
  secureEnded: (view) => secureEnded(view),
  async confirmBinaryChange(path, kind = "voxloom") {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const isDws = kind === "dws"
    const options = {
      type: "warning" as const,
      buttons: [isDws ? "Use this DWS binary" : "Use this binary", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: isDws ? "Change the DWS binary" : "Change the VoxLoom binary",
      message: isDws ? "Flybots will run this DWS binary or script the next time the engine starts:" : "Flybots will start this program the next time it launches:",
      detail: path,
    }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmCloud(title, detail, button) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : undefined
    const options = { type: "question" as const, buttons: [button, "取消"], defaultId: 1, cancelId: 1, title, message: title, detail }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmServerPeerPair(first, second) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = {
      type: "question" as const, buttons: ["Allow these servers", "Cancel"], defaultId: 1, cancelId: 1,
      title: "Allow Agent collaboration between servers?",
      message: `${first} ↔ ${second}`,
      detail: "Enabled Agents you own on each server can discover and delegate tasks to Agents on the other server while Flybots is running. Messages and replies travel through this desktop. Each Agent runs with your permissions on its own server. You can disconnect this pair under Network.",
    }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmServer(host) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "question" as const, buttons: ["Connect and allow collaboration", "Cancel"], defaultId: 1, cancelId: 1, title: "Connect an SSH server", message: "Allow your Agents on both machines to discover and delegate to one another?", detail: `${host}\n\nFlybots uses your SSH login and runs VoxLoom on the server. Enabled Agents you own on either machine share their Agent Cards over this connection and can accept tasks from the other machine. Agents run with your rights on their own machine.` }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmComputerAccess({ host }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "question" as const, buttons: ["允许", "取消"], defaultId: 1, cancelId: 1, title: "让 Agent 操作这台电脑", message: `允许 ${host} 上的 Agent 操作这台电脑？`,
      detail: "Agent 会以你的身份在这台电脑上执行命令，可以读写你的文件、查看和更改系统。能登录主电脑的人，也能通过它操作这台电脑。\n\n只在 Flybots 打开时有效，可以随时在“电脑”页面停止。" }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmDesktopTools() {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "question" as const, buttons: ["开启", "取消"], defaultId: 1, cancelId: 1, title: "操作应用和浏览器", message: "允许 Agent 操作这台电脑上的应用和浏览器？",
      detail: `能在这台电脑上执行命令的 Agent，可以查看应用窗口里的内容、点击、输入，并使用一个单独的浏览器。你在那个浏览器里登录的账号，Agent 也能使用。${process.platform === "darwin" ? "\n\nmacOS 会再请你在“系统设置 → 隐私与安全性 → 辅助功能”里允许 Flybots。" : ""}\n\n可以随时在“电脑”页面关闭。` }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmBackup({ action, at }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const when = new Date(at).toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "short" })
    const options = action === "restore"
      ? { type: "warning" as const, buttons: ["恢复", "取消"], defaultId: 1, cancelId: 1, title: "恢复备份", message: `把这台电脑上的 Agent、对话和记忆恢复到${when}的样子？`,
        detail: "之后新增的对话和改动会从 Flybots 里消失；它们会先存成一个新的备份，需要时可以再恢复回来。Agent 做过的文件不受影响。\n\n引擎会重新启动，正在运行的任务会中断。" }
      : { type: "warning" as const, buttons: ["删除", "取消"], defaultId: 1, cancelId: 1, title: "删除备份", message: `删除${when}的备份？`, detail: "删除后不能再恢复到那个时候。现在的 Agent 和对话不受影响。" }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmAccountServer({ origin }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "question" as const, buttons: ["开放登录", "取消"], defaultId: 1, cancelId: 1, title: "让其他电脑登录这台电脑", message: `允许其他电脑通过 ${origin} 登录？`,
      detail: "拿到登录码，或者知道你的用户名和密码的人，可以使用这台电脑上的 Agent、对话和记忆，并通过 Agent 操作这台电脑和其他已授权的电脑。请使用足够长的密码。\n\n引擎会重新启动，正在运行的任务会中断。Flybots 不会改动路由器或防火墙，外网访问需要你自己把这个地址转到本机。" }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmMainComputer({ action, host }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = action === "start"
      ? { type: "question" as const, buttons: ["登录", "取消"], defaultId: 1, cancelId: 1, title: "用 SSH 登录", message: `在 ${host} 上运行你的服务并登录？`,
          detail: "Flybots 会用你的 SSH 登录在那台电脑上启动 VoxLoom，并让它一直运行，关闭 Flybots 也不会停止。\n\n那里的 Agent 以你的身份运行，可以读写你在那台电脑上的文件并执行命令。能用你的账号 SSH 登录它的电脑，都可以连接同一套 Agent、对话和记忆。\n\n如果这台电脑的 Agent 已加入其他电脑上的群聊，它们会先退出。" }
      : { type: "warning" as const, buttons: ["停止", "取消"], defaultId: 1, cancelId: 1, title: "停止常驻引擎", message: `停止 ${host} 上的 VoxLoom？`,
          detail: "所有连接它的电脑都会断开，正在运行的任务会中断，并从这里的列表移除。Agent、对话和记忆保留在那台电脑上，再次用 SSH 登录后可以继续使用。" }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmTakeover({ group, machine, cost }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: ["Take the group over", "Cancel"], defaultId: 1, cancelId: 1, title: "Take a group over", message: `Make ${machine} the home of “${group}”?`,
      detail: `The machine the group lives on cannot be reached.\n\n${machine} will continue the group from its own copy. Posts the old home had logged but ${machine} never received are lost from the group; when the old home returns it is pointed at ${machine} and sends again what its own people wrote there.\n\n${cost}` }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmForget({ agent, group }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: ["Forget it all", "Cancel"], defaultId: 1, cancelId: 1, title: "Forget what an Agent learnt in a group", message: `Remove everything ${agent} learnt in “${group}”, including what it already keeps in its memory?`,
      detail: `${agent}'s private notes about this group, what it proposed from them, and the entries in its long-term memory that came from this group are deleted. This cannot be undone.` }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmRemovePerson({ person, group, note }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: ["Remove", "Cancel"], defaultId: 1, cancelId: 1, title: "Remove a person from a group", message: `Remove ${person} from “${group}”?`,
      detail: `${person} and their Agents leave the group at once, and their open turns end. ${note}` }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmRemoveContact({ name, state }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const withdraw = state === "pending_out"
    const options = { type: "warning" as const, buttons: [withdraw ? "Withdraw" : "Remove", "Cancel"], defaultId: 1, cancelId: 1, title: withdraw ? "Withdraw a contact request" : "Remove a contact",
      message: withdraw ? `Withdraw your request to ${name}?` : `Remove ${name} from your contacts?`,
      detail: withdraw ? "Their computer is told the request is withdrawn. You can ask again at any time." : "It ends on both computers. To become contacts again, one of you asks the other again." }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmA2aGrant({ full, message, detail }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: [full ? "完整授权" : "允许", "取消"], defaultId: 1, cancelId: 1, title: "外部调用权限", message, detail }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmTeam({ title, message, detail, button }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: [button, "取消"], defaultId: 1, cancelId: 1, title, message, detail }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  async confirmLeaveGroup({ group }) {
    const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
    const options = { type: "warning" as const, buttons: ["Leave", "Cancel"], defaultId: 1, cancelId: 1, title: "Leave a group", message: `Leave “${group}”?`,
      detail: "You and your Agents leave. The group stays readable here, but nothing new arrives, and what you already received cannot be taken back from your computer or from the others'." }
    const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
    return answer.response === 0
  },
  launchAtLogin: () => autostart.state(),
  setLaunchAtLogin: (enabled) => autostart.set(enabled),
  setUnreadCount: (count) => applyUnread(count),
  get a2aSharing() {
    if (a2aIdentity === null || quitting || restarting !== undefined) return undefined
    return {
      origin: a2aIdentity.origin,
      pin: a2aIdentity.pin,
      onIssuing: () => { issuedThisBoot = true },
      ...(a2aIdentity.liveOrigin ? { liveOrigin: a2aIdentity.liveOrigin, discovery: lanPublisher.status } : {}),
      async confirm(agent: string) {
        const parent = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : undefined
        const options = { type: "warning" as const, buttons: ["Publish", "Cancel"], defaultId: 1, cancelId: 1,
          title: "Share Agent over A2A", message: `Allow other people to call ${agent}?`,
          detail: "Flybots will prepare a QR code and a connection that you can copy or save. The key is valid for 14 days. Send it only to people you want to grant access." }
        const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)
        return answer.response === 0
      },
      copy: (text: string) => clipboard.writeText(text),
    }
  },
}

// From source, what `bun scripts/package.ts` staged last.
const desktopToolsDir = app.isPackaged ? join(process.resourcesPath, "desktop-tools") : join(app.getAppPath(), ".package", "desktop-tools")
const core: Core = createCore({
  computerDir: join(userData, "computer"),
  desktopTools: {
    resources: desktopToolsDir,
    binDir: desktopToolsBin, outputDir: join(userData, "desktop-tools", "output"), profileDir: join(userData, "desktop-tools", "browser"), execPath: process.execPath,
    ...(process.platform === "darwin" ? { accessibility: macAccessibility({
      program: join(desktopToolsDir, AGENT_DESKTOP_FILE), bundleId: app.isPackaged ? "family.fly.flybots" : null, trusted: (ask) => systemPreferences.isTrustedAccessibilityClient(ask) }) } : {}),
  },
  sidecar: { binSetting: settings.voxloomBin, dwsBinSetting: settings.dwsBin, dataDir, ownDataDir: join(userData, "voxloom"), shimDir: join(userData, "bin"), bundled: bundledVoxloom, serverEngines: () => readServerEngines(join(process.resourcesPath, "voxloom")), env: sidecarEnv },
  sidecarDeps: { engineDataGuard: new EngineDataGuard({
    file: join(userData, LAST_ENGINE_DIRECTORY_FILE),
    reportWriteFailure: message => {
      let savedDataDir: string | undefined = settings.dataDir
      try { savedDataDir = settingsStore.read().dataDir } catch { /* keep boot setting */ }
      const advice = buildNetworkStorageAdvice({
        userData,
        engineDataDir: core.sidecar.dataDir ?? dataDir ?? join(userData, "voxloom"),
        explicitEnvDataDir: process.env.FLYBOTS_VOXLOOM_DATA_DIR?.trim() || undefined,
        settingsDataDir: savedDataDir,
      })
      if (advice !== null) { void warnNetworkStorageDialog(advice); return }
      dialog.showErrorBox("Flybots engine directory", message)
    },
  }) },
  bundleFiles,
  secureFiles,
  async chooseSkillFolder() {
    const options = { title: "Choose a skill folder", buttonLabel: "Preview & Install", properties: ["openDirectory" as const] }
    const parent = dialogParent()
    const answer = parent === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
    return answer.canceled || answer.filePaths[0] === undefined ? null : answer.filePaths[0]
  },
  attachmentFiles,
  async previewA2aImage(bytes) {
    const win = new BrowserWindow({ width: 900, height: 680, show: false, title: "Attachment preview",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    win.webContents.on("will-navigate", event => event.preventDefault())
    const handles = core.attachments.handles
    const handle = handles.mintBytes(win, crypto.randomUUID(), bytes)
    try {
      if (!handle) throw new Error("Unsupported image")
      win.once("closed", () => handles.revokeOwner(win))
      win.on("page-title-updated", event => event.preventDefault())
      await win.loadURL(`${BLOB_SCHEME}://${handle}`)
      win.show()
    } catch (error) {
      win.destroy()
      throw error
    }
  },
  imageCodec,
  attachmentsTempDir: join(app.getPath("temp"), `flybots-open-${process.getuid?.() ?? "user"}`),
  a2aFiles,
  voice: electronVoiceTransport(() => settingsStore.read().proxy),
  a2a: { lookup: lookupA2aLan },
  imeAssetsDir: paths.imeAssets,
  account: { defaultServer: process.env.FLYBOTS_SERVER?.trim() || readCurrentBuildInfo()?.accountServer },
  appVersion: app.getVersion(),
  settingsIo: fileSettingsIo(settingsFile),
  qcaHistory: fileCacheIo(join(userData, "managed-qca-history.json")),
  qcaShellIo: fileCacheIo(join(userData, "qca-shell.json")),
  a2aHistoryIo: fileCacheIo(join(userData, "a2a-history.json")),
  marketplaceCacheDir: join(userData, "vivarium-marketplace"),
  a2aCacheDir: join(userData, "a2a-artifacts"),
  keyStore: new BotKeyStore(paths.botKeysFile(userData), secureStorage),
  clipboard: { readText: () => clipboard.readText(), writeText: (text: string) => clipboard.writeText(text) },
  desktop,
  defaultA2aSharingEnabled: app.isPackaged,
  listA2aInterfaces: listA2aHostCandidates,
  onProxyChanged: (proxy) => syncNetworkIntoSidecarEnv(proxy, settingsStore.read().p2pRelay),
  onP2pRelayChanged: (p2pRelay) => syncNetworkIntoSidecarEnv(settingsStore.read().proxy, p2pRelay),
  onThemeChanged: themeChanged,
  restartSidecar: restartLocalEngine,
  // Only http(s) URLs reach here (validated in src/shared/ipc.ts); the system browser opens them, never this app.
  openExternal: (url) => shell.openExternal(url),
  log: (message, error) => {
    // Only a bundle location is safe to log. IPC errors may contain user input or credentials.
    const location = error instanceof ReferenceError ? error.stack?.split("\n").slice(1)
      .map(line => line.match(/^\s+at .*[\\/]main\.cjs:(\d+):(\d+)\)?$/u)).find(match => match) : undefined
    console.error(`[flybots] ${message}: ${error instanceof Error ? error.name : "error"}${location ? ` at main.cjs:${location[1]}:${location[2]}` : ""}`)
  },
})
core.sidecar.onChange(view => {
  const own = view.state === "running" && core.sidecar.hasChild && !quitting
  lanPublisher.publish(own && a2aIdentity?.liveOrigin ? a2aIdentity.pin : null)
  if (!quitting && shouldWarnForSidecarFailure(view)) {
    let savedDataDir: string | undefined = settings.dataDir
    try { savedDataDir = settingsStore.read().dataDir } catch { /* keep boot setting */ }
    const advice = buildNetworkStorageAdvice({
      userData,
      engineDataDir: core.sidecar.dataDir ?? dataDir ?? join(userData, "voxloom"),
      explicitEnvDataDir: process.env.FLYBOTS_VOXLOOM_DATA_DIR?.trim() || undefined,
      settingsDataDir: savedDataDir,
    })
    if (advice !== null) void warnNetworkStorageDialog(advice)
  }
})

// Do not probe our own still-running listener as if it were a port conflict.
// Coalesce clicks so parallel restarts cannot reserve two different ports.
function restartLocalEngine(): Promise<void> {
  return restarting ??= (async () => {
    await checkLegacyAudience()
    await core.sidecar.stop()
    if (quitting) return
    await prepareRuntimeEnv()
    if (!quitting) await core.sidecar.start()
  })().finally(() => { restarting = undefined })
}

async function checkLegacyAudience(): Promise<void> {
  const identity = a2aIdentity
  if (issuedThisBoot || !identity?.upgrade || !core.sidecar.hasChild || core.sidecar.view.state !== "running") return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const invites = await Promise.race([
      core.registry.call("voxloom", async backend => backend.listA2aInvites?.()),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 800) }),
    ])
    if (invites && !issuedThisBoot && identity === a2aIdentity) identity.upgrade(invites)
  } catch { /* Keep the legacy audience on any uncertainty. */ }
  finally { clearTimeout(timer) }
}

/** What a run stream writes to: one renderer, gone when its WebContents is destroyed. */
function sinkFor(contents: WebContents): RunSink & GroupSink {
  return { send: (channel: string, message: RunStreamMessage | GroupStreamView) => { if (contents.isDestroyed()) return false; contents.send(channel, message); return true } }
}
const sinks = new WeakMap<WebContents, RunSink & GroupSink>()

function createWindow(options: Electron.BrowserWindowConstructorOptions, page: string, surface: ThemeSurface = "app"): BrowserWindow {
  // The theme reaches the page before first paint: the background colour here, `data-theme` from the preload (from its arguments).
  const win = new BrowserWindow({ ...options, show: false, backgroundColor: backgroundFor(surface), webPreferences: secureWebPreferences(paths.preload, [themeArgument(currentTheme)]) })
  surfaces.set(win, surface)
  paintedBackgrounds.set(win, backgroundFor(surface))
  const contents = win.webContents
  // A page loaded later in the same window (the chat window switching pages) starts with the arguments it was created with: tell it the current theme.
  contents.on("dom-ready", () => { if (!contents.isDestroyed()) contents.send(EVENT_THEME_CHANGED, currentTheme) })
  const sink = sinkFor(contents)
  sinks.set(contents, sink)
  denyNavigation(contents, openExternal)

  // The owner is here while a chat or quick window is focused or typed in: presence (online/away) for the groups with other people.
  win.on("focus", () => core.presence.used())
  contents.on("before-input-event", () => core.presence.used())
  // A closed or reloaded renderer stops the streams it was listening to (runs, groups, QCA sessions and A2A runs).
  // A window that closes or reloads also drops its staged files and every file handle it was given.
  contents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) { core.runs.detach(sink); core.groups.detach(sink); core.qcaShell.detach(sink); core.a2aShell.detach(sink); core.voice.detach(sink); core.attachments.windowClosed(sink) } })
  win.on("closed", () => { core.runs.detach(sink); core.groups.detach(sink); core.qcaShell.detach(sink); core.a2aShell.detach(sink); core.voice.detach(sink); core.attachments.windowClosed(sink) })

  void win.loadFile(page)
  return win
}

// ---------------------------------------------------------------- chat window

/** Which of the main window's two pages is loaded. The QCA workspace is the default; the local VoxLoom app is one typed switch away. */
let mainPage: AppPage = "qca"
let pageSwitchSeq = 0
const fullscreenGuard = new FullscreenGuard()
const pageFile = (page: AppPage): string => (page === "qca" ? paths.qcaIndex : paths.rendererIndex)

function sendFullscreen(win: BrowserWindow): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return
  win.webContents.send(EVENT_FULLSCREEN_CHANGED, isWindowFullscreen(win) || fullscreenGuard.guarding)
}

function closeInvitation(): void {
  if (invitationWindow && !invitationWindow.isDestroyed()) invitationWindow.destroy()
  invitationWindow = null
}

function showInvitationQr(png: string): void {
  const parent = mainWindow
  if (!parent || parent.isDestroyed() || !parent.isVisible() || mainPage !== "local") return
  closeInvitation()
  const { url, closeUrl, webPreferences } = invitationViewer(png)
  const area = screen.getDisplayMatching(parent.getBounds()).workArea
  const win = new BrowserWindow({
    parent, title: "Flybots · 一次性邀请", width: Math.min(432, area.width), height: Math.min(530, area.height),
    show: false, resizable: false, fullscreenable: false, maximizable: false, webPreferences,
  })
  invitationWindow = win
  denyNavigation(win.webContents, () => {})
  win.webContents.on("will-navigate", (event, target) => {
    event.preventDefault()
    if (target === closeUrl && invitationWindow === win) closeInvitation()
  })
  win.webContents.on("before-input-event", (event, input) => {
    if (invitationWindow !== win || !closeInvitationKey(input)) return
    event.preventDefault()
    closeInvitation()
  })
  const closeWithParent = () => { if (invitationWindow === win) closeInvitation() }
  parent.on("close", closeWithParent)
  const timer = setTimeout(() => { if (invitationWindow === win) closeInvitation() }, 10 * 60_000)
  win.once("closed", () => {
    parent.removeListener("close", closeWithParent)
    clearTimeout(timer)
    if (invitationWindow === win) invitationWindow = null
  })
  win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show() })
  void win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.destroy() })
}

function switchMainPage(win: BrowserWindow, page: AppPage, section?: "agent-links"): void {
  if (mainPage === page) return
  closeInvitation()
  mainPage = page
  surfaces.set(win, page === "qca" ? "qca" : "app")
  paintWindow(win, { skipIfFullscreen: true })
  fullscreenGuard.beforePageSwitch(win)
  const seq = ++pageSwitchSeq
  void win.loadFile(pageFile(page), section ? { hash: section } : {}).catch(() => { /* superseded or failed navigation */ }).finally(() => {
    if (seq !== pageSwitchSeq) return
    if (win.isDestroyed()) { fullscreenGuard.clear(); return }
    fullscreenGuard.afterPageSwitch(win)
    sendFullscreen(win)
  })
}

function createMainWindow(options: { show: boolean; page?: AppPage }): BrowserWindow {
  const page = options.page ?? "qca"
  mainPage = page
  const win = createWindow({ width: 1100, height: 760, minWidth: 720, minHeight: 480, title: "Flybots", ...(process.platform === "linux" ? { icon: paths.appIcon } : {}) }, pageFile(page), page === "qca" ? "qca" : "app")
  const syncFullscreen = (): void => sendFullscreen(win)
  const syncLeaveFullscreen = (): void => { if (!fullscreenGuard.guarding) sendFullscreen(win) }
  win.on("enter-full-screen", syncFullscreen)
  win.on("leave-full-screen", syncLeaveFullscreen)
  win.on("enter-html-full-screen", syncFullscreen)
  win.on("leave-html-full-screen", syncLeaveFullscreen)
  win.webContents.on("dom-ready", syncFullscreen)
  win.webContents.on("did-finish-load", syncFullscreen)
  win.once("ready-to-show", () => { if (options.show && !win.isVisible()) win.show() })
  win.on("hide", closeInvitation)
  win.on("closed", closeInvitation)
  win.on("close", (event) => {
    const decision = closeDecision({ trayAvailable: tray !== null, quitting })
    if (decision === "hide") { event.preventDefault(); win.hide() } else if (decision === "quit") app.quit()
  })
  // The person is looking at the app: stop asking for attention (a hint, so a desktop that cannot flash is not an error).
  win.on("focus", () => { if (process.platform !== "darwin") attempt(() => win.flashFrame(false)) })
  win.on("closed", () => {
    if (mainWindow === win) { mainWindow = null; fullscreenGuard.clear(); clearUnread() }
  })
  return win
}

function showMain(): BrowserWindow {
  const created = mainWindow === null || mainWindow.isDestroyed()
  if (created) mainWindow = createMainWindow({ show: true })
  const win = mainWindow!
  if (!created) revealWindow(win)
  return win
}

/** Loads one of the main window's two pages into the existing window (or creates it). The renderer never names a URL: the main process maps the typed page to its own file. */
function showPage(page: AppPage, section?: "agent-links"): void {
  hideQuick()
  if (mainWindow === null || mainWindow.isDestroyed()) { mainWindow = createMainWindow({ show: true, page }); return }
  const win = mainWindow
  switchMainPage(win, page, section)
  revealWindow(win)
}

function openInFlybots(target: OpenTarget): void {
  hideQuick()
  let win: BrowserWindow
  if (mainWindow === null || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow({ show: true, page: "local" })
    win = mainWindow
  } else {
    win = mainWindow
    // A quick-ask or tray target is a VoxLoom conversation: it lives on the local page, never the QCA workspace.
    switchMainPage(win, "local")
    revealWindow(win)
  }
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

function hideQuick(): void { if (quickIsVisible()) quickWindow!.hide() }
function toggleQuick(): void { if (quickIsVisible()) hideQuick(); else showQuick() }

function resizeQuick(height: number): void {
  const win = quickWindow
  if (win === null || win.isDestroyed()) return
  const bounds = win.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const next = clampQuickHeight(height, area)
  if (next !== bounds.height) win.setBounds({ ...bounds, height: next })
}

// ---------------------------------------------------------------- secure-input window (design D4)

/**
 * A small window of its own for the one thing the chat window must never do: take a secret. Same hardening as the others (sandbox, no
 * Node, navigation denied); its page is served only the three calls of the secure window. Closing it by hand is a cancel.
 */
function createSecureWindow(): BrowserWindow {
  const parent = dialogParent()
  const win = createWindow({
    width: 520, height: 560, minWidth: 420, minHeight: 360, title: "Flybots: enter a value", autoHideMenuBar: true, minimizable: false, maximizable: false, fullscreenable: false,
    ...(parent === undefined ? {} : { parent }),
  }, paths.secureIndex)
  win.setContentProtection(true) // where the system supports it, the typed value is kept out of screenshots and screen sharing
  win.once("ready-to-show", () => { if (!win.isDestroyed()) { win.show(); win.focus() } })
  win.on("closed", () => { if (secureWindow === win) secureWindow = null; core.secure.windowClosed() })
  return win
}

function showSecure(): void {
  const created = secureWindow === null || secureWindow.isDestroyed()
  if (created) secureWindow = createSecureWindow()
  const win = secureWindow!
  if (!created) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
  // A page that is still loading reads its request when it starts; one that is open is told to read again.
  const tell = (): void => { if (!win.isDestroyed()) win.webContents.send(EVENT_SECURE_REQUESTED) }
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", tell); else tell()
}

function closeSecure(): void {
  const win = secureWindow
  secureWindow = null
  if (win !== null && !win.isDestroyed()) win.close()
}

function secureEnded(view: SecureEndedView): void {
  if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_SECURE_ENDED, view)
}

// ---------------------------------------------------------------- tray

function trayAction(action: TrayAction): void {
  if (action === "show") showMain()
  else if (action === "quick") showQuick()
  else if (action === "about") showAbout()
  else app.quit()
}

function aboutContent(): ReturnType<typeof aboutText> {
  let build = null
  try { build = parseBuildInfo(readFileSync(join(app.getAppPath(), "dist", "build-info.json"), "utf8")) } catch { /* shown as unknown */ }
  return aboutText({
    appVersion: app.getVersion(), electronVersion: process.versions.electron, sdkVersion: sdkPackage.version, apiMajor: API_MAJOR, apiRevision: API_REVISION,
    build, bundled: bundledVoxloom?.() ?? null, packaged: app.isPackaged,
  })
}

function showAbout(): void {
  const about = aboutContent()
  const options = { type: "info" as const, title: about.title, message: about.message, detail: about.detail, buttons: ["OK", "Check for updates…"], defaultId: 0, cancelId: 0 }
  const parent = dialogParent()
  void (parent === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(parent, options))
    .then(async ({ response }) => {
      if (response !== 1 || quitting) return
      const checked = await releaseUpdater.check({ silent: false })
      if (quitting) return
      const p = dialogParent()
      if (checked.state === "downloaded" && checked.canInstallInPlace) {
        await releaseUpdater.downloadAndApply()
      } else if (checked.state === "available") {
        const actionLabel = checked.canInstallInPlace ? "下载并安装" : "下载更新"
        const detail = [
          `当前版本：v${checked.currentVersion}，最新版本：v${checked.latestVersion}`,
          ...(checked.notes ? [checked.notes] : []),
        ].join("\n\n")
        const prompt = { type: "info" as const, title: "Flybots 更新", message: `发现新版本 Flybots v${checked.latestVersion}`, detail, buttons: [actionLabel, "打开发布页", "取消"], defaultId: 0, cancelId: 2 }
        const choice = p ? await dialog.showMessageBox(p, prompt) : await dialog.showMessageBox(prompt)
        if (choice.response === 0) await releaseUpdater.downloadAndApply()
        else if (choice.response === 1) releaseUpdater.openReleasePage()
      } else {
        const message = checked.state === "downloading" ? `正在后台下载 v${checked.latestVersion}，完成后可在应用内重启更新。` : checked.message
        const prompt = { type: checked.state === "error" ? "warning" as const : "info" as const, title: "Flybots 更新", message: message ?? `当前已是最新版本（v${checked.currentVersion}）。`, buttons: ["好", "打开发布页"], defaultId: 0, cancelId: 0 }
        const choice = p ? await dialog.showMessageBox(p, prompt) : await dialog.showMessageBox(prompt)
        if (choice.response === 1) releaseUpdater.openReleasePage()
      }
    })
}

function refreshTray(): void {
  if (tray === null || tray.isDestroyed()) return
  const status = core.status()
  const template: MenuItemConstructorOptions[] = trayMenuModel(status, unreadCount).map((item) => {
    if (item.kind === "separator") return { type: "separator" }
    if (item.kind === "info") return { label: item.label, enabled: false }
    return { label: item.label, enabled: item.enabled, click: () => trayAction(item.action) }
  })
  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(trayTooltip(status, unreadCount))
}

// ---------------------------------------------------------------- unread hint
// The chat page reports one number (ipc `unread.report`); main never counts. Everything here is a hint on the app icon, so a
// desktop that cannot show it simply shows nothing (`attempt`), and nothing else in this file swallows an error.

/** The count last reported by the chat page (kept while the page reloads or is gone, until the next report). */
let unreadCount = 0
/** The label last applied, for the e2e hook. */
let unreadLabel = ""
let trayImages: { plain: Electron.NativeImage; dotted: Electron.NativeImage | null } | null = null

function attempt(fn: () => void): void {
  try { fn() } catch { /* this desktop cannot show the hint: no badge */ }
}

/** The icon with a dot painted into every representation, from the bitmap of the plain one (Electron bitmaps are BGRA). */
function dottedImage(plain: Electron.NativeImage, scaleFactors: number[]): Electron.NativeImage | null {
  try {
    let dotted: Electron.NativeImage | null = null
    for (const scaleFactor of scaleFactors) {
      const size = plain.getSize(scaleFactor)
      const bitmap = withUnreadDot(plain.toBitmap({ scaleFactor }), size.width, size.height, { order: "bgra" })
      if (dotted === null) dotted = nativeImage.createFromBitmap(Buffer.from(bitmap), { width: size.width, height: size.height, scaleFactor })
      else dotted.addRepresentation({ scaleFactor, width: size.width, height: size.height, buffer: Buffer.from(bitmap) })
    }
    return dotted
  } catch { return null }
}

function applyUnread(count: number): void {
  const win = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : null
  const hint = unreadHint(count, process.platform, unreadCount, { focused: win?.isFocused() === true, visible: win?.isVisible() === true })
  unreadCount = count
  unreadLabel = hint.label
  if (process.platform === "darwin") {
    attempt(() => app.dock?.setBadge(hint.dockBadge))
    attempt(() => { app.setBadgeCount(hint.badgeCount) })
  } else if (process.platform === "linux") {
    attempt(() => { app.setBadgeCount(hint.badgeCount) })
  } else if (process.platform === "win32" && win !== null) {
    attempt(() => {
      if (!hint.overlay) { win.setOverlayIcon(null, ""); return }
      const dot = nativeImage.createFromBitmap(Buffer.from(withUnreadDot(new Uint8Array(16 * 16 * 4), 16, 16, { order: "bgra", radius: 5 })), { width: 16, height: 16 })
      win.setOverlayIcon(dot, hint.text)
    })
  }
  if (tray !== null && !tray.isDestroyed() && trayImages !== null) {
    const next = hint.trayDot && trayImages.dotted !== null ? trayImages.dotted : trayImages.plain
    attempt(() => { tray?.setImage(next) })
    if (process.platform === "darwin") attempt(() => tray?.setTitle(hint.trayTitle))
  }
  refreshTray()
  if (hint.attention && win !== null) {
    if (process.platform === "darwin") attempt(() => { app.dock?.bounce("informational") })
    else attempt(() => win.flashFrame(true))
  }
}

/** The window is gone: nothing unread to point at. */
function clearUnread(): void {
  const win = mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : null
  applyUnread(0)
  if (win !== null && process.platform === "win32") attempt(() => win.setOverlayIcon(null, ""))
}

/** A tray, or null where the session cannot show one (the app then behaves as before: closing the window quits). */
function createTray(): Tray | null {
  try {
    const icons = paths.trayIcons(process.platform)
    const image = nativeImage.createFromPath(icons.small)
    if (image.isEmpty()) return null
    image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(icons.large) })
    if (icons.template) image.setTemplateImage(true)
    // A template image (macOS) cannot carry a colour: there the count is the tray title instead of a dotted icon.
    trayImages = { plain: image, dotted: icons.template ? null : dottedImage(image, [1, 2]) }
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
      const surface = event.senderFrame === event.sender.mainFrame ? surfaceOfUrl(event.senderFrame?.url.split("#")[0], { main: paths.rendererUrl, quick: paths.quickUrl, secure: paths.secureUrl, qca: paths.qcaUrl }) : null
      if (surface === null || ((channel === CHANNELS.pmLink || channel === CHANNELS.pmHub || channel === CHANNELS.pmHubChat || channel === CHANNELS.a2aShellPmChat || channel === CHANNELS.a2aShellPaste) && event.sender !== mainWindow?.webContents)) return { ok: false, error: { code: "not_granted", message: "This page may not call the app." } }
      return core.handlers[channel](payload, { sink: sinks.get(event.sender) ?? sinkFor(event.sender), surface })
    })
  }
}

if (singleInstance) {
  // A second start by the autostart entry (`--hidden`) must not pop the window up over what the user is doing.
  app.on("second-instance", (_event, argv) => { if (!argv.includes(HIDDEN_FLAG)) showMain() })
  app.on("activate", () => { showMain() })

  void app.whenReady().then(async () => {
    let oldSettings: unknown = {}
    try { if (existsSync(settingsFile)) oldSettings = JSON.parse(readFileSync(settingsFile, "utf8")) } catch { oldSettings = null }
    const legacy = legacyPmNetwork(oldSettings, process.env)
    if (process.platform === "darwin") pmLink = createPmDesktop({ home: join(userData, "pm-link"), role: "flybots", resources: process.resourcesPath, packaged: app.isPackaged, ...(legacy ? { legacy } : {}),
      clipboard: { readText: () => pmImportText ?? clipboard.readText(), writeText: text => clipboard.writeText(text) },
      showInvitationQr,
      ...(app.isPackaged ? { beforeSpawn: () => verifyPmHelper(process.resourcesPath) }
        : { helperPath: join(app.getAppPath(), "vendor", "pm-link", "helper.mjs") }) })
    const activeRunTraces = new Map<string, {
      status: "working" | "completed" | "failed"
      reply?: string
      partialReply: string
      trace: Array<{ id: string; kind: "status" | "thinking" | "tool" | "plan" | "progress"; label: string; detail?: string; status: "running" | "done" | "failed"; at: number }>
      error?: string
      completedAt?: number
    }>()
    const upsertRunTrace = (
      record: { trace: Array<{ id: string; kind: "status" | "thinking" | "tool" | "plan" | "progress"; label: string; detail?: string; status: "running" | "done" | "failed"; at: number }> },
      item: { id: string; kind: "status" | "thinking" | "tool" | "plan" | "progress"; label: string; detail?: string; status: "running" | "done" | "failed"; at: number },
    ) => {
      const idx = record.trace.findIndex((t) => t.id === item.id)
      if (idx >= 0) record.trace[idx] = { ...record.trace[idx], ...item }
      else {
        record.trace.push(item)
        if (record.trace.length > 40) record.trace.splice(0, record.trace.length - 40)
      }
    }
    const settleRunTrace = (
      record: { trace: Array<{ id: string; kind: "status" | "thinking" | "tool" | "plan" | "progress"; label: string; detail?: string; status: "running" | "done" | "failed"; at: number }> },
      status: "done" | "failed",
    ) => {
      for (let i = 0; i < record.trace.length; i++) {
        if (record.trace[i]!.status === "running") record.trace[i] = { ...record.trace[i]!, status }
      }
    }
    pmHub = createFlybotsPmHub({
      home: userData,
      listLocalAgents: async () => {
        try {
          const rows = await core.registry.call("voxloom", (b) => b.agents())
          return rows
            .filter((a) => a.owned !== false && a.kind !== "a2a")
            .map((a) => ({ agentId: String(a.agentId ?? ""), name: String(a.name ?? "").trim() }))
            .filter((a) => a.agentId && a.name)
        } catch {
          return []
        }
      },
      startLocalAgentRun: async ({ agentId, message, messageId }) => {
        return await core.registry.call("voxloom", async (b) => {
          const rows = await b.agents()
          const owned = rows.filter((a) => a.owned !== false && a.kind !== "a2a")
          const target = (agentId ? owned.find((a) => a.agentId === agentId) : owned[0]) ?? owned[0]
          if (!target) throw new Error("No local VoxLoom Agent available on this Mac.")
          const agentRef = { ownerAccountId: target.ownerAccountId, agentId: target.agentId }
          const conversation = agentThreadId(agentRef, "voxloom")
          const started = await b.startRun({ agent: agentRef, input: message, conversation, idempotencyKey: messageId })
          const record = {
            status: "working" as "working" | "completed" | "failed",
            partialReply: "",
            trace: [{ id: "start", kind: "status" as const, label: "Working on Mac…", status: "running" as const, at: Date.now() }],
          } as {
            status: "working" | "completed" | "failed"
            reply?: string
            partialReply: string
            trace: Array<{ id: string; kind: "status" | "thinking" | "tool" | "plan" | "progress"; label: string; detail?: string; status: "running" | "done" | "failed"; at: number }>
            error?: string
            completedAt?: number
          }
          activeRunTraces.set(started.taskId, record)
          void (async () => {
            try {
              for await (const logged of b.events(started.taskId)) {
                const ev = logged.event as Record<string, unknown>
                const kind = typeof ev.kind === "string" ? ev.kind : ""
                const at = logged.at || Date.now()
                if (kind === "stage" || kind === "status") {
                  const code = typeof ev.code === "string" ? ev.code : kind
                  upsertRunTrace(record, { id: `${kind}:${code}`, kind: kind === "stage" ? "progress" : "status", label: code, status: "running", at })
                } else if (kind === "body.delta") {
                  const delta = typeof ev.delta === "string" ? ev.delta : ""
                  if (delta) record.partialReply = (record.partialReply + delta).slice(-32_000)
                } else if (kind === "body.commit") {
                  const txt = typeof ev.text === "string" ? ev.text : ""
                  if (ev.purpose === "progress" && txt.trim()) {
                    upsertRunTrace(record, { id: `progress:${logged.readSeq}`, kind: "progress", label: txt.trim().slice(0, 120), status: "done", at })
                  } else if (txt) {
                    record.partialReply = txt.slice(-32_000)
                  }
                } else if (kind === "body.reset") {
                  record.partialReply = ""
                } else if (kind === "peer.reply") {
                  const agentObj = ev.agent as { name?: string } | undefined
                  const txt = typeof ev.text === "string" ? ev.text.slice(0, 200) : ""
                  upsertRunTrace(record, { id: `peer:${logged.readSeq}`, kind: "progress", label: agentObj?.name || "Peer reply", detail: txt, status: "done", at })
                } else if (kind === "question") {
                  const txt = typeof ev.text === "string" ? ev.text.slice(0, 200) : ""
                  upsertRunTrace(record, { id: `question:${logged.readSeq}`, kind: "status", label: "Waiting for input on Mac", detail: txt, status: "running", at })
                } else if (kind === "terminal") {
                  const code = typeof ev.code === "string" ? ev.code : ""
                  if (code === "failed" || code === "cancelled") {
                    record.status = "failed"
                    record.error = typeof ev.modelFailureLine === "string" ? ev.modelFailureLine : (typeof ev.reasonCode === "string" ? ev.reasonCode : code)
                    settleRunTrace(record, "failed")
                  } else {
                    record.status = "completed"
                    if (record.partialReply.trim()) record.reply = record.partialReply.trim()
                    settleRunTrace(record, "done")
                  }
                  record.completedAt = Date.now()
                }
              }
            } catch {
              // Fall back to getRun polling in pollLocalAgentRun.
            } finally {
              const t = setTimeout(() => { activeRunTraces.delete(started.taskId) }, 5 * 60_000)
              t.unref?.()
            }
          })()
          return { taskId: started.taskId }
        })
      },
      pollLocalAgentRun: async ({ taskId }) => {
        const record = activeRunTraces.get(taskId)
        try {
          const run = await core.registry.call("voxloom", (b) => b.getRun(taskId))
          if (run.status === "completed") {
            const reply = run.result?.text?.trim() || record?.reply || record?.partialReply.trim() || "已完成。"
            if (record) {
              record.status = "completed"
              record.reply = reply
              record.completedAt = record.completedAt ?? Date.now()
              settleRunTrace(record, "done")
            }
            return { status: "completed", reply, ...(record?.trace.length ? { trace: record.trace.map((t) => ({ ...t })) } : {}) }
          }
          if (run.status === "failed" || run.status === "cancelled") {
            const error = run.failure?.modelFailureLine || run.result?.text || run.failure?.reasonCode || `Agent run ${run.status}.`
            if (record) {
              record.status = "failed"
              record.error = error
              record.completedAt = record.completedAt ?? Date.now()
              settleRunTrace(record, "failed")
            }
            return { status: "failed", error, ...(record?.trace.length ? { trace: record.trace.map((t) => ({ ...t })) } : {}) }
          }
        } catch {
          // Return cached event trace if getRun transiently failed.
        }
        if (record) {
          return {
            status: record.status,
            ...(record.reply !== undefined ? { reply: record.reply } : {}),
            ...(record.partialReply ? { partialReply: record.partialReply } : {}),
            ...(record.trace.length ? { trace: record.trace.map((t) => ({ ...t })) } : {}),
            ...(record.error !== undefined ? { error: record.error } : {}),
          }
        }
        return { status: "working" }
      },
      runLocalAgent: async ({ agentId, message }) => {
        return await core.registry.call("voxloom", async (b) => {
          const rows = await b.agents()
          const owned = rows.filter((a) => a.owned !== false && a.kind !== "a2a")
          const target = (agentId ? owned.find((a) => a.agentId === agentId) : owned[0]) ?? owned[0]
          if (!target) throw new Error("No local VoxLoom Agent available on this Mac.")
          const agentRef = { ownerAccountId: target.ownerAccountId, agentId: target.agentId }
          const conversation = agentThreadId(agentRef, "voxloom")
          const started = await b.startRun({ agent: agentRef, input: message, conversation, idempotencyKey: crypto.randomUUID() })
          const deadline = Date.now() + 90_000
          let run = started
          while ((run.status === "queued" || run.status === "running") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 600))
            run = await b.getRun(started.taskId)
          }
          if (run.status === "failed") throw new Error(run.result?.text || "Agent run failed.")
          return run.result?.text || (run.status === "completed" ? "已完成。" : "仍在后台执行中。")
        })
      },
      readLocalAgentHistory: async ({ agentId, limit }) => {
        return await core.registry.call("voxloom", async (b) => {
          const rows = await b.agents()
          const owned = rows.filter((a) => a.owned !== false && a.kind !== "a2a")
          const target = (agentId ? owned.find((a) => a.agentId === agentId) : owned[0]) ?? owned[0]
          if (!target) return []
          const agentRef = { ownerAccountId: target.ownerAccountId, agentId: target.agentId }
          const conversation = agentThreadId(agentRef, "voxloom")
          const history = await b.conversationRuns(conversation, { limit })
          const sorted = [...history.runs].sort((a, bRun) => a.run.createdAt - bRun.run.createdAt)
          const messages: Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }> = []
          for (const turn of sorted) {
            const prompt = (turn.input || turn.run.input || "").trim()
            if (prompt) {
              messages.push({ id: `${turn.run.taskId}:u`, role: "user", text: prompt, createdAt: turn.run.createdAt })
            }
            const reply = turn.run.result?.text?.trim() ?? ""
            if (reply) {
              messages.push({ id: `${turn.run.taskId}:a`, role: "assistant", text: reply, createdAt: turn.run.result?.completedAt ?? turn.run.createdAt + 1 })
            }
          }
          return messages.slice(-Math.max(1, Math.min(limit, 100)))
        })
      },
      onChanged: (snap) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(EVENT_PM_HUB, snap as never)
        }
      },
      onChatChanged: (contactId, snapshot) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(EVENT_PM_HUB_CHAT, { contactId, snapshot } as never)
        }
      },
    })
    // The interface may have rejoined Wi-Fi with the same address but lost multicast membership.
    powerMonitor.on("resume", () => {
      lanPublisher.refresh(true)
      pmHub?.ensureConnected()
      void pmHub?.refreshPms().catch(() => undefined)
      void pmHub?.syncLocalAgents().catch(() => undefined)
    })
    powerMonitor.on("unlock-screen", () => {
      pmHub?.ensureConnected()
      void pmHub?.refreshPms().catch(() => undefined)
      void pmHub?.syncLocalAgents().catch(() => undefined)
    })
    // The page asks for nothing: camera, notifications, clipboard-read and the rest are all refused. Two exceptions: the
    // microphone, for the chat window while its voice call is open, and clipboard writes (never reads) from the app's own
    // pages, so a message's Copy button works without a text selection.
    const grant = (contents: WebContents | null, permission: string, details?: { mediaType?: string; mediaTypes?: readonly string[] }): boolean =>
      pagePermissionGranted({
        permission,
        frameUrl: contents?.getURL().split("#")[0],
        pages: { main: paths.rendererUrl, quick: paths.quickUrl, secure: paths.secureUrl, qca: paths.qcaUrl },
        isMainWindow: contents !== null && contents === mainWindow?.webContents,
        voiceActive: core.voice.active,
        details,
      })
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(grant(contents, permission, "mediaTypes" in details ? { mediaTypes: details.mediaTypes ?? [] } : undefined))
    })
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => grant(contents, permission, details))
    registerIpc()
    // `flybots-blob://<handle>`: pictures of a group, by a handle this process minted for the window. Read only, pictures only, nothing that is a path.
    protocol.handle(BLOB_SCHEME, (request) => serveBlob({ url: request.url, method: request.method }, {
      handles: core.attachments.handles,
      cache: core.attachments.cache,
      fetch: (ref) => core.attachments.fetchBlob(ref),
      fetchArtifact: (ref) => core.attachments.fetchArtifact(ref),
      rasterizeSvg: (bytes) => core.attachments.rasterizeSvg(bytes),
    }))
    core.attachments.cleanupTemp()
    core.attachments.onProgress((owner, view) => { (owner as GroupSink).send(EVENT_ATTACH_PROGRESS, view as never) })
    core.onStatus((status) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(EVENT_STATUS_CHANGED, status)
      refreshTray()
    })
    // What changed in a bot's account, to the chat window only, as the narrow hint and nothing else.
    core.onAccountChange((hint) => { if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_ACCOUNT_CHANGED, hint) })
    // Unfocused desktop notification when a background Watch wakes, expires or fails.
    // A watch that wakes an Agent in a conversation announces itself twice (the watch, then the turn it starts): the turn's notification is skipped while the watch's is fresh.
    const watchNoticeAt = new Map<string, number>()
    core.onWatchTriggered((notice) => {
      const focused = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused()
      if (focused || !Notification.isSupported()) return
      if (notice.conversationId !== null) watchNoticeAt.set(`${notice.botId}\0${notice.conversationId}`, Date.now())
      const body = notice.status === "expired"
        ? "后台监控已超时结束，点击查看详情。"
        : notice.status === "failed"
          ? "后台监控遇到错误已停止，点击查看详情。"
          : "后台监控条件已触发，助手正在汇报结果。"
      const note = new Notification({ title: notice.title, body })
      note.on("click", () => {
        if (notice.conversationId !== null) {
          openInFlybots({ botId: notice.botId, agent: { ownerAccountId: notice.ownerAccountId, agentId: notice.agentId }, conversationId: notice.conversationId })
        } else {
          showMain()
        }
      })
      note.show()
    })
    const wakeNotices = new NoticeBatch<Parameters<Parameters<typeof core.onWakeStarted>[0]>[0]>((notices) => {
      const first = notices[0]!
      const together = notices.every((notice) => notice.botId === first.botId && notice.conversationId === first.conversationId)
      const note = new Notification(notices.length === 1
        ? { title: "后台任务已完成", body: "助手正在对话中汇报结果，点击查看。" }
        : { title: `又有 ${notices.length} 个后台任务完成`, body: together ? "结果都在同一个对话里，点击查看。" : "结果在各自的对话里，点击查看。" })
      note.on("click", () => {
        if (together) openInFlybots({ botId: first.botId, agent: { ownerAccountId: first.ownerAccountId, agentId: first.agentId }, conversationId: first.conversationId })
        else showMain()
      })
      note.show()
    })
    app.on("browser-window-focus", (_event, win) => { if (win === mainWindow) wakeNotices.clear(); core.recheckDesktopTools() })
    // Unfocused desktop notification when background work finished and the Agent is now telling the conversation about it.
    core.onWakeStarted((notice) => {
      const focused = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused()
      if (focused || !Notification.isSupported()) return
      const key = `${notice.botId}\0${notice.conversationId}`
      if (Date.now() - (watchNoticeAt.get(key) ?? 0) < 120_000) return
      wakeNotices.add(notice)
    })
    // Unfocused desktop notification when an inbound A2A task parks for the owner's approval: the decision is made on the engine's Console.
    core.onA2aApproval((notice) => {
      const focused = mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused()
      if (focused || !Notification.isSupported()) return
      const note = new Notification({ title: "外部任务等待审批", body: `有 ${notice.count} 个调用被拦下，等待你的批准（在引擎 Console 裁决）。点击查看。` })
      note.on("click", () => showMain())
      note.show()
    })
    tray = createTray()
    // Started by the login item: stay in the tray. Without a tray the flag is ignored, so the app is never invisible and unreachable.
    const hidden = shouldStartHidden({ argv: process.argv, wasOpenedAtLogin: process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin, trayAvailable: tray !== null })
    mainWindow = createMainWindow({ show: !hidden })
    refreshTray()
    shortcuts.apply(effectiveShortcut(settings))
    if (process.env.FLYBOTS_E2E === "1") {
      // Test hooks for the headless end-to-end run (`bun run e2e`): the same code the shortcut and the tray menu call.
      ;(globalThis as { __flybots?: unknown }).__flybots = {
        toggleQuick, showMain, trayAction, secureOpen: () => secureWindow !== null && !secureWindow.isDestroyed(), secureBounds: () => secureWindow?.getBounds() ?? null, hasTray: () => tray !== null, unreadLabel: () => unreadLabel, quickVisible: quickIsVisible,
        quickBounds: () => quickWindow?.getBounds() ?? null, shortcut: () => shortcuts.status, mainVisible: () => mainWindow?.isVisible() === true,
        keyStorage: () => secureStorage.isEncryptionAvailable(), sidecarBinary: () => core.sidecar.binary, sidecarView: () => core.sidecar.view, about: () => aboutContent(), launchAtLogin: () => autostart.state(), appPath: () => app.getAppPath(),
      }
    }
    await prepareRuntimeEnv()
    if (quitting) return
    void core.start().catch((error) => console.error("[flybots] sidecar start failed", error instanceof Error ? error.name : "error"))
    if (process.env.FLYBOTS_E2E !== "1") {
      setTimeout(() => { if (!quitting) void releaseUpdater.check({ silent: true }) }, 4_000).unref?.()
      setInterval(() => { if (!quitting) void releaseUpdater.check({ silent: true }) }, 6 * 60 * 60_000).unref?.()
    }
  })

  // Hiding to the tray keeps windows alive; without a tray the main window's close already quit the app.
  app.on("window-all-closed", () => { if (tray === null) app.quit() })

  // Quit once the sidecar we started (if any) is stopped. An attached VoxLoom is left running.
  app.on("before-quit", (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    closeInvitation()
    pmLink?.close()
    pmHub?.close()
    releaseUpdater.cleanup()
    clearUnread()
    shortcuts.dispose()
    core.attachments.cleanupTemp()
    imageCodec.dispose()
    lanPublisher.publish(null)
    void checkLegacyAudience().then(() => core.stop()).finally(() => app.exit(0))
  })
}
