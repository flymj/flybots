import { execFileSync } from "node:child_process"
import { X509Certificate } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { Agent, request } from "node:https"
import { createServer, isIPv4, isIPv6 } from "node:net"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { connect, type TLSSocket } from "node:tls"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl } from "../shared/agent-url.ts"
import type { A2aInterfaceOption } from "../shared/model.ts"
import { checkA2aHost } from "../shared/network-settings.ts"

export const A2A_PORT = 47822
export const A2A_PIN = /^[a-f0-9]{64}$/u
export interface A2aConnection { name: string; agentUrl: string; key: string; pin: string }

/** A QCA Forward agent-card URL pasted into the Share import is a real misuse: the card's RPC address hides in
 *  `supportedInterfaces`, it authenticates with the Qoder PAT and has no certificate pin, so the generic A2A
 *  path can only fail with a misleading error. Recognize both official hosts and point at Connect Qoder.
 *  Mirrored by A2aConnection.qcaForwardCardFailure in ios/App/App/A2aImport.swift. */
export function qcaForwardCardError(text: string): AgentApiError | null {
  let url: URL
  try { url = new URL(text.trim()) } catch { return null }
  if (url.protocol !== "https:" || (url.hostname !== "api.qoder.com" && url.hostname !== "api.qoder.com.cn")) return null
  if (!url.pathname.includes("/api/v1/forward/templates/") || !url.pathname.endsWith("/a2a/agent-card.json")) return null
  return new AgentApiError("qca_forward_card", "This is a Qoder Cloud Agent card. Connect your Qoder account (Connect Qoder) and it appears as a QCA bot; the A2A paste entry is for Flybots Share connections.", 0)
}

export function readConnection(text: string): A2aConnection {
  const invalid = () => new AgentApiError("invalid_request", "Copy a Flybots A2A connection from the Agent owner, then try again.", 0)
  if (text.length > 8_192) throw invalid()
  const card = qcaForwardCardError(text)
  if (card !== null) throw card
  let value: Partial<A2aConnection> & { format?: unknown }
  try { value = JSON.parse(text) } catch { throw invalid() }
  if (value === null || value.format !== "flybots.a2a.v1" ||
    typeof value.name !== "string" || value.name.trim() === "" || value.name.trim().length > 80 ||
    typeof value.key !== "string" || !/^vlu_[A-Za-z0-9_-]{43}$/u.test(value.key) ||
    typeof value.pin !== "string" || !A2A_PIN.test(value.pin)) throw invalid()
  const address = checkAgentUrl(value.agentUrl)
  if (!address.ok || !address.url.startsWith("https:")) throw invalid()
  return { name: value.name.trim(), agentUrl: address.url, key: value.key, pin: value.pin }
}

/** Picks `preferred` (47822) when it is free on the loopback and the wildcard address, or any OS-assigned free port when another
 *  listener already holds it: a loopback-only ingress owns its port even though a wildcard probe still binds. */
export function resolveA2aPort(preferred = A2A_PORT): Promise<number> {
  const tryListen = (port: number, host: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const server = createServer()
      server.once("error", reject)
      server.listen(port, host, () => {
        const address = server.address()
        server.close(() => {
          if (typeof address === "object" && address !== null) resolve(address.port)
          else reject(new Error("no port"))
        })
      })
    })
  const freeOnBoth = (port: number): Promise<number> => tryListen(port, "127.0.0.1").then(() => tryListen(port, "0.0.0.0"))
  return freeOnBoth(preferred).catch(() => tryListen(0, "0.0.0.0"))
}

