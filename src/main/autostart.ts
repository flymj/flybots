// Launch at login. The setting is not stored by the app: it is read back from the system every time, so it can never
// say "on" while the system says otherwise (the user may delete the autostart entry or switch the login item off).
//  - macOS: Electron's login item (`app.setLoginItemSettings`). A login item cannot be given arguments on recent macOS,
//    so a start at login is recognised by `wasOpenedAtLogin` instead of `--hidden`.
//  - Linux: an XDG autostart entry, `$XDG_CONFIG_HOME/autostart/flybots.desktop` (default `~/.config/autostart`), that
//    starts the installed launcher with `--hidden` (tray only).
// Everything the system provides is injected, so both platforms are tested here without a desktop session.
import { PREVIEW } from "./edition.ts"
import type { LaunchAtLoginView } from "../shared/model.ts"

export const AUTOSTART_FILE = PREVIEW ? "flybots-preview.desktop" : "flybots.desktop"
export const HIDDEN_FLAG = "--hidden"

export interface AutostartFs {
  read(path: string): string | null
  /** Creates parent directories; writes atomically with mode 0644. */
  write(path: string, text: string): void
  /** No error when the file is not there. */
  remove(path: string): void
}

export interface LoginItemApi {
  getLoginItemSettings(): { openAtLogin: boolean }
  setLoginItemSettings(settings: { openAtLogin: boolean; args?: string[] }): void
}

export interface AutostartEnv {
  platform: NodeJS.Platform
  /** Running from an installed package (`app.isPackaged`). */
  packaged: boolean
  env: Readonly<Record<string, string | undefined>>
  home: string
  /** The installed launcher script (`FLYBOTS_LAUNCHER`, set by the Linux launcher), when there is one. */
  launcher: string | undefined
  fs: AutostartFs
  loginItem: LoginItemApi
}

export class AutostartError extends Error { constructor(message: string) { super(message); this.name = "AutostartError" } }

/** The XDG autostart directory: `$XDG_CONFIG_HOME` when it is an absolute path, else `~/.config`. */
export function autostartPath(env: Pick<AutostartEnv, "env" | "home">): string {
  const base = env.env.XDG_CONFIG_HOME
  const root = base !== undefined && base.startsWith("/") ? base.replace(/\/+$/u, "") : `${env.home.replace(/\/+$/u, "")}/.config`
  return `${root}/autostart/${AUTOSTART_FILE}`
}

/**
 * One program argument in a desktop entry's `Exec` key. The entry format has two layers: the Exec quoting (a quoted
 * argument escapes `"`, backtick, `$` and `\` with a backslash; `%` is doubled) and, on top, the string escaping of the
 * file (every backslash doubled). Control characters cannot be represented and are refused.
 */
export function execArgument(arg: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(arg)) throw new AutostartError("The launcher's path contains a control character, which an autostart entry cannot hold.")
  const quoted = `"${arg.replace(/(["`$\\])/gu, "\\$1").replace(/%/gu, "%%")}"`
  return quoted.replace(/\\/gu, "\\\\")
}

/** The inverse of `execArgument` for the one quoted program argument at the start of an `Exec` value; null when it is not in that shape. */
export function parseExecProgram(exec: string): string | null {
  const unescaped = exec.replace(/\\\\/gu, "\\")
  if (!unescaped.startsWith('"')) return null
  let out = ""
  for (let i = 1; i < unescaped.length; i += 1) {
    const c = unescaped[i]!
    if (c === "\\") { i += 1; if (i >= unescaped.length) return null; out += unescaped[i]; continue }
    if (c === '"') return out.replace(/%%/gu, "%")
    out += c
  }
  return null
}

export function desktopEntry(launcher: string, icon?: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    "Name=Flybots",
    "Comment=Talk to your personal agents",
    `Exec=${execArgument(launcher)} ${HIDDEN_FLAG}`,
    ...(icon === undefined ? [] : [`Icon=${icon}`]),
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n")
}

