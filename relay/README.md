# Flybots notification relay

A minimal QCA Forward Webhook → APNs relay. It holds **no QCA PAT and no
conversation content**. It only:

- registers installations (high-entropy id + registration secret, stored as a
  SHA-256 hash) and rotates APNs device tokens,
- stores each installation's Forward Webhook endpoint id and signing secret
  (AES-256-GCM encrypted at rest),
- verifies webhook signatures over the raw body, deduplicates `Webhook-ID`,
  and refuses out-of-order session events,
- pushes a neutral attention notification (`Agent update — open Flybots to
  review.`) carrying only the opaque `sessionId` and `eventType`,
- exposes `/health` and sanitized delivery diagnostics.

Runtime: `Bun.serve` + `bun:sqlite` + `node:crypto`/`node:http2`. No third-party
runtime dependencies.

## Run

```bash
bun run relay:dev     # local HTTP only (--dev); never expose this to the internet
bun run relay:start   # production: requires TLS material
bun run relay:test    # bun test tests/qca-relay.test.ts
bun run relay:typecheck
```

### Environment

| Variable | Required | Meaning |
|---|---|---|
| `RELAY_ENCRYPTION_KEY` | yes | base64 of exactly 32 bytes; encrypts signing secrets at rest. Generate: `openssl rand -base64 32`. Keep it stable — changing it makes stored signing secrets undecryptable. |
| `APNS_P8_PATH` or `APNS_P8` | yes | path to (or PEM contents of) the Apple `.p8` provider key |
| `APNS_TEAM_ID` | yes | Apple Developer team ID |
| `APNS_KEY_ID` | yes | key ID of the `.p8` key |
| `APNS_BUNDLE_ID` | yes | iOS app bundle ID (`apns-topic`) |
| `APNS_SANDBOX` | no | `1` targets `api.sandbox.push.apple.com` |
| `RELAY_TLS_CERT` / `RELAY_TLS_KEY` | production (direct TLS) | PEM file paths served by `Bun.serve` |
| `RELAY_TRUSTED_PROXY` | production (proxy TLS) | `1` serves plain HTTP **only** behind a trusted TLS-terminating proxy; every request must then carry `X-Forwarded-Proto: https` from that proxy, anything else is refused with `403` |
| `RELAY_ALLOW_INSECURE` | dev only | `1` (or `--dev`) allows plain HTTP for local tests |
| `RELAY_PORT` | no | default `8787` |
| `RELAY_DB_PATH` | no | default `relay-data/relay.sqlite` |

Missing configuration fails startup with an actionable message; security is
never silently disabled.

### TLS in production

Two supported deployments, both explicit:

1. **Direct TLS** — set `RELAY_TLS_CERT` and `RELAY_TLS_KEY`; `Bun.serve`
   terminates HTTPS itself.
2. **Trusted TLS proxy** — set `RELAY_TRUSTED_PROXY=1` and put a proxy you
   control (nginx, Caddy, a load balancer) in front that terminates TLS and
   sets `X-Forwarded-Proto: https`. The relay refuses any request that does
   not arrive through that proxy with the HTTPS forwarding header. Never set
   this when the relay port is reachable directly from untrusted clients —
   they could forge the header.

`SIGINT`/`SIGTERM` stop the listener and close the SQLite store before exit.

## HTTP surface

- `POST /v1/installations` — `{ installationId, registrationSecret, apnsToken? }`.
  The id must be 16–128 chars of `[A-Za-z0-9_-]`; the secret 32–256 chars of
  high-entropy `[A-Za-z0-9_-]` (e.g. `crypto.randomBytes(32).toString("base64url")`).
  The secret is never echoed, logged, or stored in clear.
- `PUT /v1/installations/:id/token` — `{ apnsToken }`, Bearer registration secret.
  Rotates the device token.
- `PUT /v1/installations/:id/webhook` — `{ endpointId, signingSecret }`, Bearer
  registration secret. `signingSecret` is the `whsec_<base64>` value returned by
  the Forward Webhook endpoint API; it is encrypted before it touches disk.
- `DELETE /v1/installations/:id` — Bearer registration secret. Removes the
  installation, its encrypted binding, dedupe records and session state.
- `POST /webhooks/qca/:installationId` — the QCA Forward callback.
- `GET /health` — `{ ok, installations, apns: { registeredTokens,
  recentFailures, recentTokenInvalid } }`; real counts only, no secrets,
  tokens or bodies.

All authenticated routes require TLS (plain HTTP is refused unless the dev
opt-in or the explicit trusted-proxy mode is set).

Resource limits:

- request bodies are capped at **64 KiB** both by `Bun.serve`
  (`maxRequestBodySize`) and inside the fetch handler itself → `413`;
- registration is rate-limited per client IP (default 30/minute) → `429`;
- failed Bearer authentications are rate-limited per client IP (default
  60/minute) → `429`;
- total installations are capped (default 10 000) → `503`;
- dedupe rows are pruned by `received_at` TTL (default 7 days), so the
  deliveries table cannot grow without bound.

## Webhook verification contract

Per the QCA Forward Webhook docs:

```
signed   = `${Webhook-ID}.${Webhook-Timestamp}.${rawBody}`   // exact raw bytes
key      = base64-decode(signingSecret without the "whsec_" prefix)
expected = base64(HMAC-SHA256(key, signed))
header   = Webhook-Signature: v1,<base64> [v1,<base64> ...]
```

The timestamp must be within ±300 s of now. A `created_at` that is malformed
or further ahead than that tolerance is treated as arrival time, so a bad
clock can never pin session state as "newest" forever. Only
`session.status_idled`, `session.status_terminated` and `webhook.test` are
processed; everything else is acknowledged and dropped without storing its
body. The `whsec_` secret is validated as canonical base64 (≥16 key bytes);
lenient decoding of garbage characters is refused.

Processing semantics (at-least-once delivery):

- before pushing, the `Webhook-ID` is claimed atomically
  (`INSERT OR IGNORE`): concurrent deliveries of the same id produce exactly
  one push, the losers answer `200 { duplicate: true }`;
- duplicate `Webhook-ID` → `200` with no repeated push;
- an event older than the stored session state → `200`, no push, no overwrite;
- transient APNs failure → bounded retry (a `429 Retry-After` delay is
  respected, capped at 60 s), then the claim is **released** and `502` is
  returned, so QCA's redelivery of the same `Webhook-ID` is processed again;
- permanently invalid device token (`Unregistered`, `BadDeviceToken`, …) →
  token cleared, sanitized diagnostic recorded, `200` **with the claim
  kept**: a later same-id redelivery never double-pushes, even after the
  installation rotates in a fresh token;
- session state advances only after a successful push.

The APNs sender reuses one HTTP/2 connection per host across sends and
re-establishes it after connection errors, GOAWAY or timeouts (a timeout
cancels only the affected stream).

Diagnostics and logs carry reason codes and opaque ids only — never device
tokens, registration secrets, signing secrets, PATs or message text.

## Layout

- `src/store.ts` — sqlite state: hashed secrets, encrypted bindings, dedupe,
  ordered session state, sanitized diagnostics.
- `src/webhook.ts` — signature/timestamp verification and envelope parsing.
- `src/apns.ts` — ES256 provider JWT, HTTP/2 sender, neutral payload, retry.
  Tests inject a fake `ApnsSender`.
- `src/server.ts` — routing and delivery semantics (`Bun.serve`).
- `src/main.ts` — environment configuration and startup.