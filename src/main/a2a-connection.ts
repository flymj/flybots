import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { X509Certificate } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:net"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl } from "../shared/agent-url.ts"
import type { A2aInterfaceOption } from "../shared/model.ts"
import { checkA2aHost } from "../shared/network-settings.ts"
import { createPinnedFetch, type A2aLookup } from "./a2a-dial.ts"

export const A2A_PORT = 47822
export const A2A_PIN = /^[a-f0-9]{64}$/u
export const A2A_CARD_PREFIX = "vxa1_"
export interface A2aConnection { name: string; agentUrl: string; key: string; pin: string }
export interface P2pA2aCard { name: string; agentId: string; engineId: string; publicKey: string; relayUrl: string; relayCertPin?: string; key: string; cardUrl: string; raw: string }

const ENGINE_ID_RE = /^eng_[A-Za-z0-9_-]{22}$/u
const AGENT_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u
const BEARER_KEY_RE = /^vlu_[A-Za-z0-9_-]{43}$/u

export function wrongCardTypeError(text: string): AgentApiError | null {
  const trimmed = text.trim()
  if (trimmed.startsWith("vxc1_")) return new AgentApiError("invalid_request", "这是一张好友名片，请到「联系人」里添加。", 0)
  if (trimmed.startsWith("vxgi1_")) return new AgentApiError("invalid_request", "这是一张团队名片，请到「群聊 → 加入团队」里添加。", 0)
  return null
}

export function readA2aCard(text: string): P2pA2aCard | null {
  const code = text.trim().replace(/\s+/gu, "")
  if (!code.startsWith(A2A_CARD_PREFIX)) return null
  const invalid = () => new AgentApiError("invalid_request", "Agent 名片不完整或已损坏，请让对方重新复制。", 0)
  if (code.length > 4_096) throw invalid()
  const rest = code.slice(A2A_CARD_PREFIX.length)
  const cut = rest.lastIndexOf("_")
  if (cut < 1) throw invalid()
  const payload = rest.slice(0, cut)
  const sum = rest.slice(cut + 1)
  if (!/^[A-Za-z0-9_-]+$/u.test(payload) || !/^[0-9a-f]{8}$/u.test(sum)) throw invalid()
  const expected = createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 8)
  if (expected !== sum) throw invalid()
  let parsed: Record<string, unknown>
  try { parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown> } catch { throw invalid() }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || parsed.v !== 1) throw invalid()
  const { n, a, e, k, r, rp, t } = parsed
  if (typeof n !== "string" || n.trim() === "" || n.trim().length > 80) throw invalid()
  if (typeof a !== "string" || !AGENT_ID_RE.test(a)) throw invalid()
  if (typeof e !== "string" || !ENGINE_ID_RE.test(e)) throw invalid()
  if (typeof k !== "string" || k.length < 32 || k.length > 128) throw invalid()
  if (typeof r !== "string" || r.trim() === "") throw invalid()
  if (rp !== undefined && (typeof rp !== "string" || !A2A_PIN.test(rp.toLowerCase()))) throw invalid()
  if (typeof t !== "string" || !BEARER_KEY_RE.test(t)) throw invalid()
  let relayUrl: string
  try {
    const u = new URL(r)
    if (u.protocol !== "http:" && u.protocol !== "https:") throw invalid()
    relayUrl = `${u.protocol}//${u.host}`
  } catch { throw invalid() }
  return {
    name: n.trim(),
    agentId: a,
    engineId: e,
    publicKey: k,
    relayUrl,
    ...(typeof rp === "string" ? { relayCertPin: rp.toLowerCase() } : {}),
    key: t,
    cardUrl: `vxp2p://${e}/a2a/agents/${encodeURIComponent(a)}`,
    raw: code,
  }
}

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
export function listA2aHostCandidates(interfaces = networkInterfaces()): A2aInterfaceOption[] {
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
  const candidate = hostOverride?.trim() === "" ? undefined : hostOverride
  const defaultAddress = !loopback && candidate === undefined ? listA2aHostCandidates()[0]?.address : undefined
  const checked = candidate === undefined ? (defaultAddress === undefined ? null : { ok: true as const, value: defaultAddress }) : checkA2aHost(candidate)
  const host = loopback ? "127.0.0.1" : checked?.ok ? checked.value : undefined
  if (host === undefined) return null
  return { origin: `https://${host}:${port}`, ...loadA2aCertificate(directory) }
}

export function loadA2aCertificate(directory: string): { cert: string; key: string; pin: string } {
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
  return { cert, key, pin }
}

export type { A2aLookup }

/** Authenticate the TLS socket with the out-of-band pin before handing it to HTTP. */
export function pinnedFetch(pin: string): (input: string | URL | Request, init?: RequestInit) => Promise<Response>
export function pinnedFetch(pin: string, lookup: A2aLookup | undefined): ReturnType<typeof createPinnedFetch>
export function pinnedFetch(pin: string, lookup?: A2aLookup) {
  return createPinnedFetch(pin, A2A_PIN.test(pin) ? lookup : undefined)
}
