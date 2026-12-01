# Flybots Mobile A2A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add A2A agents to the same mobile/desktop Bots list, imported by QR or pasted connection string, with credentials held natively and the vendored A2A client as the single protocol implementation.

**Architecture:** A shared `A2aGateway` interface is implemented twice: desktop over the existing `BotsService`/`A2aBot`, mobile over new native bridge methods. The WebView runs `createA2aBackend` from `vendor/voxloom-agent-client/src/a2a.ts` with a fetch/ReadableStream shim whose requests travel through a native authenticated transport (key + certificate pin attached in Swift). Import (QR scan / pasteboard) parses and stores natively.

**Tech Stack:** Existing Bun/TypeScript/React/Electron/Capacitor stack; Swift URLSession/AVFoundation/UIPasteboard/Keychain; vendored `qrcode` + `jsqr` for the desktop Share QR (local bundle, no CDN).

---

### Task 1: Shared A2A contracts and the mobile transport shim

**Files:**
- Create: `src/qca-ui/a2a-model.ts`, `src/qca-ui/a2a-gateway.ts`, `src/mobile/a2a-transport.ts`
- Modify: `src/mobile/plugin.ts` (add bridge methods + ALLOWED_KEYS entries)
- Test: `tests/a2a-transport.test.ts`

- [ ] **Step 1: failing tests** for: shim strips `authorization` headers; shim maps card/RPC URLs to `{botId, path}`; SSE chunks reassemble into a ReadableStream in order; stream end closes the body; cancel aborts; inherited forbidden keys dropped.

```ts
test("the shim never forwards an authorization header", async () => {
  const calls: Array<Record<string, unknown>> = []
  const plugin = fakePlugin(calls)
  const fetchShim = createA2aFetch(plugin, bot)
  await fetchShim("https://peer.example/a2a", { method: "POST", headers: { authorization: "Bearer leak", "content-type": "application/json" }, body: "{}" })
  expect(JSON.stringify(calls)).not.toContain("leak")
  expect(calls[0]).toMatchObject({ botId: "a2a-1", path: "", method: "POST" })
})
```

- [ ] **Step 2:** run `bun test tests/a2a-transport.test.ts` → FAIL (modules missing).
- [ ] **Step 3:** implement contracts:

```ts
// src/qca-ui/a2a-model.ts
export type A2aBot = { id: string; kind: "a2a"; name: string; host: string; agentUrl: string; description: string; streaming: boolean; state: "ready" | "invalid" | "unreachable"; problem?: string }
export type A2aImportResult = { bot: A2aBot }
// src/qca-ui/a2a-gateway.ts
export interface A2aGateway {
  a2aBots(): Promise<A2aBot[]>
  a2aScan(): Promise<A2aImportResult>
  a2aPaste(): Promise<A2aImportResult>
  a2aRemove(input: { botId: string }): Promise<void>
  a2aBackend(input: { botId: string }): Promise<AgentBackendLike> // vendored backend over the shim
}
```

- [ ] **Step 4:** shim: `createA2aFetch(plugin, bot)` parses the requested URL, requires origin+path prefix equal to `bot.agentUrl`, sends `{botId, path, method, body, contentType}`; response rebuilt from `{status, headers, bodyBase64}`. `createA2aStreamFetch` opens `a2aStream`, subscribes `a2aFrame` listener, enqueues chunks, closes on `end`, errors on `fail`; `a2aCancelStream` on abort.
- [ ] **Step 5:** plugin additions with whitelist keys: `a2aBots[]`, `a2aScan[]`, `a2aPaste[]`, `a2aRemove["botId"]`, `a2aRequest["botId","path","method","body","contentType"]`, `a2aStream["botId","path","method","body","contentType","streamId"]`, `a2aCancelStream["streamId"]`, listener `a2aFrame`.
- [ ] **Step 6:** run tests → PASS; `bun run typecheck`.
- [ ] **Step 7:** commit `feat: shared A2A contracts and native-backed transport shim`.

### Task 2: Native authenticated transport and import

**Files:**
- Create: `ios/App/App/A2aTransport.swift`, `ios/App/App/A2aImport.swift`
- Modify: `ios/App/App/FlybotsQcaPlugin.swift` (methods + CAP_PLUGIN list), `ios/App/App/KeychainStore.swift` (a2a key+pin accounts)
- Test: `tests/a2a-native.test.ts` (static source assertions + guard behavior)

- [ ] **Step 1: failing tests**: plugin source registers the seven new methods; transport source attaches Bearer from Keychain only, compares SPKI sha256 pin, `completionHandler(.cancel)` on redirect; import source reads UIPasteboard/AVCaptureSession and never returns key/pin to JS; plugin guard rejects `key`/`pin`/`authorization` in inputs.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement `A2aTransport`: per-bot URLSession delegate pinning; `request(botId,path,method,body,contentType)` builds URL from stored agentUrl + path (path must be "" or start with "/"), attaches `Authorization: Bearer <key>`, bounds body 8 MiB; `stream` same plus SSE byte chunks emitted as `a2aFrame {streamId, chunkBase64, kind: "chunk"|"end"|"fail"}`; cancel tears down task.
- [ ] **Step 4:** implement `A2aImport`: parse `flybots.a2a.v1` JSON (same shape desktop `readConnection` accepts), validate https/pin/id, store key+pin under `a2a-<sha256(url)>`, return `{bot:{id,kind,name,host,agentUrl,description,streaming:false,state:"ready"}}`; scan uses AVCaptureMetadataOutput qr; paste uses UIPasteboard.general.string; camera denial → reject with code `camera_denied`.
- [ ] **Step 5:** register methods in plugin + CAP_PLUGIN macro; run tests → PASS; `swiftc -parse` all Swift.
- [ ] **Step 6:** commit `feat: native A2A transport, QR and pasteboard import`.

