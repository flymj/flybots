// The Settings view's backend: the quick-ask shortcut, the VoxLoom binary path and the data directory. The shortcut
// applies at once (and is stored only if the system accepted it); the other two are stored and take effect at the next
// start, which the view says. A new binary path needs a native confirmation the page cannot give.
import { accessSync, constants, existsSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { DEFAULT_SHORTCUT } from "../shared/accelerator.ts"
import type { SettingsPatch } from "../shared/ipc.ts"
import { checkA2aHost, checkA2aPort, checkP2pRelayCertPin, checkP2pRelayUrl, checkProxySettings } from "../shared/network-settings.ts"
import type { A2aInterfaceOption, A2aSharingSettings, P2pRelaySettings, ProxySettings, SettingsView } from "../shared/model.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { DesktopHooks } from "./desktop.ts"
import { DEFAULT_THEME, type Theme } from "../shared/theme.ts"
import { effectiveShortcut, type SettingsStore } from "./settings.ts"

export interface SettingsServiceDeps {
  store: SettingsStore
  keys: BotKeyStore
  desktop: DesktopHooks
  defaultA2aSharingEnabled?: boolean
  listA2aInterfaces?: () => A2aInterfaceOption[]
  onProxyChanged?: (proxy: ProxySettings | undefined) => void
  onP2pRelayChanged?: (p2pRelay: P2pRelaySettings | undefined) => void
  onDwsBinChanged?: (dwsBin: string | undefined) => void
  /** "Appear offline in groups" was changed: every engine is told now. */
  onAppearOfflineChanged?: (value: boolean) => void
  /** The colour theme was changed (and stored): the windows are told now. */
  onThemeChanged?: (theme: Theme) => void
}

export class SettingsService {
  readonly #store: SettingsStore
  readonly #keys: BotKeyStore
  readonly #desktop: DesktopHooks
  readonly #defaultA2aSharingEnabled: boolean
  readonly #listA2aInterfaces: () => A2aInterfaceOption[]
  readonly #onProxyChanged: ((proxy: ProxySettings | undefined) => void) | undefined
  readonly #onP2pRelayChanged: ((p2pRelay: P2pRelaySettings | undefined) => void) | undefined
  readonly #onDwsBinChanged: ((dwsBin: string | undefined) => void) | undefined
  readonly #onAppearOfflineChanged: ((value: boolean) => void) | undefined
  readonly #onThemeChanged: ((theme: Theme) => void) | undefined

  constructor(deps: SettingsServiceDeps) {
    this.#store = deps.store
    this.#keys = deps.keys
    this.#desktop = deps.desktop
    this.#defaultA2aSharingEnabled = deps.defaultA2aSharingEnabled ?? false
    this.#listA2aInterfaces = deps.listA2aInterfaces ?? (() => [])
    this.#onProxyChanged = deps.onProxyChanged
    this.#onP2pRelayChanged = deps.onP2pRelayChanged
    this.#onDwsBinChanged = deps.onDwsBinChanged
    this.#onAppearOfflineChanged = deps.onAppearOfflineChanged
    this.#onThemeChanged = deps.onThemeChanged
  }

  view(): SettingsView {
    const settings = this.#store.read()
    const live = this.#desktop.shortcut()
    const a2a = settings.a2aSharing
    const sharing = this.#desktop.a2aSharing
    const relay = settings.p2pRelay
    return {
      ...(this.#desktop.checkForUpdates ? { canCheckForUpdates: true as const } : {}),
      shortcut: live.state === "off" && live.accelerator === "" ? { accelerator: effectiveShortcut(settings) ?? "", state: "off" } : live,
      defaultShortcut: DEFAULT_SHORTCUT,
      voxloomBin: settings.voxloomBin ?? null,
      dataDir: settings.dataDir ?? null,
      dwsBin: settings.dwsBin ?? null,
      keyStorage: this.#keys.available() ? "available" : "unavailable",
      launchAtLogin: this.#desktop.launchAtLogin(),
      proxy: settings.proxy ?? { mode: "system" },
      stripImageMetadata: settings.stripImageMetadata !== false,
      appearOffline: settings.appearOffline === true,
      theme: settings.theme ?? DEFAULT_THEME,
      a2aSharing: {
        enabled: a2a?.enabled ?? this.#defaultA2aSharingEnabled,
        host: a2a?.host ?? null,
        port: a2a?.port ?? null,
        activePort: sharing ? Number(new URL(sharing.origin).port || 443) : null,
        ...(sharing?.discovery ? { discovery: sharing.discovery } : {}),
        interfaces: this.#listA2aInterfaces(),
      },
      p2pRelay: {
        enabled: relay?.enabled ?? false,
        url: relay?.url ?? null,
        certPin: relay?.certPin ?? null,
        configured: relay?.enabled === true && typeof relay.url === "string" && relay.url !== "",
        connected: false,
      },
    }
  }

  async update(patch: SettingsPatch): Promise<SettingsView> {
    const current = this.#store.read()
    // Validate everything first, so a refused field leaves the others unapplied.
    if (patch.voxloomBin !== undefined && patch.voxloomBin !== null && patch.voxloomBin.includes("/") && !isFile(patch.voxloomBin)) {
      throw new AgentApiError("invalid_request", "There is no file at this path. Give the path of the voxloom binary, or just its name if it is on your PATH.", 0)
    }
    if (patch.dataDir !== undefined && patch.dataDir !== null && !isUsableDirectory(patch.dataDir)) {
      throw new AgentApiError("invalid_request", "This is not a directory, and its parent directory does not exist either.", 0)
    }
    if (patch.dwsBin !== undefined && patch.dwsBin !== null) {
      if (!isFile(patch.dwsBin)) {
        throw new AgentApiError("invalid_request", "There is no file at this path. Give the absolute path of an executable dws binary or script.", 0)
      }
      if (!isExecutable(patch.dwsBin)) {
        throw new AgentApiError("invalid_request", "This file is not executable. Run chmod +x on the dws binary or script and try again.", 0)
      }
    }
    let nextProxy: ProxySettings | undefined
    if (patch.proxy !== undefined) {
      const checked = checkProxySettings(patch.proxy)
      if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
      nextProxy = checked.value
    }
    let nextA2a: A2aSharingSettings | undefined
    if (patch.a2aSharing !== undefined) {
      const prev = current.a2aSharing ?? { enabled: this.#defaultA2aSharingEnabled }
      const enabled = patch.a2aSharing.enabled ?? prev.enabled
      let host = prev.host
      if (patch.a2aSharing.host !== undefined) {
        if (patch.a2aSharing.host === null) host = undefined
        else {
          const checked = checkA2aHost(patch.a2aSharing.host)
          if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
          host = checked.value
        }
      }
      let port = prev.port
      if (patch.a2aSharing.port !== undefined) {
        if (patch.a2aSharing.port === null) port = undefined
        else {
          const checked = checkA2aPort(patch.a2aSharing.port)
          if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
          port = checked.value
        }
      }
      nextA2a = { enabled, ...(host === undefined ? {} : { host }), ...(port === undefined ? {} : { port }) }
    }
    let nextP2pRelay: P2pRelaySettings | undefined
    if (patch.p2pRelay !== undefined) {
      const prev = current.p2pRelay ?? { enabled: false }
      const enabled = patch.p2pRelay.enabled ?? prev.enabled
      let url = prev.url
      if (patch.p2pRelay.url !== undefined) {
        if (patch.p2pRelay.url === null) url = undefined
        else {
          const checked = checkP2pRelayUrl(patch.p2pRelay.url)
          if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
          url = checked.value
        }
      }
      let certPin = prev.certPin
      if (patch.p2pRelay.certPin !== undefined) {
        if (patch.p2pRelay.certPin === null) certPin = undefined
        else {
          const checked = checkP2pRelayCertPin(patch.p2pRelay.certPin)
          if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
          certPin = checked.value
        }
      }
      if (enabled && url === undefined) throw new AgentApiError("invalid_request", "Provide a P2P relay URL before enabling it.", 0)
      nextP2pRelay = { enabled, ...(url === undefined ? {} : { url }), ...(certPin === undefined ? {} : { certPin }) }
    }
    if (patch.voxloomBin !== undefined && patch.voxloomBin !== null && patch.voxloomBin !== current.voxloomBin) {
      if (!(await this.#desktop.confirmBinaryChange(patch.voxloomBin, "voxloom"))) throw new AgentApiError("not_granted", "The change was not confirmed, so it was not applied.", 0)
    }
    if (patch.dwsBin !== undefined && patch.dwsBin !== null && patch.dwsBin !== current.dwsBin) {
      if (!(await this.#desktop.confirmBinaryChange(patch.dwsBin, "dws"))) throw new AgentApiError("not_granted", "The change was not confirmed, so it was not applied.", 0)
    }
    if (patch.shortcut !== undefined) {
      const status = this.#desktop.applyShortcut(patch.shortcut === "" ? null : patch.shortcut)
      if (status.state === "failed") throw new AgentApiError("shortcut_unavailable", status.reason ?? "The shortcut could not be registered.", 0)
    }
    if (patch.launchAtLogin !== undefined) {
      const now = this.#desktop.launchAtLogin()
      if (!now.supported) throw new AgentApiError("unavailable", now.reason, 0)
      // The system is the source of truth: nothing is stored here, and the answer is read back from it.
      if (now.enabled !== patch.launchAtLogin || now.note !== undefined) {
        try { this.#desktop.setLaunchAtLogin(patch.launchAtLogin) } catch (error) { throw new AgentApiError("unavailable", error instanceof Error ? error.message : "Launch at login could not be changed.", 0) }
      }
    }
    const saved = this.#store.update((raw) => {
      if (patch.shortcut !== undefined) raw.quickAskShortcut = patch.shortcut
      if (patch.voxloomBin !== undefined) { if (patch.voxloomBin === null) delete raw.voxloomBin; else raw.voxloomBin = patch.voxloomBin }
      if (patch.dataDir !== undefined) { if (patch.dataDir === null) delete raw.dataDir; else raw.dataDir = patch.dataDir }
      if (patch.dwsBin !== undefined) { if (patch.dwsBin === null) delete raw.dwsBin; else raw.dwsBin = patch.dwsBin }
      if (nextProxy !== undefined) raw.proxy = nextProxy
      if (nextA2a !== undefined) raw.a2aSharing = nextA2a
      if (nextP2pRelay !== undefined) raw.p2pRelay = nextP2pRelay
      if (patch.stripImageMetadata !== undefined) raw.stripImageMetadata = patch.stripImageMetadata
      if (patch.appearOffline !== undefined) { if (patch.appearOffline) raw.appearOffline = true; else delete raw.appearOffline }
      if (patch.theme !== undefined) { if (patch.theme === DEFAULT_THEME) delete raw.theme; else raw.theme = patch.theme }
    })
    if (nextProxy !== undefined) this.#onProxyChanged?.(saved.proxy)
    if (nextP2pRelay !== undefined) this.#onP2pRelayChanged?.(saved.p2pRelay)
    if (patch.dwsBin !== undefined && saved.dwsBin !== current.dwsBin) this.#onDwsBinChanged?.(saved.dwsBin)
    if (patch.appearOffline !== undefined) this.#onAppearOfflineChanged?.(patch.appearOffline)
    if (patch.theme !== undefined) this.#onThemeChanged?.(saved.theme ?? DEFAULT_THEME)
    return this.view()
  }
}

const isFile = (path: string): boolean => { try { return statSync(path).isFile() } catch { return false } }
const isExecutable = (path: string): boolean => { try { accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK); return true } catch { return false } }
function isUsableDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return existsSync(dirname(path)) }
}
