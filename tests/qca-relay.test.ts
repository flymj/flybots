import { afterAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createHmac, generateKeyPairSync, randomBytes, verify as cryptoVerify } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer as createHttp2Server, type Http2Session, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2"
import { join } from "node:path"
import {
  NEUTRAL_ALERT, buildPayload, createApnsSender, createProviderJwt, sendWithRetry,
  type ApnsConfig, type ApnsPayload, type ApnsResult, type ApnsSender,
} from "../relay/src/apns.ts"
import { RelayConfigError, loadRelayConfig, runRelay } from "../relay/src/main.ts"
import { createRelayFetch, startRelayServer, type RelayDeps, type RelayServerHandle } from "../relay/src/server.ts"
import { RelayStore, hashRegistrationSecret } from "../relay/src/store.ts"
import { verifyWebhookSignature } from "../relay/src/webhook.ts"
import { cleanup, tempDir } from "./helpers.ts"

const ENC_KEY = randomBytes(32)
const INSTALLATION_ID = `inst_${randomBytes(16).toString("hex")}`
const REGISTRATION_SECRET = randomBytes(32).toString("base64url")
const SIGNING_SECRET = `whsec_${randomBytes(24).toString("base64")}`
const APNS_TOKEN_A = randomBytes(32).toString("hex")
const APNS_TOKEN_B = randomBytes(32).toString("hex")
const PAT_MARKER = `pat_${randomBytes(12).toString("hex")}_DO_NOT_STORE`
const BODY_MARKER = `conversation body ${randomBytes(8).toString("hex")} DO_NOT_STORE`

const servers: RelayServerHandle[] = []
const stores: RelayStore[] = []
afterAll(() => {
  for (const s of servers.splice(0)) s.stop()
  for (const s of stores.splice(0)) s.close()
  cleanup()
})

function makeStore(key: Uint8Array = ENC_KEY): RelayStore {
  const store = new RelayStore(join(tempDir(), "relay.sqlite"), key)
  stores.push(store)
  return store
}

/** The official QCA contract: key = base64-decoded part after `whsec_`, signed = id.ts.rawBody. */
function sign(secret: string, webhookId: string, timestamp: number | string, rawBody: string): string {
  const key = Buffer.from(secret.slice("whsec_".length), "base64")
  return `v1,${createHmac("sha256", key).update(`${webhookId}.${timestamp}.${rawBody}`).digest("base64")}`
}

function eventBody(eventType: string, sessionId: string | null, createdAt: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "event", id: "whe_placeholder", created_at: createdAt,
    data: { type: eventType, id: sessionId, ...extra },
  })
}

interface FakeApns {
  sender: ApnsSender
  sent: { token: string; payload: ApnsPayload }[]
  failNext: (times: number, result?: Partial<Extract<ApnsResult, { ok: false }>>) => void
  /** Makes every send take at least `ms`, opening a real concurrency window. */
  hold: (ms: number) => void
  /** Blocks every send until the returned release function is called. */
  gate: () => () => void
  /** Resolves once a send has been entered (create it before posting). */
  sending: () => Promise<void>
}

function fakeApns(): FakeApns {
  const sent: { token: string; payload: ApnsPayload }[] = []
  let failures: { left: number; result: Extract<ApnsResult, { ok: false }> } | null = null
  let delayMs = 0
  let gatePromise: Promise<void> | null = null
  let releaseGate: (() => void) | null = null
  let sendingPromise: Promise<void> | null = null
  let notifySending: (() => void) | null = null
  const sender: ApnsSender = {
    async send(token, payload) {
      if (delayMs > 0) await Bun.sleep(delayMs)
      notifySending?.()
      if (gatePromise) await gatePromise
      if (failures && failures.left > 0) {
        failures.left--
        return failures.result
      }
      sent.push({ token, payload })
      return { ok: true }
    },
  }
  return {
    sender, sent,
    failNext(times, result) {
      failures = { left: times, result: { ok: false, reason: "UpstreamTimeout", retryable: true, ...result } }
    },
    hold(ms) { delayMs = ms },
    gate() {
      gatePromise = new Promise<void>((resolve) => { releaseGate = resolve })
      return () => { releaseGate?.(); gatePromise = null; releaseGate = null }
    },
    sending() {
      if (!sendingPromise) sendingPromise = new Promise<void>((resolve) => { notifySending = resolve })
      return sendingPromise
    },
  }
}

interface Fixture {
  url: string
  store: RelayStore
  apns: FakeApns
  logs: string[]
  registrationSecret: string
  signingSecret: string
  installationId: string
}

