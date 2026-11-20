// Captures the user's login shell environment once at startup (Electron apps launched from Finder/Dock/desktop
// launchers miss PATH and variables set in ~/.zshrc, ~/.bashrc, or ~/.profile) and merges optional proxy settings.
// Pure Node (no Electron dependency) with injectable `execFile` for deterministic unit tests.
import { execFile as nodeExecFile } from "node:child_process"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"

export const DEFAULT_SHELL_ENV_TIMEOUT_MS = 3_000
export const SHELL_ENV_MAX_BUFFER = 256 * 1024

const VALID_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u
const STRIPPED_EXACT = new Set(["ORIGINAL_XDG_CURRENT_DESKTOP"])
const STRIPPED_PREFIXES = ["ELECTRON_", "CHROME_", "VOXLOOM_PERSONAL_A2A_"] as const

const PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
] as const

export type HostEnvExecFile = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; encoding: "utf8"; env?: NodeJS.ProcessEnv },
  callback: (error: (Error & { code?: number | string; killed?: boolean }) | null, stdout: string, stderr: string) => void,
) => unknown

export interface ResolveHostEnvOptions {
  baseEnv?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  shell?: string
  execFile?: HostEnvExecFile
  timeoutMs?: number
  extraPathDirs?: readonly string[]
  homeDir?: string
  skipShellProbe?: boolean
}

export type ProxyConfig =
  | { mode: "system" }
  | { mode: "direct" }
  | { mode: "manual"; httpProxy?: string; httpsProxy?: string; allProxy?: string; noProxy?: string }

export function isStrippedHostEnvKey(key: string): boolean {
  return STRIPPED_EXACT.has(key) || STRIPPED_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * Parses `env -0` NUL-delimited output into KEY=VALUE entries, preserving `=` and newlines inside values.
 * If an interactive shell rc printed banner lines without `=` before `env -0`, recovers the trailing KEY=VALUE on the first entry.
 */
export function parseNullDelimitedEnv(output: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  if (output === "") return parsed
  for (const entry of output.split("\0")) {
    if (entry === "") continue
    const eq = entry.indexOf("=")
    if (eq <= 0) continue
    let key = entry.slice(0, eq)
    const value = entry.slice(eq + 1)
    if (!VALID_ENV_KEY.test(key)) {
      const lastNewline = key.lastIndexOf("\n")
      if (lastNewline < 0) continue
      key = key.slice(lastNewline + 1).replace(/\r$/u, "")
      if (!VALID_ENV_KEY.test(key)) continue
    }
    parsed[key] = value
  }
  return parsed
}

function defaultHome(baseEnv: Readonly<Record<string, string | undefined>>, homeDir?: string): string {
  if (homeDir !== undefined && homeDir.trim() !== "") return homeDir.trim()
  const fromEnv = baseEnv.HOME?.trim()
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv
  return homedir()
}

export function defaultExtraPathDirs(platform: NodeJS.Platform, home: string): string[] {
  return platform === "win32" ? [] : [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
}

function resolveShell(
  platform: NodeJS.Platform,
  baseEnv: Readonly<Record<string, string | undefined>>,
  explicitShell?: string,
): string {
  if (explicitShell !== undefined && explicitShell.trim() !== "") return explicitShell.trim()
  const fromEnv = baseEnv.SHELL?.trim()
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv
  try {
    const fromUser = userInfo().shell?.trim()
    if (fromUser !== undefined && fromUser !== "") return fromUser
  } catch { /* container UID without passwd entry */ }
  return platform === "darwin" ? "/bin/zsh" : "/bin/sh"
}

function mergeEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  shellEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  extraPathDirs: readonly string[],
  shellResolved: boolean,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(shellEnv)) {
    if (key === "PATH" || isStrippedHostEnvKey(key)) continue
    result[key] = value
  }
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key === "PATH" || (platform === "win32" && key.toLowerCase() === "path")) continue
    if (isStrippedHostEnvKey(key) || value === undefined) {
      delete result[key]
    } else {
      result[key] = value
    }
  }
  const pathDelimiter = platform === "win32" ? ";" : ":"
  const splitPath = (value: string | undefined): string[] => (value ?? "").split(pathDelimiter).filter(Boolean)
  const basePath = baseEnv.PATH ?? (platform === "win32" ? baseEnv.Path : undefined)
  const mergedDirs = [...new Set([...splitPath(basePath), ...splitPath(shellEnv.PATH), ...extraPathDirs.filter(Boolean)])]
  if (mergedDirs.length > 0 || "PATH" in baseEnv || "PATH" in shellEnv) {
    result.PATH = mergedDirs.join(pathDelimiter)
  } else if (platform === "win32" && baseEnv.Path !== undefined) {
    result.Path = baseEnv.Path
  }
  if (shellResolved) result.VOXLOOM_SHELL_ENV_RESOLVED = "1"
  return result
}

