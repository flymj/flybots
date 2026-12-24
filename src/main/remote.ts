// Running VoxLoom on another machine the user reaches with password-less ssh (design: "Remote server").
//
// The app stays where the display is; VoxLoom runs where the user's code is. Everything goes through the user's own
// `ssh`: one process starts `voxloom up` there and forwards one loopback port, so the origin the app talks to is
// `http://127.0.0.1:<port>` on both machines and no check elsewhere changes. Rules kept here:
//  - ssh never prompts (`BatchMode`): a host that needs a password or an unknown host key is a stated failure;
//  - every remote command is built from fixed words, a checksum and a port number: nothing the page typed reaches the
//    remote shell (the destination is checked by `shared/remote-host.ts` and is ssh's own argument, not shell text);
//  - the VoxLoom copied to the server is used only after `sha256sum` there printed the checksum of the binary this app has;
//    a copy that does not match after an upload is refused.
import type { ChildProcess, SpawnOptions } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import { createServer } from "node:net"
import { lastLine } from "./origin.ts"

export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess

/** Options of every ssh call: never ask anything, give up on a dead host, notice a dead connection. */
export const SSH_OPTIONS = ["-T", "-o", "RemoteCommand=none", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"] as const

/** ssh's own exit status for "the connection (or a forward) failed", as opposed to the remote command's status. */
export const SSH_FAILED = 255

/** A path on the server that can be written into a command as it is. */
export const REMOTE_PATH = /^[A-Za-z0-9_~./][A-Za-z0-9_./-]{0,511}$/u
/** A word of a `voxloom` command line that needs no quoting. */
const SAFE_WORD = /^[A-Za-z0-9_./=:-]{1,512}$/u

/** Flybots' folder in the home directory of an ssh server. */
const REMOTE_DIR = ".flybots"

/** Where a VoxLoom with this checksum lives on the server, relative to the home directory (where ssh starts a command). */
export const remoteBinaryPath = (sha256: string): string => `${REMOTE_DIR}/voxloom/${sha256.slice(0, 16)}/voxloom`

/** Where the engine keeps its data on the server (relative to the home directory): Flybots' own, apart from a VoxLoom that machine may already run. */
export const REMOTE_DATA_DIR = `${REMOTE_DIR}/data`

/** How long an engine copy on the server may go unused before the next start removes it. */
export const REMOTE_KEEP_DAYS = 7

/**
 * What removes the engine copies this app left on a server, run in its home directory: mark the copy in use as used now, then delete every other
 * copy not used for a week. The `touch` is what lets two Flybots versions used alternately both keep their copy. Only fixed words and the checksum
 * (which must be 64 hex digits) are written into it; `find`'s flags used here are the same on GNU and BSD.
 */
export function pruneCommand(sha256: string): string {
  if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new RangeError("A checksum is 64 lowercase hex digits.")
  const dir = `${REMOTE_DIR}/voxloom`
  const current = sha256.slice(0, 16)
  return `touch ${dir}/${current} && find ${dir} -mindepth 1 -maxdepth 1 ! -name ${current} -mtime +${REMOTE_KEEP_DAYS} -exec rm -rf {} +`
}

/**
 * Runs `pruneCommand` on the server and never throws. Its result is deliberately ignored: this is housekeeping, a failure changes nothing the
 * user can see or act on, and the next start tries again.
 */
export async function pruneRemote(input: { spawn: Spawn; ssh: string; host: string; env: Readonly<Record<string, string | undefined>>; sha256: string; timeoutMs?: number }): Promise<void> {
  try {
    await run(input.spawn, input.ssh, sshArgs(input.host, pruneCommand(input.sha256)), { env: input.env, timeoutMs: input.timeoutMs ?? 30_000 })
  } catch { /* housekeeping: see above */ }
}

export function sshArgs(host: string, command: string, extra: readonly string[] = []): string[] {
  return [...SSH_OPTIONS, ...extra, host, command]
}

/** Keep the HTTPS origin advertised in each Agent Card identical on either side of SSH. */
export function remoteA2aForwards(localPort: number, remotePort: number): string[] {
  if (localPort === remotePort || [localPort, remotePort].some(port => !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new RangeError("A2A requires two distinct TCP ports.")
  }
  return ["-L", `127.0.0.1:${remotePort}:127.0.0.1:${remotePort}`, "-R", `127.0.0.1:${localPort}:127.0.0.1:${localPort}`]
}

/**
 * What the collaboration connection runs on the server: say it is up, then wait for stdin to close (the lifeline: when Flybots ends, however it
 * ends, the pipe closes, `cat` ends and so does ssh with its forwards). A fixed sentence; nothing typed anywhere reaches it. `ExitOnForwardFailure`
 * makes ssh end before this runs when a forward could not be set up (the server answers a remote forward before it starts the command), so the line
 * is also the proof that both forwards exist.
 */
export const COLLABORATION_COMMAND = "echo flybots-collaboration-ready; exec cat >/dev/null"
export const COLLABORATION_READY = "flybots-collaboration-ready"
/** Delays between attempts to set the collaboration forwards up again (the last repeats). */
export const COLLABORATION_BACKOFF_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000]
/** How long a collaboration connection may take to say it is up (ssh itself gives up on an unreachable host after its ConnectTimeout of 10 s). */
export const COLLABORATION_READY_MS = 25_000
/** What the engine's own start prints when a port it was asked to listen on is taken. */
export const ADDRESS_IN_USE = /EADDRINUSE|address already in use|address in use/iu

/**
 * Why the collaboration connection is not up, in words, naming the busy port and which side it is on when ssh says so, and what to do.
 * The engine itself is unaffected: collaboration is an addition to it, never a condition of it.
 */
export function collaborationProblem(input: { host: string; localPort: number; remotePort: number; stderr: string; dropped: boolean }): string {
  const { host, stderr } = input
  const local = /bind \[?127\.0\.0\.1\]?:(\d+): Address already in use/iu.exec(stderr) ?? /cannot listen to port:? (\d+)/iu.exec(stderr)
  if (local !== null) {
    return `Port ${local[1]} on this computer is already in use, so collaboration with ${host} is not connected (its engine runs normally). It is usually another Flybots that uses the same server, or another program. Close that, or restart Flybots; it tries again by itself.`
  }
  const remote = /remote port forwarding failed for listen port (\d+)/iu.exec(stderr)
  if (remote !== null) {
    return `Port ${remote[1]} on ${host} is already in use, so collaboration with it is not connected (its engine runs normally). It is usually another computer's Flybots that uses the same server, or another program there. Close that, or free the port on ${host}; Flybots tries again by itself.`
  }
  const detail = lastLine(stderr)
  if (input.dropped) return `The collaboration connection to ${host} dropped${detail === "" ? "" : `: ${detail}`}. Flybots reconnects by itself; its engine is not affected.`
  return `Collaboration with ${host} is not connected${detail === "" ? "" : `: ${detail}`}. Its engine runs normally. Flybots tries again by itself; if it keeps failing, check that the server's ssh allows port forwarding (AllowTcpForwarding) and that ports ${input.remotePort} and ${input.localPort} are free on both sides.`
}

/**
 * The certificate stays on the host that serves A2A. All interpolated values are generated locally.
 * Collaboration is an addition to the engine, never a condition of it: a server without `openssl` (or one where the
 * certificate cannot be written) still starts its engine, without the A2A listener; the card sync then says so.
 */
export function remoteA2aCommand(command: string, port: number): string {
  const dir = `${REMOTE_DATA_DIR}/a2a`
  const cert = `${dir}/certificate.pem`
  const key = `${dir}/private-key.pem`
  const identity = `umask 077 && mkdir -p ${dir} && { test -s ${cert} && test -s ${key} || openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=Flybots-A2A -keyout ${key} -out ${cert} </dev/null >/dev/null 2>&1; }`
  return `if ${identity}; then VOXLOOM_PERSONAL_SSH_A2A_ORIGIN=https://127.0.0.1:${port} VOXLOOM_PERSONAL_SSH_A2A_CERT=${cert} VOXLOOM_PERSONAL_SSH_A2A_KEY=${key} ${command}; else ${command}; fi`
}

/** `exec <bin> <words>` for the remote shell, or null when a word would need quoting (nothing is quoted here, on purpose). */
export function remoteCommand(bin: string, words: readonly string[]): string | null {
  if (!REMOTE_PATH.test(bin) || !words.every((word) => SAFE_WORD.test(word))) return null
  return ["exec", bin, ...words].join(" ")
}

/** Why ssh itself failed, and what to do. */
export function sshFailure(host: string, stderr: string): string {
  const detail = lastLine(stderr)
  return `Could not reach ${host} over ssh${detail === "" ? "" : `: ${detail}`}. Check that \`ssh ${host}\` works in a terminal without asking for anything.`
}

/** A port that is free on this machine right now (the same number is asked of the server). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => { if (typeof address === "object" && address !== null) resolve(address.port); else reject(new Error("no port")) })
    })
  })
}

export interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }

/** Runs a command to its end, bounded in time and output; `stdinFile` is streamed to it. Never throws. */
export function run(spawn: Spawn, file: string, args: string[], options: { env: Readonly<Record<string, string | undefined>>; timeoutMs: number; stdinFile?: string }): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...options.env } as NodeJS.ProcessEnv, windowsHide: true, shell: false })
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, spawnError: (error as NodeJS.ErrnoException).code ?? "spawn failed" })
      return
    }
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let done = false
    const finish = (result: RunResult): void => { if (!done) { done = true; clearTimeout(timer); resolve(result) } }
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL") }, options.timeoutMs)
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-65_536) })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_096) })
    child.stdin?.on("error", () => undefined) // the command ended before it read everything: its exit status says why
    if (options.stdinFile === undefined) child.stdin?.end()
    else {
      const source = createReadStream(options.stdinFile)
      source.on("error", () => { child.kill("SIGKILL") })
      if (child.stdin) source.pipe(child.stdin)
    }
    child.once("error", (error: NodeJS.ErrnoException) => finish({ code: null, stdout, stderr, timedOut, spawnError: error.code ?? error.message }))
    child.once("close", (code) => finish({ code, stdout, stderr, timedOut }))
  })
}

