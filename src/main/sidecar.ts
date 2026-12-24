// Sidecar manager: finds the `voxloom` binary, attaches to a VoxLoom that already runs or starts `voxloom up` itself,
// and keeps it alive. Pure Node APIs, with `spawn`, `readEndpoint` and the clock injectable so tests need no Electron.
//
// States (SidecarStateName): not_installed | starting | attached | running | already_running_elsewhere |
// failed(reason) | stopped. Rules that matter:
//  - a server this manager did not start is `attached` and is never stopped, not even on quit;
//  - the VoxLoom packaged with the app is Flybots' own engine: it is always started, never attached to, and keeps its
//    data in Flybots' own directory, so a VoxLoom service the system already runs neither replaces it nor blocks it;
//  - the child we start holds a piped stdin open: `voxloom up --exit-with-parent` exits when it closes, so the sidecar
//    cannot outlive the app even if the app is killed;
//  - stdout is parsed line by line; only JSON `ready` / `already_running` events count, other lines are ignored;
//  - an unexpected exit restarts with capped backoff; repeated immediate failures end in `failed` with the last
//    stderr line, and only `retry()` leaves that state.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process"
import { accessSync, chmodSync, constants, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { delimiter, isAbsolute, join } from "node:path"
import { engineShimScript, packagedEngineEnv } from "./host-env.ts"
import { EngineDataGuard } from "./engine-data.ts"
import { readEndpoint as sdkReadEndpoint, type Endpoint } from "../../vendor/voxloom-agent-client/src/node.ts"
import type { ReadyInfo, SidecarView } from "../shared/model.ts"
import { errorSummary, isLoopbackOrigin } from "./origin.ts"
import { hashFile, type BundledCheck } from "./bundled-voxloom.ts"
import { openSshPeerForward, type PeerForward } from "./ssh-peer-forward.ts"
import { ADDRESS_IN_USE, collaborationProblem, COLLABORATION_BACKOFF_MS, COLLABORATION_COMMAND, COLLABORATION_READY, COLLABORATION_READY_MS, freePort as netFreePort, BOOT_ID_COMMAND, parseBootId, parseResidentBin, parseResidentPort, prepareRemote, pruneRemote, remoteA2aCommand, remoteA2aForwards, remoteCommand, REMOTE_DATA_DIR, REMOTE_PATH, residentEndpointCommand, residentPort, residentReadCommand, residentStartCommand, residentStopCommand, RESIDENT_TUNNEL_COMMAND, RESIDENT_TUNNEL_READY, run, SSH_FAILED, sshArgs, sshFailure, type ServerEngine } from "./remote.ts"

export const BINARY_NAME = "voxloom"
export const READY_TIMEOUT_MS = 45_000

export interface Clock {
  now(): number
  setTimeout(handler: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export interface SidecarConfig {
  /** `voxloomBin` from settings.json. */
  binSetting?: string | undefined
  /** `dwsBin` from settings.json (absolute path to a dws binary or executable script). */
  dwsBinSetting?: string | undefined
  /** Data directory (setting or FLYBOTS_VOXLOOM_DATA_DIR); undefined lets VoxLoom use its default. */
  dataDir?: string | undefined
  env: Readonly<Record<string, string | undefined>>
  /**
   * Where the VoxLoom packaged with the app keeps its data when the user chose no data directory. It is Flybots' own, apart
   * from VoxLoom's default directory, so another VoxLoom on this system (a service, a terminal) is a different instance.
   */
  ownDataDir?: string | undefined
  /**
   * Where the `voxloom` command for this engine is written (`<shimDir>/voxloom`: the binary in use on the data directory in use).
   * The directory goes first on the engine's PATH, so a `voxloom ...` an Agent runs is this engine and never another VoxLoom
   * installed on the system. Absent: nothing is written (tests, Windows).
   */
  shimDir?: string | undefined
  /** The VoxLoom packaged with the app: checked (checksum against its manifest) when the resolver reaches it; null when none is bundled. */
  bundled?: (() => BundledCheck | null) | undefined
  /** The engines packaged with the app for servers of another kind than this computer. */
  serverEngines?: (() => readonly ServerEngine[]) | undefined
  readyTimeoutMs?: number
  /** After closing stdin, how long the child gets to exit by itself before SIGTERM; then the same before SIGKILL. */
  stopGraceMs?: number
  killGraceMs?: number
  /** Restart delays by consecutive failure count (the last one repeats). */
  backoffMs?: readonly number[]
  /** Consecutive immediate failures after which the sidecar is `failed`. */
  maxImmediateFailures?: number
  /** A child that stays ready this long is considered healthy: the failure count resets. */
  stableMs?: number
  /** How often an attached server is checked for being still there. */
  attachPollMs?: number
  /** After `already_running`, how long to wait for the other instance's endpoint file. */
  alreadyRunningWaitMs?: number
  /**
   * Run VoxLoom on this machine instead (an ssh destination, checked by shared/remote-host.ts): a copy of the local
   * binary is installed there and started over ssh with one forwarded loopback port (src/main/remote.ts). The local
   * data directory and the local discovery file play no part then. `FLYBOTS_REMOTE_VOXLOOM_BIN` (a path on the server)
   * names a VoxLoom already installed there, and nothing is copied.
   */
  remoteHost?: string | undefined
  /**
   * With `remoteHost`: the main computer. Its engine is started detached (or found running) and attached to through a tunnel; closing Flybots
   * closes the tunnel only, and other computers of the same person attach to the same engine. Ends only through `stopResident()`.
   */
  resident?: boolean | undefined
  /** How often the attached main engine is asked whether it still answers. */
  residentPollMs?: number
  remoteA2aPort?: number
  /** Delays between attempts to set the collaboration forwards up again (the last repeats). */
  collaborationBackoffMs?: readonly number[]
  /** How long a collaboration connection may take to say it is up. */
  collaborationReadyMs?: number
  /** The ssh client; `ssh` on PATH when absent. */
  sshBin?: string
  /** What the local binary was built for (this process's platform and architecture when absent). */
  platform?: string
  arch?: string
}

export interface SidecarDeps {
  engineDataGuard?: EngineDataGuard
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
  readEndpoint?: (options: { dataDir?: string }) => Endpoint | null
  clock?: Clock
  isExecutable?: (path: string) => boolean
  /** A free local port (remote mode). */
  freePort?: () => Promise<number>
  /** The port a main computer's engine is started on when none runs. */
  residentPort?: () => number
  /** Whether anything answers HTTP at this loopback origin (the main engine through its tunnel). */
  answers?: (origin: string) => Promise<boolean>
  /** sha256 of the local binary (remote mode). */
  hash?: (path: string) => { sha256: string; size: number }
  /** Writes the engine's `voxloom` command file (executable, replaced atomically). */
  writeShim?: (path: string, script: string) => void
}

/** Any HTTP answer counts: the question is whether the engine is there, not what it says to a caller without a key. */
async function answersHttp(origin: string): Promise<boolean> {
  try { await (await fetch(`${origin}/api/agent/v1/meta`, { signal: AbortSignal.timeout(10_000), redirect: "manual" })).body?.cancel(); return true } catch { return false }
}

function writeShimFile(path: string, script: string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, script, { mode: 0o755 })
  chmodSync(temp, 0o755)
  renameSync(temp, path)
}

// ---------------------------------------------------------------- binary lookup

export const isExecutableFile = (path: string): boolean => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch { return false }
}

/** `bundled`: the packaged binary, verified. `refused`: a bundled binary exists but failed its check, so nothing is started (the reason is for the user). */
export type BinaryResolution = { path: string; bundled?: { version: string | null } } | { refused: string } | { searched: string[] }

/**
 * The setting, then FLYBOTS_VOXLOOM_BIN, then the VoxLoom packaged with the app (checksum verified first), then
 * `voxloom` on PATH. A bundled binary that fails its check is refused outright rather than skipped: running a PATH
 * binary instead would hide that the install is damaged. No shell is involved: PATH is split and probed here.
 */
export function resolveBinary(input: { setting?: string | undefined; envValue?: string | undefined; pathEnv?: string | undefined; isExecutable?: (path: string) => boolean; bundled?: (() => BundledCheck | null) | undefined }): BinaryResolution {
  const executable = input.isExecutable ?? isExecutableFile
  const dirs = (input.pathEnv ?? "").split(delimiter).filter(Boolean)
  const onPath = (name: string): string | null => {
    for (const dir of dirs) { const candidate = join(dir, name); if (executable(candidate)) return candidate }
    return null
  }
  const searched: string[] = []
  const attempts: Array<[string, string | undefined]> = [["setting voxloomBin", input.setting], ["FLYBOTS_VOXLOOM_BIN", input.envValue]]
  for (const [label, value] of attempts) {
    if (value === undefined || value.trim() === "") continue
    const trimmed = value.trim()
    // A bare name is looked up on PATH; anything with a separator is taken as a path.
    const found = isAbsolute(trimmed) || trimmed.includes("/") ? (executable(trimmed) ? trimmed : null) : onPath(trimmed)
    if (found !== null) return { path: found }
    searched.push(`${label}: ${trimmed}`)
  }
  const bundled = input.bundled?.() ?? null
  if (bundled !== null) {
    if (!bundled.ok) return { refused: bundled.reason }
    if (executable(bundled.path)) return { path: bundled.path, bundled: { version: bundled.version } }
    return { refused: "The VoxLoom packaged with this app is not executable." }
  }
  const found = onPath(BINARY_NAME)
  if (found !== null) return { path: found }
  searched.push(`${BINARY_NAME} on PATH (${dirs.length} director${dirs.length === 1 ? "y" : "ies"})`)
  return { searched }
}

// ---------------------------------------------------------------- manager

const DEFAULT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]

