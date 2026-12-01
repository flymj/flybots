# Flybots Mobile A2A Design

## Context

The mobile Flybots host (Capacitor + native Swift bridge) currently speaks only QCA Forward. The desktop already has a complete A2A client: agent-card discovery, JSON-RPC `message/send`, SSE events, `tasks/get`, per-bot keys in the OS keyring, and a Share flow that copies a connection string (address + key + certificate pin). This design adds A2A agents to the same mobile Bots list without forking the UI or the protocol implementation.

Confirmed with the owner: one unified Bots list for QCA and A2A bots; import by QR scan **and** by pasting the desktop connection string; foreground streaming with reconcile-on-reopen (A2A has no push and no history replay); protocol logic stays in the vendored TypeScript client, with a native authenticated transport underneath.

## Reuse inventory

- `vendor/voxloom-agent-client` A2A client: card read, `message/send`, `message/stream`, `tasks/get`, `tasks/cancel`. Vendored copy is never edited; the sync script remains the only way it changes.
- Desktop `src/main/a2a-bots.ts`: bot records, key storage, connection test, capability projection. Reused as the desktop A2A gateway.
- `src/qca-ui` workspace: three-breakpoint Bots+Chat+Inspector layout, message/step/approval components, draft and stream reducers. A2A bots are another kind badge in the same list; no new pages.
- The Share connection string format (`agentUrl`, `key`, `pin`) is unchanged; the QR encodes exactly that string.
- `FlybotsQcaPlugin` typed-guard and explicit bridge registration pattern; new methods join the same plugin.

## New components

1. **Native authenticated transport (Swift).** `a2aRequest(botId, method, params, requestId)`, `a2aStream(botId, method, params, streamId)`, `a2aCancelStream(streamId)`. The native side loads the bot key from Keychain, attaches `Authorization: Bearer`, enforces the stored certificate pin (SPKI sha256) via a per-task URLSession delegate, refuses redirects, and bounds response sizes. SSE frames are streamed back to the WebView as bridge events. The vendored client runs in the WebView over a fetch/ReadableStream shim backed by these calls; keys and pins never enter JavaScript.
2. **Native import (Swift).** `scanConnection()` (AVCaptureSession QR) and `importConnectionFromPasteboard()` (UIPasteboard). Both parse and validate the connection string natively (https rule identical to desktop, pin required, safe id derivation), store key+pin in Keychain under a stable bot id, and return only a bot view (name, host, capabilities placeholder). Camera denial falls back to the paste entry with an actionable message.
3. **Desktop QR display.** The Share dialog renders a locally generated QR (vendored encoder, no CDN) beside the existing copy action; payload is the same connection string.
4. **Resume adapter.** A2A conversations cache messages plus taskId locally. On foreground/open, `tasks/get` reconciles terminal state and artifacts (appended once, deduped by taskId + artifact index); working tasks resubscribe to SSE when the card advertises it, otherwise bounded foreground polling. A dropped stream is never reported as cancellation.

A shared `A2aGateway` interface (bots, addViaScan, addViaPaste, remove, send, attach, resume, cancel) is implemented by the desktop A2aBot service and by the mobile bridge; the workspace selects the adapter by bot kind.

## Data flows

- **Import:** desktop Share shows QR and copy; mobile scans or pastes; native validates and stores; JS receives a bot view and adds the row; first open reads the agent card through the native transport to fill capabilities.
- **Send:** UI send → vendored `message/send` via shim → native attaches key → taskId recorded, conversation running; SSE subscribe when advertised, else foreground `tasks/get` polling (desktop parity).
- **Background/reopen:** submission returns control immediately; the server keeps running. Reopen reconciles via `tasks/get`; local cache is the only history source (A2A has no replay); a lost cache says "history not on this device" rather than inventing messages.
- **Cancel/delete:** `tasks/cancel`, UI waits for terminal state; deleting a bot removes its Keychain key, pin and conversation cache.

## Credential boundary

Keys and pins exist only in native code and Keychain/keyring. Every bridge call carries botId/taskId/text only; both bridge ends whitelist keys (existing guard pattern). The WebView shim never sees an Authorization header or a pin.

## Error handling

- Card unreachable: bot row shows the reason with Retry; no silent empty list.
- 401/invalid key: bot marked needs re-import; offer scan/paste again; key kept until replaced.
- Pin mismatch: connection refused with an explicit reason; never falls back to unpinned TLS.
- Stream drop: reconcile with `tasks/get`; outcome unknown is stated, not guessed.
- QR/paste parse failure or empty pasteboard: native actionable message; camera denial points to Settings and offers paste.
- Unsupported custom tool / external approval: same blocked-card wording as QCA (needs another client), no fabricated resolution.

## Testing

- Bridge guard tests: no key/pin/Authorization in any JS-visible payload; inherited-key smuggling rejected.
- Pin enforcement: local self-signed server, mismatch refused, match accepted.
- QR and paste import vectors: valid, malformed, missing pin, http refusal.
- Resume: terminal artifact appended once across repeated reconciles; working task resubscribes; dropped stream not cancelled.
- Desktop QR round-trip: encoded payload decodes to the exact connection string.
- UI smoke: an A2A fixture bot through send → stream → reopen reconcile → cancel, three breakpoints, no console errors.

## Scope cuts

No A2A push notifications, no background polling, no manual URL+key entry, no phone-as-A2A-server, no mobile group chat. iPad uses the same workspace. Paid-team/APNs work stays separate.

## Acceptance

One real end-to-end run: desktop Share → QR or paste into phone → card read → send → streamed answer → background → reopen reconcile → cancel; plus a pin-mismatch refusal and a key-invalid re-import path. Mock suites alone do not count.
