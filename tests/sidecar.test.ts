import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { resolveBinary, SidecarManager, type SidecarConfig } from "../src/main/sidecar.ts"
import type { SidecarView } from "../src/shared/model.ts"
import { alive, cleanup, script, sleep, tempDir, waitFor, waitForState } from "./helpers.ts"

afterAll(cleanup)

const READY = `{"event":"ready","origin":"http://127.0.0.1:4321","pid":1,"owner":{"accountId":"a","username":"u"},"executor":"connected","model":"ready","agent":"Assistant"}`
const noEndpoint = (): null => null
const fast = { readyTimeoutMs: 2_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5, 5, 5], maxImmediateFailures: 3, attachPollMs: 50, alreadyRunningWaitMs: 400 } as const

function manager(dir: string, bin: string | undefined, extra: Partial<SidecarConfig> = {}, readEndpoint: () => ReturnType<typeof endpointFile> | null = noEndpoint): SidecarManager {
  return new SidecarManager({ binSetting: bin, env: { PATH: "/usr/bin:/bin" }, ...fast, ...extra }, { readEndpoint: readEndpoint as never })
}
function endpointFile(origin = "http://127.0.0.1:5555", pid = process.pid) { return { origin, audience: origin, pid, startedAt: 1, api: { agent: { major: 1, revision: 3 } } } }

describe("resolveBinary", () => {
  test("setting wins over FLYBOTS_VOXLOOM_BIN, which wins over PATH; no shell is involved", () => {
    const dir = tempDir()
    const a = script(dir, "setting-bin", "exit 0")
    const b = script(dir, "env-bin", "exit 0")
    const onPath = script(join(dir, "bin"), "voxloom", "exit 0")
    const pathEnv = join(dir, "bin")
    expect(resolveBinary({ setting: a, envValue: b, pathEnv })).toEqual({ path: a })
    expect(resolveBinary({ envValue: b, pathEnv })).toEqual({ path: b })
    expect(resolveBinary({ pathEnv })).toEqual({ path: onPath })
  })
  test("an unusable setting falls through, and a miss lists every place looked", () => {
    const dir = tempDir()
    const result = resolveBinary({ setting: join(dir, "nope"), envValue: "voxloom-elsewhere", pathEnv: join(dir, "bin") })
    expect(result).toEqual({ searched: [`setting voxloomBin: ${join(dir, "nope")}`, "FLYBOTS_VOXLOOM_BIN: voxloom-elsewhere", "voxloom on PATH (1 directory)"] })
  })
  test("a non-executable file is not a binary", () => {
    const dir = tempDir()
    writeFileSync(join(dir, "voxloom"), "#!/bin/sh\n")
    expect("path" in resolveBinary({ pathEnv: dir })).toBe(false)
  })
})