function parseReady(event: Record<string, unknown>, expectOrigin?: string): { origin: string; ready: ReadyInfo } | null {
  if (!isLoopbackOrigin(event.origin) || typeof event.executor !== "string") return null
  // Over ssh only the forwarded port reaches the server: a ready line that names another address is not ours.
  if (expectOrigin !== undefined && event.origin !== expectOrigin) return null
  if (event.model !== "ready" && event.model !== "missing") return null
  if (event.agent !== null && typeof event.agent !== "string") return null
  return { origin: event.origin, ready: { executor: event.executor, model: event.model, agent: event.agent } }
}

export class SidecarManager {
  readonly #config: SidecarConfig
  readonly #spawn: NonNullable<SidecarDeps["spawn"]>
  readonly #readEndpoint: NonNullable<SidecarDeps["readEndpoint"]>
  readonly #clock: Clock
  readonly #isExecutable: (path: string) => boolean
  readonly #listeners = new Set<(view: SidecarView) => void>()
  readonly #waiters: Array<() => void> = []
  readonly #timers = new Set<unknown>()
  #view: SidecarView = { state: "stopped" }
  #child: ChildProcess | null = null
  /** Bumped by every start/stop: callbacks of an earlier lifecycle compare and give up. */
  #generation = 0
  #stopping = false
  #failures = 0
  /** Attached to the main computer's engine since the last start: from then on a lost connection (a laptop asleep) is retried for as long as it takes. */
  #attachedOnce = false
  #origin: string | null = null
  #binary: string | null = null
  readonly #dataGuard: EngineDataGuard
  /** Set while the binary in use is the packaged one: every view then says so. */
  #bundled: { version: string | null } | null = null
  readonly #freePort: () => Promise<number>
  readonly #residentPort: () => number
  readonly #answers: (origin: string) => Promise<boolean>
  readonly #hash: (path: string) => { sha256: string; size: number }
  /** Remote mode: the VoxLoom on the server, once it is known to be there. */
  #remoteBin: string | null = null
  /** Checksum of the engine copy this app installed on the server; null when none is ours (a preinstalled engine, or local mode). */
  #pruneSha: string | null = null
  /** The checksum of the local binary, remembered per path (it is tens of megabytes). */
  #hashed: { path: string; sha256: string } | null = null
  readonly #writeShim: (path: string, script: string) => void
  // Collaboration (remote mode): the A2A forwards live in a second ssh process, apart from the engine's, so a busy port costs collaboration only.
  /** The collaboration ssh process, while there is one. */
  #collab: ChildProcess | null = null
  /** The forwards are up now (the process said so and has not ended). */
  #collabOn = false
  #collabProblem: string | undefined
  #collabAttempts = 0
  #collabTimer: unknown = null
  /** The engine on the server could not take its A2A listener (the port was busy there): it runs without it until Flybots is started again. */
  #a2aDisabled = false
  /** Variables of the user's environment the packaged engine was not given (they belong to another VoxLoom install). */
  #droppedEnv: string[] = []
  #dwsBinSetting: string | undefined

