// Where the built app lives, relative to its root (`app.getAppPath()`): one place, so the windows, the preload script
// and the sender check agree on the same files.
import { lstatSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export const LAST_ENGINE_DIRECTORY_FILE = "last-engine-directory.json"

/** Linux release packages historically used the npm name. Keep that profile even if the package display name changes. */
export function linuxUserData(appData: string, electronDefault: string, exists = (file: string) => lstatSync(file, { throwIfNoEntry: false }) !== undefined): { path: string; otherProfile?: string } {
  const standard = join(appData, "flybots")
  const capitalized = join(appData, "Flybots")
  // The launcher may create Flybots/desktop.log on its own. Count only files that represent saved application state.
  const hasProfile = (dir: string): boolean => ["settings.json", "bot-keys.json", "qca-shell.json", LAST_ENGINE_DIRECTORY_FILE, "voxloom/registry.sqlite", "voxloom/credentials.json", "voxloom/users"]
    .some(file => exists(join(dir, file)))
  if (!hasProfile(capitalized)) return { path: standard }
  if (!hasProfile(standard)) return { path: capitalized }
  // If both contain state, keep using the one the same build would already have opened.
  return electronDefault === capitalized ? { path: capitalized, otherProfile: standard } : { path: standard, otherProfile: capitalized }
}

export interface AppPaths {
  preload: string
  rendererIndex: string
  /** The `file:` URL of the chat page: one of the two frames whose IPC calls are served. */
  rendererUrl: string
  quickIndex: string
  /** The `file:` URL of the quick-ask page: the other frame whose (narrower) set of calls is served. */
  quickUrl: string
  secureIndex: string
  /** The `file:` URL of the secure-input page: the third frame, served only the calls of the secure window (read its request, submit, cancel). */
  secureUrl: string
  /** The QCA workspace page: the main window's default surface. */
  qcaIndex: string
  /** The `file:` URL of the QCA workspace page: served the QCA shell and the page switch, never the management channels. */
  qcaUrl: string
  /** The app icon (Linux window icon; the packager takes the platform icons from assets/ itself). */
  appIcon: string
  /** The built-in input method's dictionary and indexes; only the main process reads these files. */
  imeAssets: string
  settingsFile: (userData: string) => string
  botKeysFile: (userData: string) => string
  /** Tray glyphs: dark for macOS template images, light for the other platforms' dark panels. */
  trayIcons: (platform: NodeJS.Platform) => { small: string; large: string; template: boolean }
}

export function appPaths(appRoot: string): AppPaths {
  const rendererIndex = join(appRoot, "dist", "renderer", "index.html")
  const quickIndex = join(appRoot, "dist", "renderer", "quick.html")
  const secureIndex = join(appRoot, "dist", "renderer", "secure.html")
  const qcaIndex = join(appRoot, "dist", "renderer", "qca.html")
  return {
    secureIndex,
    secureUrl: pathToFileURL(secureIndex).href,
    qcaIndex,
    qcaUrl: pathToFileURL(qcaIndex).href,
    preload: join(appRoot, "dist", "preload.cjs"),
    rendererIndex,
    rendererUrl: pathToFileURL(rendererIndex).href,
    quickIndex,
    quickUrl: pathToFileURL(quickIndex).href,
    appIcon: join(appRoot, "assets", "icons", "512x512.png"),
    imeAssets: join(appRoot, "assets", "ime"),
    settingsFile: (userData) => join(userData, "settings.json"),
    botKeysFile: (userData) => join(userData, "bot-keys.json"),
    trayIcons: (platform) => {
      const template = platform === "darwin"
      const prefix = template ? "tray" : "tray-light"
      return { small: join(appRoot, "assets", `${prefix}-16.png`), large: join(appRoot, "assets", `${prefix}-32.png`), template }
    },
  }
}
