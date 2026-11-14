// The Settings view's backend: the quick-ask shortcut, the VoxLoom binary path and the data directory. The shortcut
// applies at once (and is stored only if the system accepted it); the other two are stored and take effect at the next
// start, which the view says. A new binary path needs a native confirmation the page cannot give.
import { existsSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { DEFAULT_SHORTCUT } from "../shared/accelerator.ts"
import type { SettingsPatch } from "../shared/ipc.ts"
import type { SettingsView } from "../shared/model.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { DesktopHooks } from "./desktop.ts"
import { effectiveShortcut, type SettingsStore } from "./settings.ts"

export class SettingsService {
  readonly #store: SettingsStore
  readonly #keys: BotKeyStore
  readonly #desktop: DesktopHooks
  constructor(deps: { store: SettingsStore; keys: BotKeyStore; desktop: DesktopHooks }) { this.#store = deps.store; this.#keys = deps.keys; this.#desktop = deps.desktop }

  view(): SettingsView {
    const settings = this.#store.read()
    const live = this.#desktop.shortcut()
    return {
      shortcut: live.state === "off" && live.accelerator === "" ? { accelerator: effectiveShortcut(settings) ?? "", state: "off" } : live,
      defaultShortcut: DEFAULT_SHORTCUT,
      voxloomBin: settings.voxloomBin ?? null,
      dataDir: settings.dataDir ?? null,
      keyStorage: this.#keys.available() ? "available" : "unavailable",
      launchAtLogin: this.#desktop.launchAtLogin(),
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
    if (patch.voxloomBin !== undefined && patch.voxloomBin !== null && patch.voxloomBin !== current.voxloomBin) {
      if (!(await this.#desktop.confirmBinaryChange(patch.voxloomBin))) throw new AgentApiError("not_granted", "The change was not confirmed, so it was not applied.", 0)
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
    this.#store.update((raw) => {
      if (patch.shortcut !== undefined) raw.quickAskShortcut = patch.shortcut
      if (patch.voxloomBin !== undefined) { if (patch.voxloomBin === null) delete raw.voxloomBin; else raw.voxloomBin = patch.voxloomBin }
      if (patch.dataDir !== undefined) { if (patch.dataDir === null) delete raw.dataDir; else raw.dataDir = patch.dataDir }
    })
    return this.view()
  }
}

const isFile = (path: string): boolean => { try { return statSync(path).isFile() } catch { return false } }
function isUsableDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return existsSync(dirname(path)) }
}
