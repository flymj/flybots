import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import type { RequestListener } from "node:http"
import { createServer } from "node:https"
import { createServer as tcpServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect, type ConnectionOptions, type TLSSocket } from "node:tls"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { pinnedFetch, prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { createPinnedFetch, isA2aIPv4 } from "../src/main/a2a-dial.ts"

const old = "192.0.2.1"
const next = "192.0.2.2"
const imposter = "192.0.2.3"
const agentUrl = `https://${old}:47822/a2a/agents/peer`
const directory = mkdtempSync(join(tmpdir(), "flybots-dial-"))
function identity(name: string) {
  const id = prepareA2aIdentity(join(directory, name), undefined, 0, true)!
  return { pin: id.pin, cert: readFileSync(id.cert), key: readFileSync(id.key) }
}
let peer: ReturnType<typeof identity>
let wrong: ReturnType<typeof identity>
beforeAll(() => { peer = identity("peer"); wrong = identity("other") }, 15_000)
afterAll(() => rmSync(directory, { force: true, recursive: true }))

// Map documentation-only IPs to separate loopback sockets. Everything above TCP,
// including TLS, the HTTP exchange, and the vendored event projector, is real.
async function network(handler: RequestListener) {
  const servers: Server[] = []
  const sockets = new Set<Socket>()
  const listen = async (server: Server) => {
    servers.push(server)
    server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)) })
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("Missing loopback port")
    return address.port
  }
  const received: string[] = []
  const real = await listen(createServer(peer, handler))
  const other = await listen(createServer(wrong, (_req, res) => { received.push("unexpected HTTP"); res.end() }))
  const stalled = await listen(tcpServer(socket => { socket.resume() }))
  const routes = new Map([[old, other], [next, real], [imposter, other]])
  const attempts: { host: string; port: number | undefined; socket: TLSSocket }[] = []
  const open = (options: ConnectionOptions) => {
    const host = options.host!
    const port = routes.get(host)
    if (!port) throw new Error("No route")
    const socket = connect({ ...options, host: "127.0.0.1", port })
    attempts.push({ host, port: options.port, socket })
    return socket
  }
  const close = async () => {
    for (const socket of sockets) socket.destroy()
    for (const { socket } of attempts) socket.destroy()
    await Promise.all(servers.map(server => new Promise<void>(resolve => { server.close(() => resolve()) })))
  }
  return { received, attempts, real, stalled, other, routes, open, close }
}

test("a moved peer proves its pin before one POST, keeps the logical origin, and moves again without resetting the backend", async () => {
  const requests: unknown[] = []
  const net = await network((req, res) => {
    requests.push([req.method, req.headers.host, req.url, req.headers.authorization])
    res.end("ok")
  })
  try {
    let discoveries = 0
    const fetchPeer = createPinnedFetch(peer.pin, async pin => {
      expect(pin).toBe(peer.pin)
      discoveries++
      return ["127.0.0.1", "192.0.2.3:1234", imposter, next, next, "224.1.1.1", "example.org"]
    }, net.open)
    const init = { method: "POST", body: "hello", headers: { authorization: "Bearer test" } }
    expect(fetchPeer.verifiedAddress()).toBeUndefined()
    expect(await (await fetchPeer(agentUrl, init)).text()).toBe("ok")
    expect(fetchPeer.verifiedAddress()).toBe(next)
    expect(net.attempts.map(it => [it.host, it.port])).toEqual([[old, 47822], [imposter, 47822], [next, 47822]])
    expect(requests).toEqual([["POST", `${old}:47822`, "/a2a/agents/peer", "Bearer test"]])
    expect(await (await fetchPeer(agentUrl + "/.well-known/agent-card.json")).text()).toBe("ok")
    expect(net.attempts.at(-1)?.host).toBe(next)
    expect(discoveries).toBe(1)
    net.routes.set(next, net.other).set(old, net.real)
    expect(await (await fetchPeer(agentUrl, init)).text()).toBe("ok")
    expect(fetchPeer.verifiedAddress()).toBe(old)
    expect(net.received).toEqual([])
    expect(requests).toHaveLength(3)
  } finally { await net.close() }
})

test("a stalled TLS handshake cannot block discovery, a late loser is closed and an ambiguous send is never retried", async () => {
  let count = 0
  const net = await network((req, _res) => { count++; req.socket.destroy() })
  try {
    net.routes.set(old, net.stalled)
    const fetchPeer = createPinnedFetch(peer.pin, async () => [next], net.open)
    await expect(fetchPeer(agentUrl, { method: "POST", body: "submit", signal: AbortSignal.timeout(3_000) })).rejects.toThrow()
    expect(count).toBe(1)
    expect(net.attempts.map(it => it.host)).toEqual([old, next])
    expect(net.attempts[0]!.socket.destroyed).toBe(true)
  } finally { await net.close() }
})

