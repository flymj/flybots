// Bots on a server: the sidecar manager in remote mode, the install step and the servers service, against a fake `ssh`
// that runs the "remote" command in a directory standing in for the server's home.
import { afterAll, describe, expect, test } from "bun:test"
import { spawn as nodeSpawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { BackendRegistry } from "../src/main/backends.ts"
import { hashFile, readServerEngines } from "../src/main/bundled-voxloom.ts"
import { parseUname, prepareRemote, pruneCommand, remoteBinaryPath, remoteCommand, type Spawn } from "../src/main/remote.ts"
import { Runs } from "../src/main/runs.ts"
import { ServersService } from "../src/main/servers.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { SidecarManager, type SidecarConfig } from "../src/main/sidecar.ts"
import { KeyHolder } from "../src/main/voxloom-key.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import { engineReady, statusFor, type AppStatus, type SidecarView } from "../src/shared/model.ts"
import { parseRemoteHost } from "../src/shared/remote-host.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { alive, cleanup, script, tempDir, waitFor, waitForState } from "./helpers.ts"

afterAll(cleanup)

const fast = { readyTimeoutMs: 3_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5, 5, 5], maxImmediateFailures: 2 } as const
const TOKEN = "vlu_SECRETSECRETSECRETSECRET1234"

/** A fake ssh (options dropped, commands logged, `deadhost` refused) and a fake engine that answers on the port it was given. */
function world(engineBody?: string) {
  const dir = tempDir()
  const home = join(dir, "server-home")
  const log = join(dir, "ssh.log")
  const pidFile = join(dir, "engine.pid")
  const ssh = script(dir, "ssh", [
    `while [ $# -gt 0 ]; do case "$1" in -T) shift;; -o|-L) shift 2;; *) break;; esac; done`,
    `host="$1"; shift`,
    `echo "$host: $*" >> ${log}`,
    `if [ "$host" = deadhost ]; then echo "ssh: connect to host deadhost port 22: Connection refused" >&2; exit 255; fi`,
    `mkdir -p ${home} && cd ${home} && exec sh -c "$*"`,
  ].join("\n"))
  const engine = script(join(dir, "local"), "voxloom", engineBody ?? [
    `[ "$1" = --data-dir ] && shift 2`,
    `if [ "$1" = endpoint ]; then echo '{"origin":"'"$(cat ${dir}/origin)"'","account":{"accountId":"acc-1"},"token":"${TOKEN}"}'; exit 0; fi`,
    `port=0; while [ $# -gt 0 ]; do [ "$1" = --port ] && port="$2"; shift; done`,
    `echo $$ > ${pidFile}`,
    `echo "http://127.0.0.1:$port" > ${dir}/origin`,
    `echo '{"event":"ready","origin":"http://127.0.0.1:'"$port"'","pid":1,"executor":"connected","model":"missing","agent":"Assistant"}'`,
    `cat >/dev/null`,
  ].join("\n"))
  const config = (host: string, extra: Partial<SidecarConfig> = {}): SidecarConfig => ({ binSetting: engine, env: { PATH: "/usr/bin:/bin:/sbin" }, remoteHost: host, sshBin: ssh, ...fast, ...extra })
  const commands = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])
  return { dir, home, engine, ssh, config, commands, pid: () => Number(readFileSync(pidFile, "utf8")) }
}