/** Synchronous baseline host environment before the async login-shell probe finishes (strips Electron/A2A vars and appends common tool dirs). */
export function buildFallbackHostEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  options: Pick<ResolveHostEnvOptions, "platform" | "extraPathDirs" | "homeDir"> = {},
): Record<string, string> {
  const platform = options.platform ?? process.platform
  const home = defaultHome(baseEnv, options.homeDir)
  const extraPathDirs = options.extraPathDirs ?? defaultExtraPathDirs(platform, home)
  return mergeEnv(baseEnv, {}, platform, extraPathDirs, false)
}

function cleanEnvForProbe(baseEnv: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && !isStrippedHostEnvKey(key)) env[key] = value
  }
  return env
}

function probeLoginShell(
  shell: string,
  baseEnv: Readonly<Record<string, string | undefined>>,
  execFile: HostEnvExecFile,
  timeoutMs: number,
): Promise<{ ok: true; env: Record<string, string> } | { ok: false }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (outcome: { ok: true; env: Record<string, string> } | { ok: false }): void => {
      if (settled) return
      settled = true
      resolve(outcome)
    }
    try {
      execFile(
        shell,
        ["-lic", "env -0"],
        { timeout: timeoutMs, maxBuffer: SHELL_ENV_MAX_BUFFER, encoding: "utf8", env: cleanEnvForProbe(baseEnv) },
        (error, stdout) => {
          if (error !== null || typeof stdout !== "string") {
            finish({ ok: false })
            return
          }
          finish({ ok: true, env: parseNullDelimitedEnv(stdout) })
        },
      )
    } catch {
      finish({ ok: false })
    }
  })
}

/**
 * Probes the user's login shell once on macOS/Linux to recover PATH and shell variables lost in GUI app launches.
 * Falls back gracefully on Windows, `FLYBOTS_SKIP_SHELL_ENV=1`, timeout, or shell failure.
 */
export async function resolveHostEnv(options: ResolveHostEnvOptions = {}): Promise<Record<string, string>> {
  const baseEnv = options.baseEnv ?? process.env
  const platform = options.platform ?? process.platform
  const home = defaultHome(baseEnv, options.homeDir)
  const extraPathDirs = options.extraPathDirs ?? defaultExtraPathDirs(platform, home)
  const skip = options.skipShellProbe === true || platform === "win32" || baseEnv.FLYBOTS_SKIP_SHELL_ENV === "1"
  if (skip) return mergeEnv(baseEnv, {}, platform, extraPathDirs, false)

  const shell = resolveShell(platform, baseEnv, options.shell)
  const execFile = options.execFile ?? (nodeExecFile as unknown as HostEnvExecFile)
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHELL_ENV_TIMEOUT_MS
  const probed = await probeLoginShell(shell, baseEnv, execFile, timeoutMs)
  if (!probed.ok) return mergeEnv(baseEnv, {}, platform, extraPathDirs, false)
  return mergeEnv(baseEnv, probed.env, platform, extraPathDirs, true)
}

/** Applies `next` onto `target` in-place so existing object references (SidecarManager, KeyHolder, ServersService) see the resolved env. */
export function applyEnvInPlace(target: Record<string, string | undefined>, next: Readonly<Record<string, string | undefined>>): void {
  for (const key of Object.keys(target)) delete target[key]
  Object.assign(target, next)
}

/** Returns a new env object with the configured proxy mode applied (`system` keeps env, `direct` strips proxy vars, `manual` sets them). */
export function mergeProxyEnv(
  env: Readonly<Record<string, string | undefined>>,
  proxyConfig?: ProxyConfig | null,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env }
  if (proxyConfig === undefined || proxyConfig === null || proxyConfig.mode === "system") return next
  for (const key of PROXY_ENV_KEYS) delete next[key]
  if (proxyConfig.mode === "direct") return next

  const setPair = (upper: string, lower: string, value: string | undefined): void => {
    const trimmed = value?.trim()
    if (trimmed !== undefined && trimmed !== "") {
      next[upper] = trimmed
      next[lower] = trimmed
    }
  }
  setPair("HTTP_PROXY", "http_proxy", proxyConfig.httpProxy)
  setPair("HTTPS_PROXY", "https_proxy", proxyConfig.httpsProxy)
  setPair("ALL_PROXY", "all_proxy", proxyConfig.allProxy)
  setPair("NO_PROXY", "no_proxy", proxyConfig.noProxy)
  return next
}