test("a JSON body stalled after headers fails promptly without replaying the POST", async () => {
  let calls = 0
  const net = await network((_req, res) => {
    calls++
    res.writeHead(200, { "Content-Type": "application/json" })
    res.write('{"result":')
  })
  try {
    const send = createPinnedFetch(peer.pin, async () => [next], net.open, 90)
    const response = await send(agentUrl, { method: "POST", body: "submit", signal: AbortSignal.timeout(2000) })
    await expect(response.text()).rejects.toThrow("interrupted")
    expect(calls).toBe(1)
  } finally { await net.close() }
})

test("abort cancels TLS and discovery, ignoring a late lookup", async () => {
  const net = await network((_req, res) => { res.end() })
  try {
    const controller = new AbortController()
    let cancelled = false
    const fetchPeer = createPinnedFetch(peer.pin, async (_pin, signal) => {
      signal.addEventListener("abort", () => { cancelled = true })
      controller.abort()
      return [next]
    }, net.open)
    await expect(fetchPeer(agentUrl, { signal: controller.signal })).rejects.toThrow("cancelled")
    expect(cancelled).toBe(true)
    expect(net.attempts.map(it => it.host)).toEqual([old])
    expect(fetchPeer.verifiedAddress()).toBeUndefined()
    await expect(fetchPeer(agentUrl, { signal: controller.signal })).rejects.toThrow("cancelled")
    expect(net.attempts).toHaveLength(1)
  } finally { await net.close() }
})

test("discovery stays off for unrelated routes and never relaxes a mismatched certificate", async () => {
  for (const ip of ["127.1.2.3", "169.254.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "localhost", "10.01.2.3"]) expect(isA2aIPv4(ip)).toBe(false)
  const net = await network((_req, res) => { res.end() })
  try {
    let lookups = 0
    const send = createPinnedFetch(peer.pin, async () => { lookups++; return [imposter] }, net.open)
    for (const url of [agentUrl.replace(old, "127.0.0.1"), agentUrl.replace(old, "host.example"), agentUrl.replace(":47822", ""),
      agentUrl.replace(":47822", ":1023"), agentUrl.replace("agents/peer", "agents/"), agentUrl + "?other=1", agentUrl + "#test",
      agentUrl.replace("/a2a/", "/other/"), agentUrl.replace("peer", "peer%2Fbad")]) await expect(send(url)).rejects.toThrow()
    expect(lookups).toBe(0)
    await expect(send(agentUrl)).rejects.toThrow("certificate")
    expect(lookups).toBe(1)
    expect(net.received).toEqual([])
    expect(send.verifiedAddress()).toBeUndefined()
    await expect(pinnedFetch(peer.pin)("http://localhost")).rejects.toThrow("HTTPS")
  } finally { await net.close() }
})

for (const kind of ["reset", "idle"] as const) test(`a stream that goes ${kind} resumes the same task on the moved peer`, async () => {
  const methods: string[] = []
  const net = await network((req, res) => {
    let text = ""
    req.on("data", chunk => { text += String(chunk) })
    req.on("end", () => {
      const rpc = JSON.parse(text)
      methods.push(rpc.method)
      if (methods.length === 1) {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write('data: {"result":{"statusUpdate":{"taskId":"task","status":{"state":"TASK_STATE_WORKING"}}}}\n\n')
        net.routes.set(old, net.other)
        if (kind === "reset") setTimeout(() => req.socket.destroy(), 15)
        return
      }
      const task = { id: rpc.params.id, status: { state: "TASK_STATE_COMPLETED" }, artifacts: [{ parts: [{ text: "answer" }] }] }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { task } }))
    })
  })
  try {
    net.routes.set(old, net.real)
    const send = createPinnedFetch(peer.pin, async () => [next], net.open, 200)
    const backend = createA2aBackend({ agentUrl, fetch: ((input: Request | URL | string, init?: RequestInit) => send(input, init)) as typeof fetch, token: "test", card: { capabilities: { streaming: true } }, retryDelayMs: () => 1 })
    const events = []
    for await (const item of backend.events("task", { signal: AbortSignal.timeout(4_000) })) events.push(item.event)
    expect(methods[0]).toBe("SubscribeToTask")
    expect(methods).toHaveLength(2)
    expect(["GetTask", "SubscribeToTask"]).toContain(methods[1]!)
    expect(send.verifiedAddress()).toBe(next)
    expect(events.filter(event => event.kind === "body.commit")).toHaveLength(1)
    expect(net.received).toEqual([])
  } finally { await net.close() }
})
