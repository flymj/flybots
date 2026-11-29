import type { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { parseRemoteHost } from "../shared/remote-host.ts"
import { run, sshArgs, type Spawn } from "./remote.ts"
import { MAX_SERVERS, SSH_A2A_PORT } from "./settings.ts"

const READY = "flybots-peer-ready"
const PRIVATE_SSH = ["-o", "StrictHostKeyChecking=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ControlPersist=no"]
const APP_PORT = (port: number): boolean => Number.isInteger(port) && port >= SSH_A2A_PORT && port < SSH_A2A_PORT + MAX_SERVERS

// The remote SSH server opens only a Unix socket. Therefore sshd GatewayPorts
// cannot change the bind address of this separately created TCP listener.
const RELAY = `import asyncio
import errno
import os
import socket
import stat
import sys

path = sys.argv[1]
port = int(sys.argv[2])
directory = os.lstat(os.path.dirname(path))
if directory.st_uid != os.getuid() or directory.st_mode & 0o077 or not stat.S_ISDIR(directory.st_mode):
    sys.exit(1)
if not stat.S_ISSOCK(os.lstat(path).st_mode):
    sys.exit(1)

async def copy(reader, writer):
    while True:
        block = await reader.read(65536)
        if not block:
            writer.write_eof()
            return
        writer.write(block)
        await writer.drain()

async def relay(reader, writer):
    remote = None
    try:
        incoming, remote = await asyncio.open_unix_connection(path)
        tasks = [asyncio.create_task(copy(reader, remote)), asyncio.create_task(copy(incoming, writer))]
        try:
            await asyncio.gather(*tasks)
        finally:
            for task in tasks:
                task.cancel()
    except (OSError, RuntimeError):
        pass
    finally:
        writer.close()
        if remote is not None:
            remote.close()

async def main():
    try:
        server = await asyncio.start_server(relay, host="127.0.0.1", port=port, family=socket.AF_INET)
    except OSError as error:
        if error.errno == errno.EADDRINUSE:
            print("flybots-peer-port-busy", file=sys.stderr, flush=True)
        raise
    async with server:
        print("${READY}", flush=True)
        await asyncio.get_running_loop().run_in_executor(None, sys.stdin.buffer.read, 1)

asyncio.run(main())
`

export interface PeerForward {
  /** Resolves after the transport closes. */
  closed: Promise<void>
}

export interface PeerForwardOptions {
  spawn: Spawn
  ssh: string
  env: Readonly<Record<string, string | undefined>>
  host: string
  port: number
  signal: AbortSignal
  timeoutMs?: number
}

const shellQuote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"

export async function openSshPeerForward(options: PeerForwardOptions): Promise<PeerForward> {
  const { spawn, ssh, env, host, port, signal, timeoutMs = 15_000 } = options
  if (parseRemoteHost(host) !== host || !APP_PORT(port)) throw new Error("A peer route requires an enrolled server and its assigned port.")
  if (signal.aborted) throw new Error("The peer connection has stopped.")
  const directory = "/tmp/flybots-peer-" + randomUUID().replaceAll("-", "")
  const socket = directory + "/forward"
  const bounded = (command: string) => run(spawn, ssh, sshArgs(host, command, [...PRIVATE_SSH, "-o", "ClearAllForwardings=yes"]), { env, timeoutMs })
  const prepared = await bounded(`umask 077 && mkdir -m 700 ${directory}`)
  if (prepared.code !== 0) throw new Error("Could not prepare the private SSH connection. Check that both servers are reachable over SSH.")
  const clean = () => { void bounded(`rm -f ${socket}; rmdir ${directory}`) }
  if (signal.aborted) { clean(); throw new Error("The peer connection has stopped.") }

  const command = `exec python3 -c ${shellQuote(RELAY)} ${socket} ${port}`
  let child: ChildProcess
  try {
    child = spawn(ssh, sshArgs(host, command, [
      ...PRIVATE_SSH, "-o", "ExitOnForwardFailure=yes", "-R", `${socket}:127.0.0.1:${port}`,
    ]), { stdio: ["pipe", "pipe", "pipe"], env: { ...env }, shell: false, windowsHide: true })
  } catch {
    clean()
    throw new Error("Could not start SSH for this pair. Check the SSH client and retry.")
  }
  const closed = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<PeerForward>()
  let stdout = ""
  let busy = false
  let timedOut = false
  let ended = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let killTimeout: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    if (ended || killTimeout !== undefined) return
    try { child.stdin?.end() } catch { /* already closed */ }
    child.kill("SIGTERM")
    killTimeout = setTimeout(() => child.kill("SIGKILL"), 2_000)
    killTimeout.unref?.()
  }
  const finish = () => {
    if (ended) return
    ended = true
    clearTimeout(timeout)
    clearTimeout(killTimeout)
    signal.removeEventListener("abort", stop)
    clean()
    closed.resolve()
    ready.reject(new Error(busy
      ? "An SSH collaboration port is busy on a server. Free it and reconnect."
      : timedOut ? "The private SSH route timed out. Check both servers and reconnect."
      : "Could not open the private route. Check verified SSH host keys, Python 3, and Unix-socket forwarding on both servers."))
  }
  child.stdin?.on("error", () => undefined)
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { if (chunk.includes("flybots-peer-port-busy")) busy = true })
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    stdout = (stdout + chunk).slice(-4_096)
    if (signal.aborted || !stdout.split("\n").slice(0, -1).some(line => line.trim() === READY)) return
    clearTimeout(timeout)
    ready.resolve({ closed: closed.promise })
  })
  child.once("error", finish)
  child.once("close", finish)
  signal.addEventListener("abort", stop, { once: true })
  timeout = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutMs)
  timeout.unref?.()
  if (signal.aborted) stop()
  return await ready.promise
}