describe("the server address", () => {
  test("is an ssh destination and nothing else", () => {
    for (const ok of ["devbox", "me@devbox", "me@dev-1.example.com", "10.0.0.7", " devbox "]) expect(parseRemoteHost(ok)).toBe(ok.trim())
    for (const bad of ["", "-oProxyCommand=evil", "dev box", "dev;rm -rf ~", "me@", "$(id)", "a@b@c", "dev:22", "dev/box", 7, null]) expect(parseRemoteHost(bad)).toBeNull()
  })
  test("the IPC validator applies the same rule", () => {
    expect(parsers[CHANNELS.serversAdd]({ host: " me@devbox " })).toEqual({ host: "me@devbox" })
    expect(() => parsers[CHANNELS.serversAdd]({ host: "-oProxyCommand=evil" })).toThrow()
    expect(parsers[CHANNELS.sidecarRetry](undefined)).toEqual({})
    expect(() => parsers[CHANNELS.sidecarRestart]({ extra: 1 })).toThrow()
    expect(parsers[CHANNELS.sidecarRestart](undefined)).toBeUndefined()
  })
  test("the prune command is fixed words and the checksum, and refuses anything else", () => {
    const sha = "ab".repeat(32)
    expect(pruneCommand(sha)).toBe("touch .flybots/voxloom/abababababababab && find .flybots/voxloom -mindepth 1 -maxdepth 1 ! -name abababababababab -mtime +7 -exec rm -rf {} +")
    for (const bad of ["", "abc", "AB".repeat(32), `${"ab".repeat(31)}a;`, `${sha}\n`, "../".repeat(22).slice(0, 64)]) expect(() => pruneCommand(bad)).toThrow()
  })
  test("a remote command takes only words that need no quoting", () => {
    expect(remoteCommand(".flybots/voxloom/abc/voxloom", ["up", "--port", "4000"])).toBe("exec .flybots/voxloom/abc/voxloom up --port 4000")
    expect(remoteCommand(".flybots/voxloom/abc/voxloom", ["up", "a b"])).toBeNull()
    expect(remoteCommand("x; rm -rf ~", ["up"])).toBeNull()
    expect(parseUname("motd line\nLinux x86_64\n")).toEqual({ platform: "linux", arch: "x64" })
    expect(parseUname("SunOS sun4u")).toBeNull()
  })
  test("settings keep valid servers and drop doctored ones", () => {
    const settings = parseSettings(JSON.stringify({ servers: [{ id: "srv-1", name: "dev", host: "devbox" }, { id: "srv-2", name: "x", host: "-oProxyCommand=evil" }, { id: "srv-3", name: "again", host: "devbox" }] }))
    expect(settings.servers).toEqual([{ id: "srv-1", name: "dev", host: "devbox" }])
  })
})

