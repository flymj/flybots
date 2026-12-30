// Pure validation and normalization helpers for Network settings (proxy & A2A sharing).
// Free of Node and DOM APIs so main, preload, and renderer all enforce the same rules.
import type { ProxyMode, ProxySettings } from "./model.ts"

export const PROXY_MODES: readonly ProxyMode[] = ["system", "direct", "manual"]
export const DEFAULT_A2A_PORT = 47822
export const MIN_A2A_PORT = 1024
export const MAX_A2A_PORT = 65535

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u
const MAX_PROXY_URL = 512
const MAX_NO_PROXY = 1_024
const IPV4_PART = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)"
const IPV4_RE = new RegExp(`^${IPV4_PART}(?:\\.${IPV4_PART}){3}$`, "u")
const HOSTNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/u

export function checkProxyUrl(raw: unknown, label: string): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== "string") return { ok: false, message: `${label} must be a string` }
  const trimmed = raw.trim()
  if (trimmed === "") return { ok: true, value: undefined }
  if (trimmed.length > MAX_PROXY_URL) return { ok: false, message: `${label} is too long (at most ${MAX_PROXY_URL} characters)` }
  if (CONTROL_CHARS.test(trimmed) || /\s/u.test(trimmed)) return { ok: false, message: `${label} must not contain spaces or control characters` }
  let url: URL
  try { url = new URL(trimmed) } catch { return { ok: false, message: `${label} must be a valid http or https URL` } }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, message: `${label} must use http:// or https://` }
  if (url.username !== "" || url.password !== "") return { ok: false, message: `${label} must not contain embedded credentials` }
  if (url.hash !== "") return { ok: false, message: `${label} must not contain a URL fragment` }
  return { ok: true, value: trimmed }
}

export function checkNoProxy(raw: unknown): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== "string") return { ok: false, message: "NO_PROXY must be a string" }
  const trimmed = raw.trim()
  if (trimmed === "") return { ok: true, value: undefined }
  if (trimmed.length > MAX_NO_PROXY) return { ok: false, message: `NO_PROXY is too long (at most ${MAX_NO_PROXY} characters)` }
  if (CONTROL_CHARS.test(trimmed)) return { ok: false, message: "NO_PROXY must not contain line breaks or control characters" }
  return { ok: true, value: trimmed }
}

export function checkProxySettings(raw: unknown): { ok: true; value: ProxySettings } | { ok: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "proxy must be an object" }
  const record = raw as Record<string, unknown>
  const unknown = Object.keys(record).filter((k) => !["mode", "httpProxy", "httpsProxy", "noProxy"].includes(k))
  if (unknown.length > 0) return { ok: false, message: `proxy: unexpected field ${unknown[0]}` }
  if (typeof record.mode !== "string" || !(PROXY_MODES as readonly string[]).includes(record.mode)) {
    return { ok: false, message: `proxy.mode must be ${PROXY_MODES.join(", ")}` }
  }
  const http = checkProxyUrl(record.httpProxy, "HTTP proxy")
  if (!http.ok) return http
  const https = checkProxyUrl(record.httpsProxy, "HTTPS proxy")
  if (!https.ok) return https
  const noProxy = checkNoProxy(record.noProxy)
  if (!noProxy.ok) return noProxy
  const mode = record.mode as ProxyMode
  return {
    ok: true,
    value: {
      mode,
      ...(http.value === undefined ? {} : { httpProxy: http.value }),
      ...(https.value === undefined ? {} : { httpsProxy: https.value }),
      ...(noProxy.value === undefined ? {} : { noProxy: noProxy.value }),
    },
  }
}

