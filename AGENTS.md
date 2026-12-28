# Flybots agent instructions

Flybots is the desktop app for talking to personal agents: an Electron shell
that runs VoxLoom as a sidecar and speaks to it — and to other agent backends
("bots") — only through `@voxloom/agent-client`. It contains no VoxLoom code.

Read `docs/design/2026-11-14-flybots-design.md` before changing the process
model, the IPC surface or how credentials are held.

## Invariants

- The renderer never holds a credential the app keeps, or an origin it can
  call. Every agent call goes through the main process over the typed IPC
  surface in `src/shared/ipc.ts`; the renderer runs with `contextIsolation`, no
  Node integration and a sandbox. The one exception is the secure-input window
  (its own sandboxed frame, opened by the main process for one pending Change
  with `fields`): a secret the user types there exists in that page until
  submit, goes to the main process once over the one submit channel only that
  window is served, and is never stored, logged, echoed or sent to any other
  window. A field of kind `file` (a credential
  file) may instead be filled from a file the user picks in a native dialog: the main process reads it (at most 64 KiB, UTF-8 text only), holds
  it in that one pending request under the same lifetime and rules, and tells the page only its name and size.
- The app never embeds or imports VoxLoom source. It starts the `voxloom`
  binary (`voxloom up --exit-with-parent --json`) and stops only a sidecar it started itself. The VoxLoom bundled in
  the package is always the one in use: it is started in Flybots' own data directory (`<userData>/voxloom`, unless the
  user chose one) and never traded for a VoxLoom the system already runs. Only a build without a bundled VoxLoom
  (running from source, `voxloomBin`) attaches to one already running. A VoxLoom bundled in the package is started only after its sha256
  matches its manifest; a mismatch is refused, never skipped. The bundled engine is started without the user's
  `VOXLOOM_*` variables that wire another install (`host-env.ts#packagedEngineEnv`), with its own `voxloom` command
  (`<userData>/bin/voxloom`: this binary, this data directory) first on its PATH, and no message tells the user to run a
  bare `voxloom` command for it (`shared/engine-words.ts`).
- A VoxLoom on a server the user added (`src/main/servers.ts`, `src/main/remote.ts`) is reached only through the user's own
  `ssh`, which never prompts (`BatchMode`). It is started only after the server's `sha256sum` printed the checksum of the
  local binary, is always one this app started (never attached to) and always stopped with it. The destination passes
  `shared/remote-host.ts`; nothing else typed in the page reaches ssh's arguments or the remote shell, and a server is added
  only after a native confirmation.
- Sign-in codes (`src/main/sign-in-code.ts`, `docs/account-server.md` in VoxLoom) are the one credential the chat window shows and takes, because a person has to
  read or type it: one use, ten minutes. The page keeps it no longer than it is on screen; it is never logged or stored. What it is exchanged for (this
  computer's own sign-in) follows the first rule. The first code of a computer that keeps the account needs `confirmAccountServer`. The desktop and the phone
  read the same two forms, checked against one vector in `tests/account.test.ts`, `tests/account-native.test.ts` and VoxLoom's `tests/account-server.test.ts`.
- Group links (`src/main/group-links.ts`): the person link is signed by each engine for its own account and stored on each; the token a home mints for a
  member engine passes through main-process memory only (never logged, never returned to the page, never in settings); the page sees machine names, booleans and
  sentences, never an engine id, key, origin or certificate pin. A forced takeover of a group's home needs the native confirmation (`confirmTakeover`), which the page cannot give.
- Contacts (`src/main/contacts.ts`): a contact card (`vxc1_…`, a one-time capability) is minted on the person's own engine (their account's, else the local one), held under a short-lived
  handle and copied to the clipboard by the main process; it is never returned to the page, logged or stored in settings. A card read for a
  preview is held the same way and dropped when the dialog closes. The page sees names, fingerprints, states and local `ct_…` ids, never an
  engine id, key, origin or pin. Removing a contact needs the native confirmation (`confirmRemoveContact`), which the page cannot give.
- Friends (`src/main/friends.ts`): the account server only introduces two people by username; the friendship is a contact of each person's own engine, the
  one `homeBot()` names in `core.ts`. The cards exchanged on the way never reach the page. Only the computer where a request was accepted may connect it
  (`friendAccepts` in settings), because a card works once. A friend gets a chat and may bring this person into groups (`joinGroups`), never an Agent.
- Teams (`src/main/teams.ts`): a team code (`vxt1_…`) lets anybody who has it join, and makes an account on the server of the person who gave it.
  Main copies it and reads it from the clipboard; the page sees a handle. A server used only for its teams is the `visit` sign-in: its bot is hidden,
  is never the main computer and never replaces the person's own account. For own bots opened there, `src/main/team-relay.ts` carries requests to the
  person's own engine, which alone decides what is open (`/teams/away`); Flybots never widens that. Ending, leaving, resetting and removing need `confirmTeam`.