const UNAME = /^(Linux|Darwin) (\S+)$/mu
const ARCH: Record<string, string> = { x86_64: "x64", amd64: "x64", aarch64: "arm64", arm64: "arm64" }

/** `uname -sm` in Node's words (`linux x64`), or null when it is not a system this app knows. */
export function parseUname(stdout: string): { platform: string; arch: string } | null {
  const match = UNAME.exec(stdout)
  if (match === null) return null
  const arch = ARCH[match[2]!]
  return arch === undefined ? null : { platform: match[1] === "Linux" ? "linux" : "darwin", arch }
}

// macOS ships shasum instead of GNU coreutils.
const checksum = (paths: string) => `if command -v sha256sum >/dev/null; then sha256sum ${paths}; else shasum -a 256 ${paths}; fi`

/** What `sha256sum` printed: the checksum of each file. */
const shasOf = (stdout: string): Map<string, string> => new Map([...stdout.matchAll(/^([0-9a-f]{64}) [ *](\S+)\r?$/gmu)].map((match) => [match[2]!, match[1]!]))

/** An engine for another kind of machine that is packaged with the app (src/main/bundled-voxloom.ts): gzip, with the checksum of what it unpacks to. */
export interface ServerEngine { platform: string; arch: string; path: string; sha256: string }

