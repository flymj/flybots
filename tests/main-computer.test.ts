// The main computer: an engine that stays on a server and is shared by every Flybots of the person, against a fake `ssh` that runs the
// "remote" command in a directory standing in for that computer's home.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BackendRegistry } from "../src/main/backends.ts"
import { hashFile } from "../src/main/bundled-voxloom.ts"
import { parseResidentBin, parseResidentPort, remoteBinaryPath, residentEndpointCommand, residentPort, residentStartCommand, RESIDENT_FILE } from "../src/main/remote.ts"
import { Runs } from "../src/main/runs.ts"
import { ServersService } from "../src/main/servers.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { SidecarManager, type SidecarConfig, type SidecarDeps } from "../src/main/sidecar.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { alive, cleanup, script, sleep, tempDir, waitFor, waitForState } from "./helpers.ts"

const engines: (() => number | null)[] = []
afterAll(() => {
  for (const pid of engines) { const found = pid(); if (found !== null && alive(found)) process.kill(found, "SIGKILL") }
  cleanup()
})

const fast = { readyTimeoutMs: 3_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5, 5, 5], maxImmediateFailures: 2, residentPollMs: 20 } as const

/** A fake ssh (`down` makes the computer unreachable) and an engine that, like the real one, allows one process per data directory. */
function world() {
  const dir = tempDir()
  const home = join(dir, "main-home")
  const log = join(dir, "ssh.log")
  const lock = join(home, ".flybots/data/up.lock")
  const down = join(dir, "down")
  const taken = join(dir, "port-taken")
  const starts = join(dir, "starts")
  const ssh = script(dir, "ssh", [
    `while [ $# -gt 0 ]; do case "$1" in -T) shift;; -L) forward=1; shift 2;; -o) shift 2;; *) break;; esac; done`,
    `host="$1"; shift`,
    `printf '%s: %s\\n' "$host" "$*" >> ${log}`,
    `if [ -e ${down} ]; then echo "ssh: connect to host $host port 22: Host is down" >&2; exit 255; fi`,
    `if [ -n "$forward" ] && [ -e ${taken} ]; then echo "bind [127.0.0.1]:1: Address already in use" >&2; exit 255; fi`,
    `case "$*" in *boot_id*) if [ "$(cat ${taken} 2>/dev/null)" = other ]; then echo 00000000-0000-4000-8000-000000000000; exit 0; fi;; esac`,
    `mkdir -p ${home} && cd ${home} && exec sh -c "$*"`,
  ].join("\n"))
  const engine = script(join(dir, "local"), "voxloom", [
    `[ "$1" = --data-dir ] && data="$2" && shift 2`,
    `running() { p=$(sed -n 's/^{"pid":\\([0-9]*\\).*/\\1/p' $data/up.lock 2>/dev/null); [ -n "$p" ] && kill -0 $p 2>/dev/null; }`,
    `if [ "$1" = endpoint ]; then running && [ -s $data/origin ] || exit 5; echo '{"origin":"'"$(cat $data/origin)"'","account":{"accountId":"acc-1"},"token":"vlu_SECRETSECRETSECRETSECRET1234"}'; exit 0; fi`,
    `case " $* " in *" --exit-with-parent "*) own=1;; esac`,
    `port=0; while [ $# -gt 0 ]; do [ "$1" = --port ] && port="$2"; shift; done`,
    `mkdir -p $data; echo '{"pid":'$$',"startedAt":1}' > $data/up.lock.$$`,
    `ln $data/up.lock.$$ $data/up.lock 2>/dev/null || { running && exit 7; rm -f $data/up.lock; ln $data/up.lock.$$ $data/up.lock 2>/dev/null || exit 7; }`,
    `rm -f $data/origin`,
    `echo $$ >> ${starts}`,
    `echo "http://127.0.0.1:$port" > $data/origin`,
    `echo '{"event":"ready","origin":"http://127.0.0.1:'"$port"'","pid":1,"executor":"connected","model":"ready","agent":"Assistant"}'`,
    `if [ -n "$own" ]; then cat >/dev/null; exit 0; fi`,
    `trap 'exit 0' TERM; while :; do sleep 0.05; done`,
  ].join("\n"))
  const pid = (): number | null => (existsSync(lock) ? (JSON.parse(readFileSync(lock, "utf8")) as { pid: number }).pid : null)
  engines.push(pid)
  const config = (extra: Partial<SidecarConfig> = {}): SidecarConfig => ({ binSetting: engine, env: { PATH: "/usr/bin:/bin:/sbin" }, remoteHost: "main", resident: true, sshBin: ssh, ...fast, ...extra })
  const deps: SidecarDeps = { answers: async () => { const p = pid(); return p !== null && alive(p) } }
  const commands = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])
  return { home, engine, config, deps, commands, pid, sha: hashFile(engine).sha256, starts: () => readFileSync(starts, "utf8").trim().split("\n").length,
    takePort: (by: "engine" | "other") => writeFileSync(taken, by),
    setDown: (value: boolean) => { if (value) writeFileSync(down, ""); else Bun.spawnSync(["rm", "-f", down]) } }
}

