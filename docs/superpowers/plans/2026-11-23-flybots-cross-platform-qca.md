# Flybots Cross-Platform QCA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the approved Grok Bot-style Flybots QCA experience on iPhone, iPad, and desktop with real Forward Sessions, secure platform adapters, and APNs attention notifications.

**Architecture:** A shared React workspace consumes a typed QCA gateway. Electron implements the gateway in the main process; Capacitor implements it through a native Swift bridge. QCA remains authoritative; a minimal relay verifies Forward Webhooks and sends content-free APNs notifications.

**Tech Stack:** Existing Bun/TypeScript/React/Electron stack, Capacitor iOS/iPadOS, Swift/URLSession/Keychain/UserNotifications, Bun HTTP/SQLite relay.

---

### Task 1: Shared QCA contracts and deterministic projection

**Files:**
- Create: `src/qca-ui/model.ts`
- Create: `src/qca-ui/projection.ts`
- Create: `src/qca-ui/gateway.ts`
- Create: `tests/qca-ui-projection.test.ts`

- [x] Write failing tests proving `idle` is not success, `end_turn`, `requires_action`, error and cancellation project differently, complete Events deduplicate by ID, and message deltas assemble without duplicating final messages.
- [x] Run `bun test tests/qca-ui-projection.test.ts`; expect failure because the modules do not exist.
- [x] Define these stable contracts:

```ts
export type QcaRegion = "global" | "cn"
export type QcaBot = { id: string; region: QcaRegion; templateId: string; identityId: string; name: string; description: string; accent: string }
export type QcaSession = { id: string; botId: string; title: string; status: string; updatedAt: number; preview: string; outcome: QcaOutcome }
export type QcaOutcome = "running" | "waiting" | "complete" | "failed" | "cancelled" | "unavailable" | "unknown"
export type QcaEvent = { id: string; sessionId: string; type: string; at: number; text?: string; tool?: QcaTool; stopReason?: string; delta?: { eventId: string; text: string } }
```

- [x] Implement a pure reducer that accepts history and stream frames, keeps a cursor, and returns Bot/Session/Conversation projections. No DOM, Electron, Capacitor, PAT, or arbitrary URL is accepted.
- [x] Run the focused test and `bun run typecheck`; expect PASS.

### Task 2: Desktop Forward gateway and typed IPC

**Files:**
- Create: `src/main/qca-shell.ts`
- Modify: `src/main/qca.ts`
- Modify: `src/shared/ipc.ts`
- Modify: `src/preload/preload.ts`
- Modify: `src/main/core.ts`
- Modify: `src/main/ipc-handlers.ts`
- Modify: `src/main/main.ts`
- Create: `tests/qca-shell.test.ts`
- Create: `tests/qca-shell-handlers.test.ts`

- [x] Write failing tests with captured Forward response shapes for catalog pagination, Bot creation/read-back, Session creation, history, send idempotency, confirmation, cancellation, SSE cursor recovery, active-turn 409, and credential failure. Assert no PAT or origin crosses IPC.
- [x] Run `bun test tests/qca-shell.test.ts tests/qca-shell-handlers.test.ts`; expect missing exports/channels.
- [x] Extend the existing main-process QCA client without editing `vendor/`. Keep PAT lookup in `qcaProfile`; add bounded Forward operations and SSE through the vendored `readSse` parser.
- [x] Add a `QcaShellService` with a durable `qca-shell.json` view cache and one stream per Session. It exposes only:

```ts
catalog(input: { region?: QcaRegion }): Promise<QcaCatalogView>
createBot(input: QcaBotCreate): Promise<QcaBot>
sessions(input: { botId: string }): Promise<QcaSession[]>
session(input: { sessionId: string }): Promise<QcaSession>
history(input: { sessionId: string; after?: string }): Promise<QcaHistory>
send(input: { sessionId: string; text: string; submission: string }): Promise<QcaSession>
confirm(input: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }): Promise<QcaSession>
cancel(input: { sessionId: string; submission: string }): Promise<QcaSession>
attach(input: { sessionId: string; after?: string }, sink: QcaEventSink): void
```

