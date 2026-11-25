// Collaboration over ssh is optional: the A2A forwards live in a second ssh process, so a busy port costs collaboration only. A fake `ssh` plays the
// server (the "remote" command runs in a directory) and refuses forwards on demand, the way OpenSSH words it.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { collaborationProblem, COLLABORATION_COMMAND, remoteA2aForwards, sshArgs } from "../src/main/remote.ts"
import { SidecarManager, type SidecarConfig } from "../src/main/sidecar.ts"
import { alive, cleanup, script, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)

const LOCAL = 47822
const REMOTE = 47824
const fast = { readyTimeoutMs: 3_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5, 5, 5], maxImmediateFailures: 2, collaborationBackoffMs: [30, 30, 60], collaborationReadyMs: 2_000 } as const

function world(options: { engineBusy?: boolean } = {}) {
  const dir = tempDir()
  const home = join(dir, "server-home")
  const log = join(dir, "ssh.log")
  const collabPids = join(dir, "collab.pids")
  const flag = (name: string): string => join(dir, name)
  const ssh = script(dir, "ssh", [
    `collab=0; while [ $# -gt 0 ]; do case "$1" in -T) shift;; -R) collab=1; shift 2;; -o|-L) shift 2;; *) break;; esac; done`,
    `host="$1"; shift`,
    `echo "$collab $host: $*" >> ${log}`,
    `if [ "$collab" = 1 ]; then`,
    `  if [ -f ${flag("busy-local")} ]; then echo "bind [127.0.0.1]:${REMOTE}: Address already in use" >&2; echo "channel_setup_fwd_listener_tcpip: cannot listen to port: ${REMOTE}" >&2; echo "Could not request local forwarding." >&2; exit 255; fi`,
    `  if [ -f ${flag("busy-remote")} ]; then echo "Error: remote port forwarding failed for listen port ${LOCAL}" >&2; exit 255; fi`,
    `  echo $$ >> ${collabPids}`,
    `fi`,
    `mkdir -p ${home} && cd ${home} && exec sh -c "$*"`,
  ].join("\n"))
  const engine = script(join(dir, "local"), "voxloom", [
    `[ "$1" = --data-dir ] && shift 2`,
    `port=0; while [ $# -gt 0 ]; do [ "$1" = --port ] && port="$2"; shift; done`,
    ...(options.engineBusy ? [`if [ -n "$VOXLOOM_PERSONAL_SSH_A2A_CERT" ]; then echo "error: listen EADDRINUSE: address already in use 127.0.0.1:${REMOTE}" >&2; exit 1; fi`] : []),
    `echo '{"event":"ready","origin":"http://127.0.0.1:'"$port"'","pid":1,"executor":"connected","model":"missing","agent":"Assistant"}'`,
    `cat >/dev/null`,
  ].join("\n"))
  const config = (extra: Partial<SidecarConfig> = {}): SidecarConfig => ({ binSetting: engine, env: { PATH: "/usr/bin:/bin:/sbin", VOXLOOM_PERSONAL_SSH_A2A_ORIGIN: `https://127.0.0.1:${LOCAL}` }, remoteHost: "devbox", remoteA2aPort: REMOTE, sshBin: ssh, ...fast, ...extra })
  const lines = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])
  return { dir, config, lines, flag, set: (name: string) => writeFileSync(flag(name), ""), clear: (name: string) => rmSync(flag(name), { force: true }), collabLines: () => lines().filter((l) => l.startsWith("1 ")), engineLines: () => lines().filter((l) => l.startsWith("0 ")), collabPids: () => (existsSync(collabPids) ? readFileSync(collabPids, "utf8").trim().split("\n").map(Number) : []) }
}

