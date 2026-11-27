import { sign } from "node:crypto"
import { connect, constants, type ClientHttp2Session } from "node:http2"

/** Neutral attention alert: idling does not establish business success, and no message text ever ships. */
export const NEUTRAL_ALERT = "Agent update — open Flybots to review."

export interface ApnsPayload {
  aps: { alert: string; sound: string }
  sessionId: string | null
  eventType: string
}

export type ApnsResult =
  | { ok: true }
  | { ok: false; reason: string; retryable: boolean; invalidToken?: boolean; retryAfterMs?: number }

export interface ApnsSender {
  send(deviceToken: string, payload: ApnsPayload): Promise<ApnsResult>
}

export interface ApnsConfig {
  privateKeyPem: string
  teamId: string
  keyId: string
  bundleId: string
  sandbox: boolean
  /** Overrides the APNs origin (tests point this at a local HTTP/2 server). */
  origin?: string
  /** Per-request timeout; defaults to 10 s. */
  timeoutMs?: number
}

export function buildPayload(sessionId: string | null, eventType: string): ApnsPayload {
  return { aps: { alert: NEUTRAL_ALERT, sound: "default" }, sessionId, eventType }
}

const base64url = (input: string | Buffer): string => Buffer.from(input).toString("base64url")

/** ES256 provider JWT (RFC 7519 / Apple TN3148): raw r||s signature, iss=teamId, kid=keyId. */
export function createProviderJwt(config: ApnsConfig, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: config.keyId, typ: "JWT" }))
  const claims = base64url(JSON.stringify({ iss: config.teamId, iat: nowSeconds }))
  const signingInput = `${header}.${claims}`
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: config.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  })
  return `${signingInput}.${signature.toString("base64url")}`
}

export interface RetryOptions {
  attempts?: number
  delayMs?: number
}

/** Bounded retry for transient APNs failures; permanent failures stop immediately.
 * A 429 Retry-After delay is respected (capped at 60 s so a hostile header cannot stall the relay). */
export async function sendWithRetry(
  sender: ApnsSender,
  deviceToken: string,
  payload: ApnsPayload,
  options: RetryOptions = {},
): Promise<ApnsResult> {
  const attempts = Math.max(1, options.attempts ?? 3)
  const delayMs = options.delayMs ?? 250
  let last: ApnsResult = { ok: false, reason: "NotAttempted", retryable: false }
  for (let attempt = 0; attempt < attempts; attempt++) {
    last = await sender.send(deviceToken, payload)
    if (last.ok || !last.retryable) return last
    if (attempt < attempts - 1) {
      const retryAfterMs = Math.min(last.retryAfterMs ?? 0, 60_000)
      await Bun.sleep(Math.max(delayMs * (attempt + 1), retryAfterMs))
    }
  }
  return last
}

const DEVICE_TOKEN_PATTERN = /^[0-9a-fA-F]{32,512}$/
const INVALID_TOKEN_REASONS = new Set(["Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic", "MissingDeviceToken"])

/** Parses Retry-After (delta-seconds or HTTP-date) into milliseconds; absent/malformed means no extra wait. */
function parseRetryAfterMs(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

/** Real APNs sender over HTTP/2. One connection per host is reused across sends and
 * re-established after errors; results carry APNs reason codes only — never tokens or payloads. */
export function createApnsSender(config: ApnsConfig): ApnsSender {
  const host = config.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com"
  const origin = config.origin ?? `https://${host}`
  const timeoutMs = config.timeoutMs ?? 10_000
  const sessions = new Map<string, ClientHttp2Session>()
  let jwt = ""
  let jwtIssuedAt = 0

  const getSession = (): ClientHttp2Session => {
    const existing = sessions.get(origin)
    if (existing && !existing.closed && !existing.destroyed) return existing
    const session = connect(origin)
    sessions.set(origin, session)
    const drop = (): void => {
      if (sessions.get(origin) === session) sessions.delete(origin)
    }
    session.on("error", () => { drop(); try { session.destroy() } catch { /* already gone */ } })
    session.on("close", drop)
    session.on("goaway", () => { drop(); try { session.close() } catch { /* already gone */ } })
    return session
  }

  return {
    send(deviceToken, payload) {
      if (!DEVICE_TOKEN_PATTERN.test(deviceToken)) {
        return Promise.resolve({ ok: false, reason: "BadDeviceToken", retryable: false, invalidToken: true })
      }
      const now = Math.floor(Date.now() / 1000)
      if (now - jwtIssuedAt > 2_400) {
        jwt = createProviderJwt(config, now)
        jwtIssuedAt = now
      }
      const authorization = `bearer ${jwt}`
      return new Promise<ApnsResult>((resolve) => {
        let settled = false
        let session: ClientHttp2Session
        let timer: ReturnType<typeof setTimeout> | null = null
        const onSessionError = (): void => finish({ ok: false, reason: "ConnectionError", retryable: true })
        const onSessionClose = (): void => finish({ ok: false, reason: "ConnectionError", retryable: true })
        const finish = (result: ApnsResult): void => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          session.removeListener("error", onSessionError)
          session.removeListener("close", onSessionClose)
          resolve(result)
        }
        try {
          session = getSession()
        } catch {
          resolve({ ok: false, reason: "ConnectFailed", retryable: true })
          return
        }
        session.on("error", onSessionError)
        session.on("close", onSessionClose)
        let request: ReturnType<ClientHttp2Session["request"]>
        try {
          request = session.request({
            ":method": "POST",
            ":path": `/3/device/${deviceToken}`,
            authorization,
            "apns-topic": config.bundleId,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "content-type": "application/json",
          })
        } catch {
          finish({ ok: false, reason: "RequestError", retryable: true })
          return
        }
        timer = setTimeout(() => {
          try { request.close(constants.NGHTTP2_CANCEL) } catch { /* already closed */ }
          finish({ ok: false, reason: "Timeout", retryable: true })
        }, timeoutMs)
        request.on("response", (headers) => {
          const status = Number(headers[":status"] ?? 0)
          const retryAfterMs = parseRetryAfterMs(headers["retry-after"])
          let body = ""
          request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8") })
          request.on("end", () => {
            if (status === 200) { finish({ ok: true }); return }
            let reason = `HttpStatus${status}`
            try {
              const parsed = JSON.parse(body) as { reason?: unknown }
              if (typeof parsed.reason === "string") reason = parsed.reason
            } catch { /* keep the status code */ }
            if (INVALID_TOKEN_REASONS.has(reason)) {
              finish({ ok: false, reason, retryable: false, invalidToken: true })
              return
            }
            finish({ ok: false, reason, retryable: status === 429 || status >= 500, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) })
          })
        })
        request.on("error", () => finish({ ok: false, reason: "RequestError", retryable: true }))
        request.end(JSON.stringify(payload))
      })
    },
  }
}