- Files never pass through the page: bundle export/import and every other file read or write happen in the main process
  behind native dialogs; the page sees names, sizes and plans, never a path or bundle bytes. One narrow, explicit exception
  (group files and images, `src/main/blob-handles.ts`, `docs/design/2026-11-25-group-chat.md` section 5): the page may DISPLAY an
  attachment's pixels through a read-only, handle-addressed image protocol (`flybots-blob://<handle>`) served by the main
  process; it still never gets a path and cannot read the bytes back. The handle is minted by the main process for one window
  and revoked when that window closes; the scheme serves only `png | jpeg | webp | gif` as the bytes sniff (never SVG, HTML or
  anything else), with `nosniff`, for exactly `flybots-blob://<handle>` and nothing that is a path. It is named in the chat
  window's CSP `img-src` and nowhere else (quick ask and the secure window keep `img-src 'none'`). Choosing, dropping (the
  preload resolves a dropped `File` with `webUtils.getPathForFile` and hands the path to the main process; the page gets a
  handle), pasting (the main process reads the clipboard image when asked), hashing, uploading, saving and opening all stay in
  the main process, and Open asks a native confirmation first.
- `vendor/voxloom-agent-client/` is a verbatim copy of VoxLoom's
  `sdk/agent-client`. Never edit it; run `bun scripts/sync-agent-client.ts`
  and commit the result. The freshness test fails when the copy drifts from a
  sibling `../voxloom` checkout.
- The built-in input method is Aerie's standard IME, vendored the same way:
  `vendor/ime-core/` is Aerie's `packages/ime-core` (synced by
  `bun scripts/sync-ime-core.ts`, which adds one `// @ts-nocheck` line) and
  `assets/ime/` holds its pinned dictionary and indexes, never rebuilt here.
  `src/renderer/ime/` and `BuiltinIme.tsx` are adapted copies of Aerie's web
  IME layer. The renderer receives the bytes over IPC and refuses a digest this
  build did not pin; the page never reads a file. Every page that types mounts it (chat, quick ask, the Qoder workspace); the
  secure window never does. The IME is on by default on
  Windows and Linux, off on macOS (which keeps its system input method), and
  Settings can force either way.
- Realtime voice (`src/main/voice.ts`, `docs/voice.md`): the main process holds the providers' keys and the one connection of a call; the page sends and
  plays sound and never sees a key. A key goes only to the origin it was typed for. Pictures and voice can use a chat provider's key (`shared/provider-services.ts`): the engine
  keeps it and uses it itself, for a call too (`voice-key-holder.ts`); it is never read out of the engine. The microphone is allowed for the chat window alone, and only while its
  call is open (`main.ts` permission handlers); every other permission stays refused. The voice model acts only through the conversation's Agent, and never approves anything.
- A failure always states its reason and what the user can do (no model yet,
  executor not connected, VoxLoom not installed). Nothing is papered over.

## QCA (Qoder Cloud Agents) invariants

- The shared workspace (`src/qca-ui/`) consumes only the typed `QcaGateway`.
  Desktop implements it in the main process (`src/main/qca-shell.ts` over
  `src/main/qca.ts`); the renderer never sees a PAT or an origin. The PAT lives
  in the system keyring, entered through the existing secure Qoder window; the
  `qca-shell.json` view cache holds no credential and no origin.
- Forward requests reach only the two official origins (`api.qoder.com`,
  `api.qoder.com.cn`) on bounded paths built from validated ids; redirects are
  refused; submissions carry idempotency keys, and a 503 retry reuses the same
  body and key. One live stream per session; reconnect is history FIRST from
  the durable complete-event cursor, then SSE with Last-Event-ID; an expired
  cursor rebuilds history, never a "deleted" session; a 401 stops the region.
  Cache eviction is deterministic by `updatedAt` (ties by id), keeping
  live-stream sessions and referenced bots — never insertion/dictionary order.
- The mobile bridge (`src/mobile/`, `ios/App/App/`) is typed-only: no PAT,
  origin, URL or header bag crosses the Capacitor bridge. The PAT is typed in
  a native SwiftUI sheet, stored in the Keychain and attached by URLSession
  natively; it never reaches JavaScript. The native client mirrors the desktop
  origin/path/redirect/stream rules and folds history into session summaries.