describe("what reaches ssh", () => {
  test("the collaboration command is fixed and the forwards are two port numbers on loopback", () => {
    expect(COLLABORATION_COMMAND).toBe("echo flybots-collaboration-ready; exec cat >/dev/null")
    const args = sshArgs("me@devbox", COLLABORATION_COMMAND, ["-o", "ExitOnForwardFailure=yes", ...remoteA2aForwards(LOCAL, REMOTE)])
    expect(args.slice(-1)).toEqual([COLLABORATION_COMMAND])
    expect(args).toContain("BatchMode=yes")
    expect(args.slice(-8, -1)).toEqual(["-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${REMOTE}:127.0.0.1:${REMOTE}`, "-R", `127.0.0.1:${LOCAL}:127.0.0.1:${LOCAL}`, "me@devbox"])
  })
  test("the problem sentences name the port and the side, and what to do", () => {
    const base = { host: "devbox", localPort: LOCAL, remotePort: REMOTE, dropped: false }
    expect(collaborationProblem({ ...base, stderr: `bind [127.0.0.1]:${REMOTE}: Address already in use\nCould not request local forwarding.` })).toContain(`Port ${REMOTE} on this computer is already in use`)
    expect(collaborationProblem({ ...base, stderr: `Error: remote port forwarding failed for listen port ${LOCAL}` })).toContain(`Port ${LOCAL} on devbox is already in use`)
    expect(collaborationProblem({ ...base, stderr: "administratively prohibited" })).toContain("AllowTcpForwarding")
    expect(collaborationProblem({ ...base, stderr: "Connection reset", dropped: true })).toContain("dropped")
    for (const text of [collaborationProblem({ ...base, stderr: "x" })]) expect(text).toContain("engine")
  })
})

describe("the engine does not depend on collaboration", () => {
  test("the engine's connection carries only its own forward; the A2A forwards are on a second connection, both are ended by stop", async () => {
    const w = world()
    const m = new SidecarManager(w.config(), { freePort: async () => 45_211 })
    expect((await m.start()).state).toBe("running")
    await waitFor(() => m.collaborationReady, 5_000, "collaboration")
    expect(m.collaborationProblem).toBeUndefined()
    const engine = w.engineLines().filter((l) => l.includes(" up --exit-with-parent")).at(-1)! // the prune logs a later line
    expect(engine).toContain("--port 45211")
    expect(engine).toContain(`VOXLOOM_PERSONAL_SSH_A2A_ORIGIN=https://127.0.0.1:${REMOTE}`)
    expect(w.collabLines()).toHaveLength(1)
    expect(w.collabLines()[0]).toBe(`1 devbox: ${COLLABORATION_COMMAND}`)
    const pid = w.collabPids()[0]!
    expect(alive(pid)).toBe(true)
    await m.stop()
    await waitFor(() => !alive(pid), 3_000, "the collaboration connection to end with the app")
    expect(m.collaborationReady).toBe(false)
  })

  test("a busy port on this computer: the engine runs, the problem names the port and the side, and it tries again until the port is free", async () => {
    const w = world()
    w.set("busy-local")
    const m = new SidecarManager(w.config(), { freePort: async () => 45_212 })
    const changes: Array<string | undefined> = []
    m.onChange(() => changes.push(m.collaborationProblem))
    expect((await m.start()).state).toBe("running")
    await waitFor(() => (m.collaborationProblem ?? "").includes(`Port ${REMOTE} on this computer`), 5_000, "the local port problem")
    expect(m.view.state).toBe("running")
    expect(m.collaborationReady).toBe(false)
    await waitFor(() => w.collabLines().length >= 3, 5_000, "retries")
    w.clear("busy-local")
    await waitFor(() => m.collaborationReady, 5_000, "collaboration after the port is free")
    expect(m.collaborationProblem).toBeUndefined()
    expect(changes.some((c) => c !== undefined)).toBe(true)
    await m.stop()
  })

  test("a busy port on the server is said as the server's", async () => {
    const w = world()
    w.set("busy-remote")
    const m = new SidecarManager(w.config(), { freePort: async () => 45_213 })
    expect((await m.start()).state).toBe("running")
    await waitFor(() => (m.collaborationProblem ?? "").includes(`Port ${LOCAL} on devbox`), 5_000, "the server port problem")
    expect(m.view.state).toBe("running")
    await m.stop()
  })

  test("a collaboration connection that drops is set up again and the engine is not touched", async () => {
    const w = world()
    const m = new SidecarManager(w.config(), { freePort: async () => 45_214 })
    await m.start()
    await waitFor(() => m.collaborationReady, 5_000, "collaboration")
    const first = w.collabPids()[0]!
    const engineStarts = w.engineLines().filter((l) => l.includes(" up --exit-with-parent")).length
    process.kill(first, "SIGKILL")
    await waitFor(() => w.collabPids().length >= 2 && m.collaborationReady, 8_000, "reconnection")
    expect(m.view.state).toBe("running")
    expect(m.collaborationProblem).toBeUndefined()
    expect(w.engineLines().filter((l) => l.includes(" up --exit-with-parent"))).toHaveLength(engineStarts) // the engine was not started again
    await m.stop()
  })

  test("an engine whose A2A listener port is busy on the server starts again without it, once, and says so", async () => {
    const w = world({ engineBusy: true })
    const m = new SidecarManager(w.config(), { freePort: async () => 45_215 })
    const view = await m.start()
    expect(view.reason ?? "").toBe("")
    expect(view.state).toBe("running")
    expect(m.collaborationProblem).toContain(`Port ${REMOTE} on devbox is already in use`)
    expect(m.collaborationReady).toBe(false)
    expect(w.collabLines()).toHaveLength(0)
    expect(w.engineLines().filter((l) => l.includes("VOXLOOM_PERSONAL_SSH_A2A_ORIGIN"))).toHaveLength(1)
    await m.stop()
  })

  test("without collaboration configured nothing extra is started", async () => {
    const w = world()
    const m = new SidecarManager({ ...w.config(), env: { PATH: "/usr/bin:/bin:/sbin" } }, { freePort: async () => 45_216 })
    await m.start()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(w.collabLines()).toHaveLength(0)
    expect(m.collaborationProblem).toBeUndefined()
    await m.stop()
  })
})