export type Prepared = { ok: true; remoteBin: string; installed: boolean; sha256: string } | { ok: false; reason: string; /** This Flybots carries no engine for the machine's kind: a copy from here could never run there. */ otherKind?: true }

export interface PrepareInput {
  spawn: Spawn
  ssh: string
  host: string
  env: Readonly<Record<string, string | undefined>>
  /** The local VoxLoom binary and its checksum. */
  localBinary: string
  sha256: string
  /** What the local binary was built for: a server of the same kind gets a copy of it. */
  platform: string
  arch: string
  /** What a server of another kind gets. */
  others?: readonly ServerEngine[]
  /** Called once, when a copy has to be made (tens of megabytes: the user is told). */
  onInstall?: () => void
  probeTimeoutMs?: number
  uploadTimeoutMs?: number
}

function failed(host: string, what: string, result: RunResult): string {
  if (result.spawnError !== undefined) return `ssh could not be started on this computer (${result.spawnError}). Install an ssh client, then retry.`
  if (result.timedOut) return `${host} did not answer in time while ${what}. Check the connection, then retry.`
  if (result.code === SSH_FAILED) return sshFailure(host, result.stderr)
  const detail = lastLine(result.stderr)
  return `${what[0]!.toUpperCase()}${what.slice(1)} failed on ${host}${detail === "" ? "" : `: ${detail}`}.`
}

/**
 * Makes sure the server holds the engine this app has for its kind of machine, copying it there when it does not. One ssh call
 * when it is already there; a second one (the upload, verified by the server's own `sha256sum`) when it is not.
 */
