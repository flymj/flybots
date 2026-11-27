import { createHmac, timingSafeEqual } from "node:crypto"

/** QCA Forward Webhook contract: signed = `${Webhook-ID}.${Webhook-Timestamp}.${rawBody}`,
 * HMAC-SHA256 with the base64-decoded `whsec_` secret, base64 digest, `v1,<sig>` header entries. */
export const WEBHOOK_TOLERANCE_SECONDS = 300

export const HANDLED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "session.status_idled",
  "session.status_terminated",
  "webhook.test",
])

export interface VerifyInput {
  signingSecret: string
  webhookId: string
  timestamp: string
  signatureHeader: string
  rawBody: string
  nowSeconds?: number
}

export type VerifyResult = { ok: true } | { ok: false; reason: string }

/** Strict `whsec_<base64>` decoding: canonical base64 alphabet and padding only, at least 16 key bytes.
 * Lenient Buffer decoding silently drops garbage characters; that must never pass for a signing key. */
export function decodeSigningSecret(signingSecret: string): Buffer | null {
  if (!signingSecret.startsWith("whsec_")) return null
  const encoded = signingSecret.slice("whsec_".length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return null
  const key = Buffer.from(encoded, "base64")
  if (key.length < 16 || key.toString("base64") !== encoded) return null
  return key
}

export function verifyWebhookSignature(input: VerifyInput): VerifyResult {
  if (!input.signingSecret.startsWith("whsec_")) {
    return { ok: false, reason: "signing secret must be the whsec_<base64> value from the endpoint API" }
  }
  const key = decodeSigningSecret(input.signingSecret)
  if (!key) return { ok: false, reason: "signing secret is not a valid base64 key" }
  if (!input.webhookId) return { ok: false, reason: "missing Webhook-ID" }
  const timestamp = Number(input.timestamp)
  if (!Number.isFinite(timestamp)) return { ok: false, reason: "missing or malformed Webhook-Timestamp" }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, reason: `timestamp outside the ±${WEBHOOK_TOLERANCE_SECONDS}s tolerance` }
  }
  const expected = createHmac("sha256", key)
    .update(`${input.webhookId}.${input.timestamp}.${input.rawBody}`, "utf8")
    .digest()
  const candidates = input.signatureHeader.split(/\s+/).filter((entry) => entry.startsWith("v1,"))
  if (candidates.length === 0) return { ok: false, reason: "no v1 signature in Webhook-Signature" }
  for (const candidate of candidates) {
    const presented = Buffer.from(candidate.slice("v1,".length), "base64")
    if (presented.length === expected.length && timingSafeEqual(presented, expected)) return { ok: true }
  }
  return { ok: false, reason: "signature does not match the raw body" }
}

export interface QcaWebhookEvent {
  eventType: string
  sessionId: string | null
  eventTimeMs: number
}

/** A created_at further ahead than the webhook timestamp tolerance is treated as arrival time,
 * so a malformed or absurdly future clock can never pin session state as "newest" forever. */
const MAX_FUTURE_SKEW_MS = WEBHOOK_TOLERANCE_SECONDS * 1000

/** Extracts only routing metadata (type, opaque session id, event time). The body itself is never stored. */
export function parseWebhookEvent(rawBody: string, eventTypeHeader: string | null, nowMs: number): QcaWebhookEvent | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null) return null
  const outer = parsed as { type?: unknown; created_at?: unknown; data?: unknown }
  const data = (typeof outer.data === "object" && outer.data !== null ? outer.data : {}) as { type?: unknown; id?: unknown }
  const eventType = typeof data.type === "string" && data.type.length > 0
    ? data.type
    : typeof outer.type === "string" && outer.type !== "event"
      ? outer.type
      : eventTypeHeader ?? ""
  if (!eventType) return null
  const sessionId = eventType.startsWith("session.") && typeof data.id === "string" ? data.id : null
  const createdAt = typeof outer.created_at === "string" ? Date.parse(outer.created_at) : Number.NaN
  const usable = Number.isFinite(createdAt) && createdAt <= nowMs + MAX_FUTURE_SKEW_MS
  return { eventType, sessionId, eventTimeMs: usable ? createdAt : nowMs }
}