interface ParsedEntry { exec: string | null; disabled: boolean }

function parseEntry(text: string): ParsedEntry | null {
  let inEntry = false
  let exec: string | null = null
  let disabled = false
  let isApp = false
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim()
    if (line.startsWith("[")) { inEntry = line === "[Desktop Entry]"; continue }
    if (!inEntry || line === "" || line.startsWith("#")) continue
    const eq = line.indexOf("=")
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (key === "Type") isApp = value === "Application"
    else if (key === "Exec") exec = value
    else if ((key === "Hidden" && value === "true") || (key === "X-GNOME-Autostart-enabled" && value === "false")) disabled = true
  }
  return isApp ? { exec, disabled } : null
}

export class Autostart {
  readonly #e: AutostartEnv
  constructor(env: AutostartEnv) { this.#e = env }

  /** Why the switch is unavailable, or null when it works here. */
  #unsupported(): string | null {
    const e = this.#e
    if (!e.packaged) return "Launch at login is available in the installed app, not when Flybots runs from source."
    if (e.platform === "darwin") return null
    if (e.platform === "linux") return e.launcher === undefined || e.launcher === "" || !e.launcher.startsWith("/") ? "Start Flybots through its launcher (the `flybots` command of the installed package) to use launch at login." : null
    return "Launch at login is not available on this system."
  }

  /** The system's state right now. */
  state(): LaunchAtLoginView {
    const reason = this.#unsupported()
    if (reason !== null) return { supported: false, enabled: false, reason }
    const e = this.#e
    if (e.platform === "darwin") return { supported: true, enabled: e.loginItem.getLoginItemSettings().openAtLogin }
    const text = e.fs.read(autostartPath(e))
    const entry = text === null ? null : parseEntry(text)
    if (entry === null || entry.disabled) return { supported: true, enabled: false }
    const program = entry.exec === null ? null : parseExecProgram(entry.exec)
    // An entry that starts another copy of Flybots (an older install) is not "this app launches at login".
    if (program !== e.launcher) return { supported: true, enabled: false, note: `An autostart entry exists but starts ${program ?? "something else"}. Turning this on replaces it.` }
    return { supported: true, enabled: true }
  }

  /** Applies the choice, then returns what the system reports. Throws `AutostartError` in words when it cannot. */
  set(enabled: boolean): LaunchAtLoginView {
    const reason = this.#unsupported()
    if (reason !== null) throw new AutostartError(reason)
    const e = this.#e
    try {
      if (e.platform === "darwin") e.loginItem.setLoginItemSettings({ openAtLogin: enabled, ...(enabled ? { args: [HIDDEN_FLAG] } : {}) })
      else if (enabled) e.fs.write(autostartPath(e), desktopEntry(e.launcher!))
      else e.fs.remove(autostartPath(e))
    } catch (error) {
      if (error instanceof AutostartError) throw error
      throw new AutostartError(`The system refused the change${(error as NodeJS.ErrnoException).code === undefined ? "" : ` (${(error as NodeJS.ErrnoException).code})`}.`)
    }
    const after = this.state()
    if (after.enabled !== enabled) throw new AutostartError(enabled ? "The system did not keep the login item. Check the system's login-item settings." : "The login entry is still there. Remove it in the system's login-item settings.")
    return after
  }
}

/**
 * Whether this start must stay in the tray: `--hidden` (the Linux autostart entry; a login item on Windows) or, on macOS,
 * an automatic start at login. Without a tray the flag is ignored, so the app never starts invisible and unreachable.
 */
export function shouldStartHidden(input: { argv: readonly string[]; wasOpenedAtLogin: boolean; trayAvailable: boolean }): boolean {
  return input.trayAvailable && (input.argv.includes(HIDDEN_FLAG) || input.wasOpenedAtLogin)
}