export async function prepareRemote(input: PrepareInput): Promise<Prepared> {
  const { spawn, ssh, host, env } = input
  const engines = [{ platform: input.platform, arch: input.arch, path: input.localBinary, sha256: input.sha256, packed: false }, ...(input.others ?? []).map((engine) => ({ ...engine, packed: true }))]
  // The exit status is sha256sum's (1 when a file is not there yet), so only ssh's own failure counts here.
  const probe = await run(spawn, ssh, sshArgs(host, `uname -sm; ${checksum(engines.map((engine) => remoteBinaryPath(engine.sha256)).join(" "))}`), { env, timeoutMs: input.probeTimeoutMs ?? 30_000 })
  if (probe.spawnError !== undefined || probe.timedOut || probe.code === SSH_FAILED) return { ok: false, reason: failed(host, "checking the server", probe) }
  const system = parseUname(probe.stdout)
  if (system === null) return { ok: false, reason: `${host} did not say what kind of machine it is, so Flybots cannot set it up. It must be a Linux or macOS machine with a standard shell.` }
  const engine = engines.find((candidate) => candidate.platform === system.platform && candidate.arch === system.arch)
  if (engine === undefined) {
    const kinds = engines.map((candidate) => `${candidate.platform} ${candidate.arch}`).join(", ")
    return { ok: false, otherKind: true, reason: `${host} is a ${system.platform} ${system.arch} machine, and this Flybots carries its engine for ${kinds} only. Use a server of such a kind, or a Flybots package built for it.` }
  }
  const { sha256 } = engine
  const bin = remoteBinaryPath(sha256)
  if (shasOf(probe.stdout).get(bin) === sha256) return { ok: true, remoteBin: bin, installed: false, sha256 }

  input.onInstall?.()
  const dir = bin.slice(0, bin.lastIndexOf("/"))
  const temp = `${bin}.${randomBytes(6).toString("hex")}.tmp`
  const upload = await run(spawn, ssh, sshArgs(host, `mkdir -p ${dir} && chmod 700 ${dir} && ${engine.packed ? "gzip -dc" : "cat"} > ${temp} && chmod 700 ${temp} && mv -f ${temp} ${bin} && ${checksum(bin)}`), { env, timeoutMs: input.uploadTimeoutMs ?? 600_000, stdinFile: engine.path })
  if (upload.spawnError !== undefined || upload.timedOut || upload.code !== 0) return { ok: false, reason: failed(host, "setting up the server", upload) }
  const found = shasOf(upload.stdout).get(bin)
  if (found !== sha256) return { ok: false, reason: `The copy made on ${host} does not match its checksum (expected ${sha256.slice(0, 12)}…, found ${found === undefined ? "nothing" : `${found.slice(0, 12)}…`}), so it was not started. Retry; if it happens again, check the disk space on ${host}.` }
  return { ok: true, remoteBin: bin, installed: true, sha256 }
}

// ---------------------------------------------------------------- the main computer (an engine that stays)
//
// An engine Flybots starts on a server normally ends with that Flybots (`--exit-with-parent`). The engine of the MAIN computer does not: it is
// started once, detached, and every Flybots of this person attaches to it, so its account, conversations and memory are the same everywhere.
// Every command below is fixed words plus a checked path and a port number; the only thing read back into a command is the engine's path, and
// only when it passes RESIDENT_BIN or is the preinstalled path this Flybots was configured with.

/** Names the engine binary that runs as the main computer's engine (relative to the home directory). */
export const RESIDENT_FILE = `${REMOTE_DIR}/main-engine`
export const RESIDENT_LOG = `${REMOTE_DIR}/main-engine.log`
/** An engine copy made by `prepareRemote`: the only paths believed when read back from a server. */
export const RESIDENT_BIN = /^\.flybots\/voxloom\/[0-9a-f]{16}\/voxloom$/u
/** What the tunnel to the main computer runs there: it says it is up, then waits for stdin to close. The engine is not its child. */
export const RESIDENT_TUNNEL_COMMAND = "echo flybots-main-ready; exec cat >/dev/null"
export const RESIDENT_TUNNEL_READY = "flybots-main-ready"
/** How long the engine gets to answer after it was started, in seconds (one try each). */
export const RESIDENT_START_TRIES = 45

export const residentReadCommand = (): string => `cat ${RESIDENT_FILE} 2>/dev/null || true`