async function makeFixture(opts: { bind?: boolean; allowInsecure?: boolean; deps?: Partial<RelayDeps> } = {}): Promise<Fixture> {
  const store = makeStore()
  const apns = fakeApns()
  const logs: string[] = []
  const handle = startRelayServer({
    store, apns: apns.sender, port: 0, allowInsecure: opts.allowInsecure ?? true,
    log: (line) => logs.push(line), retry: { attempts: 3, delayMs: 1 },
    ...opts.deps,
  })
  servers.push(handle)
  const url = handle.url
  const registrationSecret = REGISTRATION_SECRET
  const signingSecret = SIGNING_SECRET
  const installationId = INSTALLATION_ID
  const reg = await fetch(`${url}/v1/installations`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ installationId, registrationSecret, apnsToken: APNS_TOKEN_A }),
  })
  if (reg.status !== 201) throw new Error(`fixture registration failed: ${reg.status} ${await reg.text()}`)
  if (opts.bind !== false) {
    const bind = await fetch(`${url}/v1/installations/${installationId}/webhook`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${registrationSecret}` },
      body: JSON.stringify({ endpointId: "whe_endpoint_test", signingSecret }),
    })
    if (bind.status !== 200) throw new Error(`fixture bind failed: ${bind.status} ${await bind.text()}`)
  }
  return { url, store, apns, logs, registrationSecret, signingSecret, installationId }
}

async function postWebhook(f: Fixture, rawBody: string, headers: Record<string, string>): Promise<Response> {
  return fetch(`${f.url}/webhooks/qca/${f.installationId}`, { method: "POST", headers, body: rawBody })
}

function webhookHeaders(f: Fixture, webhookId: string, rawBody: string, timestamp = Math.floor(Date.now() / 1000)): Record<string, string> {
  return {
    "content-type": "application/json",
    "webhook-id": webhookId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": sign(f.signingSecret, webhookId, timestamp, rawBody),
  }
}

function dbBytes(store: RelayStore): Buffer {
  return readFileSync(store.path)
}

function expectAbsent(haystack: string | Buffer, needles: string[]): void {
  const text = typeof haystack === "string" ? haystack : haystack.toString("latin1")
  for (const needle of needles) {
    expect(needle.length).toBeGreaterThan(0)
    expect(text).not.toContain(needle)
  }
}

describe("relay store", () => {
  test("the registration secret is stored only as a hash and verifies timing-safely", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    expect(store.verifySecret(INSTALLATION_ID, REGISTRATION_SECRET)).toBe(true)
    expect(store.verifySecret(INSTALLATION_ID, "wrong-secret")).toBe(false)
    expect(store.verifySecret("inst_missing", REGISTRATION_SECRET)).toBe(false)
    const raw = dbBytes(store)
    expectAbsent(raw, [REGISTRATION_SECRET, Buffer.from(REGISTRATION_SECRET).toString("base64")])
    const db = new Database(store.path, { readonly: true })
    const row = db.query("SELECT secret_hash FROM installations WHERE id = ?").get(INSTALLATION_ID) as { secret_hash: string }
    expect(row.secret_hash).toBe(hashRegistrationSecret(REGISTRATION_SECRET))
    expect(row.secret_hash).not.toBe(REGISTRATION_SECRET)
    db.close()
  })

  test("APNs token rotation replaces the previous token", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    store.setApnsToken(INSTALLATION_ID, APNS_TOKEN_A)
    expect(store.getApnsToken(INSTALLATION_ID)).toBe(APNS_TOKEN_A)
    store.setApnsToken(INSTALLATION_ID, APNS_TOKEN_B)
    expect(store.getApnsToken(INSTALLATION_ID)).toBe(APNS_TOKEN_B)
    store.clearApnsToken(INSTALLATION_ID)
    expect(store.getApnsToken(INSTALLATION_ID)).toBeNull()
  })

  test("the webhook signing secret is AES-GCM encrypted at rest and round-trips across restart", () => {
    const path = join(tempDir(), "relay.sqlite")
    const store = new RelayStore(path, ENC_KEY)
    stores.push(store)
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    store.setWebhookBinding(INSTALLATION_ID, "whe_endpoint_test", SIGNING_SECRET)
    expect(store.getWebhookBinding(INSTALLATION_ID)).toEqual({ endpointId: "whe_endpoint_test", signingSecret: SIGNING_SECRET })
    const secretBytes = SIGNING_SECRET.slice("whsec_".length)
    expectAbsent(dbBytes(store), [SIGNING_SECRET, secretBytes])
    store.close()
    const reopened = new RelayStore(path, ENC_KEY)
    stores.push(reopened)
    expect(reopened.getWebhookBinding(INSTALLATION_ID)?.signingSecret).toBe(SIGNING_SECRET)
    const wrongKey = new RelayStore(path, randomBytes(32))
    stores.push(wrongKey)
    expect(() => wrongKey.getWebhookBinding(INSTALLATION_ID)).toThrow(/key/i)
  })

  test("a duplicate Webhook-ID is detected and a fresh one is not", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    expect(store.markDelivered("whe_1", INSTALLATION_ID)).toBe(true)
    expect(store.markDelivered("whe_1", INSTALLATION_ID)).toBe(false)
    expect(store.markDelivered("whe_2", INSTALLATION_ID)).toBe(true)
  })

  test("unmarkDelivered releases a claim so the same Webhook-ID can be processed again", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    expect(store.markDelivered("whe_release", INSTALLATION_ID)).toBe(true)
    expect(store.markDelivered("whe_release", INSTALLATION_ID)).toBe(false)
    store.unmarkDelivered("whe_release")
    expect(store.hasDelivered("whe_release")).toBe(false)
    expect(store.markDelivered("whe_release", INSTALLATION_ID)).toBe(true)
  })

  test("pruneDeliveries removes only dedupe rows older than the cutoff", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    store.markDelivered("whe_old", INSTALLATION_ID)
    store.markDelivered("whe_new", INSTALLATION_ID)
    const db = new Database(store.path)
    db.query("UPDATE deliveries SET received_at = ? WHERE webhook_id = ?").run(Date.now() - 10_000, "whe_old")
    db.close()
    expect(store.pruneDeliveries(Date.now() - 5_000)).toBe(1)
    expect(store.hasDelivered("whe_old")).toBe(false)
    expect(store.hasDelivered("whe_new")).toBe(true)
  })

  test("an out-of-order session event never overwrites newer state", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    expect(store.applySessionEvent(INSTALLATION_ID, "sess_1", "session.status_idled", 2_000)).toBe("applied")
    expect(store.applySessionEvent(INSTALLATION_ID, "sess_1", "session.status_terminated", 1_000)).toBe("stale")
    expect(store.getSessionState(INSTALLATION_ID, "sess_1")).toEqual({ eventType: "session.status_idled", eventTimeMs: 2_000 })
    expect(store.applySessionEvent(INSTALLATION_ID, "sess_1", "session.status_terminated", 3_000)).toBe("applied")
    expect(store.getSessionState(INSTALLATION_ID, "sess_1")?.eventType).toBe("session.status_terminated")
  })

  test("deleting an installation removes its binding, deliveries, session state and token", () => {
    const store = makeStore()
    store.createInstallation(INSTALLATION_ID, REGISTRATION_SECRET)
    store.setApnsToken(INSTALLATION_ID, APNS_TOKEN_A)
    store.setWebhookBinding(INSTALLATION_ID, "whe_endpoint_test", SIGNING_SECRET)
    store.markDelivered("whe_1", INSTALLATION_ID)
    store.applySessionEvent(INSTALLATION_ID, "sess_1", "session.status_idled", 1_000)
    store.deleteInstallation(INSTALLATION_ID)
    expect(store.hasInstallation(INSTALLATION_ID)).toBe(false)
    expect(store.getApnsToken(INSTALLATION_ID)).toBeNull()
    expect(store.getWebhookBinding(INSTALLATION_ID)).toBeNull()
    expect(store.getSessionState(INSTALLATION_ID, "sess_1")).toBeNull()
    expect(store.markDelivered("whe_1", INSTALLATION_ID)).toBe(true) // dedupe rows were cleaned
    expectAbsent(dbBytes(store), [SIGNING_SECRET.slice("whsec_".length), APNS_TOKEN_A])
  })
})

describe("webhook signature verification", () => {
  const now = 1_800_000_000
  const body = eventBody("session.status_idled", "sess_1", new Date(now * 1000).toISOString())
  const base = { signingSecret: SIGNING_SECRET, webhookId: "whe_x", timestamp: String(now), rawBody: body, nowSeconds: now }

  test("a valid v1 signature over the exact raw body passes", () => {
    const signatureHeader = sign(SIGNING_SECRET, "whe_x", now, body)
    expect(verifyWebhookSignature({ ...base, signatureHeader })).toEqual({ ok: true })
  })

  test("one valid signature among several space-separated v1 entries passes", () => {
    const good = sign(SIGNING_SECRET, "whe_x", now, body)
    const bad = `v1,${Buffer.from("not-a-signature").toString("base64")}`
    expect(verifyWebhookSignature({ ...base, signatureHeader: `${bad} ${good}` })).toEqual({ ok: true })
  })

  test("a wrong signature is rejected", () => {
    const header = sign(SIGNING_SECRET, "whe_x", now, body).slice(0, -4) + "AAAA"
    const result = verifyWebhookSignature({ ...base, signatureHeader: header })
    expect(result.ok).toBe(false)
  })

  test("a signature over a different raw body is rejected, even for whitespace-only changes", () => {
    const header = sign(SIGNING_SECRET, "whe_x", now, body)
    expect(verifyWebhookSignature({ ...base, signatureHeader: header, rawBody: `${body} ` }).ok).toBe(false)
    expect(verifyWebhookSignature({ ...base, signatureHeader: header, rawBody: body.replace("sess_1", "sess_2") }).ok).toBe(false)
  })

  test("a signature made with a different webhook id or timestamp is rejected", () => {
    expect(verifyWebhookSignature({ ...base, signatureHeader: sign(SIGNING_SECRET, "whe_other", now, body) }).ok).toBe(false)
    expect(verifyWebhookSignature({ ...base, signatureHeader: sign(SIGNING_SECRET, "whe_x", now - 1, body) }).ok).toBe(false)
  })

  test("timestamps outside ±300 seconds are rejected; inside are accepted", () => {
    for (const drift of [-301, 301]) {
      const ts = now + drift
      const result = verifyWebhookSignature({ ...base, timestamp: String(ts), signatureHeader: sign(SIGNING_SECRET, "whe_x", ts, body) })
      expect(result.ok).toBe(false)
    }
    for (const drift of [-300, 0, 300]) {
      const ts = now + drift
      expect(verifyWebhookSignature({ ...base, timestamp: String(ts), signatureHeader: sign(SIGNING_SECRET, "whe_x", ts, body) })).toEqual({ ok: true })
    }
  })

  test("a malformed signing secret or signature header is rejected with a reason", () => {
    const header = sign(SIGNING_SECRET, "whe_x", now, body)
    const noPrefix = verifyWebhookSignature({ ...base, signingSecret: SIGNING_SECRET.slice("whsec_".length), signatureHeader: header })
    expect(noPrefix.ok).toBe(false)
    const noV1 = verifyWebhookSignature({ ...base, signatureHeader: header.replace("v1,", "v2,") })
    expect(noV1.ok).toBe(false)
    const empty = verifyWebhookSignature({ ...base, signatureHeader: "" })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.reason.length).toBeGreaterThan(0)
  })
})

describe("relay HTTP surface", () => {
  test("registration rejects weak secrets and ids with an actionable reason, and never echoes the secret", async () => {
    const f = await makeFixture({ bind: false })
    const weak = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: INSTALLATION_ID, registrationSecret: "short" }),
    })
    expect(weak.status).toBe(400)
    expect(await weak.text()).toMatch(/registrationSecret/)
    const weakId = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: "abc", registrationSecret: REGISTRATION_SECRET }),
    })
    expect(weakId.status).toBe(400)
    const ok = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: `inst_${randomBytes(16).toString("hex")}`, registrationSecret: randomBytes(32).toString("base64url") }),
    })
    expect(ok.status).toBe(201)
    expectAbsent(await ok.text(), [REGISTRATION_SECRET])
    const duplicate = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: INSTALLATION_ID, registrationSecret: REGISTRATION_SECRET }),
    })
    expect(duplicate.status).toBe(409)
  })

  test("token updates require the registration secret as a Bearer token", async () => {
    const f = await makeFixture()
    const path = `${f.url}/v1/installations/${f.installationId}/token`
    const body = JSON.stringify({ apnsToken: APNS_TOKEN_B })
    const anonymous = await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body })
    expect(anonymous.status).toBe(401)
    const wrong = await fetch(path, { method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body })
    expect(wrong.status).toBe(401)
    const right = await fetch(path, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` }, body })
    expect(right.status).toBe(200)
    expect(f.store.getApnsToken(f.installationId)).toBe(APNS_TOKEN_B)
    expectAbsent(f.logs.join("\n"), [f.registrationSecret, APNS_TOKEN_B])
  })

  test("a rotated token receives subsequent notifications", async () => {
    const f = await makeFixture()
    await fetch(`${f.url}/v1/installations/${f.installationId}/token`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
      body: JSON.stringify({ apnsToken: APNS_TOKEN_B }),
    })
    const body = eventBody("session.status_idled", "sess_rotate", new Date().toISOString())
    const res = await postWebhook(f, body, webhookHeaders(f, "whe_rotate", body))
    expect(res.status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    expect(f.apns.sent[0]?.token).toBe(APNS_TOKEN_B)
  })

  test("webhook binding requires auth and a well-formed whsec_ signing secret", async () => {
    const f = await makeFixture({ bind: false })
    const path = `${f.url}/v1/installations/${f.installationId}/webhook`
    const body = JSON.stringify({ endpointId: "whe_endpoint_test", signingSecret: SIGNING_SECRET })
    expect((await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body })).status).toBe(401)
    const malformed = await fetch(path, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
      body: JSON.stringify({ endpointId: "whe_endpoint_test", signingSecret: "not-a-webhook-secret" }),
    })
    expect(malformed.status).toBe(400)
    const ok = await fetch(path, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` }, body })
    expect(ok.status).toBe(200)
    expectAbsent(await ok.text(), [SIGNING_SECRET])
    expect(f.store.getWebhookBinding(f.installationId)?.signingSecret).toBe(SIGNING_SECRET)
    expectAbsent(dbBytes(f.store), [SIGNING_SECRET.slice("whsec_".length)])
    expectAbsent(f.logs.join("\n"), [SIGNING_SECRET, f.registrationSecret])
  })

  test("a verified session.status_idled delivery pushes one neutral, opaque notification", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_ok", new Date().toISOString())
    const res = await postWebhook(f, body, webhookHeaders(f, "whe_ok", body))
    expect(res.status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    const push = f.apns.sent[0]
    expect(push?.token).toBe(APNS_TOKEN_A)
    expect(push?.payload.aps.alert).toBe(NEUTRAL_ALERT)
    expect(push?.payload.sessionId).toBe("sess_ok")
    expect(push?.payload.eventType).toBe("session.status_idled")
    expect(Object.keys(push?.payload ?? {}).sort()).toEqual(["aps", "eventType", "sessionId"])
  })

  test("session.status_terminated and webhook.test are handled; other types are acknowledged without a push", async () => {
    const f = await makeFixture()
    const terminated = eventBody("session.status_terminated", "sess_term", new Date().toISOString())
    expect((await postWebhook(f, terminated, webhookHeaders(f, "whe_term", terminated))).status).toBe(200)
    const testEvent = JSON.stringify({ type: "webhook.test", id: "whe_test", created_at: new Date().toISOString(), data: { type: "webhook.test" } })
    expect((await postWebhook(f, testEvent, webhookHeaders(f, "whe_test", testEvent))).status).toBe(200)
    const running = eventBody("session.status_running", "sess_run", new Date().toISOString(), { preview: BODY_MARKER })
    expect((await postWebhook(f, running, webhookHeaders(f, "whe_run", running))).status).toBe(200)
    expect(f.apns.sent.length).toBe(2)
    expect(f.apns.sent.map((s) => s.payload.eventType).sort()).toEqual(["session.status_terminated", "webhook.test"])
    expectAbsent(dbBytes(f.store), [BODY_MARKER])
  })

  test("an invalid signature is rejected with 401 and pushes nothing", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_bad", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_bad", body)
    headers["webhook-signature"] = `v1,${Buffer.from("forged").toString("base64")}`
    const res = await postWebhook(f, body, headers)
    expect(res.status).toBe(401)
    expect(f.apns.sent.length).toBe(0)
  })

  test("a stale timestamp is rejected with 401", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_old", new Date().toISOString())
    const ts = Math.floor(Date.now() / 1000) - 400
    const res = await postWebhook(f, body, webhookHeaders(f, "whe_old", body, ts))
    expect(res.status).toBe(401)
    expect(f.apns.sent.length).toBe(0)
  })

  test("a duplicate Webhook-ID is acknowledged without repeating the push", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_dup", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_dup", body)
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
  })

  test("an out-of-order delivery does not overwrite newer state and does not push", async () => {
    const f = await makeFixture()
    const newer = eventBody("session.status_terminated", "sess_order", new Date(Date.now()).toISOString())
    expect((await postWebhook(f, newer, webhookHeaders(f, "whe_newer", newer))).status).toBe(200)
    const older = eventBody("session.status_idled", "sess_order", new Date(Date.now() - 60_000).toISOString())
    expect((await postWebhook(f, older, webhookHeaders(f, "whe_older", older))).status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    expect(f.store.getSessionState(f.installationId, "sess_order")?.eventType).toBe("session.status_terminated")
  })

  test("a retryable APNs failure answers non-2xx, retries, records a sanitized diagnostic, and a later redelivery succeeds", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_fail", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_fail", body)
    f.apns.failNext(3)
    const failed = await postWebhook(f, body, headers)
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(f.apns.sent.length).toBe(0)
    const diagnostics = f.store.diagnostics()
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(diagnostics[0]?.kind).toBe("apns_failure")
    // The redelivery with the same Webhook-ID is processed again and succeeds exactly once.
    const retried = await postWebhook(f, body, headers)
    expect(retried.status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    expectAbsent(JSON.stringify(diagnostics), [APNS_TOKEN_A, f.registrationSecret, SIGNING_SECRET])
    expectAbsent(f.logs.join("\n"), [APNS_TOKEN_A, f.registrationSecret, SIGNING_SECRET, BODY_MARKER])
  })

  test("a permanently invalid device token is cleared and diagnosed without endless retries", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_gone", new Date().toISOString())
    f.apns.failNext(1, { ok: false, reason: "Unregistered", retryable: false, invalidToken: true })
    const res = await postWebhook(f, body, webhookHeaders(f, "whe_gone", body))
    expect(res.status).toBe(200)
    expect(f.store.getApnsToken(f.installationId)).toBeNull()
    expect(f.store.diagnostics().some((d) => d.kind === "apns_token_invalid")).toBe(true)
    expectAbsent(JSON.stringify(f.store.diagnostics()), [APNS_TOKEN_A])
  })

  test("a webhook for an installation without a bound endpoint is refused with an actionable reason", async () => {
    const f = await makeFixture({ bind: false })
    const body = eventBody("session.status_idled", "sess_unbound", new Date().toISOString())
    const res = await postWebhook(f, body, webhookHeaders(f, "whe_unbound", body))
    expect(res.status).toBe(409)
    expect(await res.text()).toMatch(/webhook/i)
    expect(f.apns.sent.length).toBe(0)
  })

  test("an unknown installation gets 404 on webhook and authenticated routes", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_x", new Date().toISOString())
    const res = await fetch(`${f.url}/webhooks/qca/inst_unknown`, { method: "POST", headers: webhookHeaders(f, "whe_unknown", body), body })
    expect(res.status).toBe(404)
    const token = await fetch(`${f.url}/v1/installations/inst_unknown/token`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
      body: JSON.stringify({ apnsToken: APNS_TOKEN_B }),
    })
    expect(token.status).toBe(404)
  })

  test("deleting an installation cleans up everything and later deliveries are refused", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_del", new Date().toISOString())
    expect((await postWebhook(f, body, webhookHeaders(f, "whe_del", body))).status).toBe(200)
    const del = await fetch(`${f.url}/v1/installations/${f.installationId}`, {
      method: "DELETE", headers: { authorization: `Bearer ${f.registrationSecret}` },
    })
    expect(del.status).toBe(204)
    expect(f.store.hasInstallation(f.installationId)).toBe(false)
    expect((await postWebhook(f, body, webhookHeaders(f, "whe_del2", body))).status).toBe(404)
    const update = await fetch(`${f.url}/v1/installations/${f.installationId}/token`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
      body: JSON.stringify({ apnsToken: APNS_TOKEN_B }),
    })
    expect(update.status).toBe(404)
    expectAbsent(dbBytes(f.store), [SIGNING_SECRET.slice("whsec_".length), APNS_TOKEN_A, REGISTRATION_SECRET])
  })

  test("no PAT or conversation body reaches storage, logs, pushes or health", async () => {
    const f = await makeFixture()
    const handled = eventBody("session.status_idled", "sess_leak", new Date().toISOString(), {
      preview: BODY_MARKER, authorization: `Bearer ${PAT_MARKER}`, message: { text: BODY_MARKER },
    })
    expect((await postWebhook(f, handled, webhookHeaders(f, "whe_leak", handled))).status).toBe(200)
    const ignored = eventBody("agent.message", "sess_leak", new Date().toISOString(), { text: BODY_MARKER, pat: PAT_MARKER })
    expect((await postWebhook(f, ignored, webhookHeaders(f, "whe_leak2", ignored))).status).toBe(200)
    const health = await fetch(`${f.url}/health`)
    expect(health.status).toBe(200)
    const healthText = await health.text()
    // The device token is the delivery address (stored by design); PATs, bodies and secrets must never appear.
    expectAbsent(dbBytes(f.store), [PAT_MARKER, BODY_MARKER, REGISTRATION_SECRET, SIGNING_SECRET, SIGNING_SECRET.slice("whsec_".length)])
    expectAbsent(f.logs.join("\n"), [PAT_MARKER, BODY_MARKER, REGISTRATION_SECRET, SIGNING_SECRET, APNS_TOKEN_A])
    expectAbsent(JSON.stringify(f.apns.sent.map((s) => s.payload)), [PAT_MARKER, BODY_MARKER, REGISTRATION_SECRET, SIGNING_SECRET, APNS_TOKEN_A])
    expectAbsent(healthText, [PAT_MARKER, BODY_MARKER, REGISTRATION_SECRET, SIGNING_SECRET, APNS_TOKEN_A])
    const healthJson = JSON.parse(healthText) as Record<string, unknown>
    expect(healthJson["ok"]).toBe(true)
    expect(typeof healthJson["installations"]).toBe("number")
  })

  test("without allowInsecure, plain-HTTP requests are refused", async () => {
    const store = makeStore()
    const apns = fakeApns()
    const handle = startRelayServer({ store, apns: apns.sender, port: 0, allowInsecure: false })
    servers.push(handle)
    const res = await fetch(`${handle.url}/health`)
    expect(res.status).toBe(403)
    expect(await res.text()).toMatch(/TLS/i)
  })

  test("concurrent deliveries of the same Webhook-ID push exactly once", async () => {
    const f = await makeFixture()
    f.apns.hold(40) // a real in-flight window: every request passes verification before any push settles
    const body = eventBody("session.status_idled", "sess_race", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_race", body)
    const responses = await Promise.all(Array.from({ length: 5 }, () => postWebhook(f, body, headers)))
    for (const res of responses) expect(res.status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
    // and the claim survives: a later redelivery is still a duplicate
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
  })

  test("a retryable failure releases the claim so a later redelivery still succeeds exactly once", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_race_fail", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_race_fail", body)
    f.apns.failNext(3) // the claim holder exhausts its retries and must release the claim
    const release = f.apns.gate()
    const sending = f.apns.sending()
    const first = postWebhook(f, body, headers)
    await sending // the first request now holds the claim inside its in-flight send
    const second = await postWebhook(f, body, headers)
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ duplicate: true })
    release()
    expect((await first).status).toBe(502)
    expect(f.apns.sent.length).toBe(0)
    const retried = await postWebhook(f, body, headers)
    expect(retried.status).toBe(200)
    expect(f.apns.sent.length).toBe(1)
  })

  test("an invalidToken acknowledgement is terminal: token rotation plus same-ID redelivery never double-pushes", async () => {
    const f = await makeFixture()
    const body = eventBody("session.status_idled", "sess_inv", new Date().toISOString())
    const headers = webhookHeaders(f, "whe_inv", body)
    f.apns.failNext(1, { ok: false, reason: "Unregistered", retryable: false, invalidToken: true })
    const first = await postWebhook(f, body, headers)
    expect(first.status).toBe(200)
    expect(f.store.getApnsToken(f.installationId)).toBeNull()
    const rotate = await fetch(`${f.url}/v1/installations/${f.installationId}/token`, {
      method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
      body: JSON.stringify({ apnsToken: APNS_TOKEN_B }),
    })
    expect(rotate.status).toBe(200)
    const again = await postWebhook(f, body, headers)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ duplicate: true })
    expect(f.apns.sent.length).toBe(0)
    // a genuinely new event reaches the rotated token
    const fresh = eventBody("session.status_idled", "sess_inv2", new Date().toISOString())
    expect((await postWebhook(f, fresh, webhookHeaders(f, "whe_inv2", fresh))).status).toBe(200)
    expect(f.apns.sent.map((s) => s.token)).toEqual([APNS_TOKEN_B])
  })

  test("oversized bodies are refused with 413 at the server and in the fetch handler itself", async () => {
    const f = await makeFixture()
    const big = "x".repeat(256 * 1024)
    const viaServer = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" }, body: big,
    })
    expect(viaServer.status).toBe(413)
    // Without Bun.serve in front (direct fetch handler), readJson must enforce the same limit.
    const direct = createRelayFetch({ store: f.store, apns: f.apns.sender, allowInsecure: true })
    const viaReadJson = await direct(new Request("http://relay.local/v1/installations", {
      method: "POST", headers: { "content-type": "application/json" }, body: big,
    }))
    expect(viaReadJson.status).toBe(413)
    const viaWebhook = await direct(new Request(`http://relay.local/webhooks/qca/${f.installationId}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: big,
    }))
    expect(viaWebhook.status).toBe(413)
    expect(f.apns.sent.length).toBe(0)
  })

  test("registration is rate-limited per IP", async () => {
    const f = await makeFixture({ bind: false, deps: { rateLimit: { registrations: 1 } } })
    const res = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: `inst_${randomBytes(16).toString("hex")}`, registrationSecret: randomBytes(32).toString("base64url") }),
    })
    expect(res.status).toBe(429)
    expect(await res.text()).toMatch(/retry|later|rate/i)
  })

  test("failed authentications are rate-limited per IP", async () => {
    const f = await makeFixture({ deps: { rateLimit: { authFailures: 2 } } })
    const path = `${f.url}/v1/installations/${f.installationId}/token`
    const body = JSON.stringify({ apnsToken: APNS_TOKEN_B })
    const attempt = () => fetch(path, { method: "PUT", headers: { "content-type": "application/json", authorization: "Bearer wrong" }, body })
    expect((await attempt()).status).toBe(401)
    expect((await attempt()).status).toBe(401)
    expect((await attempt()).status).toBe(429)
  })

  // A real Bun.serve listener behind a simulated trusted TLS proxy: every request carries
  // X-Forwarded-Proto: https, the socket address is always 127.0.0.1, and only XFF varies.
  function proxiedRegistration(rateLimit: NonNullable<RelayDeps["rateLimit"]>): { register: (forwardedFor?: string) => Promise<Response> } {
    const handle = startRelayServer({
      store: makeStore(), apns: fakeApns().sender, port: 0, trustedProxy: true, rateLimit, log: () => {},
    })
    servers.push(handle)
    const register = (forwardedFor?: string): Promise<Response> => fetch(`${handle.url}/v1/installations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        ...(forwardedFor !== undefined ? { "x-forwarded-for": forwardedFor } : {}),
      },
      body: JSON.stringify({
        installationId: `inst_${randomBytes(16).toString("hex")}`,
        registrationSecret: randomBytes(32).toString("base64url"),
      }),
    })
    return { register }
  }

  test("behind a trusted proxy, distinct X-Forwarded-For clients get separate registration limits", async () => {
    const { register } = proxiedRegistration({ registrations: 1 })
    expect((await register("203.0.113.10")).status).toBe(201)
    // Same socket (the proxy), different forwarded clients: must not share the proxy's bucket.
    expect((await register("203.0.113.11")).status).toBe(201)
    // A proxy chain keys on the leftmost entry, not the whole header value.
    expect((await register("203.0.113.12, 10.0.0.1")).status).toBe(201)
    // The leftmost *valid* IP wins even when a junk entry precedes it.
    expect((await register("unknown, 203.0.113.13")).status).toBe(201)
  })

  test("behind a trusted proxy, the same X-Forwarded-For client over the limit is refused", async () => {
    const { register } = proxiedRegistration({ registrations: 2 })
    expect((await register()).status).toBe(201) // the socket client spends one slot of its own bucket
    expect((await register("203.0.113.10")).status).toBe(201)
    expect((await register("203.0.113.10")).status).toBe(201)
    const denied = await register("203.0.113.10")
    expect(denied.status).toBe(429)
    expect(await denied.text()).toMatch(/retry|later|rate/i)
    // Appending a different proxy hop does not mint a fresh identity for the same client.
    expect((await register("203.0.113.10, 10.0.0.9")).status).toBe(429)
  })

  test("behind a trusted proxy, missing or invalid X-Forwarded-For falls back to the socket address", async () => {
    const { register } = proxiedRegistration({ registrations: 1 })
    expect((await register("203.0.113.20")).status).toBe(201) // forwarded client has its own bucket
    expect((await register()).status).toBe(201) // socket bucket is still free
    expect((await register()).status).toBe(429) // socket client over its limit
    expect((await register("unknown")).status).toBe(429) // junk XFF is not a new identity
    expect((await register("")).status).toBe(429) // empty XFF falls back too
    expect((await register("203.0.113.20")).status).toBe(429) // forwarded client still limited separately
  })

  test("the total installation count is capped", async () => {
    const f = await makeFixture({ bind: false, deps: { maxInstallations: 1 } })
    const res = await fetch(`${f.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: `inst_${randomBytes(16).toString("hex")}`, registrationSecret: randomBytes(32).toString("base64url") }),
    })
    expect(res.status).toBe(503)
    expect(await res.text()).toMatch(/limit|capacity/i)
  })

  test("expired dedupe rows are pruned so very old Webhook-IDs do not accumulate forever", async () => {
    const f = await makeFixture({ deps: { deliveryTtlMs: 0, pruneIntervalMs: 0 } })
    // webhook.test carries no session state, so only the dedupe claim can suppress the second push.
    const body = eventBody("webhook.test", null, new Date().toISOString())
    const headers = webhookHeaders(f, "whe_ttl", body)
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    await Bun.sleep(5)
    expect((await postWebhook(f, body, headers)).status).toBe(200)
    expect(f.apns.sent.length).toBe(2) // the claim expired between deliveries
    expect(f.store.hasDelivered("whe_ttl")).toBe(true) // the fresh claim is kept
  })

  test("a whsec_ secret with non-base64 garbage or non-canonical padding is rejected", async () => {
    const f = await makeFixture({ bind: false })
    const path = `${f.url}/v1/installations/${f.installationId}/webhook`
    // Lenient Buffer.from decoding ignores '!' and still yields >= 16 bytes; strict validation must refuse it.
    const junk = `whsec_${"A".repeat(8)}!${"A".repeat(23)}`
    const truncated = SIGNING_SECRET.slice(0, -1) // valid alphabet but length % 4 !== 0
    for (const signingSecret of [junk, truncated]) {
      const res = await fetch(path, {
        method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${f.registrationSecret}` },
        body: JSON.stringify({ endpointId: "whe_endpoint_test", signingSecret }),
      })
      expect(res.status).toBe(400)
      const now = Math.floor(Date.now() / 1000)
      expect(verifyWebhookSignature({
        signingSecret, webhookId: "whe_x", timestamp: String(now), nowSeconds: now,
        signatureHeader: sign(signingSecret, "whe_x", now, "{}"), rawBody: "{}",
      }).ok).toBe(false)
    }
    expect(f.store.getWebhookBinding(f.installationId)).toBeNull()
  })

  test("an absurdly future created_at cannot pin session state as newest forever", async () => {
    const f = await makeFixture()
    const future = eventBody("session.status_idled", "sess_future", "9999-12-31T23:59:59.000Z")
    expect((await postWebhook(f, future, webhookHeaders(f, "whe_future", future))).status).toBe(200)
    await Bun.sleep(2) // the clamped event stored arrival time; the next event must be strictly newer
    const normal = eventBody("session.status_terminated", "sess_future", new Date().toISOString())
    expect((await postWebhook(f, normal, webhookHeaders(f, "whe_after_future", normal))).status).toBe(200)
    expect(f.apns.sent.length).toBe(2)
    expect(f.store.getSessionState(f.installationId, "sess_future")?.eventType).toBe("session.status_terminated")
  })

  test("the catch-all logs a sanitized error category, never the error message", async () => {
    const store = makeStore()
    const logs: string[] = []
    store.countInstallations = () => { throw new Error(`boom ${PAT_MARKER} ${REGISTRATION_SECRET}`) }
    const direct = createRelayFetch({ store, apns: fakeApns().sender, allowInsecure: true, log: (line) => logs.push(line) })
    const res = await direct(new Request("http://relay.local/health"))
    expect(res.status).toBe(500)
    expect(logs.join("\n")).toMatch(/internal relay error \(.*Error.*\)/)
    expectAbsent(logs.join("\n"), [PAT_MARKER, REGISTRATION_SECRET])
    expectAbsent(await res.text(), [PAT_MARKER, REGISTRATION_SECRET])
  })

  test("health reports real APNs token state instead of a hardcoded string", async () => {
    const f = await makeFixture()
    const before = await (await fetch(`${f.url}/health`)).json() as { apns: { registeredTokens: number; recentTokenInvalid: number } }
    expect(before.apns.registeredTokens).toBe(1)
    expect(before.apns.recentTokenInvalid).toBe(0)
    const body = eventBody("session.status_idled", "sess_health", new Date().toISOString())
    f.apns.failNext(1, { ok: false, reason: "Unregistered", retryable: false, invalidToken: true })
    expect((await postWebhook(f, body, webhookHeaders(f, "whe_health", body))).status).toBe(200)
    const after = await (await fetch(`${f.url}/health`)).json() as { apns: { registeredTokens: number; recentTokenInvalid: number } }
    expect(after.apns.registeredTokens).toBe(0)
    expect(after.apns.recentTokenInvalid).toBeGreaterThanOrEqual(1)
  })
})

describe("APNs", () => {
  test("the provider JWT is ES256 with kid/iss/iat and verifies against the public key", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const iat = 1_700_000_000
    const jwt = createProviderJwt({ privateKeyPem: pem, teamId: "TEAM123456", keyId: "KEY1234567", bundleId: "com.flybots.qca", sandbox: true }, iat)
    const parts = jwt.split(".")
    expect(parts.length).toBe(3)
    const header = JSON.parse(Buffer.from(parts[0] ?? "", "base64url").toString()) as Record<string, unknown>
    const claims = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString()) as Record<string, unknown>
    expect(header["alg"]).toBe("ES256")
    expect(header["kid"]).toBe("KEY1234567")
    expect(claims["iss"]).toBe("TEAM123456")
    expect(claims["iat"]).toBe(iat)
    const verified = cryptoVerify(
      "sha256", Buffer.from(`${parts[0]}.${parts[1]}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(parts[2] ?? "", "base64url"),
    )
    expect(verified).toBe(true)
    expect(Buffer.from(parts[2] ?? "", "base64url").length).toBe(64) // raw r||s, not DER
  })

  test("the notification payload is neutral and carries only opaque routing fields", () => {
    const payload = buildPayload("sess_abc", "session.status_idled")
    expect(payload.aps.alert).toBe("Agent update — open Flybots to review.")
    expect(payload.sessionId).toBe("sess_abc")
    expect(payload.eventType).toBe("session.status_idled")
    expectAbsent(JSON.stringify(payload), ["pat_", "Bearer"])
    expect(buildPayload(null, "webhook.test").sessionId).toBeNull()
  })

  test("sendWithRetry retries retryable failures and stops on success or permanent failure", async () => {
    const sent: string[] = []
    let calls = 0
    const flaky: ApnsSender = {
      async send(token) {
        calls++
        if (calls < 3) return { ok: false, reason: "UpstreamTimeout", retryable: true }
        sent.push(token)
        return { ok: true }
      },
    }
    const ok = await sendWithRetry(flaky, "tok", buildPayload("sess_1", "session.status_idled"), { attempts: 3, delayMs: 1 })
    expect(ok).toEqual({ ok: true })
    expect(calls).toBe(3)
    calls = 0
    const permanent: ApnsSender = { async send() { calls++; return { ok: false, reason: "BadDeviceToken", retryable: false } } }
    const failed = await sendWithRetry(permanent, "tok", buildPayload(null, "webhook.test"), { attempts: 3, delayMs: 1 })
    expect(failed.ok).toBe(false)
    expect(calls).toBe(1)
  })
})