describe("SidecarManager on a server", () => {
  test("installs the engine once, starts it over ssh on the forwarded port, reads its key the same way, and stops it", async () => {
    const w = world()
    const sha = hashFile(w.engine).sha256
    const views: SidecarView[] = []
    const m = new SidecarManager(w.config("devbox", { dataDir: "/local/only" }), { freePort: async () => 45_111 })
    m.onChange((view) => views.push(view))
    const view = await m.start()
    expect(view).toEqual({ state: "running", ready: { executor: "connected", model: "missing", agent: "Assistant" }, remote: "devbox" })
    expect(m.origin).toBe("http://127.0.0.1:45111")
    expect(m.dataDir).toBeUndefined() // the local data directory means nothing there
    expect(views.some((v) => v.state === "starting" && v.step === "installing")).toBe(true)
    expect(hashFile(join(w.home, remoteBinaryPath(sha))).sha256).toBe(sha)
    // The prune is fire-and-forget and logs a later command, so the exec line is found by its text rather than by position.
    expect(w.commands().filter((line) => line.includes(" up --exit-with-parent"))).toEqual([`devbox: exec ${remoteBinaryPath(sha)} --data-dir .flybots/data up --exit-with-parent --json --no-web-ui --port 45111`])

    const keys = new KeyHolder({ command: (words) => m.cliCommand(words), env: { PATH: "/usr/bin:/bin:/sbin" } })
    expect(await keys.refresh()).toMatchObject({ ok: true, key: { origin: "http://127.0.0.1:45111", token: TOKEN } })

    const pid = w.pid()
    expect(alive(pid)).toBe(true)
    await m.stop()
    await waitFor(() => !alive(pid), 3_000, "the engine on the server to end")

    // A second start finds the copy there: nothing is uploaded again.
    const before = w.commands().length
    const again = new SidecarManager(w.config("devbox"), { freePort: async () => 45_112 })
    const seen: SidecarView[] = []
    again.onChange((v) => seen.push(v))
    expect((await again.start()).state).toBe("running")
    expect(seen.some((v) => v.step === "installing")).toBe(false)
    expect(w.commands().slice(before).some((line) => line.includes("cat >"))).toBe(false)
    await again.stop()
  })

  test("a server that cannot be reached is a failure with ssh's own reason and what to do", async () => {
    const w = world()
    const view = await new SidecarManager(w.config("deadhost")).start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("Could not reach deadhost over ssh: ssh: connect to host deadhost port 22: Connection refused")
    expect(view.reason).toContain("`ssh deadhost`")
    expect(describeStatus(status(view))).toMatchObject({ tone: "bad", text: "deadhost could not be used.", retry: true })
  })

  test("a server of another kind gets the engine packaged for it, unpacked there and checked", async () => {
    const w = world(), here = parseUname(spawnSync("uname", ["-sm"], { encoding: "utf8" }).stdout)!
    const dir = tempDir(), { sha256 } = hashFile(w.engine), listed = { ...here, file: `${here.platform}-${here.arch}.gz`, sha256 }
    writeFileSync(join(dir, listed.file), gzipSync(readFileSync(w.engine)))
    writeFileSync(join(dir, "servers.json"), JSON.stringify([listed, { ...listed, file: "../outside.gz" }, null]))
    const others = readServerEngines(dir)
    expect(others).toEqual([{ ...here, path: join(dir, listed.file), sha256 }])
    expect(readServerEngines(tempDir())).toEqual([])
    const remote = { spawn: nodeSpawn as Spawn, ssh: w.ssh, host: "devbox", env: { PATH: "/usr/bin:/bin" }, localBinary: "/nowhere", sha256: "0".repeat(64), platform: "plan9", arch: "x64", others }
    expect(await prepareRemote(remote)).toEqual({ ok: true, remoteBin: remoteBinaryPath(sha256), installed: true, sha256 })
    expect(hashFile(join(w.home, remoteBinaryPath(sha256))).sha256).toBe(sha256)
    expect(await prepareRemote(remote)).toMatchObject({ ok: true, installed: false })
  })

  test("a server of another kind is refused before anything is copied", async () => {
    const w = world()
    const view = await new SidecarManager(w.config("devbox", { platform: "plan9", arch: "x64" })).start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("this Flybots carries its engine for plan9 x64 only")
    expect(w.commands().some((line) => line.includes("cat >"))).toBe(false)
  })

  test("a copy that does not match its checksum is never started", async () => {
    const w = world()
    const view = await new SidecarManager(w.config("devbox"), { hash: () => ({ sha256: "0".repeat(64), size: 1 }) }).start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("does not match its checksum")
    expect(w.commands().some((line) => line.includes(" up --exit"))).toBe(false)
  })

  test("a ready line for another port is not ours; an engine already in use there is said so", async () => {
    const wrong = world(`echo '{"event":"ready","origin":"http://127.0.0.1:1","executor":"connected","model":"ready","agent":null}'\ncat >/dev/null`)
    const view = await new SidecarManager(wrong.config("devbox", { readyTimeoutMs: 300 }), { freePort: async () => 45_113 }).start()
    expect(view.state).toBe("failed")
    const busy = world(`echo '{"event":"already_running","origin":"http://127.0.0.1:9","pid":1}'\nexit 7`)
    const second = await new SidecarManager(busy.config("devbox")).start()
    expect(second).toEqual({ state: "already_running_elsewhere", remote: "devbox" })
    expect(describeStatus(status(second)).text).toBe("Your bots on devbox are already in use by another Flybots.")
  })

  test("FLYBOTS_REMOTE_VOXLOOM_BIN names an engine already on the server: nothing is copied", async () => {
    const w = world()
    const m = new SidecarManager({ ...w.config("devbox"), binSetting: undefined, env: { PATH: "/usr/bin:/bin:/sbin", FLYBOTS_REMOTE_VOXLOOM_BIN: w.engine } }, { freePort: async () => 45_114 })
    expect((await m.start()).state).toBe("running")
    await new Promise((resolve) => setTimeout(resolve, 300)) // long enough for a prune to have been logged, were one issued
    expect(w.commands()).toEqual([`devbox: exec ${w.engine} --data-dir .flybots/data up --exit-with-parent --json --no-web-ui --port 45114`])
    expect(w.commands().some((line) => line.includes("rm -rf"))).toBe(false)
    await m.stop()
  })

  test("a start removes engine copies unused for a week, keeps recent ones and the copy in use", async () => {
    const w = world()
    const sha = hashFile(w.engine).sha256
    const root = join(w.home, ".flybots/voxloom")
    const old = join(root, "0123456789abcdef")
    const recent = join(root, "fedcba9876543210")
    for (const dir of [old, recent]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "voxloom"), "x") }
    const longAgo = new Date(Date.now() - 30 * 86_400_000)
    utimesSync(old, longAgo, longAgo)
    const m = new SidecarManager(w.config("devbox"), { freePort: async () => 45_115 })
    expect((await m.start()).state).toBe("running")
    await waitFor(() => !existsSync(old), 3_000, "the old copy to be removed")
    expect(existsSync(recent)).toBe(true)
    expect(hashFile(join(w.home, remoteBinaryPath(sha))).sha256).toBe(sha)
    expect(w.commands().some((line) => line === `devbox: ${pruneCommand(sha)}`)).toBe(true)
    await m.stop()
  })
})