export function checkA2aHost(raw: unknown): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== "string") return { ok: false, message: "A2A host must be a string" }
  const trimmed = raw.trim()
  if (trimmed === "") return { ok: true, value: undefined }
  if (trimmed.length > 253) return { ok: false, message: "A2A host is too long (at most 253 characters)" }
  if (CONTROL_CHARS.test(trimmed) || /\s/u.test(trimmed)) return { ok: false, message: "A2A host must not contain spaces or control characters" }
  const lower = trimmed.toLowerCase()
  if (lower === "0.0.0.0" || lower === "localhost" || lower.startsWith("127.") || lower.startsWith("169.254.")) {
    return { ok: false, message: "A2A host must be a LAN or external host name/IPv4 (not loopback or link-local)" }
  }
  if (IPV4_RE.test(trimmed) || HOSTNAME_RE.test(trimmed)) return { ok: true, value: trimmed }
  return { ok: false, message: "A2A host must be an IPv4 address or hostname (no scheme or port)" }
}

export function checkA2aPort(raw: unknown): { ok: true; value: number | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: undefined }
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < MIN_A2A_PORT || raw > MAX_A2A_PORT) {
    return { ok: false, message: `A2A port must be an integer between ${MIN_A2A_PORT} and ${MAX_A2A_PORT}` }
  }
  return { ok: true, value: raw }
}

const CERT_PIN_RE = /^[a-f0-9]{64}$/iu

function isDisallowedRelayIp(host: string): boolean {
  const bare = host.replace(/^\[|\]$/gu, "").toLowerCase()
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(bare)
  if (v4 !== null) {
    const a = Number(v4[1]), b = Number(v4[2])
    if (a > 255 || b > 255 || Number(v4[3]) > 255 || Number(v4[4]) > 255) return true
    return a === 0 || (a === 169 && b === 254) || a >= 224
  }
  if (bare === "::") return true
  if (bare.includes(":")) {
    const head = Number.parseInt(bare.split(":")[0] || "0", 16)
    if (Number.isNaN(head)) return true
    return (head & 0xffc0) === 0xfe80 || (head & 0xffc0) === 0xfec0 || (head & 0xff00) === 0xff00
  }
  return false
}

export function checkP2pRelayUrl(raw: unknown): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== "string") return { ok: false, message: "P2P relay URL must be a string" }
  const trimmed = raw.trim()
  if (trimmed === "") return { ok: true, value: undefined }
  if (trimmed.length > MAX_PROXY_URL) return { ok: false, message: `P2P relay URL is too long (at most ${MAX_PROXY_URL} characters)` }
  if (CONTROL_CHARS.test(trimmed) || /\s/u.test(trimmed)) return { ok: false, message: "P2P relay URL must not contain spaces or control characters" }
  let url: URL
  try { url = new URL(trimmed) } catch { return { ok: false, message: "P2P relay URL must be a valid http://, https://, ws:// or wss:// URL" } }
  if (url.protocol !== "https:" && url.protocol !== "wss:" && url.protocol !== "http:" && url.protocol !== "ws:") {
    return { ok: false, message: "P2P relay URL must use http://, https://, ws:// or wss://" }
  }
  if (url.username !== "" || url.password !== "") return { ok: false, message: "P2P relay URL must not contain embedded credentials" }
  if (url.search !== "" || url.hash !== "") return { ok: false, message: "P2P relay URL must not contain a query string or fragment" }
  if (url.pathname !== "" && url.pathname !== "/") return { ok: false, message: "P2P relay URL must not contain a path" }
  if (isDisallowedRelayIp(url.hostname)) return { ok: false, message: "P2P relay URL cannot use an unspecified, link-local, or multicast address" }
  const normalizedProtocol = url.protocol === "wss:" ? "https:" : url.protocol === "ws:" ? "http:" : url.protocol
  return { ok: true, value: `${normalizedProtocol}//${url.host}` }
}

export function checkP2pRelayCertPin(raw: unknown): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== "string") return { ok: false, message: "P2P relay cert pin must be a string" }
  const trimmed = raw.trim().replaceAll(":", "")
  if (trimmed === "") return { ok: true, value: undefined }
  if (!CERT_PIN_RE.test(trimmed)) return { ok: false, message: "P2P relay cert pin must be a 64-character SHA-256 hex digest" }
  return { ok: true, value: trimmed.toLowerCase() }
}