  constructor(config: SidecarConfig, deps: SidecarDeps = {}) {
    this.#config = config
    this.#dwsBinSetting = config.dwsBinSetting
    this.#dataGuard = deps.engineDataGuard ?? new EngineDataGuard()
    this.#spawn = deps.spawn ?? ((command, args, options) => nodeSpawn(command, args, options))
    this.#readEndpoint = deps.readEndpoint ?? sdkReadEndpoint
    this.#clock = deps.clock ?? systemClock
    this.#isExecutable = deps.isExecutable ?? isExecutableFile
    this.#freePort = deps.freePort ?? netFreePort
    this.#residentPort = deps.residentPort ?? residentPort
    this.#answers = deps.answers ?? answersHttp
    this.#hash = deps.hash ?? hashFile
    this.#writeShim = deps.writeShim ?? writeShimFile
  }

  get view(): SidecarView { return this.#view }
  /** The loopback origin of the VoxLoom in use (attached or started), or null. */
  get origin(): string | null { return this.#view.state === "attached" || this.#view.state === "running" ? this.#origin : null }
  /** The resolved `voxloom` binary, once found. */
  get binary(): string | null { return this.#binary }
  /** The local data directory in use; none when VoxLoom runs on a server (it uses its default there). */
  get dataDir(): string | undefined {
    if (this.#remote !== null) return undefined
    return this.#config.dataDir ?? (this.#bundled !== null ? this.#config.ownDataDir : undefined)
  }
  /** The server VoxLoom runs on, or null when it runs on this machine. */
  get remoteHost(): string | null { return this.#remote }
  get #remote(): string | null { return this.#config.remoteHost ?? null }
  /** Whether this is the main computer's engine: attached to, never ended with the app. */
  get resident(): boolean { return this.#remote !== null && this.#config.resident === true }
  get #ssh(): string { return this.#config.sshBin ?? "ssh" }

  /**
   * The command that runs `voxloom <words>` next to the server in use: the local binary (with the data directory), or
   * the same through ssh. Null when there is no binary yet, or a word could not be passed safely.
   */
  cliCommand(words: readonly string[]): { file: string; args: string[] } | null {
    if (this.#remote === null) {
      if (this.#binary === null) return null
      const dataDir = this.dataDir
      return { file: this.#binary, args: [...(dataDir === undefined ? [] : ["--data-dir", dataDir]), ...words] }
    }
    if (this.#remoteBin === null) return null
    const command = remoteCommand(this.#remoteBin, ["--data-dir", REMOTE_DATA_DIR, ...words])
    return command === null ? null : { file: this.#ssh, args: sshArgs(this.#remote, command) }
  }
  /** `VOXLOOM_*` variables of the user's environment that the packaged engine was started without. */
  get droppedEnv(): readonly string[] { return this.#droppedEnv }
  /** The `voxloom` command file of the engine in use, once written; null when there is none. */
  get shim(): string | null { return this.#shim }
  #shim: string | null = null

  /** Updates the configured local `dws` binary/script path for the next engine launch. */
  setDwsBin(path: string | undefined): void {
    const trimmed = path?.trim()
    this.#dwsBinSetting = trimmed && isAbsolute(trimmed) && !trimmed.includes("\0") ? trimmed : undefined
  }

  #effectiveDwsBin(): string | undefined {
    if (this.#remote !== null) return undefined
    if (this.#dwsBinSetting !== undefined) return this.#dwsBinSetting
    const fromEnv = this.#config.env.FLYBOTS_DWS_BIN?.trim()
    return fromEnv !== undefined && fromEnv !== "" && isAbsolute(fromEnv) && !fromEnv.includes("\0") ? fromEnv : undefined
  }

  /**
   * The environment of a local child (`voxloom up`, `voxloom endpoint`): the packaged engine gets the user's environment without
   * another install's `VOXLOOM_*` wiring, and its own `voxloom` command first on PATH. Any other binary gets the environment as it is.
   * An explicit Flybots DWS binary/script setting (`dwsBin` or `FLYBOTS_DWS_BIN`) is passed as `VOXLOOM_DWS_BINARY`.
   */
  childEnv(): Record<string, string | undefined> {
    const dwsBin = this.#effectiveDwsBin()
    if (this.#remote !== null || this.#bundled === null) {
      this.#droppedEnv = []
      return dwsBin === undefined ? { ...this.#config.env } : { ...this.#config.env, VOXLOOM_DWS_BINARY: dwsBin }
    }
    const { env, dropped } = packagedEngineEnv(this.#config.env)
    this.#droppedEnv = dropped
    const withDws = dwsBin === undefined ? env : { ...env, VOXLOOM_DWS_BINARY: dwsBin }
    return this.#shim === null ? withDws : { ...withDws, PATH: [join(this.#shim, ".."), ...(withDws.PATH ?? "").split(delimiter).filter(Boolean)].join(delimiter) }
  }

  /** Writes the engine's own `voxloom` command. Failing to is not a reason not to start: the engine runs, only a bare `voxloom` in an Agent's shell is then the system's. */
  #prepareShim(binary: string): void {
    this.#shim = null
    const dir = this.#config.shimDir
    if (dir === undefined || this.#remote !== null || this.#bundled === null || (this.#config.platform ?? process.platform) === "win32") return
    const path = join(dir, BINARY_NAME)
    try { this.#writeShim(path, engineShimScript(binary, this.dataDir)); this.#shim = path } catch { this.#shim = null }
  }

  /** Why collaboration with the server is not connected (a busy port, a refused forward), in words; undefined when it is, or was never asked for. The engine is unaffected. */
  get collaborationProblem(): string | undefined { return this.#collabProblem }
  /** The A2A forwards are up: Agent Cards can be synced over them. */
  get collaborationReady(): boolean { return this.#collabOn }
  /** Opens an exact loopback route on this verified, app-owned server. */
  openPeerForward(port: number, signal: AbortSignal): Promise<PeerForward> {
    if (this.#remote === null || this.#view.state !== "running" || !this.#collabOn) {
      return Promise.reject(new Error("The server’s SSH collaboration must be connected first."))
    }
    return openSshPeerForward({ spawn: this.#spawn, ssh: this.#ssh, host: this.#remote, env: this.childEnv(), port, signal })
  }


  /** Whether a child process started by this manager is alive. */
  get hasChild(): boolean { return this.#child !== null && this.#child.exitCode === null && this.#child.signalCode === null }

  onChange(listener: (view: SidecarView) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Begins (or restarts) the lifecycle; resolves when the state first leaves `starting`. */
  start(): Promise<SidecarView> {
    this.#generation += 1
    this.#stopping = false
    this.#failures = 0
    this.#clearTimers()
    this.#dropCollaboration()
    this.#a2aDisabled = false
    this.#collabProblem = undefined
    const settled = this.#settled()
    this.#launch(this.#generation)
    return settled
  }

  /** Stops what this manager started and starts it again (a sidecar it only attached to is left alone by `stop`, and started over by `start`). */
  async restart(): Promise<SidecarView> {
    await this.stop()
    return await this.start()
  }

  /** A model was added while VoxLoom runs: the "no model" note of the ready event is out of date. Only a view that said `missing` changes. */
  noteModelAdded(): void {
    const view = this.#view
    if (view.ready === undefined || view.ready.model !== "missing") return
    this.#set({ ...view, ready: { ...view.ready, model: "ready" } })
  }

  /** The user's Retry: a no-op unless the sidecar is in a state that can be left. */
  retry(): Promise<SidecarView> {
    const state = this.#view.state
    if (state === "not_installed" || state === "failed" || state === "already_running_elsewhere" || state === "stopped") return this.start()
    return Promise.resolve(this.#view)
  }

  /** Stops what this manager started (stdin close, SIGTERM, SIGKILL) and never touches an attached server. */
  async stop(): Promise<void> {
    this.#stopping = true
    this.#attachedOnce = false
    this.#generation += 1
    this.#clearTimers()
    const child = this.#child
    this.#child = null
    const collab = this.#collab
    this.#dropCollaboration()
    // The main computer's tunnel has no engine behind it to end cleanly, and ssh would wait for the last forwarded connection: end it at once.
    if (this.resident) child?.kill("SIGTERM")
    await Promise.all([
      child !== null && child.exitCode === null && child.signalCode === null ? this.#terminate(child) : Promise.resolve(),
      collab !== null && collab.exitCode === null && collab.signalCode === null ? this.#terminate(collab) : Promise.resolve(),
    ])
    this.#origin = null
    this.#set({ state: "stopped" })
  }

  /**
   * Ends the main computer's engine for every computer that uses it (the caller asked the user). Throws in words when it could not, and then
   * nothing is known to have changed: the caller keeps treating it as the main engine.
   */
  async stopResident(): Promise<void> {
    const host = this.#remote
    if (host === null || !this.resident) return
    await this.stop()
    const result = await run(this.#spawn, this.#ssh, sshArgs(host, residentStopCommand()), { env: this.#config.env, timeoutMs: 40_000 })
    if (result.code === 0) return
    throw new Error(result.spawnError !== undefined ? `ssh could not be started on this computer (${result.spawnError}).`
      : result.code === SSH_FAILED ? sshFailure(host, result.stderr) : `The engine on ${host} did not end in time. Try again in a moment.`)
  }

  // ------------------------------------------------------------ internals

  #settled(): Promise<SidecarView> {
    return new Promise((resolve) => { this.#waiters.push(() => resolve(this.#view)) })
  }

  #set(plain: SidecarView): void {
    const tagged = this.#bundled !== null && plain.state !== "not_installed" ? { ...plain, bundled: this.#bundled } : plain
    const view = this.#remote === null ? tagged : { ...tagged, remote: this.#remote }
    this.#view = view
    if (view.state !== "starting") for (const wake of this.#waiters.splice(0)) wake()
    for (const listener of [...this.#listeners]) listener(view)
  }

  #after(ms: number, handler: () => void): unknown {
    const handle = this.#clock.setTimeout(() => { this.#timers.delete(handle); handler() }, ms)
    this.#timers.add(handle)
    return handle
  }

  #cancel(handle: unknown): void {
    this.#clock.clearTimeout(handle)
    this.#timers.delete(handle)
  }

  #clearTimers(): void {
    for (const handle of this.#timers) this.#clock.clearTimeout(handle)
    this.#timers.clear()
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => { this.#after(ms, resolve) })
  }

  #launch(generation: number, note?: string): void {
    if (generation !== this.#generation) return
    const preinstalled = this.#remote === null ? undefined : this.#config.env.FLYBOTS_REMOTE_VOXLOOM_BIN?.trim()
    if (this.#remote !== null && preinstalled !== undefined && preinstalled !== "") {
      this.#bundled = null
      this.#binary = null
      this.#set(note === undefined ? { state: "starting" } : { state: "starting", reason: note })
      if (!REMOTE_PATH.test(preinstalled)) { this.#set({ state: "failed", reason: "FLYBOTS_REMOTE_VOXLOOM_BIN is not a plain path (letters, digits, / . _ - only)." }); return }
      this.#remoteBin = preinstalled
      this.#pruneSha = null // an engine named by hand: nothing under .flybots/voxloom is ours to judge
      if (this.resident) { void this.#attachResident(generation, this.#remote, preinstalled); return }
      void this.#spawnRemote(generation, this.#remote, preinstalled)
      return
    }
    // Resolved first (the packaged binary is hashed here, once per run), so that even the first `starting` view says whose binary it is.
    const resolved = resolveBinary({ setting: this.#config.binSetting, envValue: this.#config.env.FLYBOTS_VOXLOOM_BIN, pathEnv: this.#config.env.PATH, isExecutable: this.#isExecutable, bundled: this.#config.bundled })
    this.#bundled = "path" in resolved ? resolved.bundled ?? null : null
    this.#set(note === undefined ? { state: "starting" } : { state: "starting", reason: note })
    if ("refused" in resolved) {
      this.#binary = null
      this.#set({ state: "failed", reason: `${resolved.refused} Reinstall Flybots, or set voxloomBin in Settings to a VoxLoom you trust.` })
      return
    }
    if (!("path" in resolved)) {
      this.#binary = null
      this.#set({ state: "not_installed", searched: resolved.searched })
      return
    }
    this.#binary = resolved.path
    if (this.#remote !== null && this.resident) { void this.#launchResident(generation, this.#remote, resolved.path, note); return }
    if (this.#remote !== null) { void this.#launchRemote(generation, this.#remote, resolved.path, note); return }
    // The packaged VoxLoom is always started: whatever else runs on this system is not what this app was shipped with.
    if (this.#bundled === null) {
      const endpoint = this.#endpoint()
      if (endpoint !== null) { this.#attach(generation, endpoint); return }
    } else if (this.dataDir !== undefined) {
      const problem = this.#dataGuard.problem(this.dataDir, this.#config.dataDir === undefined)
      if (problem !== null) {
        this.#binary = null
        this.#shim = null
        this.#set({ state: "failed", reason: problem })
        return
      }
    }
    this.#spawnChild(generation, resolved.path)
  }

  #endpoint(): Endpoint | null {
    const dataDir = this.dataDir
    const found = this.#readEndpoint(dataDir === undefined ? {} : { dataDir })
    return found !== null && isLoopbackOrigin(found.origin) ? found : null
  }

  /** A server that was not started here: use it, watch it, and take over only if it disappears. */
  #attach(generation: number, endpoint: Endpoint): void {
    this.#origin = endpoint.origin
    this.#set({ state: "attached" })
    const poll = (): void => {
      if (generation !== this.#generation) return
      if (this.#endpoint() === null) { this.#origin = null; this.#launch(generation); return }
      this.#after(this.#config.attachPollMs ?? 3_000, poll)
    }
    this.#after(this.#config.attachPollMs ?? 3_000, poll)
  }

  /**
   * The main computer: the engine that runs there is used as it is, whatever Flybots version started it. Only when none runs is this
   * app's engine for that kind of machine copied there and started; without one, the copy that is already there.
   */
  async #launchResident(generation: number, host: string, binary: string, note?: string): Promise<void> {
    const read = await run(this.#spawn, this.#ssh, sshArgs(host, residentReadCommand()), { env: this.#config.env, timeoutMs: 30_000 })
    if (generation !== this.#generation) return
    if (read.code !== 0) { this.#failed(generation, read.spawnError !== undefined ? `ssh could not be started on this computer (${read.spawnError}). Install an ssh client, then retry.` : sshFailure(host, read.timedOut ? "the connection timed out" : read.stderr)); return }
    const known = parseResidentBin(read.stdout)
    if (known !== null) {
      const port = await this.#residentEndpoint(host, known)
      if (generation !== this.#generation) return
      if (port !== null) { this.#remoteBin = known; this.#openTunnel(generation, host, port); return }
    }
    let sha256: string
    try {
      if (this.#hashed?.path !== binary) this.#hashed = { path: binary, sha256: this.#hash(binary).sha256 }
      sha256 = this.#hashed.sha256
    } catch { this.#set({ state: "failed", reason: `The engine at ${binary} could not be read to copy it to ${host}.` }); return }
    const prepared = await prepareRemote({
      spawn: this.#spawn, ssh: this.#ssh, host, env: this.#config.env, localBinary: binary, sha256,
      platform: this.#config.platform ?? process.platform, arch: this.#config.arch ?? process.arch, others: this.#serverEngines(),
      onInstall: () => { if (generation === this.#generation) this.#set({ state: "starting", step: "installing", ...(note === undefined ? {} : { reason: note }) }) },
    })
    if (generation !== this.#generation) return
    if (prepared.ok) { await this.#attachResident(generation, host, prepared.remoteBin); return }
    if (prepared.otherKind === true && known !== null) { await this.#attachResident(generation, host, known); return }
    this.#remoteBin = null
    this.#set({ state: "failed", reason: prepared.otherKind === true ? `${prepared.reason} Or set it as the main computer once from a computer of its own kind; after that this one can connect.` : prepared.reason })
  }

  async #residentEndpoint(host: string, bin: string): Promise<number | null> {
    const asked = await run(this.#spawn, this.#ssh, sshArgs(host, residentEndpointCommand(bin)), { env: this.#config.env, timeoutMs: 30_000 })
    return asked.code === 0 ? parseResidentPort(asked.stdout) : null
  }

  /** Only beside the packaged engine: they are the same build of it. */
  #serverEngines(): readonly ServerEngine[] { return this.#bundled === null ? [] : this.#config.serverEngines?.() ?? [] }

  /** Starts the main engine there unless it runs, then opens the tunnel to the address it reports. */
  async #attachResident(generation: number, host: string, bin: string): Promise<void> {
    this.#remoteBin = bin
    const started = await run(this.#spawn, this.#ssh, sshArgs(host, residentStartCommand(bin, this.#residentPort())), { env: this.#config.env, timeoutMs: 90_000 })
    if (generation !== this.#generation) return
    const port = started.code === 0 ? parseResidentPort(started.stdout) : null
    if (port === null) {
      const detail = errorSummary(started.stderr)
      this.#failed(generation, started.code === SSH_FAILED ? sshFailure(host, started.stderr) : `The engine on ${host} did not start${detail === "" ? "." : `: ${detail}`}`)
      return
    }
    this.#openTunnel(generation, host, port)
  }

  /** Whether this engine's server is the computer Flybots runs on. */
  async isThisComputer(): Promise<boolean> { return this.#remote !== null && await this.#isThisComputer(this.#remote) }

  /** Whether `host` is the computer Flybots runs on (the main computer's own Flybots signs in to itself). */
  async #isThisComputer(host: string): Promise<boolean> {
    const options = { env: this.#config.env, timeoutMs: 15_000 }
    const [here, there] = await Promise.all([run(this.#spawn, "sh", ["-c", BOOT_ID_COMMAND], options), run(this.#spawn, this.#ssh, sshArgs(host, BOOT_ID_COMMAND), options)])
    const id = parseBootId(here.stdout)
    return id !== null && id === parseBootId(there.stdout)
  }

  /**
   * One ssh process that forwards the engine's loopback port. It is all that ends when Flybots does. `forward` is false when the engine runs on
   * this very computer: its port is already here (which is why forwarding it was refused), and the ssh process only tells when the login ends.
   */
  #openTunnel(generation: number, host: string, port: number, forward = true): void {
    const origin = `http://127.0.0.1:${port}`
    let child: ChildProcess
    try {
      child = this.#spawn(this.#ssh, sshArgs(host, RESIDENT_TUNNEL_COMMAND, forward ? ["-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${port}:127.0.0.1:${port}`] : []), { stdio: ["pipe", "pipe", "pipe"], env: this.childEnv() as NodeJS.ProcessEnv, windowsHide: true, shell: false })
    } catch { this.#set({ state: "failed", reason: "ssh could not be started on this computer. Install an ssh client, then retry." }); return }
    this.#child = child
    child.stdin?.on("error", () => undefined)
    let stderrTail = ""
    let buffer = ""
    let up = false
    let gone = false
    const giveUp = this.#after(this.#config.readyTimeoutMs ?? READY_TIMEOUT_MS, () => { if (!up && this.#child === child) child.kill("SIGTERM") })
    // The engine is not a child of the tunnel, so a tunnel that is up says nothing about it: ask, and connect again when it is gone twice in a row.
    let misses = 0
    const poll = (): void => {
      if (generation !== this.#generation || this.#child !== child) return
      void this.#answers(origin).then((ok) => {
        if (generation !== this.#generation || this.#child !== child) return
        misses = ok ? 0 : misses + 1
        if (misses >= 2) { gone = true; child.kill("SIGTERM"); return }
        this.#after(this.#config.residentPollMs ?? 15_000, poll)
      })
    }
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      buffer = (buffer + chunk).slice(-4_096)
      if (up || generation !== this.#generation || this.#child !== child || !buffer.split("\n").some((line) => line.trim() === RESIDENT_TUNNEL_READY)) return
      up = true
      this.#cancel(giveUp)
      this.#failures = 0
      this.#attachedOnce = true
      this.#origin = origin
      this.#set({ state: "attached" })
      this.#after(this.#config.residentPollMs ?? 15_000, poll)
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4_096) })
    const ended = (): void => {
      this.#cancel(giveUp)
      if (generation !== this.#generation || this.#child !== child) return
      this.#child = null
      this.#origin = null
      const busy = ADDRESS_IN_USE.test(stderrTail) || /cannot listen to port/iu.test(stderrTail)
      if (busy && forward) {
        void this.#isThisComputer(host).then((same) => {
          if (generation !== this.#generation) return
          if (same) this.#openTunnel(generation, host, port, false)
          else this.#failed(generation, `Port ${port} on this computer is in use by another program, and the main computer's engine needs the same number here. Close that program, then retry.`)
        })
        return
      }
      this.#failed(generation, gone ? `The engine on ${host} stopped answering` : up ? `The connection to ${host} dropped` : sshFailure(host, stderrTail))
    }
    child.once("error", (error: NodeJS.ErrnoException) => { stderrTail += `${error.code ?? error.message}\n`; ended() })
    child.once("exit", ended)
  }

  /** Remote mode: make sure the server holds this VoxLoom (copying it there the first time), then start it over ssh. */
  async #launchRemote(generation: number, host: string, binary: string, note?: string): Promise<void> {
    let sha256: string
    try {
      if (this.#hashed?.path !== binary) this.#hashed = { path: binary, sha256: this.#hash(binary).sha256 }
      sha256 = this.#hashed.sha256
    } catch {
      this.#set({ state: "failed", reason: `The engine at ${binary} could not be read to copy it to ${host}.` })
      return
    }
    const prepared = await prepareRemote({
      spawn: this.#spawn, ssh: this.#ssh, host, env: this.#config.env, localBinary: binary, sha256,
      platform: this.#config.platform ?? process.platform, arch: this.#config.arch ?? process.arch, others: this.#serverEngines(),
      onInstall: () => { if (generation === this.#generation) this.#set({ state: "starting", step: "installing", ...(note === undefined ? {} : { reason: note }) }) },
    })
    if (generation !== this.#generation) return
    if (!prepared.ok) { this.#remoteBin = null; this.#set({ state: "failed", reason: prepared.reason }); return }
    this.#remoteBin = prepared.remoteBin
    this.#pruneSha = prepared.sha256
    await this.#spawnRemote(generation, host, prepared.remoteBin)
  }

  /** One ssh process: `voxloom up` on the server (stdin is still the lifeline) and the forward of its one loopback port. */
  async #spawnRemote(generation: number, host: string, remoteBin: string): Promise<void> {
    let port: number
    try { port = await this.#freePort() } catch { if (generation === this.#generation) this.#set({ state: "failed", reason: "No free local port could be found for the connection to the server." }); return }
    if (generation !== this.#generation) return
    // The same number on both sides: the origin the server reports is the origin this machine calls.
    let command = remoteCommand(remoteBin, ["--data-dir", REMOTE_DATA_DIR, "up", "--exit-with-parent", "--json", "--no-web-ui", "--port", String(port)])
    if (command === null) { this.#set({ state: "failed", reason: "The path of the engine on the server is not a plain path." }); return }
    // The engine's own forward keeps ExitOnForwardFailure: without it there is no engine. The A2A forwards are NOT on this connection: a busy
    // collaboration port on either side must cost collaboration only, so they are set up by a second ssh process once the engine is ready.
    const forward = ["-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${port}:127.0.0.1:${port}`]
    const a2a = this.#a2aPorts()
    if (a2a !== null && !this.#a2aDisabled) command = remoteA2aCommand(command, a2a.remote)
    this.#spawnChild(generation, this.#ssh, sshArgs(host, command, forward), { host, expectOrigin: `http://127.0.0.1:${port}` })
  }

  #spawnChild(generation: number, binary: string, remoteArgs?: string[], remote?: { host: string; expectOrigin: string }): void {
    // `--data-dir` is a global option of voxloom and comes before the subcommand.
    const dataDir = this.dataDir
    const args = remoteArgs ?? [...(dataDir === undefined ? [] : ["--data-dir", dataDir]), "up", "--exit-with-parent", "--json", "--port", "0", ...(this.#bundled !== null ? ["--native-dws-profiles"] : [])]
    if (remote === undefined) this.#prepareShim(binary)
    let child: ChildProcess
    try {
      child = this.#spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"], env: this.childEnv() as NodeJS.ProcessEnv, windowsHide: true, shell: false })
    } catch (error) {
      this.#set({ state: "failed", reason: `could not start ${binary}: ${(error as NodeJS.ErrnoException).code ?? "spawn failed"}` })
      return
    }
    this.#child = child
    let ready = false
    let timedOut = false
    let stderrTail = ""
    let buffer = ""
    let stableTimer: unknown = null
    // stdin stays open on purpose: it is the lifeline. A write error (EPIPE after exit) is not interesting.
    child.stdin?.on("error", () => undefined)

    const giveUp = (): void => {
      if (ready || generation !== this.#generation) return
      timedOut = true
      child.kill("SIGTERM")
      // A child that ignores SIGTERM must not hold the state machine hostage.
      this.#after(this.#config.killGraceMs ?? 3_000, () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL") })
    }
    const readyWithin = Math.min(this.#config.readyTimeoutMs ?? READY_TIMEOUT_MS, READY_TIMEOUT_MS)
    let readyTimer = this.#after(readyWithin, giveUp)

    const onLine = (line: string): void => {
      const trimmed = line.trim()
      if (!trimmed.startsWith("{")) return // banners and log lines are not events
      let event: Record<string, unknown>
      try { event = JSON.parse(trimmed) as Record<string, unknown> } catch { return }
      if (ready || generation !== this.#generation) return
      // It copies what an older version left before it opens it. Each of these says that it is still at it, however much there is.
      if (event.event === "backup" && !timedOut) {
        this.#cancel(readyTimer)
        readyTimer = this.#after(readyWithin, giveUp)
        if (this.#view.step !== "backup") this.#set({ state: "starting", step: "backup" })
        return
      }
      if (event.event !== "ready") return
      const parsed = parseReady(event, remote?.expectOrigin)
      if (parsed === null) return
      ready = true
      if (remote === undefined && this.#bundled !== null && dataDir !== undefined) this.#dataGuard.markReady(dataDir)
      this.#cancel(readyTimer)
      this.#origin = parsed.origin
      this.#set({ state: "running", ready: parsed.ready })
      // Only now does this app hold the server's data directory, so no other Flybots runs an engine from another copy there. Fire and forget.
      if (remote !== undefined && this.#pruneSha !== null) void pruneRemote({ spawn: this.#spawn, ssh: this.#ssh, host: remote.host, env: this.#config.env, sha256: this.#pruneSha })
      if (remote !== undefined && !this.#a2aDisabled && this.#a2aPorts() !== null) { this.#collabAttempts = 0; this.#connectCollaboration(generation, remote.host) }
      stableTimer = this.#after(this.#config.stableMs ?? 15_000, () => { this.#failures = 0 })
    }
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk
      for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) { onLine(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1) }
      if (buffer.length > 65_536) buffer = "" // a runaway line without a newline is not an event
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4_096) })

    child.once("error", (error: NodeJS.ErrnoException) => {
      if (generation !== this.#generation) return
      this.#cancel(readyTimer)
      this.#child = null
      this.#origin = null
      this.#set({ state: "failed", reason: `could not start ${binary}: ${error.code ?? error.message}` })
    })
    child.once("exit", (code, signal) => {
      this.#cancel(readyTimer)
      if (stableTimer !== null) this.#cancel(stableTimer)
      if (generation !== this.#generation || this.#child !== child) return // stopped, restarted or replaced
      this.#child = null
      this.#origin = null
      this.#dropCollaboration()
      // The engine on the server could not take its A2A listener (the port is busy there): start it again without, once, and say so.
      const a2a = this.#a2aPorts()
      if (remote !== undefined && !ready && a2a !== null && !this.#a2aDisabled && this.#remoteBin !== null && ADDRESS_IN_USE.test(stderrTail)) {
        this.#a2aDisabled = true
        this.#collabProblem = `Port ${a2a.remote} on ${remote.host} is already in use, so its engine runs without collaboration. Free that port on ${remote.host} and restart Flybots to connect it.`
        this.#set({ state: "starting", reason: this.#collabProblem })
        void this.#spawnRemote(generation, remote.host, this.#remoteBin)
        return
      }
      if (!ready && code === 7) {
        // On a server there is no discovery file to read from here: the instance that runs there belongs to another Flybots (or a terminal).
        if (remote !== undefined) { this.#set({ state: "already_running_elsewhere" }); return }
        // The packaged engine is never traded for the instance that holds its directory (a Flybots that is still closing, usually): try again, then say so.
        if (this.#bundled !== null) { this.#failed(generation, `Another program is using Flybots' data directory${dataDir === undefined ? "" : ` (${dataDir})`}. Close the other Flybots, or whatever runs VoxLoom there, then retry.`); return }
        void this.#alreadyRunning(generation)
        return
      }
      const detail = errorSummary(stderrTail)
      const reason = (remote !== undefined && code === SSH_FAILED ? sshFailure(remote.host, stderrTail) : "") ||
        (timedOut
          ? `voxloom up did not report ready within ${Math.round((this.#config.readyTimeoutMs ?? READY_TIMEOUT_MS) / 1000)} s${detail === "" ? "" : `: ${detail}`}`
          : detail || `voxloom up exited (${code === null ? `signal ${signal}` : `code ${code}`})`)
      this.#failed(generation, reason)
    })
  }

  /** The two A2A ports of a server connection (this machine's listener and the server's), or null when collaboration was not asked for. */
  #a2aPorts(): { local: number; remote: number } | null {
    const remote = this.#config.remoteA2aPort
    const origin = this.#config.env.VOXLOOM_PERSONAL_SSH_A2A_ORIGIN
    if (this.#remote === null || remote === undefined || origin === undefined) return null
    const local = Number(new URL(origin).port)
    return Number.isInteger(local) && local > 0 ? { local, remote } : null
  }

  /** Ends the collaboration process (its stdin is the lifeline) and forgets its state; its callbacks see that it is no longer the current one. */
  #dropCollaboration(): void {
    if (this.#collabTimer !== null) { this.#cancel(this.#collabTimer); this.#collabTimer = null }
    const child = this.#collab
    this.#collab = null
    this.#collabOn = false
    if (child !== null && child.exitCode === null && child.signalCode === null) {
      try { child.stdin?.end() } catch { /* already closed */ }
      child.kill("SIGTERM")
    }
  }

  /**
   * A second ssh process that holds the A2A forwards (both directions) for as long as the engine runs. It has its own ExitOnForwardFailure,
   * so a busy port ends only this process; Flybots then says which port and tries again with a growing delay. Its remote command is fixed
   * (remote.ts COLLABORATION_COMMAND), its arguments are the validated destination and two port numbers, and closing its stdin ends it.
   */
  #connectCollaboration(generation: number, host: string): void {
    const ports = this.#a2aPorts()
    if (generation !== this.#generation || ports === null || this.#view.state !== "running") return
    let forwards: string[]
    try { forwards = remoteA2aForwards(ports.local, ports.remote) } catch (error) {
      this.#collabProblem = `Collaboration with ${host} cannot use ports ${ports.local} and ${ports.remote}: ${(error as Error).message}`
      this.#changed()
      return
    }
    let child: ChildProcess
    try {
      child = this.#spawn(this.#ssh, sshArgs(host, COLLABORATION_COMMAND, ["-o", "ExitOnForwardFailure=yes", ...forwards]), { stdio: ["pipe", "pipe", "pipe"], env: this.childEnv() as NodeJS.ProcessEnv, windowsHide: true, shell: false })
    } catch {
      this.#collabProblem = `Collaboration with ${host} could not be started: ssh could not be run. Install an ssh client; Flybots tries again by itself.`
      this.#changed()
      this.#retryCollaboration(generation, host)
      return
    }
    this.#collab = child
    child.stdin?.on("error", () => undefined)
    let stderrTail = ""
    let buffer = ""
    let established = false
    const giveUp = this.#after(this.#config.collaborationReadyMs ?? COLLABORATION_READY_MS, () => { if (!established && this.#collab === child) child.kill("SIGTERM") })
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      buffer = (buffer + chunk).slice(-4_096)
      if (established || this.#collab !== child || !buffer.split("\n").some((line) => line.trim() === COLLABORATION_READY)) return
      established = true
      this.#cancel(giveUp)
      this.#collabOn = true
      this.#collabProblem = undefined
      this.#collabAttempts = 0
      this.#changed()
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4_096) })
    const ended = (): void => {
      this.#cancel(giveUp)
      if (generation !== this.#generation || this.#collab !== child) return
      this.#collab = null
      this.#collabOn = false
      this.#collabProblem = collaborationProblem({ host, localPort: ports.local, remotePort: ports.remote, stderr: stderrTail, dropped: established })
      this.#changed()
      this.#retryCollaboration(generation, host)
    }
    child.once("error", (error: NodeJS.ErrnoException) => { stderrTail += `${error.code ?? error.message}\n`; ended() })
    child.once("exit", ended)
  }

  #retryCollaboration(generation: number, host: string): void {
    const backoff = this.#config.collaborationBackoffMs ?? COLLABORATION_BACKOFF_MS
    const delay = backoff[Math.min(this.#collabAttempts, backoff.length - 1)] ?? 60_000
    this.#collabAttempts += 1
    this.#collabTimer = this.#after(delay, () => { this.#collabTimer = null; this.#connectCollaboration(generation, host) })
  }

  /** Tells the listeners again (the view is the same; what changed is the collaboration). */
  #changed(): void { for (const listener of [...this.#listeners]) listener(this.#view) }

  /** `voxloom up` exited 7: another instance owns the data directory. Use it once its endpoint file is readable. */
  async #alreadyRunning(generation: number): Promise<void> {
    const deadline = this.#clock.now() + (this.#config.alreadyRunningWaitMs ?? 5_000)
    for (;;) {
      if (generation !== this.#generation) return
      const endpoint = this.#endpoint()
      if (endpoint !== null) { this.#attach(generation, endpoint); return }
      if (this.#clock.now() >= deadline) break
      await this.#sleep(100)
    }
    if (generation === this.#generation) this.#set({ state: "already_running_elsewhere" })
  }

  /** An unexpected exit of a child we started: back off and restart, or give up after repeated immediate failures. */
  #failed(generation: number, reason: string): void {
    this.#failures += 1
    if (this.#failures >= (this.#config.maxImmediateFailures ?? 3) && !this.#attachedOnce) { this.#set({ state: "failed", reason }); return }
    const backoff = this.#config.backoffMs ?? DEFAULT_BACKOFF_MS
    const delay = backoff[Math.min(this.#failures - 1, backoff.length - 1)] ?? 1_000
    this.#set({ state: "starting", reason: `restarting after: ${reason}` })
    this.#after(delay, () => this.#launch(generation, `restarting after: ${reason}`))
  }

  #terminate(child: ChildProcess): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const finish = (): void => { if (!done) { done = true; resolve() } }
      child.once("exit", finish)
      if (child.exitCode !== null || child.signalCode !== null) { finish(); return }
      try { child.stdin?.end() } catch { /* already closed */ }
      const grace = this.#config.stopGraceMs ?? 5_000
      const killGrace = this.#config.killGraceMs ?? 3_000
      setTimeout(() => {
        if (done) return
        child.kill("SIGTERM")
        setTimeout(() => {
          if (done) return
          child.kill("SIGKILL")
          setTimeout(finish, 1_000) // nothing more can be done; do not hang the quit
        }, killGrace).unref?.()
      }, grace).unref?.()
    })
  }
}
