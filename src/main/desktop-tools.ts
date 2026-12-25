// The two programs an Agent operates this computer with: `agent-desktop` (apps, through the system's accessibility
// information) and `playwright-cli` (a browser). They are plain commands, not an MCP server, because an Agent's MCP servers run on
// the main computer only, while commands run on whichever computer it is working on (computers.ts).
//
// The packages carry both (scripts/lib/desktop-tools.ts). They are off until the person turns them on for this computer; on means
// that two small scripts exist in a directory that is always on the engine's PATH, so no restart is needed either way.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { AGENT_DESKTOP_FILE, PLAYWRIGHT_CLI_FILE } from "../shared/desktop-tools.ts"
import type { DesktopToolsView } from "../shared/model.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { SettingsStore } from "./settings.ts"

export interface DesktopToolsOptions {
  /** Where the package keeps the two programs. */
  resources: string
  /** The directory on the engine's PATH that holds the commands while this is on; nothing else is kept there. */
  binDir: string
  /** Where the browser command keeps its snapshots and pictures, instead of the folder an Agent happens to work in. */
  outputDir: string
  /** The Agents' browser profile. Fixed here, because the command's own choice depends on where the package is, and an update would lose the sign-ins. */
  profileDir: string
  /** The program that runs playwright-cli: this app itself, as Node. */
  execPath: string
  /** macOS: whether the system lets Flybots operate other apps; `ask` shows the system's own request. */
  accessibility?: (ask: boolean) => boolean
}

export interface DesktopToolsDeps extends DesktopToolsOptions {
  store: SettingsStore
  desktop: Pick<DesktopHooks, "confirmDesktopTools">
  onChange(): void
  log?: (message: string, error: unknown) => void
}

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** `env` with the directory of the commands in front of its PATH. */
export function withDesktopTools(env: Readonly<Record<string, string | undefined>>, binDir: string): Record<string, string | undefined> {
  return { ...env, PATH: [binDir, env.PATH].filter(Boolean).join(delimiter) }
}

export function desktopToolScripts(options: Pick<DesktopToolsOptions, "resources" | "outputDir" | "profileDir" | "execPath">): Record<string, string> {
  const head = "#!/bin/sh\n# Written by Flybots while its desktop tools are on. Do not edit.\n"
  return {
    "agent-desktop": `${head}exec ${quote(join(options.resources, AGENT_DESKTOP_FILE))} "$@"\n`,
    // Its update check asks npm and recommends an installation of its own; the version is the package's.
    "playwright-cli": `${head}export ELECTRON_RUN_AS_NODE=1 NO_UPDATE_NOTIFIER=1 PLAYWRIGHT_MCP_OUTPUT_DIR=${quote(options.outputDir)} PLAYWRIGHT_MCP_USER_DATA_DIR=${quote(options.profileDir)}\nexec ${quote(options.execPath)} ${quote(join(options.resources, PLAYWRIGHT_CLI_FILE))} "$@"\n`,
  }
}

export class DesktopToolsService {
  readonly #deps: DesktopToolsDeps

  constructor(deps: DesktopToolsDeps) { this.#deps = deps }

  get #bundled(): boolean { return [AGENT_DESKTOP_FILE, PLAYWRIGHT_CLI_FILE].every((file) => existsSync(join(this.#deps.resources, file))) }

  view(): DesktopToolsView {
    if (!this.#bundled) return { state: "missing" }
    if (this.#deps.store.read().desktopTools !== true) return { state: "off" }
    return { state: "on", ...(this.#deps.accessibility?.(false) === false ? { needsPermission: true as const } : {}) }
  }

  /** At every start: the app may have moved or been updated, and the scripts name its files. */
  start(): void {
    try { this.#apply(this.view().state === "on") } catch (error) { this.#deps.log?.("Could not prepare the desktop tools", error) }
  }

  /** Turning it on again while it is on only repeats the system's request for permission. */
  async set(on: boolean): Promise<void> {
    const { store, desktop, accessibility, onChange } = this.#deps
    if (on) {
      if (!this.#bundled) throw new AgentApiError("unavailable", "这个 Flybots 没有附带操作应用和浏览器的组件。请安装完整的 Flybots 安装包后重试。", 0)
      if (store.read().desktopTools !== true && !(await (desktop.confirmDesktopTools?.() ?? false))) throw new AgentApiError("not_granted", "This was not confirmed, so nothing changed.", 0)
    }
    try { this.#apply(on) } catch { throw new AgentApiError("unavailable", `Flybots 不能写入自己的数据目录，所以没有${on ? "开启" : "关闭"}。请检查磁盘空间和目录权限后重试。`, 0) }
    store.update((raw) => { if (on) raw.desktopTools = true; else delete raw.desktopTools })
    if (on) accessibility?.(true)
    onChange()
  }

  #apply(on: boolean): void {
    const { binDir } = this.#deps
    const scripts = desktopToolScripts(this.#deps)
    if (!on) { for (const name of Object.keys(scripts)) rmSync(join(binDir, name), { force: true }); return }
    mkdirSync(binDir, { recursive: true, mode: 0o700 })
    for (const [name, text] of Object.entries(scripts)) {
      // Replaced in one step: an Agent may be running the command right now.
      const next = join(binDir, `.${name}.new`)
      writeFileSync(next, text)
      chmodSync(next, 0o755)
      renameSync(next, join(binDir, name))
    }
  }
}