/** Lists non-loopback, non-link-local IPv4 addresses on this machine (`en0` first when present). */
export function listA2aHostCandidates(): A2aInterfaceOption[] {
  const interfaces = networkInterfaces()
  const ordered: Array<[string, NonNullable<ReturnType<typeof networkInterfaces>[string]>]> = []
  if (interfaces.en0 !== undefined) ordered.push(["en0", interfaces.en0])
  for (const [name, items] of Object.entries(interfaces)) {
    if (name !== "en0" && items !== undefined) ordered.push([name, items])
  }
  const seen = new Set<string>()
  const out: A2aInterfaceOption[] = []
  for (const [name, items] of ordered) {
    for (const item of items) {
      if (item.family !== "IPv4" || item.internal || item.address === "0.0.0.0" || item.address.startsWith("127.") || item.address.startsWith("169.254.")) continue
      if (seen.has(item.address)) continue
      seen.add(item.address)
      out.push({ name, address: item.address })
      if (out.length >= 32) return out
    }
  }
  return out
}

export function prepareA2aIdentity(directory: string, hostOverride?: string, port = A2A_PORT, loopback = false): { origin: string; cert: string; key: string; pin: string } | null {
  const defaultAddress = listA2aHostCandidates()[0]?.address
  const candidate = hostOverride?.trim() === "" ? undefined : hostOverride
  const checked = candidate === undefined ? (defaultAddress === undefined ? null : { ok: true as const, value: defaultAddress }) : checkA2aHost(candidate)
  const host = loopback ? "127.0.0.1" : checked?.ok ? checked.value : undefined
  if (host === undefined) return null
  const cert = join(directory, "certificate.pem")
  const key = join(directory, "private-key.pem")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  if (!existsSync(cert) || !existsSync(key)) {
    execFileSync(process.platform === "darwin" ? "/usr/bin/openssl" : "openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
      "-subj", "/CN=Flybots A2A", "-keyout", key, "-out", cert,
    ], { stdio: "ignore", timeout: 15_000 })
  }
  chmodSync(key, 0o600)
  const pin = new X509Certificate(readFileSync(cert)).fingerprint256.replaceAll(":", "").toLowerCase()
  return { origin: `https://${host}:${port}`, cert, key, pin }
}

/** Authenticate the TLS socket with the out-of-band pin before handing it to HTTP, so even the first request protects the key. */
export function pinnedFetch(pin: string): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol !== "https:") throw new TypeError("This connection requires HTTPS.")
    const host = url.hostname.replace(/^\[|\]$/gu, "")
    const port = Number(url.port || 443)
    const socket = await new Promise<TLSSocket>((resolve, reject) => {
      const socket = connect({ host, port, rejectUnauthorized: false, ...(!isIPv4(host) && !isIPv6(host) ? { servername: host } : {}) })
      const signal = init?.signal
      const abort = () => socket.destroy(new Error("A2A connection cancelled."))
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      const failed = (error: Error) => { signal?.removeEventListener("abort", abort); reject(error) }
      socket.once("error", failed)
      socket.once("secureConnect", () => {
        const certificate = socket.getPeerCertificate()
        if (certificate.fingerprint256?.replaceAll(":", "").toLowerCase() !== pin ||
          !(Date.parse(certificate.valid_from) <= Date.now() && Date.now() < Date.parse(certificate.valid_to))) {
          socket.destroy(new Error("The Agent certificate changed or expired. Ask its owner for a new connection."))
          return
        }
        socket.off("error", failed)
        signal?.removeEventListener("abort", abort)
        resolve(socket)
      })
    })
    const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 })
    agent.createConnection = () => socket
    return await new Promise((resolve, reject) => {
      const outgoing = request(url, {
        agent, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.signal == null ? {} : { signal: init.signal }),
      }, (incoming) => {
        const status = incoming.statusCode ?? 502
        if (status >= 300 && status < 400) { incoming.destroy(); reject(new Error("A2A redirects are refused.")); return }
        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value)
        }
        const body = status === 204 || status === 205 ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>
        if (body === null) incoming.resume()
        resolve(new Response(body, { status, headers }))
      })
      outgoing.on("error", reject)
      outgoing.end(typeof init?.body === "string" ? init.body : undefined)
    })
  }
}