describe("SidecarManager", () => {
  test("a ready line (after non-JSON noise) means running, with executor/model/agent surfaced", async () => {
    const dir = tempDir()
    const args = join(dir, "args")
    const bin = script(dir, "voxloom", `echo "$@" > ${args}\necho 'plugin banner, not json'\necho '{"level":"warn","msg":"log line"}'\necho '{broken'\necho '${READY}'\ncat >/dev/null`)
    const m = manager(dir, bin, { dataDir: join(dir, "data") })
    const view = await m.start()
    expect(view).toEqual({ state: "running", ready: { executor: "connected", model: "ready", agent: "Assistant" } })
    expect(m.origin).toBe("http://127.0.0.1:4321")
    expect(readFileSync(args, "utf8").trim()).toBe(`--data-dir ${join(dir, "data")} up --exit-with-parent --json --port 0`)
    await m.stop()
    expect(m.view.state).toBe("stopped")
    expect(m.origin).toBeNull()
  })

  test("no binary: not_installed and the places searched", async () => {
    const dir = tempDir()
    const m = manager(dir, undefined, { env: { PATH: join(dir, "empty") } })
    const view = await m.start()
    expect(view.state).toBe("not_installed")
    expect(view.searched?.at(-1)).toContain("voxloom on PATH")
  })

  test("a live endpoint is attached to without starting anything, and stop() never touches it", async () => {
    const dir = tempDir()
    const marker = join(dir, "started")
    const bin = script(dir, "voxloom", `echo started > ${marker}\ncat >/dev/null`)
    const foreign = spawn("sleep", ["30"], { stdio: "ignore" })
    try {
      const m = manager(dir, bin, {}, () => endpointFile("http://127.0.0.1:5555", foreign.pid))
      expect((await m.start()).state).toBe("attached")
      expect(m.origin).toBe("http://127.0.0.1:5555")
      expect(m.hasChild).toBe(false)
      await m.stop()
      expect(m.view.state).toBe("stopped")
      expect(existsSync(marker)).toBe(false) // never spawned
      expect(alive(foreign.pid!)).toBe(true) // never stopped
    } finally { foreign.kill("SIGKILL") }
  })

  test("the packaged VoxLoom is always started, in Flybots' own data directory, whatever else runs on the system", async () => {
    const dir = tempDir()
    const args = join(dir, "args")
    const bin = script(dir, "voxloom", `echo "$@" > ${args}\necho '${READY}'\ncat >/dev/null`)
    const bundled = () => ({ ok: true as const, path: bin, version: "1.2.3" })
    const foreign = spawn("sleep", ["30"], { stdio: "ignore" })
    try {
      // A VoxLoom service is running and discoverable: it is neither used nor touched.
      const m = manager(dir, undefined, { bundled, ownDataDir: join(dir, "own") }, () => endpointFile("http://127.0.0.1:5555", foreign.pid))
      const view = await m.start()
      expect(view).toMatchObject({ state: "running", bundled: { version: "1.2.3" } })
      expect(m.origin).toBe("http://127.0.0.1:4321")
      expect(m.dataDir).toBe(join(dir, "own"))
      expect(readFileSync(args, "utf8").trim()).toBe(`--data-dir ${join(dir, "own")} up --exit-with-parent --json --port 0 --native-dws-profiles`)
      expect(m.cliCommand(["endpoint"])).toEqual({ file: bin, args: ["--data-dir", join(dir, "own"), "endpoint"] })
      await m.stop()
      expect(alive(foreign.pid!)).toBe(true)
      // A data directory the user chose wins over Flybots' own.
      const chosen = manager(dir, undefined, { bundled, ownDataDir: join(dir, "own"), dataDir: join(dir, "chosen") })
      await chosen.start()
      expect(readFileSync(args, "utf8").trim()).toBe(`--data-dir ${join(dir, "chosen")} up --exit-with-parent --json --port 0 --native-dws-profiles`)
      await chosen.stop()
    } finally { foreign.kill("SIGKILL") }
  })

  test("the packaged VoxLoom never attaches to whoever holds its directory: exit 7 is retried, then a failure that says what to do", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo '{"event":"already_running","origin":"http://127.0.0.1:5556","pid":9}'\nexit 7`)
    const m = manager(dir, undefined, { bundled: () => ({ ok: true as const, path: bin, version: null }), ownDataDir: join(dir, "own") }, () => endpointFile("http://127.0.0.1:5556"))
    const view = await m.start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain(`Another program is using Flybots' data directory (${join(dir, "own")})`)
    expect(m.origin).toBeNull()
  })

  test("already_running (exit 7) attaches once the other instance's endpoint file is readable", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo '{"event":"already_running","origin":"http://127.0.0.1:5556","pid":9}'\nexit 7`)
    let visible = false
    const m = manager(dir, bin, {}, () => (visible ? endpointFile("http://127.0.0.1:5556") : null))
    setTimeout(() => { visible = true }, 150)
    expect((await m.start()).state).toBe("attached")
    expect(m.origin).toBe("http://127.0.0.1:5556")
    expect(m.hasChild).toBe(false)
    await m.stop()
  })

  test("already_running with an endpoint that never appears is already_running_elsewhere", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo '{"event":"already_running","origin":"http://127.0.0.1:5556","pid":9}'\nexit 7`)
    const m = manager(dir, bin, { alreadyRunningWaitMs: 250 })
    expect((await m.start()).state).toBe("already_running_elsewhere")
    // Retry is allowed from here and starts over (and lands in the same place while the other instance stays unreachable).
    expect((await m.retry()).state).toBe("already_running_elsewhere")
    await m.stop()
  })

  test("an instance that exits immediately, repeatedly, ends in failed with the last stderr line", async () => {
    const dir = tempDir()
    const count = join(dir, "count")
    const bin = script(dir, "voxloom", `echo x >> ${count}\necho 'first noise' >&2\necho 'voxloom up: this data directory requires dedicated executors' >&2\nexit 2`)
    const m = manager(dir, bin)
    const view = await m.start().then(async () => await waitForState(m, "failed", 3_000))
    expect(view).toEqual({ state: "failed", reason: "voxloom up: this data directory requires dedicated executors" })
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3)
    // Only retry() leaves failed; it starts the count again.
    void m.retry()
    await waitFor(() => readFileSync(count, "utf8").trim().split("\n").length >= 4, 3_000, "a fourth start after retry")
    await waitForState(m, "failed", 3_000)
    await m.stop()
  })

  test("an unexpected exit of a started sidecar restarts it", async () => {
    const dir = tempDir()
    const count = join(dir, "count")
    const bin = script(dir, "voxloom", `echo x >> ${count}\nn=$(wc -l < ${count})\necho '${READY}'\nif [ "$n" -lt 2 ]; then exit 3; fi\ncat >/dev/null`)
    const m = manager(dir, bin, { stableMs: 60_000 })
    const seen: SidecarView["state"][] = []
    m.onChange((view) => seen.push(view.state))
    await m.start()
    await waitFor(() => readFileSync(count, "utf8").trim().split("\n").length === 2 && m.view.state === "running" && seen.filter((s) => s === "running").length === 2, 4_000, "restart")
    expect(seen).toContain("starting")
    await m.stop()
  })

  test("no ready line within the bound: the child is stopped and the reason says so", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", "exec sleep 30")
    const m = manager(dir, bin, { readyTimeoutMs: 150, maxImmediateFailures: 1 })
    void m.start()
    const view = await waitForState(m, "failed", 4_000)
    expect(view.reason).toContain("did not report ready")
    expect(m.hasChild).toBe(false)
  })

  test("while it says that it copies an older version's data, it gets the time it needs", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `for i in 1 2 3 4 5 6; do echo '{"event":"backup","bytes":1,"total":9}'; sleep 0.2; done\necho '{"event":"ready","origin":"http://127.0.0.1:9","pid":1,"executor":"connected","model":"ready","agent":null}'\nexec sleep 30`)
    const m = manager(dir, bin, { readyTimeoutMs: 600, maxImmediateFailures: 1 })
    const steps: Array<SidecarView["step"]> = []
    m.onChange((view) => { if (view.step !== undefined) steps.push(view.step) })
    expect((await m.start()).state).toBe("running")
    expect(steps).toEqual(["backup"])
    await m.stop()
  })

  test("a ready line naming a non-loopback origin is not believed", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo '{"event":"ready","origin":"http://evil.example:80","pid":1,"executor":"connected","model":"ready","agent":null}'\nexec sleep 30`)
    const m = manager(dir, bin, { readyTimeoutMs: 150, maxImmediateFailures: 1 })
    void m.start()
    expect((await waitForState(m, "failed", 4_000)).state).toBe("failed")
    expect(m.origin).toBeNull()
  })

  test("stop() closes stdin: a sidecar that exits on stdin EOF is gone, with no signal needed", async () => {
    const dir = tempDir()
    const pidFile = join(dir, "pid")
    const doneFile = join(dir, "done")
    const bin = script(dir, "voxloom", `echo $$ > ${pidFile}\necho '${READY}'\ncat >/dev/null\necho eof > ${doneFile}`)
    const m = manager(dir, bin, { stopGraceMs: 5_000 })
    await m.start()
    const pid = Number(readFileSync(pidFile, "utf8"))
    expect(alive(pid)).toBe(true)
    const before = Date.now()
    await m.stop()
    expect(Date.now() - before).toBeLessThan(2_000) // well inside the grace period: EOF did it
    expect(readFileSync(doneFile, "utf8").trim()).toBe("eof")
    await waitFor(() => !alive(pid), 2_000, "child exit")
  })

  test("a sidecar that ignores stdin EOF is terminated by SIGTERM, then SIGKILL", async () => {
    const dir = tempDir()
    const pidFile = join(dir, "pid")
    // The shell ignores SIGTERM; `sleep` is its child, so only SIGKILL of the shell ends it quickly.
    const bin = script(dir, "voxloom", `trap '' TERM\necho $$ > ${pidFile}\necho '${READY}'\nwhile true; do sleep 0.05; done`)
    const m = manager(dir, bin, { stopGraceMs: 50, killGraceMs: 100 })
    await m.start()
    const pid = Number(readFileSync(pidFile, "utf8"))
    await m.stop()
    await waitFor(() => !alive(pid), 3_000, "SIGKILL")
  })

  test("an attached server that disappears is replaced by one this app starts", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo '${READY}'\ncat >/dev/null`)
    let present = true
    const m = manager(dir, bin, {}, () => (present ? endpointFile() : null))
    expect((await m.start()).state).toBe("attached")
    present = false
    await waitForState(m, "running", 3_000)
    expect(m.hasChild).toBe(true)
    await m.stop()
    await sleep(20)
  })
})
