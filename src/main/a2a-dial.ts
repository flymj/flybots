// Only the TCP destination may move. The SDK keeps its original origin and Agent identity.
// A route is a hint, including one that succeeded before. Every socket must prove the pin.
import { Agent, request } from "node:https"
import { isIPv4, isIPv6 } from "node:net"
import { Readable } from "node:stream"
import { connect, type ConnectionOptions, type TLSSocket } from "node:tls"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { MIN_A2A_PORT } from "../shared/network-settings.ts"

export type A2aLookup = (pin: string, signal: AbortSignal) => Promise<string[]>
type OpenTls = (options: ConnectionOptions) => TLSSocket
type Route = { origin: string; host: string }
const DISCOVERY_DELAY_MS = 200
const DIAL_TIMEOUT_MS = 5_000
const MAX_CANDIDATES = 8
const BODY_IDLE_MS = 90_000

export function isA2aIPv4(host: string): boolean {
  if (!isIPv4(host)) return false
  const first = Number(host.split(".")[0])
  return first > 0 && first < 224 && first !== 127 && !host.startsWith("169.254.")
}

export function movableA2aUrl(url: URL): boolean {
  return isA2aIPv4(url.hostname) && Number(url.port) >= MIN_A2A_PORT
    && !url.username && !url.password && !url.search && !url.hash
    && /^\/a2a\/agents\/[A-Za-z0-9._-]{1,128}(?:\/|$)/u.test(url.pathname)
}

// Start the best known route immediately. If it stalls or fails, try the original
// address and newly discovered peers concurrently. HTTP never participates in the race.
function dial(url: URL, pin: string, previous: Route | undefined, lookup: A2aLookup | undefined,
  signal: AbortSignal | undefined, open: OpenTls): Promise<{ socket: TLSSocket; host: string }> {
  const original = url.hostname.replace(/^\[|\]$/gu, "")
  const preferred = lookup && previous?.origin === url.origin ? previous.host : original
  const port = Number(url.port || 443)
  return new Promise((resolve, reject) => {
    const search = new AbortController()
    const sockets = new Set<TLSSocket>()
    const tried = new Set<string>()
    let delay: ReturnType<typeof setTimeout> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    let searching = false
    let started = false
    let failure: Error | undefined

    function finish(winner?: TLSSocket) {
      clearTimeout(delay)
      clearTimeout(deadline)
      signal?.removeEventListener("abort", abort)
      search.abort()
      for (const socket of sockets) if (socket !== winner) socket.destroy()
      sockets.clear()
    }
    function fail(error: Error) {
      if (search.signal.aborted) return
      finish()
      reject(error)
    }
    function abort() { fail(new Error("A2A connection cancelled.")) }
    function exhausted() {
      if (!searching && sockets.size === 0 && failure) fail(failure)
    }
    async function discover() {
      if (started || !lookup || search.signal.aborted) return
      started = true
      searching = true
      attempt(original)
      try {
        const candidates = await lookup(pin, search.signal)
        for (const host of candidates.slice(0, MAX_CANDIDATES)) if (isA2aIPv4(host)) attempt(host)
      } catch { /* Discovery is optional. Preserve the actual connection error. */ }
      finally { searching = false; exhausted() }
    }
    function failed(error: Error) {
      failure ??= error
      void discover()
      exhausted()
    }
    function attempt(host: string) {
      if (tried.has(host) || search.signal.aborted) return
      tried.add(host)
      let socket: TLSSocket
      try {
        socket = open({ host, port, rejectUnauthorized: false, ...(!isIPv4(host) && !isIPv6(host) ? { servername: host } : {}) })
      } catch (error) {
        failed(error instanceof Error ? error : new Error("The Agent could not be reached."))
        return
      }
      sockets.add(socket)
      function refused(error: Error) {
        if (!sockets.delete(socket)) return
        socket.destroy()
        failed(error)
      }
      const closed = () => refused(new Error("The Agent closed the TLS connection. Try again."))
      socket.once("error", refused)
      socket.once("close", closed)
      socket.once("secureConnect", () => {
        if (!sockets.has(socket)) return
        const certificate = socket.getPeerCertificate()
        if (certificate.fingerprint256?.replaceAll(":", "").toLowerCase() !== pin ||
          !(Date.parse(certificate.valid_from) <= Date.now() && Date.now() < Date.parse(certificate.valid_to))) {
          refused(new Error("The Agent certificate changed or expired. Ask its owner for a new connection."))
          return
        }
        socket.off("error", refused)
        socket.off("close", closed)
        finish(socket)
        resolve({ socket, host })
      })
    }
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener("abort", abort, { once: true })
    if (lookup) {
      delay = setTimeout(() => { void discover() }, DISCOVERY_DELAY_MS)
      deadline = setTimeout(() => fail(failure ?? new Error("The Agent could not be reached. Check the network and try again.")), DIAL_TIMEOUT_MS)
    }
    attempt(preferred)
  })
}

// The header deadline is already cleared. A silent SSE subscription ends so
// the SDK reconciles with GetTask. Never present incomplete JSON as a success.
function boundedBody(body: ReadableStream<Uint8Array>, events: boolean, signal: AbortSignal | undefined, idleMs: number): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  return new ReadableStream({
    async pull(controller) {
      let expired = false
      timer = setTimeout(() => {
        expired = true
        void reader.cancel().catch(() => undefined)
      }, idleMs)
      try {
        const chunk = await reader.read()
        if (expired && !events) throw new Error("Response stalled.")
        if (chunk.done) controller.close()
        else controller.enqueue(chunk.value)
      } catch {
        if (expired && events && !signal?.aborted) { controller.close(); return }
        controller.error(signal?.aborted ? signal.reason :
          new AgentApiError("unavailable", "The A2A connection was interrupted. Reopen the conversation to check its status.", 0))
      } finally { clearTimeout(timer) }
    },
    cancel() { clearTimeout(timer); return reader.cancel().catch(() => undefined) },
  })
}

export function createPinnedFetch(pin: string, lookup?: A2aLookup, open: OpenTls = connect, idleMs = BODY_IDLE_MS) {
  let verified: Route | undefined
  const send = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol !== "https:") throw new TypeError("This connection requires HTTPS.")
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const { socket, host } = await dial(url, pin, verified, lookup && movableA2aUrl(url) ? lookup : undefined, signal, open)
    if (isIPv4(host)) verified = { origin: url.origin, host }
    const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 })
    agent.createConnection = () => socket
    // From here even a lost response may mean the peer accepted the message. Never resend.
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = request(url, {
        agent, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)),
        ...(signal === undefined ? {} : { signal }),
      }, (incoming) => {
        const status = incoming.statusCode ?? 502
        if (status >= 300 && status < 400) { incoming.destroy(); reject(new Error("A2A redirects are refused.")); return }
        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value)
        }
        let body = status === 204 || status === 205 ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>
        if (body === null) incoming.resume()
        else body = boundedBody(body, status < 300 && !!headers.get("content-type")?.toLowerCase().includes("text/event-stream"), signal, idleMs)
        resolve(new Response(body, { status, headers }))
      })
      outgoing.on("error", reject)
      outgoing.end(typeof init?.body === "string" ? init.body : undefined)
    }).catch(error => { socket.destroy(); throw error })
  }
  return Object.assign(send, { verifiedAddress: () => verified?.host })
}