describe("the main computer's commands", () => {
  test("believe only an engine copy Flybots made, and a loopback address", () => {
    expect(parseResidentBin("motd\n.flybots/voxloom/0123456789abcdef/voxloom\n")).toBe(".flybots/voxloom/0123456789abcdef/voxloom")
    for (const bad of ["", "/tmp/evil", ".flybots/voxloom/../../x/voxloom", ".flybots/voxloom/0123456789abcdef/voxloom; id"]) expect(parseResidentBin(bad)).toBeNull()
    expect(parseResidentPort('motd\n{"origin":"http://127.0.0.1:23456"}\n')).toBe(23_456)
    for (const bad of ["", "{", '{"origin":"http://10.0.0.1:23456"}', '{"origin":"http://127.0.0.1:80"}', '{"origin":"http://127.0.0.1:99999"}']) expect(parseResidentPort(bad)).toBeNull()
    expect(() => residentEndpointCommand("x; id")).toThrow()
    expect(() => residentStartCommand("a/voxloom", 80)).toThrow()
    const port = residentPort()
    expect(port >= 20_000 && port < 30_000).toBe(true)
  })
})

describe("SidecarManager attached to the main computer", () => {
  test("two computers use one engine, and it stays when both have quit", async () => {
    const w = world()
    const first = new SidecarManager(w.config(), w.deps)
    expect(await first.start()).toEqual({ state: "attached", remote: "main" })
    const pid = w.pid()!
    const second = new SidecarManager(w.config(), w.deps)
    expect((await second.start()).state).toBe("attached")
    expect(second.origin).toBe(first.origin!)
    expect(readFileSync(join(w.home, RESIDENT_FILE), "utf8").trim()).toBe(remoteBinaryPath(w.sha))
    const quitting = Date.now()
    await first.stop()
    expect(Date.now() - quitting).toBeLessThan(1_000)
    expect(second.view.state).toBe("attached")
    await second.stop()
    await sleep(100)
    expect(alive(pid)).toBe(true)
    // A later start finds it again: nothing is started or copied.
    const copies = w.commands().filter((line) => line.includes(".tmp")).length
    const again = new SidecarManager(w.config(), w.deps)
    expect((await again.start()).state).toBe("attached")
    expect(w.pid()).toBe(pid)
    expect(w.starts()).toBe(1)
    expect(w.commands().filter((line) => line.includes(".tmp")).length).toBe(copies)
    await again.stopResident()
    await waitFor(() => !alive(pid), 1_000, "the ended engine to be reaped")
    expect(existsSync(join(w.home, RESIDENT_FILE))).toBe(false)
  }, 20_000)

  test("two computers that start it at the same moment end up on the same engine", async () => {
    const w = world()
    const pair = [new SidecarManager(w.config(), w.deps), new SidecarManager(w.config(), w.deps)]
    const views = await Promise.all(pair.map((m) => m.start()))
    expect(views.map((view) => view.state)).toEqual(["attached", "attached"])
    expect(pair[0]!.origin).toBe(pair[1]!.origin!)
    expect(w.starts()).toBe(1)
    for (const m of pair) await m.stop()
  }, 20_000)

  test("a computer of another kind uses the engine that is there, and says how to set one up when there is none", async () => {
    const w = world()
    const other = new SidecarManager(w.config({ platform: "plan9", arch: "x64" }), w.deps)
    const refused = await other.start()
    expect(refused.state).toBe("failed")
    expect(refused.reason).toContain("set it as the main computer once from a computer of its own kind")
    const same = new SidecarManager(w.config(), w.deps)
    await same.start()
    expect((await other.start()).state).toBe("attached")
    await other.stop()
    // Stopped by a restart of that computer: the copy that is there is started again.
    process.kill(w.pid()!, "SIGTERM")
    await same.stop()
    await waitFor(() => !alive(w.pid()!), 3_000, "the engine to end")
    expect((await other.start()).state).toBe("attached")
    expect(w.starts()).toBe(2)
    await other.stop()
  }, 20_000)

  test("a lost connection is retried for as long as it takes, and an engine that is gone is started again", async () => {
    const w = world()
    const m = new SidecarManager(w.config(), w.deps)
    await m.start()
    const pid = w.pid()!
    w.setDown(true)
    process.kill(pid, "SIGKILL")
    await waitForState(m, "starting")
    await sleep(300) // many more failures than maxImmediateFailures
    expect(m.view.state).toBe("starting")
    expect(m.origin).toBeNull()
    w.setDown(false)
    await waitForState(m, "attached")
    expect(w.pid()).not.toBe(pid)
    await m.stop()
  }, 20_000)

  test("on the main computer itself the engine is used directly; another program on its port is a failure that says so", async () => {
    const w = world()
    w.takePort("engine")
    const m = new SidecarManager(w.config(), w.deps)
    expect((await m.start()).state).toBe("attached")
    await m.stop()
    expect(alive(w.pid()!)).toBe(true)
    w.takePort("other")
    const view = await new SidecarManager(w.config(), w.deps).start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("in use by another program")
  }, 20_000)

  test("a computer that was never reached is a failure with ssh's own reason", async () => {
    const w = world()
    w.setDown(true)
    const view = await new SidecarManager(w.config(), w.deps).start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("Host is down")
  })

  test("an engine that does not start is a failure with the end of its log", async () => {
    const w = world()
    const broken = script(join(w.home, "opt"), "voxloom", `[ "$3" = endpoint ] && exit 5\necho "disk is full" >&2; exit 1`)
    const m = new SidecarManager(w.config({ env: { PATH: "/usr/bin:/bin:/sbin", FLYBOTS_REMOTE_VOXLOOM_BIN: broken } }), w.deps)
    // The wait on the server is shortened by a `sleep` of its own (the command waits one second per try).
    script(join(w.home, "bin"), "sleep", "exit 0")
    const slow = new SidecarManager(w.config({ env: { PATH: `${join(w.home, "bin")}:/usr/bin:/bin:/sbin`, FLYBOTS_REMOTE_VOXLOOM_BIN: broken } }), w.deps)
    const view = await slow.start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("disk is full")
    await m.stop()
  }, 20_000)
})

