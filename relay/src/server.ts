import { isIP } from "node:net"
import { buildPayload, sendWithRetry, type ApnsSender, type RetryOptions } from "./apns.ts"
import type { RelayStore, WebhookBinding } from "./store.ts"
import { decodeSigningSecret, HANDLED_EVENT_TYPES, parseWebhookEvent, verifyWebhookSignature } from "./webhook.ts"

export interface RelayDeps {
  store: RelayStore
  apns: ApnsSender
  /** Sink for operational lines. Never receives secrets, tokens or bodies. */
  log?: (line: string) => void
  /** Local development only: accept plain HTTP. Production must terminate TLS. */
  allowInsecure?: boolean
  /** Explicit opt-in: plain HTTP is served only behind a trusted TLS-terminating proxy
   * that sets X-Forwarded-Proto; requests without `X-Forwarded-Proto: https` are refused. */
  trustedProxy?: boolean
  retry?: RetryOptions
  now?: () => number
  /** Hard cap on registered installations (default 10 000). */
  maxInstallations?: number
  /** Per-IP sliding-window limits for registration and failed authentication. */
  rateLimit?: { windowMs?: number; registrations?: number; authFailures?: number }
  /** Dedupe rows older than this are pruned (default 7 days). */
  deliveryTtlMs?: number
  /** Minimum spacing between TTL prune passes (default 1 hour). */
  pruneIntervalMs?: number
}

export interface RelayServerHandle {
  url: string
  port: number
  stop(): void
}

const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/
const REGISTRATION_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,256}$/
const APNS_TOKEN_PATTERN = /^[0-9a-fA-F]{32,512}$/

/** Webhook envelopes carry routing metadata plus a preview at most; 64 KiB is generous. */
export const MAX_BODY_BYTES = 64 * 1024
const DEFAULT_DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_PRUNE_INTERVAL_MS = 60 * 60 * 1000