describe("relay TLS", () => {
  test("direct TLS with a self-signed certificate serves HTTPS end to end", async () => {
    const dir = tempDir()
    const keyPath = join(dir, "key.pem")
    const certPath = join(dir, "cert.pem")
    const gen = Bun.spawnSync(
      ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=localhost"],
      { stdout: "pipe", stderr: "pipe" },
    )
    expect(gen.exitCode).toBe(0)
    const store = makeStore()
    const apns = fakeApns()
    const handle = startRelayServer({
      store, apns: apns.sender, port: 0,
      tls: { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") },
    })
    servers.push(handle)
    expect(handle.url.startsWith("https://")).toBe(true)
    const res = await fetch(`${handle.url}/health`, { tls: { rejectUnauthorized: false } } as RequestInit)
    expect(res.status).toBe(200)
    const health = await res.json() as { ok: boolean }
    expect(health.ok).toBe(true)
    // registration works over the TLS listener too
    const reg = await fetch(`${handle.url}/v1/installations`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ installationId: `inst_${randomBytes(16).toString("hex")}`, registrationSecret: randomBytes(32).toString("base64url") }),
      tls: { rejectUnauthorized: false },
    } as RequestInit)
    expect(reg.status).toBe(201)
  })

  test("a trusted proxy deployment accepts only requests forwarded as HTTPS", async () => {
    const store = makeStore()
    const apns = fakeApns()
    const handle = startRelayServer({ store, apns: apns.sender, port: 0, trustedProxy: true })
    servers.push(handle)
    const viaProxy = await fetch(`${handle.url}/health`, { headers: { "x-forwarded-proto": "https" } })
    expect(viaProxy.status).toBe(200)
    const direct = await fetch(`${handle.url}/health`)
    expect(direct.status).toBe(403)
    expect(await direct.text()).toMatch(/proxy/i)
    const plain = await fetch(`${handle.url}/health`, { headers: { "x-forwarded-proto": "http" } })
    expect(plain.status).toBe(403)
  })
})