const status = (sidecar: SidecarView, over: Partial<AppStatus> = {}): AppStatus => ({ sidecar, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 4 }, ...over })

describe("ServersService", () => {
  function service(w: ReturnType<typeof world>, confirm: boolean) {
    const store = new SettingsStore(memorySettingsIo())
    const registry = new BackendRegistry([])
    let changes = 0
    const servers = new ServersService({ store, registry, runs: new Runs(registry), desktop: { confirmServer: async () => confirm }, sidecar: w.config("ignored"), sidecarDeps: {}, onChange: () => { changes += 1 } })
    return { store, registry, servers, changes: () => changes }
  }

  test("a server is added only after the native confirmation, becomes a bot with its own engine, and removal stops it", async () => {
    const w = world()
    const refused = service(w, false)
    await expect(refused.servers.add({ host: "devbox" })).rejects.toMatchObject({ code: "not_granted" })
    expect(refused.store.read().servers).toEqual([])
    expect(w.commands()).toEqual([]) // nothing was contacted

    const { store, registry, servers, changes } = service(w, true)
    await expect(servers.add({ host: "dev box" })).rejects.toMatchObject({ code: "invalid_request" })
    const view = await servers.add({ host: "devbox" })
    expect(view).toMatchObject({ kind: "voxloom", name: "devbox", server: "devbox", removable: true })
    expect(store.read().servers).toEqual([{ id: view.id, name: "devbox", host: "devbox", collaborationPort: 47824 }])
    await expect(servers.add({ host: "devbox" })).rejects.toMatchObject({ code: "invalid_request" })

    const engine = servers.engine(view.id)!
    await waitForState(engine.sidecar, "running")
    await waitFor(() => engine.keys.login === "ok", 3_000, "the server's key")
    expect(changes()).toBeGreaterThan(0)
    const app = status({ state: "stopped" }, { servers: servers.statuses()! })
    expect(engineReady(app, view.id)).toBe(true)
    expect(engineReady(app, "voxloom")).toBe(false)
    expect(describeStatus(statusFor(app, view.id), { canAddModel: true })).toMatchObject({ tone: "warn", text: "Connected to devbox, but it has no model yet.", addModel: true })

    const pid = w.pid()
    await servers.remove(view.id)
    expect(registry.has(view.id)).toBe(false)
    expect(store.read().servers).toEqual([])
    expect(servers.statuses()).toBeUndefined()
    await waitFor(() => !alive(pid), 3_000, "the engine on the server to end")
  })

  test("saved servers come back as bots without contacting anything until startAll", async () => {
    const w = world()
    const store = new SettingsStore(memorySettingsIo(JSON.stringify({ servers: [{ id: "srv-1", name: "Dev", host: "deadhost" }] })))
    const registry = new BackendRegistry([])
    const servers = new ServersService({ store, registry, runs: new Runs(registry), desktop: { confirmServer: async () => true }, sidecar: w.config("ignored"), onChange: () => undefined })
    expect(registry.get("srv-1")?.name).toBe("Dev")
    expect(w.commands()).toEqual([])
    servers.startAll()
    const view = await waitForState(servers.engine("srv-1")!.sidecar, "failed")
    expect(view.remote).toBe("deadhost")
    expect((await registry.get("srv-1")!.describe()).problem).toContain("deadhost could not be used")
    await servers.stopAll()
  })
})