- [x] Register main-window-only channels and parsers. Reuse the existing secure Qoder PAT window; never add a PAT field to the shared workspace.
- [x] Run focused tests, `bun test tests/qca.test.ts tests/handlers.test.ts tests/ipc.test.ts`, and typecheck; expect PASS.

### Task 3: Shared Grok Bot-style responsive workspace

**Files:**
- Create: `src/qca-ui/QcaWorkspace.tsx`
- Create: `src/qca-ui/BotList.tsx`
- Create: `src/qca-ui/ConversationView.tsx`
- Create: `src/qca-ui/BotInspector.tsx`
- Create: `src/qca-ui/NewBotDialog.tsx`
- Create: `src/qca-ui/AccountPanel.tsx`
- Create: `src/qca-ui/useQcaWorkspace.ts`
- Create: `src/qca-ui/qca.css`
- Create: `src/renderer/qca-main.tsx`
- Create: `src/renderer/qca.html`
- Create: `src/mobile/main.tsx`
- Create: `src/mobile/gateway.ts`
- Create: `src/mobile/index.html`
- Modify: `scripts/build.ts`
- Modify: `tsconfig.renderer.json`
- Create: `tests/qca-workspace-state.test.ts`
- Create: `scripts/qca-ui-smoke.mts`

- [x] Write failing state tests for Bot selection, new Session, draft retention during running, send disabled during active turn, confirmation busy state, search, responsive route state, and stale/offline projections.
- [x] Implement the approved visual direction: light warm surfaces, compact Bot rows with colorful identities, a centered conversation workspace, dark user bubbles, quiet Agent bubbles, collapsible steps, inline approvals, and a persistent composer. Use local system fonts and packaged assets only.
- [x] Implement exact responsive behavior: `<760px` one column; `760–1099px` Bots + Chat; `>=1100px` Bots + Chat + Inspector. The phone back action returns to Bots; tablet/desktop selection never navigates away from the list.
- [x] Wire real create/search/select/send/cancel/confirm/history actions through the gateway. Empty, loading, error, offline, waiting and running states are real states, not seeded success.
- [x] Build desktop `qca.html` and mobile `dist/mobile/index.html`; add a Playwright smoke that loads the desktop page with a deterministic gateway fixture and completes selection, search, draft, send, confirmation and responsive resizing. The fixture is only for UI plumbing; real QCA acceptance remains Task 6.
- [x] Run focused tests, build, and `node scripts/qca-ui-smoke.mts`; expect PASS.

### Task 4: Minimal notification relay

**Files:**
- Create: `relay/src/store.ts`
- Create: `relay/src/webhook.ts`
- Create: `relay/src/apns.ts`
- Create: `relay/src/server.ts`
- Create: `relay/src/main.ts`
- Create: `relay/README.md`
- Create: `tests/qca-relay.test.ts`
- Modify: `package.json`

- [x] Write failing tests for installation-secret hashing, token rotation, encrypted signing-secret storage, raw-body HMAC verification, timestamp tolerance, duplicate Webhook-ID suppression, out-of-order events, APNs failure, cleanup, and absence of PAT/message bodies.
- [x] Implement the relay with Bun.serve and bun:sqlite. Use this exact webhook verification contract:

```ts
const signed = `${webhookId}.${timestamp}.${rawBody}`
const expected = createHmac("sha256", base64Secret).update(signed).digest("base64")
```

- [x] Implement APNs HTTP/2 with an ES256 provider JWT from configured `.p8`, team ID, key ID, and bundle ID. Inject the sender in tests. Never put message text in the payload; use a neutral attention alert and opaque Session ID.
- [x] Add `relay:dev`, `relay:start`, and `relay:test` scripts. Configuration comes from environment variables; missing APNs or encryption configuration fails startup with an actionable message rather than silently disabling security.
- [x] Run `bun test tests/qca-relay.test.ts` and relay typecheck; expect PASS.

### Task 5: Capacitor iOS/iPadOS host and native secure bridge