- The Flybots account on the phone (`ios/App/App/AccountSession.swift`,
  `src/mobile/account.ts`) is the desktop's: a sign-in code is scanned or typed, or
  address, username and password are typed, in a native sheet, the sign-in lives in the Keychain and goes only to
  the origin it was made at, after that origin proved to be the same server.
  JavaScript runs the vendored Agent API client under the reserved bot id
  `account` and sees names only. `AccountServer.permits` is the allowlist of
  Agent API routes; a new call from the page needs a line there. Conversation
  ids follow `src/shared/agent-thread.ts`, so both sides write to one chat; the
  server keeps the history and nothing of it is saved on the device.
- A2A agents (desktop `src/main/a2a-shell.ts` over `src/main/a2a-bots.ts`,
  mobile `ios/App/App/A2aTransport.swift`): the key and certificate pin live
  only in the OS keyring / device Keychain and main-process memory; neither
  crosses IPC or the Capacitor bridge. The vendored `createA2aBackend`
  (`vendor/voxloom-agent-client/src/a2a.ts`) is the single A2A protocol
  implementation on both platforms. The pin is strict: exactly 64 hex
  characters, matched against the presented leaf certificate's sha256 (the
  native side also accepts the SPKI sha256 of that same leaf); a mismatch
  refuses the connection before any HTTP request and never falls back to
  unpinned TLS. QR and paste import parse exactly the `flybots.a2a.v1`
  connection shape desktop `readConnection` accepts
  (`src/main/a2a-connection.ts`).
- The relay (`relay/`) verifies Forward webhooks by raw-body HMAC
  (`webhookId.timestamp.rawBody`, base64 secret), stores signing secrets
  encrypted, and sends content-free APNs alerts (neutral text, opaque session
  id). No PAT or message body is stored or sent. Missing APNs or encryption
  configuration fails startup with an actionable message.

## Dual remote submit

When publishing to the mainline, push the same commit to both remotes with
explicit refspecs. Use the URLs below if local remote names differ.

```bash
git push https://origin.cursor.com/flymj/flybots.git HEAD:refs/heads/main
git push git@gitlab.alibaba-inc.com:luoti.mj/flybots.git HEAD:refs/heads/master
```

Verify that both destination refs point to the published commit with
`git ls-remote`. Report any failed push and never force-push.

## Validation (tiered check-in workflow)

Check-in tests are tiered (`scripts/checkin.ts`) and wired into versioned git hooks (`.githooks/`, installed by `bun run hooks:install` / `postinstall`):

- **Tier 0 — Fast pre-commit (`bun run check:fast`, ~10–15s)**: repo hygiene, full `typecheck` (node + renderer + e2e + relay), core security/IPC/vendor invariants, golden **ACP stability** (`bun run checkin:acp`) and **DWS & tool-permission** (`bun run checkin:permissions`) suites, plus changed unit tests. Runs automatically in `.githooks/pre-commit`.
- **Tier 1 — Check-in gate (`bun run checkin`, ~45–90s)**: Tier 0 + all pure JS/TS unit tests in parallel shards + `bun run build` + path-aware heavy checks (UI → Playwright browser tests + `smoke:qca-ui` + `smoke:qca-a2a-files`; mobile/iOS → Swift boundary tests + mobile bundle; main/ACP/permissions → Electron E2E `--settings` + core VoxLoom integration). Runs automatically in `.githooks/pre-push` and CI (`.gitlab-ci.yml`, `.github/workflows/checkin.yml`). Use `--all` to force every heavy suite.
- **Tier 2 — Full regression / release (`bun run verify:full`)**: all 200+ tests (unit + browser + Swift + all `integration-*`), full Electron `e2e` + `e2e:files`, Chromium smokes, and `mobile:build`.

```bash
bun install --frozen-lockfile
bun run check:fast          # Tier 0: pre-commit fast gate (~12s)
bun run checkin             # Tier 1: required before push / merge to main or master
bun run checkin:acp         # Focused ACP stability golden suite
bun run checkin:permissions # Focused DWS & tool-permissions golden suite
bun run verify:full         # Tier 2: full regression before release or large merges
```

Multi-worktree & regression discipline:
- Before merging any feature/fix worktree into `main` or `master`, rebase/merge the latest mainline first and re-run `bun run checkin` cleanly.
- Every fixed regression must add a failing-first test in the appropriate layer (logic/protocol in `tests/checkin-*.test.ts`, interactive layout/DOM in Playwright browser tests or E2E smoke).

Packaging (`bun run package:linux`, `bun run smoke:package`) is described in `docs/release.md`; the VoxLoom binary is
always an input, never built here. The default bundle is VoxLoom's A2A-enabled build from `../voxloom/dist/`
(`--voxloom <binary>` names another); a binary compiled without `a2a` is refused unless `--allow-no-a2a` is given.

Preserve unrelated dirty files. Stage only files that belong to the task.
