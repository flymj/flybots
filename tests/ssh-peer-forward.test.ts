import { EventEmitter } from "node:events"
import type { ChildProcess } from "node:child_process"
import { PassThrough } from "node:stream"
import { expect, test } from "bun:test"
import type { Spawn } from "../src/main/remote.ts"
import { openSshPeerForward } from "../src/main/ssh-peer-forward.ts"
import { SSH_A2A_PORT } from "../src/main/settings.ts"

function mockSsh(busy = false) {
  const calls: string[][] = []
  const kills: string[] = []
  const spawn: Spawn = (_file, args) => {
    calls.push(args)
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill: (signal: string) => { kills.push(signal); queueMicrotask(() => child.emit("close", null)); return true },
    })
    queueMicrotask(() => {
      if (!args.includes("-R")) { child.emit("close", 0); return }
      if (busy) { child.stderr.write("flybots-peer-port-busy\n"); child.emit("close", 1); return }
      child.stdout.write("flybots-peer-ready\n")
    })
    return child as unknown as ChildProcess
  }
  return { calls, kills, spawn }
}

test("the peer uses a private remote Unix socket and never asks sshd to bind a TCP listener", async () => {
  const f = mockSsh()
  const controller = new AbortController()
  const forward = await openSshPeerForward({
    spawn: f.spawn, ssh: "ssh", host: "user@enrolled", env: {}, port: SSH_A2A_PORT, signal: controller.signal,
  })
  const [setup, route] = f.calls
  expect(setup!.at(-1)).toMatch(/^umask 077 && mkdir -m 700 \/tmp\/flybots-peer-[a-f0-9]{32}$/u)
  expect(route!.at(-2)).toBe("user@enrolled")
  expect(route!).not.toContain("-L")
  expect(route!).toContain("ExitOnForwardFailure=yes")
  const binding = route![route!.indexOf("-R") + 1]!
  expect(binding).toMatch(new RegExp(`^/tmp/flybots-peer-[a-f0-9]{32}/forward:127\\.0\\.0\\.1:${SSH_A2A_PORT}$`, "u"))
  expect(route!.at(-1)).toContain('host="127.0.0.1"')
  controller.abort()
  await forward.closed
  expect(f.kills).toEqual(["SIGTERM"])
  expect(f.calls[2]!.at(-1)).toContain("rm -f /tmp/flybots-peer-")
})

test("a busy loopback endpoint refuses the route and invalid hosts/ports never spawn", async () => {
  const f = mockSsh(true)
  const base = { spawn: f.spawn, ssh: "ssh", host: "enrolled", env: {}, port: SSH_A2A_PORT, signal: new AbortController().signal }
  await expect(openSshPeerForward({ ...base, host: "-oProxyCommand=bad" })).rejects.toThrow("enrolled")
  await expect(openSshPeerForward({ ...base, port: SSH_A2A_PORT - 1 })).rejects.toThrow("assigned port")
  expect(f.calls).toEqual([])
  await expect(openSshPeerForward(base)).rejects.toThrow("busy")
})