**Files:**
- Create: `capacitor.config.ts`
- Create: `src/mobile/plugin.ts`
- Create: `ios/App/App/FlybotsQcaPlugin.swift`
- Create: `ios/App/App/FlybotsQcaPlugin.m`
- Create: `ios/App/App/QcaClient.swift`
- Create: `ios/App/App/KeychainStore.swift`
- Create: `ios/App/App/SecureTokenView.swift`
- Create: `ios/App/App/NotificationCoordinator.swift`
- Modify: generated Capacitor `ios/App/App/AppDelegate.swift`
- Modify: generated Capacitor `ios/App/App/Info.plist`
- Modify: `package.json`
- Modify: `bun.lock`
- Modify: `scripts/build.ts`
- Create: `scripts/mobile-build.ts`
- Create: `tests/mobile-gateway.test.ts`

- [x] Write failing gateway tests proving the JavaScript bridge has typed operations only, cannot accept a PAT or arbitrary origin, forwards Session IDs/events correctly, and removes listeners on detach.
- [x] Add verified Capacitor 8.6.2 packages and generate the iOS platform. Build the shared workspace into `dist/mobile` and sync it into the native host.
- [x] Implement native PAT entry in SwiftUI. The PAT is written directly to Keychain and used by URLSession; it never crosses the Capacitor bridge. Restrict requests to official Global/China origins and bounded Forward paths.
- [x] Implement native SSE with Last-Event-ID, typed event emission, cancellation, history reconciliation, and bounded response handling.
- [x] Implement APNs registration and installation-specific Forward Webhook creation/test/cleanup. Relay URL comes from build configuration; absent configuration is shown as unavailable, never replaced with a fake endpoint.
- [x] Run JavaScript gateway tests, mobile web build, and Capacitor sync. Attempt native compilation; if full Xcode is unavailable, record that exact limitation and still validate every non-Xcode artifact.

### Task 6: Desktop adoption, real integration, and final verification

**Files:**
- Modify: `src/renderer/main.tsx`
- Modify: `src/renderer/index.html`
- Modify: `src/renderer/styles.css`
- Modify: `src/main/paths.ts`
- Modify: `README.md`
- Create: `scripts/qca-real-acceptance.ts`
- Create: `tests/qca-real-acceptance.test.ts`

- [x] Make the new QCA workspace the default desktop surface while keeping the existing complete VoxLoom application reachable as the local-agent workspace. Do not delete existing QCA/A2A connections or history.
- [x] Add opt-in real QCA acceptance using scratch resources only: create/read-back, send/stream, history restart, allow/deny, cancel/reuse, active-turn conflict, SSE interruption, cursor recovery, and idempotent retry.
- [x] Run `bun install --frozen-lockfile`, `bun test`, `bun run typecheck`, `bun run build`, mobile build/sync, relay tests, desktop UI smoke, and available native compilation.
- [x] Inspect the actual rendered desktop, tablet, and phone layouts and repeat the primary interaction after fixes. Verify no runtime errors, clipping, unreachable controls, duplicated messages, or secret leakage.
- [ ] Report only checks actually completed. Physical APNs/TestFlight verification requires a configured relay domain, APNs credentials, signing identity, and device; unavailable external checks remain explicitly unverified.

---

**Verification status (final minor pass, 2026-11-23):** Tasks 1–5 and the desktop
adoption/verification steps of Task 6 are complete. Verified in the worktree:
full `bun test`, `bun run typecheck`, `bun run build`, `bun run mobile:build`
(web build + Capacitor sync), `bun run relay:test`, `node scripts/qca-ui-smoke.mts`,
and `swiftc -typecheck` plus a real Swift interpreter run of the native safety
rules (SSE assembly, ASCII ids, summary folding). The iOS host requires arm64
(iOS 17 deployment target). Explicitly unverified external boundaries: full
Xcode device/simulator build and signing, physical APNs delivery end to end,
TestFlight distribution, and opt-in live QCA acceptance (`bun run accept:qca`,
needs a real PAT and scratch resources). The unchecked box above stays open
until those external checks are performed.