### Task 3: Desktop A2A gateway and IPC

**Files:**
- Create: `src/main/a2a-shell.ts`
- Modify: `src/shared/ipc.ts`, `src/preload/preload.ts`, `src/main/core.ts`, `src/main/ipc-handlers.ts`
- Test: `tests/a2a-shell.test.ts`

- [ ] **Step 1: failing tests**: `a2aBots` projects existing A2A bots (kind a2a, host, state from describe); `a2aPaste` reuses main-process clipboard `readConnection` (key never leaves main); `a2aRemove` deletes bot+key; backend factory uses `createA2aBackend` with main-process fetch and key from keyring; IPC rejects extra keys and quick surface.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement `A2aShellService` over `BotsService` (list/add/remove/test) exposing `A2aGateway`; `a2aBackend` returns a serialized-handle? No: desktop workspace runs vendored client in renderer with main-process fetch via existing `a2a` IPC? Simpler: desktop implements `a2aBackend` by returning an `AgentBackendLike` proxy whose methods call new IPC `a2aShellRun/a2aShellEvents/a2aShellCancel` backed by `A2aBot.backend()` in main.
- [ ] **Step 4:** channels `a2aShellBots/Paste/Remove/Run/Events/Cancel/Card`, MAIN-only parsers; preload `window.flybots.a2aShell`.
- [ ] **Step 5:** tests → PASS; typecheck.
- [ ] **Step 6:** commit `feat: desktop A2A gateway for the shared workspace`.

### Task 4: Workspace integration (both platforms)

**Files:**
- Modify: `src/qca-ui/useQcaWorkspace.ts`, `src/qca-ui/QcaWorkspace.tsx`, `src/qca-ui/BotList.tsx`, `src/qca-ui/ConversationView.tsx`, `src/renderer/qca-main.tsx`, `src/mobile/main.tsx`, `src/mobile/gateway.ts`
- Test: `tests/qca-workspace-state.test.ts`, `scripts/qca-ui-smoke.mts`

- [ ] **Step 1: failing tests**: reducer accepts a2a bots in rows with kind badge; a2a conversation send uses backend.startRun and events subscribe; reopen reconcile appends terminal artifact once; import sheet offers Scan and Paste; removing a2a bot clears its conversations.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** workspace takes `gateway: QcaGateway & Partial<A2aGateway>`; when a2a methods present, Bots list merges `a2aBots()`; import sheet buttons call `a2aScan`/`a2aPaste`; a2a conversation adapter maps vendored `RunView`/events into existing chat reducer (committed bodies, INPUT_REQUIRED question card, no approvals).
- [ ] **Step 4:** desktop qca-main wires `window.flybots.a2aShell`; mobile gateway wires plugin methods + shim backend.
- [ ] **Step 5:** smoke: a2a fixture bot send → stream → reopen reconcile → cancel at 1280/900/500; no console errors.
- [ ] **Step 6:** tests + smoke + build → PASS; commit `feat: A2A bots in the shared Bots+Chat workspace`.

### Task 5: Desktop Share QR

**Files:**
- Modify: `package.json` (qrcode, jsqr), `src/renderer/components/A2aShareDialog.tsx`, `scripts/build.ts` if bundling needed
- Test: `tests/a2a-share-qr.test.ts`

- [ ] **Step 1: failing test**: encode(connection) → decode via jsqr equals exact connection string; dialog renders QR beside Copy connection without exposing key in DOM text.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement QR canvas in Share dialog from the same handle payload main returns for copy (add `shareQrPayload` to the share outcome, main-process only); bundle qrcode locally.
- [ ] **Step 4:** tests → PASS; typecheck; build.
- [ ] **Step 5:** commit `feat: Share dialog shows a scannable connection QR`.

### Task 6: Acceptance and gates

**Files:**
- Create: `scripts/a2a-real-acceptance.ts`, `tests/a2a-real-acceptance.test.ts`
- Modify: `README.md`, `docs/release.md`, `AGENTS.md` (A2A invariant lines)

- [ ] **Step 1:** opt-in acceptance (env `FLYBOTS_A2A_URL`, `FLYBOTS_A2A_KEY`): card read → send → streamed/committed answer → reopen reconcile → cancel; pin-mismatch refusal against a local self-signed server; invalid-key re-import path. Skip with reason when env absent.
- [ ] **Step 2:** run `bun install --frozen-lockfile`, `bun run test`, `bun run typecheck`, `bun run build`, `bun run mobile:build`, `bun run smoke:qca-ui`, acceptance when env present.
- [ ] **Step 3:** sign + install to flyclaw when device available (Personal Team 2SX74GLBDA, Debug entitlements without push); record device-trust step if reinstall resets it.
- [ ] **Step 3b:** owner-required real-device acceptance of both import paths: desktop Share QR scanned by the phone camera, and desktop Copy connection pasted into the phone import entry (same-Apple-ID universal clipboard or manual paste); each must produce a working bot row and a readable card. Record what was exercised on device vs simulated.
- [ ] **Step 4:** commit `test: A2A real acceptance and release notes`.
