// Holds the local VoxLoom key. It comes from `<bin> endpoint --json --with-token` (the login `voxloom login` saved) and
// lives in this process's memory only: never written to disk, never sent over IPC, never part of a message or log line.
import { execFile as nodeExecFile } from "node:child_process"
import { isLoopbackOrigin, lastLine } from "./origin.ts"

/** `voxloom endpoint` exits 5 when there is no running server or no saved login. */
export const ENDPOINT_NOT_CONNECTED = 5

export interface VoxloomKey {
  origin: string
  token: string
  audience: string
  account: { accountId: string; username?: string }
}

export type KeyResult =
  | { ok: true; key: VoxloomKey }
  | { ok: false; reason: "not_logged_in" | "unavailable"; message: string }

export type ExecFile = (file: string, args: string[], options: { timeout: number; maxBuffer: number; encoding: "utf8"; windowsHide: boolean; env?: NodeJS.ProcessEnv }, callback: (error: (Error & { code?: number | string; killed?: boolean }) | null, stdout: string, stderr: string) => void) => unknown

export interface KeyHolderOptions {
  /** The resolved `voxloom` binary, or null when it is not installed. */
  binary?: () => string | null
  /** Instead of `binary`/`dataDir`: the whole command for `voxloom <words>` (a VoxLoom on a server is asked through ssh), or null when there is none yet. */
  command?: (words: readonly string[]) => { file: string; args: string[] } | null
  dataDir?: () => string | undefined
  env?: Readonly<Record<string, string | undefined>>
  /** Instead of `env`: read at each call, so the CLI gets the same environment as the engine it asks. */
  envOf?: () => Readonly<Record<string, string | undefined>>
  timeoutMs?: number
  execFile?: ExecFile
}

/** Validates the JSON `voxloom endpoint --with-token` printed; the token is never copied into an error. */
export function parseEndpointOutput(stdout: string): VoxloomKey | null {
  let raw: unknown
  try { raw = JSON.parse(stdout) } catch { return null }
  if (typeof raw !== "object" || raw === null) return null
  const record = raw as Record<string, unknown>
  const account = record.account
  if (!isLoopbackOrigin(record.origin) || typeof record.token !== "string" || record.token === "") return null
  if (typeof account !== "object" || account === null || typeof (account as Record<string, unknown>).accountId !== "string") return null
  const { accountId, username } = account as { accountId: string; username?: unknown }
  return {
    origin: record.origin,
    token: record.token,
    audience: typeof record.audience === "string" ? record.audience : record.origin,
    account: { accountId, ...(typeof username === "string" ? { username } : {}) },
  }
}

export class KeyHolder {
  readonly #options: KeyHolderOptions
  #key: VoxloomKey | null = null
  #login: "ok" | "not_logged_in" | "unknown" = "unknown"
  #inflight: Promise<KeyResult> | null = null
  readonly #listeners = new Set<() => void>()

  constructor(options: KeyHolderOptions) { this.#options = options }

  /** The key in memory, or null (call `refresh()` first). */
  current(): VoxloomKey | null { return this.#key }
  get login(): "ok" | "not_logged_in" | "unknown" { return this.#login }
  onChange(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }

  /** Forgets the key (the server it belonged to is gone). */
  clear(): void {
    if (this.#key === null && this.#login === "unknown") return
    this.#key = null
    this.#login = "unknown"
    this.#emit()
  }

  /** Asks the CLI again. Concurrent calls share one process. */
  refresh(): Promise<KeyResult> {
    this.#inflight ??= this.#fetch().finally(() => { this.#inflight = null })
    return this.#inflight
  }

  #emit(): void { for (const listener of [...this.#listeners]) listener() }

  async #fetch(): Promise<KeyResult> {
    const result = await this.#run()
    const login = result.ok ? "ok" : result.reason === "not_logged_in" ? "not_logged_in" : "unknown"
    const changed = login !== this.#login || (result.ok ? result.key.token !== this.#key?.token : this.#key !== null)
    this.#key = result.ok ? result.key : null
    this.#login = login
    if (changed) this.#emit()
    return result
  }

  #run(): Promise<KeyResult> {
    const words = ["endpoint", "--json", "--with-token"]
    let binary: string | null
    let args: string[]
    if (this.#options.command !== undefined) {
      const command = this.#options.command(words)
      binary = command?.file ?? null
      args = command?.args ?? []
    } else {
      binary = this.#options.binary?.() ?? null
      const dataDir = this.#options.dataDir?.()
      args = [...(dataDir === undefined ? [] : ["--data-dir", dataDir]), ...words]
    }
    if (binary === null) return Promise.resolve({ ok: false, reason: "unavailable", message: "VoxLoom is not installed, so there is no key to read." })
    const exec = this.#options.execFile ?? (nodeExecFile as unknown as ExecFile)
    const env = this.#options.envOf?.() ?? this.#options.env
    return new Promise((resolve) => {
      // execFile never uses a shell; the timeout kills a hung CLI.
      exec(binary, args, { timeout: this.#options.timeoutMs ?? 20_000, maxBuffer: 1 << 20, encoding: "utf8", windowsHide: true, ...(env === undefined ? {} : { env: { ...env } as NodeJS.ProcessEnv }) }, (error, stdout, stderr) => {
        if (error !== null) {
          if (error.killed === true) { resolve({ ok: false, reason: "unavailable", message: "voxloom endpoint did not answer in time." }); return }
          if (error.code === ENDPOINT_NOT_CONNECTED) {
            const detail = lastLine(String(stderr))
            resolve({ ok: false, reason: "not_logged_in", message: detail === "" ? "VoxLoom has no saved login on this machine; run: voxloom login" : detail })
            return
          }
          const detail = lastLine(String(stderr))
          resolve({ ok: false, reason: "unavailable", message: `voxloom endpoint failed${detail === "" ? "" : `: ${detail}`}` })
          return
        }
        const key = parseEndpointOutput(String(stdout))
        if (key === null) { resolve({ ok: false, reason: "unavailable", message: "voxloom endpoint returned something unexpected; is VoxLoom up to date?" }); return }
        resolve({ ok: true, key })
      })
    })
  }
}
