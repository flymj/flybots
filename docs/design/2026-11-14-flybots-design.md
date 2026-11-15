# Flybots — desktop app for personal agents

Status: accepted. Date: 2026-11-14. Scope: this repository; VoxLoom side is
`voxloom/docs/superpowers/specs/2026-11-14-self-contained-agent-design.md` (D11).

## Goal

One desktop app from which a person talks to their own VoxLoom Agents and to
other agents ("bots") that speak A2A, with a global hotkey for a quick
question from anywhere. The app is a consumer of VoxLoom's published surface,
never a fork of it.

## What VoxLoom provides (and the app relies on)

- `voxloom up [--data-dir P] [--port 0] [--exit-with-parent] [--json]`: one
  owner, one machine. Prints one `{"event":"ready", origin, pid, owner,
  executor, model, agent}` line; exits 7 with `{"event":"already_running",
  origin, pid}` when an instance already runs on that data directory; exits
  when its stdin closes.
- `voxloom endpoint --json --with-token`: the running endpoint, its audience,
  the account and a local access key.
- Agent API v1 (`/api/agent/v1`, contract `voxloom-agent-api.v1.json`):
  agents, runs with streamed events, questions, approvals, cancel,
  conversations (revision 2), bundles (revision 3).
- `@voxloom/agent-client` (zero dependencies): `createAgentClient` for the
  Agent API and `createA2aBackend` for any A2A agent, both behind one
  `AgentBackend` interface.

## Process model

```
Electron main ──spawns──▶ voxloom up (sidecar, stdin = lifeline)
   │  holds keys, owns AgentBackend instances (SDK)
   │  typed IPC (contextBridge)
   ▼
Renderer (sandboxed, no Node): chat window · quick-ask window
```

- **Sidecar.** On start the main process looks for `voxloom` (setting, then
  `FLYBOTS_VOXLOOM_BIN`, then the binary bundled in the package after its sha256 is checked against its manifest, then PATH). It reads the discovery file through the
  SDK; if a server is already running it attaches and never stops it.
  Otherwise it spawns `voxloom up --exit-with-parent --json` with a piped
  stdin, waits (bounded) for the ready line, and restarts it with backoff if
  it dies. Missing binary, a refused start and a missing model are explicit
  states shown in the UI with the action that fixes them.
- **Keys.** The VoxLoom key is fetched with `voxloom endpoint --with-token`,
  kept in memory, refreshed on `unauthorized`. Keys of user-added A2A bots are
  stored with Electron `safeStorage`. Neither ever crosses IPC.