describe("createApnsSender over a local HTTP/2 server", () => {
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const config = (origin: string, timeoutMs = 2_000): ApnsConfig => ({
    privateKeyPem: pem, teamId: "TEAM123456", keyId: "KEY1234567", bundleId: "com.flybots.qca", sandbox: true, origin, timeoutMs,
  })

  interface LocalApns {
    origin: string
    sessionCount: () => number
    killSessions: () => void
    close: () => Promise<void>
  }

  async function startApnsServer(handler: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => void): Promise<LocalApns> {
    const server = createHttp2Server()
    const sessions: Http2Session[] = []
    server.on("session", (session) => { sessions.push(session); session.on("error", () => { /* client may vanish */ }) })
    server.on("stream", handler)
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as { port: number }).port
    const killSessions = (): void => {
      for (const session of sessions) { try { session.destroy() } catch { /* gone */ } }
    }
    return {
      origin: `http://127.0.0.1:${port}`,
      sessionCount: () => sessions.length,
      killSessions,
      close: () => new Promise<void>((resolve) => {
        killSessions()
        server.close(() => resolve())
      }),
    }
  }

  test("a 200 response succeeds, carries the APNs contract headers, and reuses one connection per host", async () => {
    const seen: IncomingHttpHeaders[] = []
    const srv = await startApnsServer((stream, headers) => {
      seen.push(headers)
      stream.respond({ ":status": 200 })
      stream.end("{}")
    })
    try {
      const sender = createApnsSender(config(srv.origin))
      const first = await sender.send(APNS_TOKEN_A, buildPayload("sess_h2", "session.status_idled"))
      const second = await sender.send(APNS_TOKEN_A, buildPayload("sess_h2", "session.status_terminated"))
      expect(first).toEqual({ ok: true })
      expect(second).toEqual({ ok: true })
      expect(srv.sessionCount()).toBe(1) // one HTTP/2 connection, two streams
      expect(seen.length).toBe(2)
      expect(seen[0]?.[":path"]).toBe(`/3/device/${APNS_TOKEN_A}`)
      expect(seen[0]?.["apns-topic"]).toBe("com.flybots.qca")
      expect(seen[0]?.["apns-push-type"]).toBe("alert")
      expect(String(seen[0]?.["authorization"])).toMatch(/^bearer /)
    } finally { await srv.close() }
  })

  test("status codes map to reasons: invalidToken, 429 with Retry-After, 5xx, and non-JSON bodies", async () => {
    let mode: { status: number; body: string; retryAfter?: string } = { status: 400, body: JSON.stringify({ reason: "Unregistered" }) }
    const srv = await startApnsServer((stream) => {
      const headers: Record<string, string> = { ":status": String(mode.status) }
      if (mode.retryAfter !== undefined) headers["retry-after"] = mode.retryAfter
      stream.respond(headers)
      stream.end(mode.body)
    })
    try {
      const sender = createApnsSender(config(srv.origin))
      const payload = buildPayload("sess_map", "session.status_idled")
      const invalid = await sender.send(APNS_TOKEN_A, payload)
      expect(invalid).toEqual({ ok: false, reason: "Unregistered", retryable: false, invalidToken: true })
      mode = { status: 429, body: JSON.stringify({ reason: "TooManyRequests" }), retryAfter: "2" }
      const throttled = await sender.send(APNS_TOKEN_A, payload)
      expect(throttled).toMatchObject({ ok: false, reason: "TooManyRequests", retryable: true, retryAfterMs: 2_000 })
      mode = { status: 500, body: JSON.stringify({ reason: "InternalServerError" }) }
      expect(await sender.send(APNS_TOKEN_A, payload)).toMatchObject({ ok: false, reason: "InternalServerError", retryable: true })
      mode = { status: 503, body: "<html>unavailable</html>" }
      expect(await sender.send(APNS_TOKEN_A, payload)).toMatchObject({ ok: false, reason: "HttpStatus503", retryable: true })
      mode = { status: 403, body: JSON.stringify({ reason: "InvalidProviderToken" }) }
      expect(await sender.send(APNS_TOKEN_A, payload)).toMatchObject({ ok: false, reason: "InvalidProviderToken", retryable: false })
      expect(srv.sessionCount()).toBe(1) // all of it over the same reused connection
    } finally { await srv.close() }
  })

  test("sendWithRetry waits at least the 429 Retry-After delay before the next attempt", async () => {
    const srv = await startApnsServer((stream) => {
      stream.respond({ ":status": "429", "retry-after": "1" })
      stream.end(JSON.stringify({ reason: "TooManyRequests" }))
    })
    try {
      const sender = createApnsSender(config(srv.origin))
      const startedAt = Date.now()
      const result = await sendWithRetry(sender, APNS_TOKEN_A, buildPayload(null, "webhook.test"), { attempts: 2, delayMs: 1 })
      expect(result).toMatchObject({ ok: false, reason: "TooManyRequests", retryable: true })
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(950)
    } finally { await srv.close() }
  })

  test("a dropped connection is re-established on the next send", async () => {
    const srv = await startApnsServer((stream) => {
      stream.respond({ ":status": 200 })
      stream.end("{}")
    })
    try {
      const sender = createApnsSender(config(srv.origin))
      expect(await sender.send(APNS_TOKEN_A, buildPayload("sess_re", "session.status_idled"))).toEqual({ ok: true })
      srv.killSessions() // the server drops the connection after the first push
      await Bun.sleep(50) // let the destroyed session propagate
      let result = await sender.send(APNS_TOKEN_A, buildPayload("sess_re", "session.status_idled"))
      for (let i = 0; i < 10 && !result.ok; i++) { // close propagation can lag under load; the sender must recover
        await Bun.sleep(20)
        result = await sender.send(APNS_TOKEN_A, buildPayload("sess_re", "session.status_idled"))
      }
      expect(result).toEqual({ ok: true })
      expect(srv.sessionCount()).toBeGreaterThanOrEqual(2)
    } finally { await srv.close() }
  })

  test("an unresponsive server times out retryably and the sender still works afterwards", async () => {
    let respond = false
    const srv = await startApnsServer((stream) => {
      if (!respond) return // hold the stream open
      stream.respond({ ":status": 200 })
      stream.end("{}")
    })
    try {
      const sender = createApnsSender(config(srv.origin, 150))
      const timedOut = await sender.send(APNS_TOKEN_A, buildPayload("sess_to", "session.status_idled"))
      expect(timedOut).toMatchObject({ ok: false, reason: "Timeout", retryable: true })
      respond = true
      expect(await sender.send(APNS_TOKEN_A, buildPayload("sess_to", "session.status_idled"))).toEqual({ ok: true })
    } finally { await srv.close() }
  })

  test("a connection that cannot be established fails retryably without throwing", async () => {
    const srv = await startApnsServer((stream) => { stream.respond({ ":status": 200 }); stream.end("{}") })
    const origin = srv.origin
    await srv.close()
    const sender = createApnsSender(config(origin, 500))
    const result = await sender.send(APNS_TOKEN_A, buildPayload("sess_refused", "session.status_idled"))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.retryable).toBe(true)
      expect(result.reason).toMatch(/ConnectFailed|ConnectionError/)
    }
  })

  test("a malformed device token is refused locally without opening a connection", async () => {
    const srv = await startApnsServer((stream) => { stream.respond({ ":status": 200 }); stream.end("{}") })
    try {
      const sender = createApnsSender(config(srv.origin))
      const result = await sender.send("not-hex", buildPayload(null, "webhook.test"))
      expect(result).toEqual({ ok: false, reason: "BadDeviceToken", retryable: false, invalidToken: true })
      expect(srv.sessionCount()).toBe(0)
    } finally { await srv.close() }
  })
})