/** The engine copy named by `RESIDENT_FILE`, or null when there is none or it is not a path Flybots writes. */
export function parseResidentBin(stdout: string): string | null {
  const last = stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).at(-1) ?? ""
  return RESIDENT_BIN.test(last) ? last : null
}

const checkedBin = (bin: string): string => { if (!REMOTE_PATH.test(bin)) throw new RangeError("not a plain path"); return bin }
const endpointWords = (bin: string): string => `${checkedBin(bin)} --data-dir ${REMOTE_DATA_DIR} endpoint --json`

/** Asks for the running engine's address (exit 5: none runs). The `touch` keeps the copy in use from being pruned by a Flybots of another version. */
export const residentEndpointCommand = (bin: string): string => `{ touch ${checkedBin(bin).replace(/\/[^/]*$/u, "")} 2>/dev/null || true; } && ${endpointWords(bin)}`

/**
 * Starts the engine detached, unless one answers already, and prints its address once it does. Two computers doing this at once end with one
 * engine: the second `up` is refused by the data directory's lock, and both read the same address.
 */
export function residentStartCommand(bin: string, port: number): string {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new RangeError("not a port")
  const up = `${checkedBin(bin)} --data-dir ${REMOTE_DATA_DIR} up --json --no-web-ui --port ${port}`
  return [
    "umask 077", `mkdir -p ${REMOTE_DIR}`,
    `${endpointWords(bin)} 2>/dev/null && exit 0`,
    `echo ${bin} > ${RESIDENT_FILE}.$$ && mv -f ${RESIDENT_FILE}.$$ ${RESIDENT_FILE}`,
    `if command -v setsid >/dev/null 2>&1; then setsid nohup ${up} </dev/null >${RESIDENT_LOG} 2>&1 & else nohup ${up} </dev/null >${RESIDENT_LOG} 2>&1 & fi`,
    `i=0; while [ $i -lt ${RESIDENT_START_TRIES} ]; do ${endpointWords(bin)} 2>/dev/null && exit 0; sleep 1; i=$((i+1)); done`,
    `tail -n 20 ${RESIDENT_LOG} >&2; exit 1`,
  ].join("\n")
}

/**
 * Ends the main computer's engine: the process named by the data directory's own lock, and only while that process is an engine on Flybots' data
 * directory (a reused process number is left alone). SIGTERM lets it finish cleanly. Exit 1: it is still there after 15 seconds.
 */
export const residentStopCommand = (): string => [
  `p=$(sed -n 's/^{"pid":\\([0-9][0-9]*\\),.*/\\1/p' ${REMOTE_DATA_DIR}/up.lock 2>/dev/null)`,
  `ours() { case "$(ps -ww -p "$p" -o args= 2>/dev/null)" in *"--data-dir ${REMOTE_DATA_DIR} up"*) return 0;; esac; return 1; }`,
  `if [ -n "$p" ] && ours; then kill "$p"; i=0; while ours; do [ $i -ge 15 ] && exit 1; sleep 1; i=$((i+1)); done; fi`,
  `rm -f ${RESIDENT_FILE}`,
].join("\n")

/** Prints what names this boot of a machine (Linux, then macOS): the same answer here and over ssh means both are one computer. */
export const BOOT_ID_COMMAND = "cat /proc/sys/kernel/random/boot_id 2>/dev/null || /usr/sbin/sysctl -n kern.bootsessionuuid"
export const parseBootId = (stdout: string): string | null => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/imu.exec(stdout.replace(/\r/gu, ""))?.[0].toLowerCase() ?? null

/** The loopback port of the address the engine reported, or null when the answer is not one. */
export function parseResidentPort(stdout: string): number | null {
  for (const line of stdout.split(/\r?\n/u).reverse()) {
    if (!line.trim().startsWith("{")) continue
    try {
      const origin = (JSON.parse(line) as { origin?: unknown }).origin
      const match = typeof origin === "string" ? /^http:\/\/127\.0\.0\.1:(\d{4,5})$/u.exec(origin) : null
      const port = match === null ? 0 : Number(match[1])
      if (port >= 1024 && port <= 65535) return port
    } catch { /* not the answer */ }
  }
  return null
}

/** A port for the main engine: below the range systems hand out by themselves, because every computer that attaches needs the same number free. */
export const residentPort = (): number => 20_000 + Math.floor(Math.random() * 10_000)