- **Backends.** A registry of `AgentBackend`s: the local VoxLoom (kind
  `voxloom`) and zero or more A2A bots (kind `a2a`, `{name, agentUrl, key}`).
  The UI reads each backend's capabilities from `meta()` and shows only what
  the backend can do (no approval buttons for A2A, no "new conversation
  history" promise where the peer keeps none).
- **IPC.** Request/response channels for listing bots and agents, listing a
  conversation's runs, starting a run, replying, deciding an approval,
  cancelling; one event channel per live run carrying the SDK's
  `LoggedRunEvent`s unchanged. Types live in `src/shared/ipc.ts` and are the
  only contract between the two sides.

## Surfaces

1. **Chat window.** Left: bots, their Agents, conversations (from the
   backend). Right: the conversation — streamed answer with retraction
   handled, progress notes, questions with choices, approvals with
   approve/reject (VoxLoom only), cancel. A status line reports sidecar,
   executor and model state.
2. **Quick ask.** A global shortcut opens a small always-on-top input; the
   answer streams in place; Enter continues the same conversation, Esc hides.
   It can attach the clipboard text as a `selection` context item (explicit
   toggle, off by default).
3. **Tray.** Show/hide, quick ask, sidecar state, quit.

Out of scope: embedding the Workbench web client, code signing/notarization, auto-update, Windows. (Bundle import/export, packaging
and launch at login came with F3.)

## Stack

Electron (same major as Prism's shell), TypeScript, Bun for install, tests and
bundling; React for the renderer. No server framework, no state library
beyond React.

## Slices

| Slice | Content |
|---|---|
| F1 | **Done** (665829b). Scaffold, vendored SDK + sync + freshness test, sidecar manager, key holder, backend registry, IPC, chat window with streaming, questions, approvals, cancel, conversations |
| F2 | **Done.** Quick-ask window + global shortcut + tray; A2A bots settings (add/remove/test) with safeStorage; Bots and Settings views |
| F3 | **Done on Linux; macOS package UNVERIFIED** (written from the family's working setup, built only as far as electron-builder's unsigned `.app` could be on Linux; never run or signed on macOS). Linux tar.gz with launcher, install/uninstall and a bundled VoxLoom as an input; launch at login; bundle import/export UI |

## Implementation notes (F2)

File map (main process, Electron-free unless noted):
`main.ts` (Electron glue: windows, tray, shortcut, IPC, safeStorage adapter; the only file that imports `electron` values),
`secure-window.ts` (shared `webPreferences`, navigation denial), `quick-window.ts` (placement and height rules),
`shortcut.ts` (register/replace/keep-old-on-refusal, status), `tray-model.ts` (menu model, tooltip, close decision),
`settings.ts` / `settings-service.ts` (settings file store, shortcut / binary / data directory), `key-store.ts`
(encrypted `bot-keys.json`), `a2a-bots.ts` (A2A bot, guarded fetch, card test, add/remove service), `desktop.ts`
(what the handlers need from the shell). Shared: `agent-url.ts` (address policy), `accelerator.ts`, `ipc.ts` (channels,
validators, per-window channel lists). Renderer: `app.tsx` (chat window, several bots), `quick/` (quick-ask page),
`state/quick.ts` (quick-ask reducer), `state/app-state.ts`, `components/{BotsView,SettingsPage}.tsx`, `hooks/` (run
following and turn actions shared by both windows). `scripts/make-tray-icons.ts` generates `assets/tray-*.png`.

Rules the code keeps:
- **Per-window channels.** A frame is identified by its exact URL; the quick-ask page is served a subset of the calls.
- **A2A honesty.** UI affordances follow `meta().capabilities` (no token deltas, no approvals, `conversations: false`,
  `taskGrouping: true`). `conversations.list` for an A2A bot answers `unsupported` ("does not keep a list of
  conversations"), never an empty list; `runs.approve` is refused with a reason without calling the peer;
  `conversations.runs` goes to `ListTasks` (page size at most 100) and an unknown conversation is empty. A2A chats live in
  renderer memory; the one quiet line says the bot keeps no history. Because most agent cards are public, `bots.test`
  with a key also makes one side-effect-free authenticated `ListTasks` call and reports `keyVerified`.
- **Keys and addresses.** See the README's security notes: https (loopback http), key to its own origin only, encrypted at
  rest, refused when no secure storage exists.
- **Clipboard** is read by the main process at send time for the quick-ask window only; the toggle resets after a send
  and every time the window is shown; over 32 000 characters is refused, not cut.
- **Tray and quit.** Close hides to the tray when one exists (the tooltip says so); without a tray, close quits.
  `before-quit` stops only a sidecar this app started.

## Implementation notes (F3)

New main-process modules (Electron-free unless noted): `bundles.ts` (export/import service over injected dialogs and files; plan and
result projections), `bundle-files.ts` (bounded read, atomic 0600 write), `autostart.ts` (launch at login: XDG entry on Linux,
login item on macOS, `--hidden` rule), `bundled-voxloom.ts` (manifest, checksum check), `about.ts` (About text, build info).
`main.ts` adds the native dialog adapters, the tray's About item and the hidden start. Renderer: `state/bundles.ts` (both dialogs'
reducers and every sentence they show), `hooks/use-bundles.ts`, `components/BundleDialogs.tsx`, the rail's *Export…* and
*Import Agent…*, the Settings switch. Build side: `scripts/package.ts` + `scripts/lib/package-lib.ts`, `electron-builder*.yml`,
`packaging/linux/` (launcher, install/uninstall, desktop template, README), `scripts/package-smoke.mts`, app icons in
`scripts/make-tray-icons.ts`, `docs/release.md`.

Decisions and rules:
- **Bundles.** Export asks the server first and opens the save dialog after, so the default file name is the server's and a
  non-owner or usage key fails before any dialog. `AgentView.owned` (the signed-in account equals the Agent's owner; computed in
  the main process from the key holder's account) decides who sees *Export…*. Import keeps one file at a time under a handle
  (10 min, one use); `confirmation_mismatch`, and an echoed digest that is not the held plan's, re-run the preview and answer
  `{status: "plan_changed"}` as a normal result, because the page needs the new plan, not just an error. Other failures of
  confirm use the handle up (re-choose the file). No model picker and no knowledge mapping: the API lists neither models nor local
  KB references, so a mapping field would be unguided; the plan's substitution is shown and accepted.
- **Sidecar order** is setting, `FLYBOTS_VOXLOOM_BIN`, bundled (verified), PATH. A bundled binary that fails its check is refused
  (`failed` state with the reason and what to do), not skipped: a PATH binary would hide a damaged install. The view carries
  `bundled: {version}` so the status line can say `VoxLoom (bundled 0.1.6) is running`.
- **Launch at login** stores nothing; the state is read from the system each time. Linux needs the launcher (`FLYBOTS_LAUNCHER`,
  exported by it) so the entry survives and keeps the sandbox rule; dev and a bare `flybots-bin` get a disabled switch with the reason.
- **Packaging.** `appId` is `family.fly.flybots` (Prism's `family.fly.prism` convention, not `ai.flybots.app`). Like Prism, macOS
  electron-builder builds the `.app` unsigned and the script signs ad hoc and makes zip/dmg, because that path is the one known to
  work there; the sidecar is signed before it is hashed (signing rewrites it). No entitlements: hardened runtime is off, so a
  child process needs none. `LSUIElement` is not set. The Linux archive's top directory is `Flybots-<version>-linux-x64/`.

What was verified on Linux: unit/integration tests (including the real `voxloom up` for export, preview and confirm), the headless
Electron e2e (including both dialogs through the real UI, with the native dialogs answered by the test), the packaged-app smoke
(install into a temp HOME, bundled sidecar verified and used, launch at login writing and reading the XDG entry, `--hidden`,
tamper refusal, uninstall). Not verified: the macOS package and macOS login items, launch at login in a real desktop session, a
real compiled VoxLoom binary in the package (the smoke used a wrapper script that runs VoxLoom from source), a real model.

## Implementation notes (F4/F5)

F4a/F4b (management policy, Change card and inbox, host approvals, New Agent, setup mode) are described in the onboarding design; the
parts F5 changes are noted here. F5 adds the secure-input window and Add a model (onboarding design D4) and moves F4b's string matching to
VoxLoom's machine fields (Agent API 1.4.3, `changeFields`).

File map. Main (Electron-free unless noted): `secure-input.ts` (one open request, submit, cancel, expiry, follow-up), `model-setup.ts` (the
Add a model form from `GET /changes/tools`, the one Change it creates, what follows an applied model), `agent-creation.ts` and `project.ts`
(machine-field matching), `sidecar.ts` (`restart`, `noteModelAdded`), `main.ts` (the third window: `createSecureWindow`, content protection,
`EVENT_SECURE_*`), `paths.ts`. Shared: `ipc.ts` (a third surface `secure`; six channels). Renderer: `secure/` (the window's page),
`state/{secure-input,add-model}.ts`, `hooks/use-add-model.ts`, `components/AddModelDialog.tsx`; the status line, the Change card's *needs input*
state and the New Agent dialog's `ProblemFix.add_model` use them.

Rules the code keeps:
- **Channels.** `secure.request`, `secure.submit`, `secure.cancel` are served to the secure window only (exact page URL); the chat and quick-ask
  windows get `models.spec`, `models.add`, `secure.open` (chat only) and nothing that reads or submits a secret; the secure window gets nothing else.
  `models.add` never carries a tool name; the main process refuses an argument the server's schema does not have (an `apiKey` argument included).
- **The secret.** It is a field of one `secure.submit` payload, passed to `decideChange(approve, digest, fields)` and dropped. It is not put in
  settings, a log line, an event, a reply or an error: errors are rebuilt and scrubbed of every typed value, validators name fields, never values.
  The window's reducer empties the inputs on success, cancel, expiry and a settled Change; a failed call keeps them and shows the reason.
  The window is content-protected where the OS supports it.
- **One window at a time.** A second request for a different Change is refused as `busy` (the open window is brought forward); the Change waits in
  the inbox and is opened again with "Enter in secure window...". A queue would raise a secret prompt later, on its own. Cancelling or closing sends
  nothing and leaves the Change pending until it expires.
- **After a model is added.** The approval's reply is the Change, not the tool's result, so `restartRequired` is not readable by the app. The app
  infers it from the ready event: a supervised local executor swaps itself within seconds (no restart); `external` means the executor reads models
  only at start, so a sidecar flybots started is restarted (and the user is told the executor is theirs); an attached VoxLoom is never touched and
  the user is told what to do. The status line's "no model" note is cleared when the Change applies (`noteModelAdded`).
- **Machine fields.** Attach-skill items are matched by `field: "skills"` and `key: "skills+:<name>"`; an instructions Change by `field`; the no-model
  refusal by `toolCode`; setup mode ends only when an approved instructions Change's `agent` is the setup conversation's Agent. Label and message
  parsing remain only for a server without `changeFields` (VoxLoom before V4, which can still be connected) and are never reached on one that has it.
- **Gating (D11).** All of it follows `changeFields`; an A2A bot has none and the handlers refuse it.

Verified: unit tests (validators, per-window lists, both reducers, handlers with fakes, the canary and a mutation that proves it is not vacuous);
integration against a real `voxloom up` (tests/integration-models.test.ts); the headless e2e through the real UI including the secure window.
Not verified: a real model answering after the provider is added (the provider points at a closed local port); the real supervised-executor
swap on a real provider; the external-executor restart path (faked); macOS and the content-protection effect.