class BodyTooLargeError extends Error {
  constructor() {
    super("request body too large")
    this.name = "BodyTooLargeError"
  }
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** Reason codes are reduced to a safe vocabulary before they touch storage or logs. */
const sanitizeReason = (reason: string): string =>
  reason.replace(/[^A-Za-z0-9_. -]/g, "").slice(0, 80) || "Unknown"

async function readBodyLimited(req: Request): Promise<string> {
  const text = await req.text()
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new BodyTooLargeError()
  return text
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const text = await readBodyLimited(req)
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The subset of Bun's server object the handler needs; injectable for tests. */
export interface RequestIpSource {
  requestIP(req: Request): { address: string } | null
}

export function createRelayFetch(deps: RelayDeps): (req: Request, server?: RequestIpSource) => Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const now = deps.now ?? (() => Date.now())
  const store = deps.store
  const maxInstallations = deps.maxInstallations ?? 10_000
  const rateWindowMs = deps.rateLimit?.windowMs ?? 60_000
  const maxRegistrations = deps.rateLimit?.registrations ?? 30
  const maxAuthFailures = deps.rateLimit?.authFailures ?? 60
  const deliveryTtlMs = deps.deliveryTtlMs ?? DEFAULT_DELIVERY_TTL_MS
  const pruneIntervalMs = deps.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS
  let lastPruneAt = now()

  const rateHits = new Map<string, number[]>()
  const rateLimited = (key: string, max: number): boolean => {
    const cutoff = now() - rateWindowMs
    const recent = (rateHits.get(key) ?? []).filter((at) => at > cutoff)
    if (recent.length >= max) {
      rateHits.set(key, recent)
      return true
    }
    recent.push(now())
    rateHits.set(key, recent)
    if (rateHits.size > 10_000) {
      for (const [k, hits] of rateHits) {
        const live = hits.filter((at) => at > cutoff)
        if (live.length === 0) rateHits.delete(k)
        else rateHits.set(k, live)
      }
    }
    return false
  }

  const clientIp = (req: Request, server?: RequestIpSource): string => {
    // Behind a trusted proxy every socket is the proxy itself, so the forwarded
    // client must key the rate limits. Only a syntactically valid IP counts;
    // junk entries ("unknown", spoofed garbage) never mint a fresh bucket.
    if (deps.trustedProxy) {
      const forwarded = req.headers.get("x-forwarded-for")
      if (forwarded) {
        for (const entry of forwarded.split(",")) {
          const candidate = entry.trim()
          if (isIP(candidate) !== 0) return candidate
        }
      }
    }
    return server?.requestIP(req)?.address ?? "local"
  }

  const maybePruneDeliveries = (): void => {
    const at = now()
    if (at - lastPruneAt < pruneIntervalMs) return
    lastPruneAt = at
    store.pruneDeliveries(at - deliveryTtlMs)
  }

  const authenticated = (req: Request, installationId: string, ip: string): Response | null => {
    if (!store.hasInstallation(installationId)) return json(404, { error: "unknown installation" })
    const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (!bearer || !store.verifySecret(installationId, bearer)) {
      if (rateLimited(`auth:${ip}`, maxAuthFailures)) {
        return json(429, { error: "too many failed authentications from this address; retry later" })
      }
      return json(401, { error: "Authorization: Bearer <registrationSecret> required" })
    }
    return null
  }

  const handleWebhook = async (req: Request, installationId: string): Promise<Response> => {
    if (!store.hasInstallation(installationId)) return json(404, { error: "unknown installation" })
    let binding: WebhookBinding | null
    try {
      binding = store.getWebhookBinding(installationId)
    } catch {
      return json(500, { error: "stored signing secret cannot be decrypted; check RELAY_ENCRYPTION_KEY" })
    }
    if (!binding) {
      return json(409, { error: "no webhook endpoint bound; PUT /v1/installations/:id/webhook with endpointId and signingSecret first" })
    }
    maybePruneDeliveries()
    const webhookId = req.headers.get("webhook-id") ?? ""
    const timestamp = req.headers.get("webhook-timestamp") ?? ""
    const signatureHeader = req.headers.get("webhook-signature") ?? ""
    const rawBody = await readBodyLimited(req)
    const verified = verifyWebhookSignature({
      signingSecret: binding.signingSecret, webhookId, timestamp, signatureHeader, rawBody,
      nowSeconds: Math.floor(now() / 1000),
    })
    if (!verified.ok) {
      log(`webhook rejected (${verified.reason}) installation=${installationId}`)
      return json(401, { error: `webhook rejected: ${verified.reason}` })
    }
    if (store.hasDelivered(webhookId)) return json(200, { ok: true, duplicate: true })
    const event = parseWebhookEvent(rawBody, req.headers.get("webhook-event-type"), now())
    if (!event) return json(400, { error: "malformed webhook event envelope" })
    if (!HANDLED_EVENT_TYPES.has(event.eventType)) {
      store.markDelivered(webhookId, installationId)
      return json(200, { ok: true, ignored: true })
    }
    if (event.sessionId !== null) {
      const current = store.getSessionState(installationId, event.sessionId)
      if (current && event.eventTimeMs <= current.eventTimeMs) {
        store.markDelivered(webhookId, installationId)
        return json(200, { ok: true, stale: true })
      }
    }
    const token = store.getApnsToken(installationId)
    if (!token) return json(409, { error: "no APNs token registered for this installation" })
    // Atomic pre-send claim: with concurrent deliveries of the same Webhook-ID, exactly one
    // INSERT OR IGNORE wins and the losers answer `duplicate` without pushing.
    if (!store.markDelivered(webhookId, installationId)) return json(200, { ok: true, duplicate: true })
    const result = await sendWithRetry(deps.apns, token, buildPayload(event.sessionId, event.eventType), deps.retry ?? {})
    if (!result.ok) {
      const reason = sanitizeReason(result.reason)
      if (result.invalidToken) {
        // Terminal acknowledgement: the claim stays so a same-ID redelivery never double-pushes,
        // even after the installation rotates in a fresh token.
        store.clearApnsToken(installationId)
        store.recordDiagnostic("apns_token_invalid", reason)
        log(`apns token invalid (${reason}) installation=${installationId}`)
        return json(200, { ok: true, tokenInvalid: true })
      }
      // Retryable: release the claim so QCA's redelivery of the same Webhook-ID is processed again.
      store.unmarkDelivered(webhookId)
      store.recordDiagnostic("apns_failure", reason)
      log(`apns delivery failed (${reason}) installation=${installationId}`)
      return json(502, { error: "notification delivery failed; the webhook will be retried" })
    }
    // State advances only after a successful push, so a failed delivery stays retryable.
    if (event.sessionId !== null) {
      store.applySessionEvent(installationId, event.sessionId, event.eventType, event.eventTimeMs)
    }
    log(`webhook delivered installation=${installationId} type=${event.eventType}`)
    return json(200, { ok: true })
  }

  return async (req: Request, server?: RequestIpSource): Promise<Response> => {
    const url = new URL(req.url)
    const forwardedProto = deps.trustedProxy ? (req.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() : ""
    const secure = url.protocol === "https:" || forwardedProto === "https"
    if (!deps.allowInsecure && !secure) {
      return json(403, {
        error: deps.trustedProxy
          ? "relay sits behind a trusted TLS proxy: requests must arrive with X-Forwarded-Proto: https from that proxy"
          : "relay requires TLS; set RELAY_TLS_CERT/RELAY_TLS_KEY, terminate HTTPS in a trusted proxy (RELAY_TRUSTED_PROXY=1), or set RELAY_ALLOW_INSECURE=1 / --dev for local development only",
      })
    }
    try {
      const path = url.pathname
      if (req.method === "GET" && path === "/health") {
        const recent = store.diagnostics(200)
        return json(200, {
          ok: true,
          installations: store.countInstallations(),
          apns: {
            registeredTokens: store.countApnsTokens(),
            recentFailures: recent.filter((d) => d.kind === "apns_failure").length,
            recentTokenInvalid: recent.filter((d) => d.kind === "apns_token_invalid").length,
          },
        })
      }
      if (req.method === "POST" && path === "/v1/installations") {
        const ip = clientIp(req, server)
        if (rateLimited(`reg:${ip}`, maxRegistrations)) {
          return json(429, { error: "too many registrations from this address; retry later" })
        }
        const body = await readJson(req)
        if (!body) return json(400, { error: "a JSON body with installationId and registrationSecret is required" })
        const installationId = body["installationId"]
        const registrationSecret = body["registrationSecret"]
        if (typeof installationId !== "string" || !INSTALLATION_ID_PATTERN.test(installationId)) {
          return json(400, { error: "installationId must be 16-128 characters of [A-Za-z0-9_-] (generate a high-entropy id, e.g. crypto.randomBytes(16).toString('hex'))" })
        }
        if (typeof registrationSecret !== "string" || !REGISTRATION_SECRET_PATTERN.test(registrationSecret)) {
          return json(400, { error: "registrationSecret must be 32-256 characters of [A-Za-z0-9_-] with high entropy (generate with crypto.randomBytes(32).toString('base64url'))" })
        }
        const apnsToken = body["apnsToken"]
        if (apnsToken !== undefined && (typeof apnsToken !== "string" || !APNS_TOKEN_PATTERN.test(apnsToken))) {
          return json(400, { error: "apnsToken must be the hex device token from APNs registration" })
        }
        if (store.hasInstallation(installationId)) return json(409, { error: "installation already registered" })
        if (store.countInstallations() >= maxInstallations) {
          return json(503, { error: "installation capacity limit reached; delete unused installations or raise the relay cap" })
        }
        store.createInstallation(installationId, registrationSecret)
        if (typeof apnsToken === "string") store.setApnsToken(installationId, apnsToken)
        log(`installation registered: ${installationId}`)
        return json(201, { installationId })
      }
      const webhookMatch = path.match(/^\/webhooks\/qca\/([A-Za-z0-9_-]+)$/)
      if (req.method === "POST" && webhookMatch?.[1]) {
        return await handleWebhook(req, webhookMatch[1])
      }
      const routeMatch = path.match(/^\/v1\/installations\/([A-Za-z0-9_-]+)(?:\/(token|webhook))?$/)
      const installationId = routeMatch?.[1]
      if (installationId) {
        const denied = authenticated(req, installationId, clientIp(req, server))
        if (denied) return denied
        const sub = routeMatch?.[2]
        if (req.method === "DELETE" && sub === undefined) {
          store.deleteInstallation(installationId)
          log(`installation deleted: ${installationId}`)
          return new Response(null, { status: 204 })
        }
        if (req.method === "PUT" && sub === "token") {
          const body = await readJson(req)
          const apnsToken = body?.["apnsToken"]
          if (typeof apnsToken !== "string" || !APNS_TOKEN_PATTERN.test(apnsToken)) {
            return json(400, { error: "apnsToken must be the hex device token from APNs registration" })
          }
          store.setApnsToken(installationId, apnsToken)
          log(`apns token rotated: ${installationId}`)
          return json(200, { ok: true })
        }
        if (req.method === "PUT" && sub === "webhook") {
          const body = await readJson(req)
          const endpointId = body?.["endpointId"]
          const signingSecret = body?.["signingSecret"]
          if (typeof endpointId !== "string" || endpointId.length === 0 || endpointId.length > 256) {
            return json(400, { error: "endpointId must be the Forward Webhook endpoint id" })
          }
          if (typeof signingSecret !== "string" || !decodeSigningSecret(signingSecret)) {
            return json(400, { error: "signingSecret must be the whsec_<base64> value returned by the Forward Webhook endpoint API (canonical base64, at least 16 key bytes)" })
          }
          store.setWebhookBinding(installationId, endpointId, signingSecret)
          log(`webhook endpoint bound: ${installationId}`)
          return json(200, { ok: true })
        }
      }
      return json(404, { error: "no such route" })
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return json(413, { error: `request body exceeds the ${MAX_BODY_BYTES}-byte limit` })
      }
      // Only the error class is logged — messages can carry secrets or bodies.
      const category = sanitizeReason(error instanceof Error ? error.name : typeof error)
      log(`internal relay error (${category})`)
      return json(500, { error: "internal relay error" })
    }
  }
}

export function startRelayServer(
  deps: RelayDeps & { port: number; hostname?: string; tls?: { cert: string; key: string } },
): RelayServerHandle {
  const fetch = createRelayFetch(deps)
  const server = Bun.serve({
    port: deps.port,
    hostname: deps.hostname ?? "127.0.0.1",
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch,
    ...(deps.tls ? { tls: deps.tls } : {}),
  })
  const scheme = deps.tls ? "https" : "http"
  const port = server.port ?? deps.port
  return {
    url: `${scheme}://${deps.hostname ?? "127.0.0.1"}:${port}`,
    port,
    stop: () => server.stop(true),
  }
}