describe("choosing the main computer", () => {
  function service(w: ReturnType<typeof world>, answer: { start: boolean; stop: boolean }, stored?: string) {
    const asked: string[] = []
    const left: string[] = []
    const store = new SettingsStore(memorySettingsIo(stored))
    const registry = new BackendRegistry([])
    const { remoteHost: _host, resident: _resident, ...sidecar } = w.config()
    const servers = new ServersService({
      store, registry, runs: new Runs(registry), sidecar, sidecarDeps: w.deps, onChange: () => undefined,
      desktop: { confirmServer: async (host) => { asked.push(`add ${host}`); return true }, confirmMainComputer: async ({ action, host }) => { asked.push(`${action} ${host}`); return answer[action] } },
      groupLinks: { removing: async (id) => { left.push(id) }, removed: () => undefined },
    })
    return { store, registry, servers, asked, left }
  }

  test("nothing changes without the native confirmation", async () => {
    const w = world()
    const { store, servers, asked } = service(w, { start: false, stop: false })
    await expect(servers.add({ host: "main", home: true })).rejects.toMatchObject({ code: "not_granted" })
    expect(store.read().servers).toEqual([])
    expect(servers.home).toBeUndefined()
    expect(w.commands()).toEqual([])
    const plain = await servers.add({ host: "main" })
    await expect(servers.setHome(plain.id)).rejects.toMatchObject({ code: "not_granted" })
    expect(servers.isResident(plain.id)).toBe(false)
    expect(asked).toEqual(["start main", "add main", "start main"])
    await servers.remove(plain.id)
  }, 20_000)

  test("added as the main one: one confirmation, kept in settings; removing it only disconnects", async () => {
    const w = world()
    const { store, servers, asked, left } = service(w, { start: true, stop: true })
    const view = await servers.add({ host: "main", home: true })
    expect(asked).toEqual(["start main"])
    expect(store.read()).toMatchObject({ servers: [{ id: view.id, name: "main", host: "main", resident: true }], homeBotId: view.id })
    await waitForState(servers.engine(view.id)!.sidecar, "attached")
    await waitFor(() => servers.statuses()![view.id]!.login === "ok", 3_000, "the main computer's key")
    expect(servers.statuses()![view.id]).toMatchObject({ resident: true, collaboration: false })
    await expect(servers.add({ host: "main" })).rejects.toMatchObject({ code: "invalid_request" })
    await servers.setHome(null)
    expect(servers.home).toBeUndefined()
    await servers.setHome(view.id) // already resident: nothing to confirm
    expect(asked).toEqual(["start main"])
    const pid = w.pid()!
    await servers.remove(view.id)
    expect(alive(pid)).toBe(true)
    expect(left).toEqual([]) // its Agents stay in their groups: other computers use them
    expect(store.read().servers).toEqual([])
    expect(store.read().homeBotId).toBeUndefined()
  }, 20_000)

  test("a server that was added before becomes the main one in place, and stopping it ends the engine", async () => {
    const w = world()
    const { store, servers, left, asked } = service(w, { start: true, stop: true })
    const before = (await servers.add({ host: "main" })).id
    await waitForState(servers.engine(before)!.sidecar, "running")
    const old = w.pid()!
    await servers.setHome(before)
    expect(left).toEqual([before])
    // A new bot id says that this engine is shared: its Agents then have one conversation on every computer.
    const id = servers.home!
    expect(id).toMatch(/^home-/u)
    expect(servers.has(before)).toBe(false)
    expect(store.read().servers).toEqual([{ id, name: "main", host: "main", resident: true }])
    await waitForState(servers.engine(id)!.sidecar, "attached")
    const pid = w.pid()!
    expect(pid).not.toBe(old)
    await servers.stopResident(id)
    expect(asked).toEqual(["add main", "start main", "stop main"])
    await waitFor(() => !alive(pid), 1_000, "the ended engine to be reaped")
    expect(servers.has(id)).toBe(false)
    expect(servers.home).toBeUndefined()
  }, 20_000)

  test("an engine that could not be reached to stop it stays in the list", async () => {
    const w = world()
    const { servers } = service(w, { start: true, stop: true })
    const { id } = await servers.add({ host: "main", home: true })
    await waitForState(servers.engine(id)!.sidecar, "attached")
    w.setDown(true)
    await expect(servers.stopResident(id)).rejects.toMatchObject({ code: "unavailable" })
    expect(servers.isResident(id)).toBe(true)
    expect(alive(w.pid()!)).toBe(true)
    await servers.stopAll()
  }, 20_000)

  test("settings keep a main computer only when it is a resident server", () => {
    const servers = [{ id: "srv-1", name: "a", host: "a", resident: true, collaborationPort: 47_824 }, { id: "srv-2", name: "b", host: "b" }]
    const parsed = parseSettings(JSON.stringify({ servers, homeBotId: "srv-1" }))
    expect(parsed.homeBotId).toBe("srv-1")
    expect(parsed.servers[0]).toEqual({ id: "srv-1", name: "a", host: "a", resident: true })
    for (const homeBotId of ["srv-2", "srv-9", 7, undefined]) expect(parseSettings(JSON.stringify({ servers, homeBotId })).homeBotId).toBeUndefined()
  })

  test("the IPC validators take a host with `home: true`, and a bot id", () => {
    expect(parsers[CHANNELS.serversAdd]({ host: "main", home: true })).toEqual({ host: "main", home: true })
    expect(() => parsers[CHANNELS.serversAdd]({ host: "main", home: "yes" })).toThrow()
    expect(parsers[CHANNELS.serversSetHome]({ botId: "voxloom" })).toEqual({ botId: "voxloom" })
    expect(() => parsers[CHANNELS.serversSetHome]({ botId: "voxloom", host: "x" })).toThrow()
    expect(() => parsers[CHANNELS.serversStopResident]({})).toThrow()
  })
})