describe("relay configuration", () => {
  const p8 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString()

  function validEnv(dir: string): Record<string, string> {
    const p8Path = join(dir, "AuthKey.p8")
    writeFileSync(p8Path, p8)
    return {
      RELAY_ENCRYPTION_KEY: ENC_KEY.toString("base64"),
      RELAY_DB_PATH: join(dir, "relay.sqlite"),
      RELAY_PORT: "9911",
      RELAY_ALLOW_INSECURE: "1",
      APNS_P8_PATH: p8Path,
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_ID: "KEY1234567",
      APNS_BUNDLE_ID: "com.flybots.qca",
    }
  }

  test("a missing encryption key fails startup with an actionable message", () => {
    const env = validEnv(tempDir())
    delete env["RELAY_ENCRYPTION_KEY"]
    expect(() => loadRelayConfig(env)).toThrow(RelayConfigError)
    expect(() => loadRelayConfig(env)).toThrow(/RELAY_ENCRYPTION_KEY[\s\S]*openssl rand -base64 32/)
  })

  test("an encryption key that is not 32 bytes is refused", () => {
    const env = validEnv(tempDir())
    env["RELAY_ENCRYPTION_KEY"] = randomBytes(16).toString("base64")
    expect(() => loadRelayConfig(env)).toThrow(/32/)
  })

  test("missing APNs configuration fails startup naming every missing variable", () => {
    const env = validEnv(tempDir())
    delete env["APNS_P8_PATH"]
    delete env["APNS_TEAM_ID"]
    delete env["APNS_KEY_ID"]
    delete env["APNS_BUNDLE_ID"]
    let message = ""
    try { loadRelayConfig(env) } catch (error) { message = (error as Error).message }
    for (const name of ["APNS_P8_PATH", "APNS_TEAM_ID", "APNS_KEY_ID", "APNS_BUNDLE_ID"]) expect(message).toContain(name)
  })

  test("without TLS material and without the dev opt-in, startup is refused", () => {
    const env = validEnv(tempDir())
    delete env["RELAY_ALLOW_INSECURE"]
    expect(() => loadRelayConfig(env)).toThrow(/RELAY_TLS_CERT[\s\S]*RELAY_ALLOW_INSECURE/)
  })

  test("a complete environment parses into a usable config", () => {
    const env = validEnv(tempDir())
    const config = loadRelayConfig(env)
    expect(config.port).toBe(9911)
    expect(Buffer.from(config.encryptionKey).equals(ENC_KEY)).toBe(true)
    expect(config.apns.teamId).toBe("TEAM123456")
    expect(config.apns.keyId).toBe("KEY1234567")
    expect(config.apns.bundleId).toBe("com.flybots.qca")
    expect(config.apns.privateKeyPem).toContain("BEGIN PRIVATE KEY")
    expect(config.allowInsecure).toBe(true)
    expect(config.tls).toBeNull()
  })

  test("RELAY_TRUSTED_PROXY=1 allows startup without local TLS material, explicitly", () => {
    const env = validEnv(tempDir())
    delete env["RELAY_ALLOW_INSECURE"]
    env["RELAY_TRUSTED_PROXY"] = "1"
    const config = loadRelayConfig(env)
    expect(config.tls).toBeNull()
    expect(config.trustedProxy).toBe(true)
    expect(config.allowInsecure).toBe(false)
    // without the explicit opt-in, missing TLS material is still refused and the message names the proxy option
    delete env["RELAY_TRUSTED_PROXY"]
    expect(() => loadRelayConfig(env)).toThrow(/RELAY_TRUSTED_PROXY/)
  })

  test("runRelay serves, and stop() closes the store and removes the SIGINT/SIGTERM handlers", async () => {
    const env = validEnv(tempDir())
    env["RELAY_PORT"] = "0"
    const sigintBefore = process.listenerCount("SIGINT")
    const sigtermBefore = process.listenerCount("SIGTERM")
    const handle = runRelay(env, [])
    try {
      expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1)
      expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1)
      const res = await fetch(`${handle.url}/health`)
      expect(res.status).toBe(200)
    } finally {
      handle.stop()
    }
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore)
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore)
    expect(() => handle.store.countInstallations()).toThrow() // the sqlite handle is closed
    handle.stop() // idempotent
  })
})