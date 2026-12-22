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
  SDK; if a server is already running it attaches and never stops it (only when the binary is not the bundled one:
  see F10 below). Otherwise it spawns `voxloom up --exit-with-parent --json` with a piped
  stdin, waits (bounded) for the ready line, and restarts it with backoff if
  it dies. Missing binary, a refused start and a missing model are explicit
  states shown in the UI with the action that fixes them.
- **Keys.** The VoxLoom key is fetched with `voxloom endpoint --with-token`,
  kept in memory, refreshed on `unauthorized`. Keys of user-added A2A bots are
  stored with Electron `safeStorage`. Neither ever crosses IPC.
- **A2A sharing.** The desktop process prepares a TLS identity in its user-data directory and passes its paths and advertised
  LAN address to the sidecar. VoxLoom serves only A2A on the separate TLS listener. A native owner confirmation precedes the
  typed Agent API request to publish and issue a scoped key. The main process writes the connection to the clipboard once.
  Recipients import from the clipboard in the main process and authenticate the TLS certificate before sending any HTTP data.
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

1. **Chat window.** Left: bots and their Agents. Selecting an Agent opens its one long-term conversation (F8); conversations
   from before that stay readable under "Earlier conversations". Right: the conversation — streamed answer with retraction
   handled, progress prose, questions with choices, approvals with
   approve/reject (VoxLoom only), cancel. A status line reports sidecar,
   executor and model state.
2. **Quick ask.** A global shortcut opens a small always-on-top input; the
   answer streams in place; it talks to the selected Agent's long-term conversation (the same one the chat window shows), Esc hides.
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
| F6 | **Done** (2026-11-16; VoxLoom side a0ec8253). The steps of an answer (thinking, tool calls, calls to other Agents) from VoxLoom's `GET /runs/:id/activity`; *Create a bot* on the Bots page without an address |
| F7 | **Done** (2026-11-18). A model choice in the New Agent dialog and the conversation header (VoxLoom `GET /models`), and the first-run welcome |
| F8 | **Done** (2026-11-18). One long-term conversation per Agent instead of a conversation list; with VoxLoom (branch `flybots-chat-skills-mcp`): skills, plugin folders and the account library installed from chat |
| F9 | **Done; real ssh UNVERIFIED** (2026-11-19; exercised against a fake `ssh` only). Servers: bots that run on another machine reached over password-less ssh |
| F10 | **Done** (2026-11-19). The packaged app always runs its bundled VoxLoom, in its own data directory, whatever else runs on the system |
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

## Implementation notes (unread hint on the app icon)

New chat activity shows on the app's icon. The page stays the source of the count: the chat window sums what its rails
already draw (`state/unread-total.ts`: Agents with an unread dot, unread posts of groups that are not open, groups with a
held draft) and `hooks/use-unread-report.ts` sends it when it changes and once on mount. The only thing crossing IPC is
`flybots:unread.report` with `{ count }`, a safe integer clamped to 0..9999 in `shared/ipc.ts`, served to the chat window
only; main never counts, and keeps the last value while the page reloads or the window is hidden to the tray. Main
(`main.ts#applyUnread`, through `DesktopHooks.setUnreadCount`, model in `tray-model.ts#unreadHint`): macOS sets the dock
badge (`"1"`..`"99"`, `"99+"`) and the tray title (the template icon cannot carry a colour); Linux sets `app.setBadgeCount`
(Unity-style launchers) and the tray icon gets a red dot; Windows sets a red-dot taskbar overlay and the dotted tray icon.
The dotted icon is painted in code from the existing tray bitmap (`unread-dot.ts`, BGRA as Electron bitmaps are), so there
are no extra assets. The tray tooltip and the "Show Flybots" item say "N unread". When the count grows while the window is
unfocused or hidden, the taskbar button flashes (Windows/Linux, until focus) or the dock bounces (macOS); no sound and no
notification. Every platform call is a hint and degrades to "no badge" if the desktop refuses it. The badge is cleared on quit
and when the window is destroyed.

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
tamper refusal, uninstall). On 2026-11-18 the smoke ran with a real compiled VoxLoom (`bun run compile` of VoxLoom 0773deb4, 0.1.6
self-contained, 209 MB) in the package: it starts, is verified, opens on the first-run welcome and lists its (no) models. That binary
was built in a worktree whose generated Console / Workbench bundles were rebuilt first: VoxLoom's compile refuses committed bundles
built by another Bun version or from another `../aerie` checkout, and VoxLoom pins no Bun version. Not verified: the macOS package
and macOS login items, launch at login in a real desktop session, a real model.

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

## Implementation notes (F6): the steps of an answer, and creating a bot without an address

What the user asked for (2026-11-16): creating a bot must not ask for an A2A link; a call from one Agent to another must be visible; and a
conversation should show what the Agent is doing, not only that tools ran.

**VoxLoom side (Agent API capability `activity`, SDK 1.4.4, additive on revision 4).** `GET /runs/:id/activity?after=&limit=` projects two
owner-only records the host already keeps: the step trace (`model.reasoning`, `model.tool.request.completed`, `tool.completed / failed /
cancelled / waiting_approval`, `model.failover`, `model.request.attempt.failed`; every other step is dropped and no step detail is passed
through) and the collaboration store (the calls a run made to other Agents, with the request, the result, a question asked back, and the
callee's own run id). Management preset only; another account's run is `not_found`. The run event stream was deliberately NOT widened: it also
feeds channel cards and group conversations, whose rule is that tool names and model reasoning never reach them. Reasoning arrives per model
turn (the trace coalesces it), not token by token.

**Flybots.** Main: `runs.activity` (chat window only; refused for an A2A bot and for a server without the capability, without a request),
`project.ts#toActivityView` (known kinds only, every string bounded, no account or Agent id crosses). Renderer: `state/activity.ts` (merge of
pages, which runs to read, the rows and every sentence), `hooks/use-run-activity.ts` (one pass a second per unfinished turn: the turn's run,
then the runs of the Agents it called, at most three levels and twelve runs; one last pass after the run ends), `components/Steps.tsx`.
`BotCapabilities.activity` gates all of it.

Rules the code keeps:
- **One conversation shape** (desktop chat, group, the Qoder / A2A workspace and the phone; the shared design is Aerie's
  `agent-voice-and-steps`, 2026-12-22): prompt, progress prose (`body.commit` with `purpose: "progress"`) as normal text,
  answer. A *step* is one piece of prose and the work after it. While a turn works there is exactly one activity line, the
  only live region; waiting and thinking are said only there, and reasoning and generic stage markers ("Started",
  "Running tools") are never rows. A turn that completed with an answer folds its process to one line above the answer:
  duration, steps (updates while the work was not read) and only the outcome facts that are known
  (`shared/process-summary.ts`). Failed, cancelled, partial and unanswered turns stay open. Calls that need someone,
  pending approvals and failures no later success made good are outside the fold. A turn does not fold under a reader who
  scrolled away from the end or opened its steps: it stays as it was and the line sits under it, above the answer
  (`shared/use-fold.ts`). The `chatTimeline` capability supplies historical progress and exchange summaries.
- **Steps are read on request.** Opening the line of a finished turn, or *Steps* while it works, loads activity, including
  call cards and their outcomes. Tool input and output display as plain text; reopening reuses what was loaded.
- **The voice is the Runtime's.** Flybots adds no narration, language or update-cadence rule to a run (`house-rules.ts`
  covers skills, credentials and machines only); progress lines are filtered by the SDK's `narration.ts`.
- **Create a bot.** A small **+** on the VoxLoom row of the rail (and *Create a bot* on the Bots page) opens the New Agent dialog, which asks
  for a name and an icon and nothing else: no purpose line and no skill list (the dialog is always opened without the library; the state
  machine's skill steps remain for a caller that opens it with one). Everything else is settled in the setup conversation that opens next.
  The A2A form is unchanged and sits under a closed *Connect a bot that runs somewhere else (advanced)*.
- **Icons** are this app's own decoration, not VoxLoom's: a fixed list (`shared/agent-icons.ts`), stored by the main process in
  `settings.json` under `botId|agentRef` (`agents.setIcon`, chat window only; the validator refuses anything outside the list, so an icon is
  never markup, a path or a URL) and returned on `agents.list`. Another machine, or a wiped settings file, shows the default.

Verified: unit tests (`tests/activity.test.ts`); VoxLoom's `tests/agent-api-activity.test.ts` over its real server; the real-model flow
against the VoxLoom working tree with the scripted endpoint (`FLYBOTS_VOXLOOM_WORKING_TREE=1`: a run's tool calls come back paired with
their outcomes); the headless e2e for the Bots page. Not verified: a real model's reasoning text on the timeline, a real Agent-to-Agent call
on screen (the call card is covered by unit tests and VoxLoom's projection test, not by a live call), and macOS. The vendored SDK was synced
from VoxLoom's commit a0ec8253 (the activity change, committed 2026-11-17).

## Implementation notes (F7): choosing a model, and the first-run welcome

What the user asked for (2026-11-17): install Flybots (VoxLoom inside), give it a model provider, and everything works; the full VoxLoom
stays reachable; a new bot is never configured by hand, at most its model is picked from a list.

**VoxLoom side (Agent API capability `models`, SDK 1.4.5, additive on revision 4).** `GET /models` lists the caller's catalog as
`{modelId, label, default}` (management preset; never an endpoint, an upstream name or a key); `default` is resolved from the account's
provisions exactly as `create_agent` resolves an omitted model, and a fresh install without a catalog answers an empty list. The owner's
own Agent rows carry `modelId` when the Agent pinned a model (absent: it follows the default, `modelSource: "platform_default"`).
`create_agent` / `update_agent` with a model the account cannot use answer `invalid_arguments` with the reason (was an internal error).

**Flybots.** Main: `model-catalog.ts`. `models.list` (chat window only) gives `{id, label, isDefault}`. `agents.create` takes an optional
`model`, checked against a fresh list before `create_agent` sees it (`model_unavailable` when gone, `unsupported` on an older server;
nothing is created in either case). `agents.setModel {ref, model | null}` changes an owned Agent's model: `update_agent` with the live
revision is a confirm-tier Change, and the user's pick in the header is its confirmation, so it is approved only when it sets exactly that
model (one item, field `modelId`, `after` = the pick, no owner fields); anything else is rejected and reported. `null` is VoxLoom's
"follow the default" value, named only in the main process. `toAgentView` adds `model` (pinned id or default) for the owner's own Agents.
Renderer: the New Agent dialog's *Model* (a select with the default picked, one line for a single model; with none Create is off and
*Add a model provider…* is offered; the list is read again after a model is added). Keeping the default sends no `model`, so the Agent
follows the default when it changes; another choice pins it and mints a new submission. Never a free-text model field. The conversation
header's *Model* select (`state/agent-model.ts`, `hooks/use-agent-model.ts`): *Default (now X)* and every listed model; a pinned model the
server no longer lists stays visible, marked and not choosable. `state/welcome.ts` + `components/Welcome.tsx`: while the local VoxLoom
runs signed in with `ready.model === "missing"`, the welcome appears even if the first Agent is already selected.
A fresh bundled VoxLoom shows models reported by Ollama and LM Studio at their default loopback ports. The main process does a
bounded, credential-free catalog read and checks the selection again before creating the operator-only `use_discovered_local_model`
Change. The renderer can select a service and model ID. The backend fixes the provider endpoint and checks under the provisions lock
that the choice will not overwrite a provider or replace a default. Manual provider setup and the Console are available from the welcome.
A configured default goes directly to chat. The package includes the engine and `voxloom up` creates the first Agent.
The first-run T-One button creates an operator-approved `connect_t_one` Change with only the T-One API Key field. VoxLoom uses
the Flyclaw provider preset to read the model catalog after approval, shares the discovered models and chooses the first listed chat
model as the initial default. A rejected credential or failed discovery leaves provisions unchanged.

Verified: unit tests (`tests/model-choice.test.ts`, the model blocks of `tests/new-agent.test.ts`); VoxLoom's
`tests/agent-api-models.test.ts`; `tests/integration-models.test.ts` against a real `voxloom up`: no model → an empty list, a provider with
two models → both listed with one default, a bot created with the other model stores it, an unlisted id is refused with nothing created,
the header's pin / unchanged / back-to-default, nothing left pending; the headless e2e through the real UI (dialog and header).
Not verified: a real model answering with the chosen model (the provider points at a closed local port), the welcome on a real install, macOS.

## Implementation notes (F8): one long-term conversation per Agent

- **The Agent is what the owner talks to.** `shared/agent-thread.ts` derives one conversation id per Agent and bot
  (`agent.<agentId>` for the local VoxLoom; a hashed form naming the bot otherwise, so two peers' "main" never share a chat).
  Selecting an Agent (or the Agents list arriving) selects it; the chat window, quick ask and a new Agent's setup interview
  all use it. Nothing invents or remembers a conversation id any more (quick ask's saved ids from older versions are ignored).
- **Why it holds up server-side.** VoxLoom keeps one durable Runtime session per Agent API conversation id (history,
  executor working directory) and the Runtime compacts a session as it grows; the Agent's personal memory is per Agent
  already. `GET /conversations/:id/runs` returns the newest runs (we ask for 200), so a long conversation shows its latest
  turns. The working directory being per conversation is what makes it the Agent's home for skills it builds itself.
- **Earlier conversations** (random ids from before F8, old quick-ask ones) are listed under the Agent, collapsed, and are
  read-only: one line of context per Agent. "Back to <Agent>" or choosing the Agent again returns to its conversation.
- **Two windows, one conversation.** The chat window reads the Agent's conversation again when it regains focus, quick ask
  when it is shown, and "Open in Flybots" reads it before showing it; the `history` merge keeps live turns and each turn's
  own failure reason. A run in progress in one window answers `conversation_busy` to the other, and the notice says so.
- **Not done here:** paging further back than the newest 200 turns; a "start fresh" action (the Runtime's compaction is
  relied on instead).

## Implementation notes (F9): bots on a server

The case: the machine with the display (a login server) is not the machine with the code. The person adds the other
machine on the Bots page (*Run bots on another machine*: an ssh destination) and creates bots there; nothing is installed
by hand and the engine is never named.

```
Electron main ──spawns──▶ ssh -L P:127.0.0.1:P host  exec ~/.flybots/voxloom/<sha>/voxloom up --exit-with-parent --json --port P
                          (stdin = lifeline, stdout = the ready line, one loopback port forwarded)
```

- **A server is one more VoxLoom-kind bot.** `servers.ts` keeps, per record in `settings.json` (`servers: [{id, name, host}]`),
  a `SidecarManager` in remote mode, its own `KeyHolder` and a `LocalVoxloomBot` with the server's id and name. Same Agent
  API, same capabilities, so approvals, steps, changes, models and bundles work unchanged. The engine on this machine keeps
  running next to it; each server has its own Agents and its own models.
- **One ssh process is the sidecar.** The app picks a free local port `P`, asks the server's engine for the same `P` and
  forwards it, so the origin in the ready line (`http://127.0.0.1:P`, and only that one is accepted) is the origin this
  machine calls: the loopback checks, the key's origin and the Console button need no second rule. Closing the app or
  losing the connection closes the remote stdin and `--exit-with-parent` ends the engine. A port taken on either side is
  an ordinary failed start, retried with another port by the existing backoff.
- **Install.** Before each start one ssh call asks `uname -sm; sha256sum <path>`. A server of another system or
  architecture is refused with the reason. A missing or different file is replaced by streaming the local binary
  (`cat > tmp && chmod && mv && sha256sum`), and the engine is started only if the server's own `sha256sum` printed the
  local checksum; otherwise it is refused. The local binary is the one the local sidecar would run (bundled and verified
  first). `FLYBOTS_REMOTE_VOXLOOM_BIN` names an engine already on the server (development): nothing is copied or checked.
- **Key.** `voxloom endpoint --json --with-token` runs through the same ssh; the token stays in main-process memory.
- **ssh never asks.** `BatchMode=yes`, `ConnectTimeout`, keep-alives. A password prompt, an unknown host key or a dead host
  is the `failed` state with ssh's last line and "check that `ssh host` works in a terminal".
- **What reaches ssh and the remote shell.** The destination is `[user@]host` by `shared/remote-host.ts` (never a leading
  `-`, a space or a shell character) and is ssh's own argument. Every remote command is fixed words, a checksum and a port
  number; `remoteCommand` refuses any word that would need quoting. Adding a server needs a native confirmation
  (`confirmServer`): the page alone cannot make the app sign in to a machine.
- **Never attached.** An engine on a server is always one this app started. `voxloom up` exiting 7 there (another Flybots,
  or a terminal, runs it on the same account) is `already_running_elsewhere` with what to do; sharing it is not done here.
- **Old copies are removed.** After an engine this app installed has reported ready (so this app holds the server's data
  directory and no other Flybots runs from another copy), one fire-and-forget ssh call runs `pruneCommand`: `touch` the copy in
  use, then `find` under `.flybots/voxloom` and `rm -rf` every other copy not used for `REMOTE_KEEP_DAYS` (7) days. The `touch`
  is why two Flybots versions used alternately within a week both keep theirs. Not run for an engine named by
  `FLYBOTS_REMOTE_VOXLOOM_BIN` (nothing there is ours to judge) and never in local mode. Its result is ignored: it is
  housekeeping, a failure changes nothing the person can see or act on, and the next start tries again.
- **Status.** `AppStatus.servers[botId]` carries each server's sidecar view, login and Console availability;
  `statusFor(status, botId)` is what the chat window, the rail's dots and the status line read, so a bot on a server gets
  its server's line ("Setting up devbox…", "Connected to devbox, but it has no model yet."). Retry and Console take a bot id.

Verified: `tests/remote.test.ts` (fake `ssh` that runs the remote command in a stand-in home directory): install once and
not again, start on the forwarded port, key through ssh, stop ends the remote process, unreachable host, wrong machine
kind, checksum mismatch, foreign ready line, exit 7, add/confirm/remove, saved servers, the prune command's text and its refusal of a
non-checksum, an old copy removed while a recent one and the copy in use stay, and no prune for a preinstalled engine;
`tests/bot-rail.test.tsx`: no Share for an Agent on a server. Not verified: a real sshd, a real
VoxLoom on a second machine, csh/fish as the remote login shell, the UI under Electron.
Not done: attaching to an engine another Flybots runs there; sharing a server's Agent over A2A with someone else (the rail does not offer Share for it);
a server that needs a port, a jump host or an IPv6 literal other than through `~/.ssh/config`; a working directory choice.

## Implementation notes (F10): the packaged app always runs its bundled VoxLoom

A machine may already run a VoxLoom (a team service, one in a terminal). Before F10 the app attached to whatever held
VoxLoom's default data directory: a server with other features (no A2A), another owner, another lifetime. Now, when the
binary in use is the bundled one (`SidecarManager`, `#bundled`):

- it is always started and never attached to: the discovery file is not read, and `voxloom up` exiting 7 is retried with
  the usual backoff (a Flybots that is still closing) and then fails with "Another program is using Flybots' data
  directory (…)" instead of adopting the other instance;
- its data directory is the user's choice (setting, `FLYBOTS_VOXLOOM_DATA_DIR`) or else Flybots' own,
  `<userData>/voxloom` (`ownDataDir`), so it cannot collide with a VoxLoom on the default directory. The key holder and the
  fix commands in the UI name the same directory;
- an engine on a server (F9) likewise keeps its data in `~/.flybots/data` there, apart from a VoxLoom that machine runs.

A build without a bundled VoxLoom (from source, `voxloomBin`, PATH) behaves as before, attach included. Consequence for
an existing packaged install: bots and models made before F10 are in `~/.voxloom`; setting *Data directory* to it brings
them back. Nothing is migrated or copied (that directory may belong to a live service).
Verified: `tests/sidecar.test.ts` (a discoverable foreign server is neither used nor stopped; own directory; chosen
directory wins; exit 7), `tests/remote.test.ts`. Not verified: the packaged app next to a real VoxLoom service.

## Implementation notes (2026-11-25): review fixes

See `2026-11-25-review-and-fixes.md` for causes and what VoxLoom still owes. What changed here:

- **F10 completed.** The packaged engine's environment, its own `voxloom` command and engine-aware hints (above document, section 1).
  F10's "set *Data directory* to `~/.voxloom`" is safe only when no other VoxLoom runs there; Settings now warns.
- **Approval dock** (`components/ApprovalDock.tsx`, `state/changes.ts#pendingAsks`): what waits for the reader is docked above the
  composer, one line each; the history keeps a pointer and the trace. Quick ask is unchanged (hand-off to the chat window).
- **Refresh.** `ChangeView.affects` gains `models`; every door prefix of a Change's tool is understood
  (`project.ts#bareToolName`); Agents are re-read after each tool batch and twice at run end; model lists settle over 12 s.
- **Machines.** `shared/house-rules.ts` (two notes attached to every VoxLoom run: skills, tools and credentials; the machines
  Flybots runs bots on), "Runs on" in the New Agent dialog, replicas named `Name @machine`, offline server removal cleans this
  machine's side, `remoteA2aCommand` no longer makes the engine depend on `openssl`.
- **Settings → Engine** (`state/engine-view.ts`) and a header toggle that always names Skills, MCP and Routines.
- **Thinking** is always offered for an owned Agent; a model without levels says why.

## Implementation notes (2026-11-25): account events

VoxLoom's Agent API offers an account event stream (`capabilities.accountEvents`, `GET /api/agent/v1/events`; SDK `supportsAccountEvents`,
`subscribeAccountEvents`). Hints only: *an Agent changed*, *the model list changed*, *a Change is pending or settled*, *read everything*.

- **Main process** (`main/account-events.ts`, Electron-free, injectable): one subscription per VoxLoom-kind bot (the local engine and each
  server engine) whose engine is up and whose `meta()` offers the capability. Never for an A2A bot, never for an engine without it
  (asked once per engine start). `core.ts` calls `reconcile()` on every status, login and server-list change, so a subscription starts when an
  engine is ready, is replaced when its key changes (the local key rotates on every engine start) and ends when the engine stops or the bot is
  removed. A final error restarts it with backoff (1 s doubling to 30 s; one credential refresh after `unauthorized`), resuming with the last
  `seq`; a server without the route, or a key it refuses, ends the attempts until the engine restarts. The cursor stays in the service.
- **To the page**: one event, `EVENT_ACCOUNT_CHANGED`, to the chat window only (`EVENT_SURFACES`), payload `{ botId, kind: "agents" | "models" |
  "changes" | "reset" }` (`AccountHint`, rebuilt by `parseAccountHint` in the preload: any other shape is dropped). No account id, Agent id, token,
  origin or sequence number. Coalesced per bot and kind: the first hint goes at once, then at most one more per 300 ms if anything arrived.
  A `ready` after the first one (a gap) and a server `reset` both become `reset`.
- **Renderer** (`state/account-refresh.ts`, `app.tsx`): `agents` reads that bot's Agent list; `models` reads the model lists once (and the
  Agent list, status and bots); `changes` reads the inbox of the selected bot; `reset` does all of it. `BotCapabilities.accountEvents` selects
  the poll: 120 s safety net with the stream, 15 s without (rail and selected bot). The timed 0.8/2/5/12 s model settle is used only on an engine
  without the stream. Quick ask does not take the event (it reads when shown).
- **Thinking errors**: `invalid_arguments` (VoxLoom's save-time refusal, naming the offered levels) is shown in the server's sentence, and after
  a refused effort the model list is read again.
- Verified: `tests/account-events.test.ts` (fake backend), `tests/integration-account-events.test.ts` (a rename on a real engine at the
  vendored commit yields the `agents` hint). Not verified: the UI under Electron, key rotation across a real engine restart, a server over ssh.

## Implementation notes (group chat G1 UI)

First version of group chat in the app, phase G1 of `2026-11-25-group-chat.md`: one engine, one person; the members are the owner and their own
local Agents. It is built on the engine's `groups` capability (Agent API, SDK 1.4.16: `listGroups`, `createGroup`, `getGroup`, `updateGroup`,
`deleteGroup`, `addGroupAgents`, `removeGroupAgent`, `postGroupMessage`, `readGroup`, `groupEvents`, and `group.changed` / `group.activity` on
the account stream). The process model and the credential rule are unchanged: the page never calls an engine.

- **Main process** (`main/groups.ts`, Electron-free, injectable, `core.groups`): per VoxLoom-kind bot whose `meta()` offers `groups`, the calls of
  the chat window (list, get, create, update, delete, add and remove Agents, post, history, read) through the registry (one credential refresh,
  as everywhere), each answered as a projection (`main/project.ts`: names one line and bounded, text at most the engine's 16,000 characters,
  members at most 100, every id checked, event types this app does not draw become `other` and keep their place in the order). The owner is
  `you`: no account id of a person crosses, only an Agent's `{ ownerAccountId, agentId }` (which the page also holds from the Agent list) and
  the group id (26 characters, an opaque server id; validated by shape). A bot that is not a VoxLoom, or an engine without the capability,
  answers `unsupported` in the app's own sentence, put in the words of the engine in use (`engineWords`, so a bundled engine is never told to run
  a bare `voxloom update`).
- **Mentions**: the page sends the Agent refs the member list gave it; `groups.post` checks each against the group's CURRENT members (a fresh
  `getGroup`) before the engine sees a mention. Adding an Agent checks that its `ownerAccountId` is the signed-in account (the engine refuses an
  imported A2A Agent with `not_owner` regardless; its sentence reaches the page).
- **Live subscription**: one `groupEvents` stream per group a window has OPEN (`groups.open` starts it, `groups.close` stops it, as does the window
  going away, the bot being removed or the app quitting). It starts from the page's cursor (absent: the newest 100 events), resumes after the last
  seq it forwarded, backs off on failure (1 s doubling to 30 s; one credential refresh after `unauthorized`), pauses while the engine is down and
  starts again after a key rotation (`core.ts` calls `groups.reconcile()` next to the account events' `reconcile()`). A final verdict of the engine
  (an unknown group, no right) ends it with `closed: gone | failed`; a deleted group with `closed: deleted`. The page is told the state
  (`live | reconnecting | closed`) so a dropped connection is never silent.
- **History**: the log has no holes, so `groups.history` reads exactly the seqs between two bounds from the engine's own event stream and closes it
  (at most 200 events, 15 s). The engine has no "read before" route; this is the only way to page backwards.
- **Hints and unread**: `group.changed` and `group.activity` become one `groups` hint, `{ botId, kind: "groups", groupId }`; the group id is the only
  identifier a hint ever carries (`parseAccountHint` takes a third key only for that kind and only in the id's shape). Coalesced per bot, kind
  AND group, so a burst in one group never hides another. The unread count is the engine's own (`GroupSummary.unread`: messages from others after
  the read marker), read again with the list on a hint; no sequence number crosses. While a group is looked at (chat view, window focused) the page
  advances the engine's read marker (`groups.read`, debounced) to the newest seq it has folded.
- **IPC** (chat window only, `CHANNEL_SURFACES`; quick ask is refused every one): `groups.list`, `groups.get`, `groups.create`, `groups.update`,
  `groups.delete`, `groups.members.add`, `groups.members.remove`, `groups.post`, `groups.history`, `groups.read`, `groups.open`, `groups.close`,
  and one event channel `EVENT_GROUP` (`flybots:groups.event`) carrying `GroupStreamView` (`shared/groups.ts`): a projected logged event, a live
  frame (typing, streamed text) or the state of the stream, for the groups that window has open only. The preload rebuilds every message with
  `parseGroupStreamView` and drops any other shape. Validators bound everything: group id and event id patterns, a one-line name of 1-120
  characters, 1-16 distinct Agents, a consistent routing (a facilitator exactly with the facilitator policy), text of 1-16,000 characters with no
  control characters or lone surrogates, non-negative integer cursors, `after` xor `before`.
- **Renderer state** (`state/groups.ts`, pure): a per-group timeline folds logged events by seq (idempotent: an event whose seq was folded is
  ignored, so replay, resume, the answer of `groups.post` and the stream all meet in one place whatever their order; an older page adds items
  only and can never start or end a turn), keeps who is thinking (`turn.granted` until `turn.ended`) and the text of a reply being written
  (`message.delta`, cleared by that Agent's `message.posted` or the turn's end), and shows an optimistic post keyed by its `eventId` until the
  logged event with that id replaces it; a refusal marks it failed with the reason and Retry sends the same id again (the engine treats it as the
  same message). `app-state.ts` has one selection model: choosing a group leaves the Agent's conversation and choosing an Agent, an earlier
  conversation, a bot or a quick-ask target leaves the group, so the rail highlights exactly one row.
- **UI**: a Groups section in the rail under Agents (`GroupRail.tsx`; unread count; the + is disabled, with the reason as its title and a note, where
  the selected engine lacks `groups`). New group (`NewGroupDialog.tsx`, `state/new-group.ts`): in G1, a name and at least one of your Agents on that engine (G2 adds linked machines);
  imported A2A Agents and Agents someone else owns are shown disabled with "Only its owner can add this Agent", Qoder cloud Agents with "Not supported
  in groups yet" (**superseded: see "Qoder Cloud Agents in groups" below**); the owner's row reads "You - added because you own <Agent>"; with two or more Agents the routing is "Only when mentioned"
  (default) or "One Agent answers unaddressed messages" with a picker. The group view (`GroupView.tsx`) reuses the bubble and Markdown components:
  an author on every message (an Agent with its avatar and the icon setting, you on the right), progress prose with one "X is thinking..." line, streamed text, one quiet line
  for a turn that ended `silent | failed | unavailable | cancelled` with the reason in words (`turnOutcomeText`; a turn that needs an approval or a
  question says that groups do not support it yet and to ask in the Agent's own conversation; relay chain caps say they were reached), notices
  for who joined or left, an empty state and error states that say what to do. It has none of an Agent's own controls: no model or effort select,
  no approval dock, no run details, no capabilities drawer. The composer (`GroupComposer.tsx`) offers `@` autocomplete over the group's Agents
  (`state/mentions.ts`: the query is everything typed after an `@` that does not follow an ASCII word character, the engine's own rule, because
  handles may contain spaces and Chinese text has none; arrows move, Enter or Tab accept, Escape closes). Nothing is taken while an input method
  composes (`isComposing` or keyCode 229); the built-in input method swallows its own keys in the capture phase before the page sees them, and its
  committed text arrives as an `input` event, so the picker follows it. Enter sends (`shouldSend`), Shift+Enter is a new line. The members panel
  (`GroupMembersPanel.tsx`) names who is in the group and why, renames, sets the routing, adds and removes your Agents (those that cannot be added
  are listed with the reason) and deletes after a confirmation that says what stays on the engine.
- **Limits surfaced, not hidden**: one engine and one person (an A2A or imported Agent cannot be added; Qoder cloud Agents cannot be added yet);
  a turn that needs an approval or a question ends `failed` with `waiting_for_approval` / `waiting_for_input` (**superseded for engines with SDK 1.4.18: the turn waits for the owner, see "waiting turns in groups" below**); no attachments, edit, delete of a
  message, invitations or presence. Quick ask neither shows nor posts to a group.
- **Deviations from the design**: (1) unread is the engine's count re-read on a hint, not counted in the main process from `groupSeq` (a sequence
  number would have to cross, or be kept per group in main, for no gain). (2) The engine's event ids for the events it writes itself (a turn's grant
  is named after the message and the Agent) are longer and use more characters than the ids a client may choose; the projection accepts any
  printable id of up to 200 characters. (3) `groups.history` is built on the event stream (there is no read-before route). (4) A QCA Agent row in
  New group is recognised by its host (`api.qoder.com[.cn]`), because a bot view carries no marker (superseded: `main/qca-group.ts` says which connections are Qoder's).
- Verified: `tests/groups-main.test.ts` (service and projections against a scripted engine), `tests/groups-ipc.test.ts` (validators, channel lists,
  handlers), `tests/account-events.test.ts` (the `groups` hint), `tests/groups-state.test.ts` (timeline, slice, selection, mentions, dialog),
  `tests/groups-ui.test.tsx` (rail, dialog, timeline, mention list, members panel, view), `tests/integration-groups.test.ts` (a real `voxloom up` at the
  vendored commit and a scripted model: two Agents, a group, open, an `@` post, the events in order, the hint, unread and read, history, members,
  delete), and a headless Electron run with the real engine (screenshots at 720 and 1100 px; see the task report). Not verified: a real model's
  answers in a group, approvals in a group (refused by the engine), two machines, a server over ssh, keyboard behaviour of a system input method
  (only the built-in one was driven), the packaged build. Since the engine (SDK 1.4.17) holds a run admitted while its executor reloads models,
  the integration test asserts the Agent's reply every time (the earlier warm-up fallback is gone).

## Implementation notes (waiting turns in groups)

Engine side (VoxLoom `a7e8ae99`, SDK 1.4.18): a group turn whose run needs its Agent's owner is parked, not failed. The log gets
`turn.waiting { agent, chainId, grantSeq, kind: "approval" | "input" }` (no run id); the owner-only `GET /groups/:id` carries `waiting: [{ agent,
grantSeq, runId, kind, sinceSeq }]`; the owner decides through the ordinary run routes (`approve`, `reply`); `turn.ended` follows (replied, failed,
cancelled, or `failed` / `owner_timeout` after `settings.waiting.ownerTimeoutSeconds`, default 1800, 60 to 86,400). A group run takes no standing approval.

- **The run id stays in main.** `GroupDetailView.waiting` is `[{ agent, grantSeq, kind, sinceSeq }]` (`project.ts#toGroupDetailView`); the page
  addresses a wait by `{ botId, groupId, agent, grantSeq }`. `GroupsService.waitingGet / waitingDecide / waitingReply` read the group's own `waiting`
  list again for every call (a stale or invented grant, another Agent's grant or another group is `not_found`: "This Agent is not waiting for you any
  more"), take the run id from the entry, and call `getRun`, `approve` and `reply`. A question cannot be approved and an approval cannot be replied to
  (`invalid_request`). The answer is `GroupWaitingView` (`toGroupWaitingView`): the run as `toRunView` projects it (approvals exactly as for an
  ordinary run, each with its own revision) without run id, conversation, Changes, `standingEligible` / `standingScope` or `placement`.
- **IPC** (chat window only): `groups.waiting.get { botId, groupId, agent, grantSeq }`, `groups.waiting.decide { ..., approvalId, expectedRevision,
  decision: "approve" | "reject" }` (no `approve_always`, no `where`: the validator refuses both), `groups.waiting.reply { ..., expectedRevision,
  message }`, and `groups.update` gains `waitSeconds` (60 to 86,400). The expected revision is the approval's own when it has one, else the run's, as the
  Agent conversation does it; the engine's CAS refusal comes back with its code and the dock reads the wait again.
- **Timeline** (`state/groups.ts`): `turn.waiting` is a timeline line ("Builder is waiting for you" / "Reviewer asked you a question"; past tense once
  the wait is over) and a `waits` entry until `turn.ended` for that grant or the live `turn.typing` / delta frame of the resumed turn (the log shows
  nothing between the decision and `turn.ended`). The group view's `waiting` list seeds and prunes `waits` (a window that was away); a wait the log
  showed after the list was read is kept. A parked turn is not drawn as "thinking". `owner_timeout` and the old `waiting_for_*` endings are in words
  (the latter now says the engine is too old to ask inside a group, instead of "groups do not support this").
- **Dock** (`GroupWaitingDock.tsx`, `use-group-waiting.ts`, `state/group-waiting.ts`): the same compact `ApprovalCard` and `QuestionCard` as an
  Agent's conversation, above the composer, one block per waiting turn. `ApprovalCard` gets `noStanding`: "Always allow" is never offered (and the
  projection carries no offer). After a decision the dock says "Sent. Waiting for <Agent> to carry on..." until the log's `turn.ended`; a refusal
  keeps its sentence under the card.
- **Members panel**: "Wait for me up to" (5 minutes, 30 minutes, 2 hours, 24 hours; another value the engine holds is shown as it is).
- **Verified**: `tests/group-waiting.test.ts` (projection, service against `FakeGroupsBackend.parkTurn`, validators and channel lists, timeline fold,
  dock state, words), `tests/groups-ui.test.tsx` (dock, timeline lines, members setting, dialog sentence), and `tests/integration-groups.test.ts`
  against a real `voxloom up` at the vendored commit: a scripted model asks a question, the wait is read and answered through the new calls, the
  Agent's answer and `turn.ended` follow, no run id appears in anything the window received. **Not verified**: an approval wait against a real engine
  (the scripted model has no tool that needs one), `owner_timeout` against a real engine (the minimum is a minute), the dock under Electron.

## Implementation notes (Qoder Cloud Agents in groups)

Engine side (VoxLoom `a7e8ae99`, SDK 1.4.18): a Qoder Cloud Agent (QCA) that this desktop registered with the engine (`POST /qca-outbound/register`,
`qca_outbound_targets`, capability `qcaOutbound`) can be added to a group by the account it is registered under, like a local Agent; the member carries
`agentKind: "qca"` (on `member.joined` and in the group view). A mention queues a delivery that the desktop's worker reviews, claims and reports; the
turn's failures end it with `qca_offline | qca_failed | qca_egress_denied | qca_timeout | qca_needs_input | qca_start_failed | qca_unknown_outcome` and
`turn.ended.detail` (the reason in words, at most 300 characters).

- **Which ref is a QCA.** `qcaGroupTarget(userId, ref)` accepts `ref.ownerAccountId === userId` and `ref.agentId` equal to a registered target's
  `agentId`. `QcaOutboundWorker` registers each MANAGED Qoder connection (`BotRecord.managedQca`) with the local engine as `agentId = the Flybots bot id`,
  every 15 s. So the ref is `{ ownerAccountId: <the account the local engine is signed in as>, agentId: <bot id> }` and nothing else: no card address
  or template id crosses. `main/qca-group.ts#qcaGroupTargets` (pure) projects it as `QcaGroupTargetView { botId, name, state, agent }`.
- **When it can be added** (`state`): `ready` only when the connection is managed, the worker runs, the engine is ready and signed in, the engine
  reports `qcaOutbound` and the worker registered it in the last 45 s (`REGISTERED_FRESH_MS`). Otherwise the state is the precise reason shown in words
  (`QCA_REASONS`): `not_managed` (connected without collaboration, so never registered: connect it again with collaboration on), `worker_not_running`,
  `engine_not_ready`, `engine_too_old` (no `qcaOutbound`: update VoxLoom), `not_registered` (a few seconds after connecting). `QcaOutboundWorker.groupState()`
  gives the worker's side (running, capability seen, when each connection was registered). A group that lives on a SERVER's engine cannot take one
  (`not_local`): the connections are registered with this computer's VoxLoom only. Imported A2A Agents stay disabled ("Only its owner can add this Agent").
- **IPC.** `groups.qcaTargets` (chat window only, no payload) answers the list. The New group dialog and the members panel read it while open (every 4 s,
  because a connection is registered a moment after it is made).
- **UI.** A QCA row has the "Qoder" chip and the line "Runs in Qoder's cloud on your Qoder account"; in the members panel a QCA member is marked the same
  way, and "Add a Qoder Cloud Agent" lists the connections not in the group yet. In the timeline a QCA member's messages and typing line carry the chip.
  The `qca_*` endings are sentences in words ("Qoder helper is offline: Qoder Agents are reached through this computer's Flybots ..."), and the turn's
  `detail` is shown beside it as quoted, one-line text of at most 300 characters (`turnDetailText`: control characters removed, rendered as a text node, never
  markup). The projection keeps `detail` bounded too.
- **The review dialog (`desktop.confirmCloud`, `main/qca-review.ts`).** `QcaOutboundWorker` asks the owner before the first delivery, once per standing
  grant (`collab-grants`): a granted standing authorization covers every later delivery, an Agent's call or a group mention, without asking. The first time
  a QCA is mentioned in a group and no grant exists, the owner sees a native confirmation. Its old text (Chinese only) said "local assistants can send
  messages to a QCA connection" and listed the message as "the message to be sent": misleading for a group, where what is sent is the group's transcript
  excerpt as the engine renders it for any member's turn (the recent messages of the group, oldest first, including what the other members and other
  Agents wrote). The worker now recognises that delivery by the engine's own opening line of a turn (`You are "<Agent>", a member of the group chat
  "<group>". Members: ...`: the review carries no marker, so this is a recognition of the text, with the old wording as the fallback for anything else) and
  asks, in Chinese and English: "Send this group's messages to Qoder?" with the group's name, the sentence that the transcript including what other members wrote goes to Qoder's
  cloud and runs on the owner's Qoder account, that the authorization is standing and shared with QCA collaboration (kept after a restart; a mention of
  any Qoder Agent in any group is sent without asking again), and the whole text that will be sent; the button reads "Allow and send". A refusal is
  `approve: false`, the engine ends the turn `failed / qca_egress_denied`, and the page says Flybots did not authorise sending the group's messages to Qoder.
  **Deviation to know about:** the standing grant is deliberately the same one as for Agent calls (a group delivery does not ask again after it); a stricter
  per-group consent is a separate decision.
- **Verified:** `tests/qca-group.test.ts` (refs and states, review text, projection, channel, service), `tests/qca-outbound-worker.test.ts` (group
  mention asks in the group's words and then rides the grant; a refusal keeps no grant; `groupState`), `tests/groups-state.test.ts` and
  `tests/groups-ui.test.tsx` (rows, reasons, chip, members panel, timeline, every `qca_*` sentence, detail rendered as text), and
  `tests/integration-groups.test.ts` against a real `voxloom up`: a QCA registered with the engine joins a group as `agentKind: "qca"`, a mention is
  reviewed (the review text is recognised as a group delivery), claimed and reported by the test in the desktop's place, the answer and `turn.ended`
  arrive, and a denied review ends the turn `qca_egress_denied` with the engine's detail. **Not verified:** a real Qoder account or cloud agent, the native confirmation dialog under Electron, the worker registering and
  the dialog listing it end to end in the running app, `qca_offline` against a real engine (heartbeat expiry).

## Implementation notes (follow-ups of 2026-11-25: models honesty, house rules, e2e smoke, collaboration port)

### Models honesty (`executorCurrent`)

- **What the engine says.** With the `modelExecutorState` capability `GET /models` also carries `executorCurrent`: whether the executor that runs Agents has
  read the model configuration that is current now. A model just added or chosen is listed at once; a run admitted before the flag is true waits for the
  executor to be replaced, or, when running work holds it, is refused with the retryable reason `executor_model_pending` (a terminal event's `reasonCode`).
  `models.changed` is published again when the flag flips.
- **Main.** `ModelCatalog.list` reads `modelsState()` where the capability exists (one read: the list and the flag) and puts `executorCurrent` on
  `ModelListOutcome` (`models.list`) only as a boolean; an engine without the capability, a host that does not supervise the executor (`null`) and an SDK
  without the call leave it out.
- **Page.** `state/models-loading.ts`. While the flag is `false` the status line adds "VoxLoom is loading the new model…" (its title says what that means)
  and the Models page a note; both read it from the lists the page already reads, and those are read again on the `models` hint (`models.changed`), so
  nothing polls: an engine with the account stream flips it on the event, one without keeps the existing settle reads (0.8 / 2 / 5 / 12 s) after a change.
  A run that ended `executor_model_pending` shows "The engine is still loading the new model. Send again in a moment." instead of a generic failure
  (`failure.ts`; the composer notice for a refusal carrying that code says the same); a group turn with that reason says it in words too.
- **Verified:** `tests/models-honesty.test.tsx`, and `tests/integration-models.test.ts` against a real `voxloom up` (the flag is a boolean after a model is
  added and turns true on its own). **Not verified:** the line under Electron, and the refusal itself against a real engine (it needs a run admitted
  while a replacement waits for running work).

### House rules and `placement`

`shared/house-rules.ts#machinesNote` takes `placement`: true only when the engine THE RUN IS ON reports `agentPlacement` (`runs.start` reads `features(botId, { fresh: true })`,
already read for the setup note). With it the note says: `create_agent` creates on the Agent's own machine; to create on another listed machine call
`propose_create_agent` with that machine's name, exactly as written between 「」 in the note, as `placement` (this computer is "desktop"); only a listed name,
never an invented one or the Agent's own machine; the owner sees "Create on <machine>" (the machine must be connected, else the owner is asked to connect it
first) and the Agent is created there when it is approved; and still: no local Agent that merely knows the address, no remote-command tool in its place. Without the
capability the earlier wording stays word for word (no `placement` argument is mentioned; the owner is sent to New Agent → "Runs on"). The note has its own size pin
(`MACHINES_MAX`, 2,000 characters, for this computer and eight servers with 80-character names); the house rules keep `HOUSE_RULES_MAX`.
**Verified:** `tests/machines.test.ts` (both texts, the pin, and a started run's context through the real handlers for an engine with and without the capability).
**Not verified:** a real model proposing a placement after reading the note (the scripted model of `tests/fake-model.ts` proposes one by instruction, in
`tests/integration-placement.test.ts`, as before).

### Collaboration over ssh is optional (`#spawnRemote`, `remote.ts`)

Before: one ssh process carried the engine's forward and both A2A forwards under `ExitOnForwardFailure=yes`, so a busy collaboration port on either side
(another Flybots using the same server and the same local A2A port is the usual cause) failed the whole server start.
Now the engine's connection carries only `-L <engine port>` and keeps `ExitOnForwardFailure=yes`: no engine forward, no engine. The A2A forwards are a **second
ssh process** (`SidecarManager#connectCollaboration`), started when the engine reports ready, with its own `ExitOnForwardFailure=yes`, the same `BatchMode` options,
`-L <remote A2A port>` and `-R <local A2A port>` (loopback, numbers only, `remoteA2aForwards`) and the fixed remote command `echo flybots-collaboration-ready; exec cat
>/dev/null`. The line proves both forwards exist (the server answers a remote forward before it starts the command, and ssh ends first when a forward failed); `cat`
on stdin is the lifeline, so closing the app, killing it, or `stop()` ends the process and its forwards, as for the engine. A ControlMaster with `ssh -O forward`
was not chosen: it could not be tried here (no sshd on this machine) and whether a refused multiplexed forward leaves the master alive is OpenSSH behaviour this change
would then depend on; a separate process uses only options the app already relies on, at the price of a second authenticated connection (key or agent, never a prompt).
Nothing typed in the page reaches either process: the destination passes `shared/remote-host.ts`, the commands are fixed words, ports and a checksum.
- **When the forwards cannot be set up** the engine keeps running; `ServerStatus.collaborationProblem` (from `SidecarManager.collaborationProblem`, shown on the Network
  page) names the busy port and its side ("Port 47824 on this computer is already in use ..." / "Port 47822 on <server> is already in use ...") or ssh's own last line and
  the `AllowTcpForwarding` hint, and says that Flybots tries again by itself: after 5, 15, 30, 60, 120 s and then every 300 s while the engine runs. A connection that was up and
  drops says so and reconnects. The Agent Card sync waits for `collaborationReady` instead of failing with its own generic problem.
- **The server's own listener.** If the engine on the server cannot take its A2A listener (it exits before ready with an address-in-use message while started with the A2A
  environment), it is started again once without collaboration and the problem says which port; collaboration then returns when Flybots is started again. This path is
  tested with a fake engine; what a real VoxLoom does with a busy A2A port was not checked.
- **Verified:** `tests/remote-collab.test.ts` (fake ssh refusing the local or the remote forward as OpenSSH words it; the engine runs and later connects when the port frees;
  a dropped connection comes back without touching the engine; stop ends both processes; the arguments). **Not verified:** a real sshd and real port conflicts, macOS ssh,
  a real VoxLoom's reaction to a busy A2A port.

### Private Agent collaboration between two SSH servers

In Network, connect the two enrolled servers, then approve that pair in the native confirmation. This gives enabled Agents you own on each
server access to the other's owned Agent Cards. For example, ask an Agent on the first server to delegate to the Agent named
`<name> @<second server>`. VoxLoom uses its existing Agent directory and A2A calls, and the result returns to the original conversation.
The desktop's individual SSH collaborations do not grant server-to-server access. Each pair has its own grant, bound to the
signed-in owner accounts and each engine's stable identity when its API supplies one. Changing a bound identity requires a new confirmation.

Each receiving server needs Python 3.8 or later, a verified SSH host key, and OpenSSH Unix-socket forwarding. For each direction, SSH
places a reverse Unix socket in an owner-only directory created for that connection. A fixed Python relay binds IPv4 loopback and
copies connections through that socket to the other engine's existing desktop loopback forward. The relay never creates a server TCP
listener through OpenSSH, so the SSH server's `GatewayPorts` policy cannot widen its bind. VoxLoom checks the source's certificate
fingerprint. The bearer key passes through main-process memory for import. Only cleanup metadata is persisted by Flybots. The
renderer sees pair status and recovery guidance.

A busy port, missing helper, or failed direction closes both routes without stopping either engine. Disconnecting or removing a server
closes both routes and revokes its pair's Agent Cards. If a server is offline, the desktop records the outstanding cleanup and completes
it when that enrolled host and owner are reachable. Quitting closes both routes and keeps the consent for the next start. Flybots cleans
up the old pair's cards before reopening a route, then issues cards for its currently enabled Agents.

At the current engine revision, the applied import Change can omit its generated Agent ref. Flybots writes a unique receipt marker to the
replica’s profile and checks the owner, pinned loopback port and bearer authentication on readback. VoxLoom derives a single-line tagline
from the first 100 UTF-16 units of the 600-unit description. The importer keeps both cuts valid for Unicode. Once the SDK returns the
new Agent row, cleanup is restricted to that exact ref. A manual copy of the card remains the user’s Agent. The pinned SDK declares
`AgentInfo.serviceProfile` as a string, while the real owned-agent response supplies an object with `intro`. Returning the affected ref on
the applied import Change and typing the owned profile would remove the need for this correlation.

### The e2e smoke script

- **The bridge check.** `scripts/e2e-bridge.mts` (shared with `tests/e2e-bridge.test.ts`). The old check matched `/origin|token|key/` on the names of the
  bridge's members and failed in quick ask on `rotateProviderKey` (the chat window's check already excepted it by name). Now every member must be a plain method
  (a value or a getter on the bridge could carry an origin, token or key) and a method with one of the words in its name must be on a reviewed allowlist, each
  with its reason (`rotateProviderKey`: it takes a key the user typed, it returns the provider list). A new method with such a name fails until it is read and added.
  It cannot see a method with an innocent name that returns a credential: that is held by the typed IPC surface, where every answer is a projection.
- **Cases that moved with the UI** (all updated to the new behaviour, none dropped): the views are in the "⋯ Navigation" menu (a closed `<details>`); the
  Bots view is the Network page (the external A2A form is its folded "advanced" section, label "Add an A2A Agent"); "Import Agent…" opens a dialog whose
  "Local .vxagent copy" tab leads to the native chooser; every Agent row carries its actions menu as a hidden `role=dialog` popover, so dialogs are counted as
  `:visible`; there are two `+` buttons (Agents and Groups); the built-in input method's hint overlays part of the New Agent dialog, so the icon radio is
  activated by its click event; the management switch was removed (the script asserts its absence). Added: the capability toggle reads "Skills n · MCP n ·
  Routines n", the status line has no trailing "· Agent:", no approval dock while nothing waits, the Settings Engine card, the Groups rail with New group. **Not
  covered by the script:** an approval in the dock (it needs a model that asks for one; unit-tested in `tests/approval-dock.test.tsx`).

## Implementation notes (credential file fields, placement of new Agents)

Two engine features (VoxLoom `d3c6a654`, SDK 1.4.16; vendored again at SDK 1.4.17) and what Flybots does with them.

### Credential files in the secure-input window (`kind: "file"`)

- **The field.** A Change field may carry `kind: "file"` (`add_stdio_mcp_server` with `secretFiles: [{ name, env }]` gives `file:<name>`;
  `rotate_mcp_server_credentials` gives slots `bearerToken`, `header:<n>`, `env:<n>`, `file:<n>`). Its value is multi-line text of up to 64 KiB
  (`AGENT_API_CHANGES.fileValueMaxBytes`; ordinary fields keep 8192 characters). The host stores it in a private file; the model only knows the name.
  `ChangeFieldView.kind` crosses to the chat window too (name, label, kind: the card says "(a file)"), never a value. A file kind under a name without
  the `file:` prefix, or a kind this version does not know, makes the Change unreadable (`fieldsOf` returns null: never guessed).
- **Two ways to fill it.** The window draws a masked monospace textarea (Show/Hide, no spell check, no autocomplete, byte counter against 64 KiB) and a
  "Choose file..." button. The file is chosen in a native open dialog (modal over the secure window) and read by the MAIN process
  (`secure-input.ts#chooseFile`, `secret-file.ts`): at most 64 KiB (`readBundleFile`'s bounded read), strict UTF-8 (a NUL, invalid UTF-8, a blank file or
  a larger one is refused with a sentence: `too_large | not_text | unreadable`). Main holds the content in the pending request, the page is told the
  file's base name and size (`SecureRequestView.loaded`, "cert.pem - 2.1 KB loaded" with a Clear button). The page never has the path or the bytes
  unless the user pastes them. A field has one source: loading a file clears typed text, typing is off while a file is loaded, and submitting both for
  one field is refused by name.
- **Lifetime.** The content is dropped when the request ends (submit that settles, cancel, expiry, window close, a settled or vanished Change), when
  the user clears it, and when a re-frozen Change no longer has that file field. A failed call keeps it (like typed values) so the user can retry;
  a file chosen while the request ends is never stored. On submit main merges the held content with the typed values for the one `decideChange` call.
  Error scrubbing covers the content and each line of it (lines of 8+ characters), so an engine error that echoes one line cannot leak it.
- **IPC.** New channels `secure.chooseFile { requestId, field }` -> `{ status: "loaded", name, bytes } | cancelled | too_large | not_text | unreadable`
  and `secure.clearFile { requestId, field }`, both served to the secure window only. The validators accept `file:<name>` field names
  (`[A-Za-z0-9._-]{1,64}`), limit a `file:` value by bytes (64 KiB, no NUL) and the others by characters, and let `values` be empty (a field whose
  content main holds is not sent by the page). The dialog and the bounded read are injected (`SecureInputDeps.files`, `createCore({ secureFiles })`), so
  the service is tested without Electron.
- **Rotate credentials.** The capabilities drawer lists each MCP server with a "Rotate credentials for <server>" quick-fill. No other UI.
- **Verified:** `tests/secure-input.test.ts` (validators, per-window lists, the service with a fake dialog, the canary for file content and its lines),
  `tests/secure-file-field.test.tsx` (reducer, projection, strict check, markup), `tests/integration-secret-file.test.ts` (a real `voxloom up` at the
  vendored commit: a stdio server added with one secret file and then rotated through the Change and the secure-input service; the engine lists the
  file as `configured: true`; the content, the chosen path and the directory appear in nothing Flybots projected; a binary file is refused before
  the engine). **Not verified:** the native open dialog and main-to-page IPC under Electron. The built secure page (`dist/renderer/secure.html`) was rendered in real
  Electron under xvfb with a stub `window.flybots` and screenshotted with a file field empty and loaded ("client-cert.pem - 2.1 KB loaded" with Clear);
  that checks the markup and styles only.

### Placement of new Agents (`agentPlacement`)

- **What the engine does.** A pending `agent_create` Change (and the same approval on the run door) may carry `placement`: an opaque machine name
  the app listed in its machines note (`shared/house-rules.ts#machinesNote`: this computer is "desktop", a server by `ServerRecord.name`). Approving it on
  the engine it was proposed on is refused with `placement_elsewhere` (409) unless the decision carries `placement: "here"`. The run-approval door
  (`POST /runs/:id/approvals/:id`) accepts only `expectedRevision` and `decision`, so it cannot carry the override.
- **Resolution (main).** `placement.ts#resolvePlacement` reads the string as data (one line, 80 characters, control characters and backticks removed),
  compares it case-insensitively with the machines Flybots runs (`machinesOf`: "desktop", then each server), and says `here` when that machine is the
  one the Change lives on, `{ botId, name }` for another machine, `unknown` otherwise. `BackendRegistry.placements` (set in `core.ts`) gives it to
  `features(botId).placementOf` only where the server advertises `agentPlacement`; `ChangeView.placement` and `ApprovalView.placement` (agent_create
  self approvals) are projected from it. A server without the capability, and an A2A bot, have none and nothing changes.
- **Cards.** Another machine: the text "<Agent> asked to create this Agent on <machine>.", primary "Create on <machine>", secondary "Create here
  instead", Reject, and no "always allow". Unknown machine: the sentence says Flybots runs no machine by that name; "Create here instead" and Reject.
  `here` or no placement: the ordinary card. ChangeCard (compact and full), the Changes inbox, and ApprovalCard share `PlacementButtons`.
- **`changes.decide` / `runs.approve` gain `where: "there" | "here"`** (only with `approve`; the validators refuse it with anything else).
  Without `where`, a Change whose placement resolves here is decided with `placement: "here"`; one for another machine is not overridden, and the
  engine's refusal comes back as a sentence naming both choices.
- **The "there" flow** (`placed-agents.ts`, `ipc-handlers.ts#placeFromChange` / `decidePlaced`): (1) read the Change from the proposing engine
  (run door: the run, and the self approval whose revision must equal the one the card showed); (2) it must be pending, an `agent_create` proposal
  with a `placement`, and carry the digest the card showed, else the card is refreshed and nothing is created; (3) the placement must resolve to another
  machine Flybots has, which must be connected (else "Connect <machine> first", nothing created); (4) create the Agent on the TARGET engine through
  `AgentCreation.create` with only machine fields: the name (item with field `displayName`/`name`), instructions only if an item with field
  `instructions` exposes the full `text` (<= 20 000 characters), never a model id (the target's default is used) and no limits; otherwise the starter
  persona, so the setup conversation runs as after New Agent; (5) ONLY after that succeeded reject the original (`decideChange(reject, digest)` /
  `approve(reject)`); (6) the outcome `{ status: "placed", placed: { botId, machine, agent, rejected, message? }, change }` (run door: `RunViewModel.placed`)
  makes the renderer run the New Agent `onCreated` flow (select that machine's bot and the new Agent, open its setup conversation). A creation failure
  leaves the Change pending and throws a sentence ("Could not create the Agent on <machine>: ... still waiting"; no model there says to add one). A rejection
  failure after creation keeps the Agent and says to reject the request. **Idempotency:** the submission id is `placed-` + a hash of the Change id and the
  target (`placedSubmission`), so a retry replays the same `create_agent` on the target.
- **"here" at the run door** cannot carry the override, so main decides the same proposal through its Change (model-origin Change id = approval id),
  after checking the Change is pending, carries the same placement and the same items as the approval the card showed.
- **Deviations.** The engine's reject carries no reason, so the original is rejected without one and the card says why. `machinesNote` told the
  model it cannot name a machine at first; it now does follow the capability (see "house rules and `placement`" below).
- **Verified:** `tests/placement.test.ts` (resolution, projection, validators, the "there" flow with two fake engines: order, target failure, offline,
  unknown, digest mismatch, retry idempotency, instructions carried only when exposed, model never; the override; the run door),
  `tests/placement-ui.test.tsx` (cards, inbox, approval card, reducer), `tests/integration-placement.test.ts` (one real engine, the "here" path only: the
  proposal's placement is projected, a plain approve for another machine is refused in words, "Create here instead" and a placement that resolves here
  create the Agent through the run door and the Change door). **Not verified:** the "there" path against two real engines (this machine runs one; it is
  covered with fakes), a real model proposing a placement, a server over ssh, the cards under Electron.

## Implementation notes (group chat G2: one person's groups across machines)

Engine side (VoxLoom `243978a3`, SDK 1.4.19, `docs/group-links-client-wiring.md` there): capability `groupLinks`, `meta.engine { id, publicKey, fingerprint, link? }`,
person links, a home that sequences each group and replicas on every member engine, an outbox for posts made while the home is away, presence, hand-over
and forced takeover of the home. This is the desktop side. Design: `2026-11-25-group-chat.md` sections 1, 2, 3 (Presence) and 7.

- **Groups belong to the person, not to a bot.** `groups.list` takes no payload and answers ONE row per `groupId` across every connected engine
  (`GroupsService.list`); the rail no longer follows the selected bot, and choosing a group no longer switches the bot (`select_group` leaves
  `selectedBotId` alone). Page state files a group's detail and timeline under its id alone (`groupKey` ignores the bot); `botId` on a row, a detail or a
  stream message is where the app read the group LAST, a hint the page sends back and the main process ignores in favour of its own index of where
  each group lives (`#places`, rebuilt by every list). `GroupSummaryView` gained `botId` and `place` (`GroupPlaceView`: home machine name and bot,
  `viaHome`, `away`, `reason`, `since`, `legacy`); `GroupDetailView` gained `queued` (the posts the engine holds for the home); agent members gained `machine`
  and `presence`. Nothing else crosses: no engine id, public key, fingerprint, token, origin or certificate pin (tests assert it on the views, the
  machine list and the event channel).
- **Routing** (`groups.ts`): reads, posts, history and the live stream go through the HOME when its engine is connected, otherwise through a connected
  copy (`#readBot`/`#routeOf`); management (rename, routing, wait time, add, remove, delete, move) always goes to the home, and when the home is not
  connected the reason is "This group lives on <machine>, which is not connected". A post through a copy comes back as `queued` (HTTP 202,
  `event.seq` 0): `GroupPostView.queued`. `groups.withdraw { botId, groupId, eventId }` takes it back from the copy's outbox (`already_delivered` and
  `in_flight` are said in words). Waiting turns are decided through the engine that runs the Agent (the owner account of the Agent names it), and the detail
  unions the `waiting` lists of every engine.
- **The live stream follows the home** (`#retarget`, called by `reconcile()` on every engine change and after a move): one subscription per open
  group, keyed by group id; when the home's engine goes the stream reads through a copy and goes back when the home returns. The cursor is a seq and
  the log has no holes, so a switch neither repeats nor drops an event; a copy that has not reached the cursor yet is waited for ("This copy of the group
  is catching up") instead of failing, and the page's fold is idempotent by seq and `eventId` besides.
- **Person link** (`group-links.ts`, `GroupLinks.sync`): one statement `{ personId, accounts }` over the local engine and every connected engine with
  `groupLinks`; each engine signs for its own account (`signPersonLink`), then each stores it (`putPersonLink`). `personId` (`fb-` + 24 hex) is made once and
  kept in settings.json (`personId`); signatures and keys are never kept. Idempotent: when every engine already holds a statement that names all of them,
  nothing is signed. An engine that cannot sign, store or be read is that engine's state in `groups.links` (`link: "failed"`, with the reason) and the others
  are linked without it; it is tried again every 15 s and on every engine change (`core.ts#linkSoon`). Offline engines are not touched (the statement is not
  shrunk because a server blinked); a removal re-signs without the removed account or, when one engine is left, deletes the link.
- **Adding an Agent of another machine** (`GroupsService.memberSources` resolves each owner, and `GroupLinks.prepareMembers` prepares the signed joins used by Create and Members):
  (1) `attestGroupAgent` on the member's engine; (2) `addRemoteGroupAgents` on the home (it returns a token ONCE per member engine that had none); (3)
  `putGroupLink` on the member's engine. The token lives in main memory for those calls: never logged, never returned, never stored. Partial failures:
  the put is tried 3 times with the same token; then the home mints a new one (`mintGroupLinkToken`) and the put is tried 3 times again; if it still cannot
  be completed the member is taken out again on the home (`removeGroupAgent`) and the message says so; if even that fails the message says the Agent is in the
  group and cannot connect, and to remove it in Members. A creation that fails after the group exists says the group was created and what was not added.
  A group needs at least one selected Agent. Its creator is a human administrator, so its home can start with zero resident Agents.
  Flybots verifies the other machines' attestations before creation, checks the home account and engine again, joins those members and saves the chosen routing.
  A single remote member answers unaddressed messages. Members also lets the administrator restore routing after a partial creation.
- **Reachability** (the answer to "what origin does each engine advertise"): the local engine is started with `VOXLOOM_PERSONAL_SSH_A2A_ORIGIN=https://127.0.0.1:47823`
  (main.ts `sshA2aIdentity`; 47823, or a free port when that one is taken) and its own certificate, each server's engine with `https://127.0.0.1:<collaborationPort>`
  (47824 + n, `remoteA2aCommand`, certificate generated on the server); `meta.engine.link` is exactly that origin with the SHA-256 of that certificate (verified
  against two real engines started with those variables: `tests/integration-groups-links.test.ts`). The forwards (`remoteA2aForwards`) make each engine's origin
  reachable from this computer's engine and the reverse at the same address. **Group links connect each server to the desktop.**
  A group spanning two SSH servers therefore lives on this computer. Private Agent-call pairing between servers is a separate authorization. An engine started without the SSH A2A variables (a build without a2a, a server without `openssl`, collaboration turned off) advertises no `link`:
  it can be a member but not a home, and the dialogs say "This VoxLoom does not say where other machines can reach it, so it cannot host a group other machines join".
  A group made before G2 (`settings.home` null: `place.legacy`) takes no Agents of other machines and says why.
- **Home choice and move** (`GroupLinks.move`/`takeover`): New group asks "Lives on" (this computer by default) with the honest line "Others can post while it is
  running...". Members: "Move this group to <machine>" = `handoffGroupHome` on the old home, wait until the target is home, then for every other engine of the group
  `mintGroupLinkToken` on the new home and `putGroupLink` on that engine (an engine that cannot be pointed now is named in the error and healed later). When the home
  is unreachable the panel offers "Take this group over here...": `takeoverGroupHome({ force: false })` on the copy (the engine says what forcing costs), the desktop
  hook `confirmTakeover` shows a NATIVE confirmation with that text, and only then `force: true` is sent. The page cannot say `force`: `groups.takeover { groupId, to }`
  has no such field. `home_reachable` answers "use Move this group instead".
- **Healing and cleanup** (`GroupLinks.heal`, stateless): for every group homed on a connected engine, a member engine whose Agents are in the group but which holds no
  link (a token was minted and the app stopped) or follows an old home (it was away when the home moved, or the old home of a takeover returning) is pointed at the
  home (rate-limited to once per 30 s per group and engine); a link on an engine that has no Agent in the group any more is removed. Removing a server
  (`ServersService.remove` -> `groupLinks.removing` while its engine still answers): its Agents leave the groups homed elsewhere (the home revokes its token), its own
  group links go, then the person link is re-signed without it (or deleted when one engine is left). **The card sync and the group links are independent**: the 5 s
  Agent Card sync (`sshAgentCards`) is untouched and still purged on removal; a group member on another engine needs no card and a card needs no group.
- **Presence** (`#presenceOf`): an Agent's presence is its owner engine's: `connected` when it is the engine read through, `offline` when that engine is one the app runs and is
  not connected, otherwise what the home reports (`connected | offline`), and `unknown` when the app only sees a copy whose own link to the home is down. The page
  shows a dot with the word as its label (never colour alone) and the machine chip when the person has more than one machine.
- **Page**: rail (one section, chip with the machine for a group that lives on a server, "away" mark), header ("lives on <machine>", "home is away"), a banner while the home is
  away, queued posts as "Waiting for <machine>: it is sent when it is back." with Withdraw (reconciled when the logged event with the same id arrives: `post_queued`,
  `seed_queued`), turn outcomes for `engine_offline` and `replica_behind`, New group with "Lives on" and every machine's Agents (each with its machine chip), the Members panel
  with presence, machine chips, Agents of every machine, Move, take over and the pre-G2 line. The new channels `groups.links`, `groups.move`, `groups.takeover`,
  `groups.withdraw` are chat-window only.
- **Known engine limits, stated in the UI where they matter**: a group made before G2 cannot take Agents of other machines; there is no owner online/away presence yet (the app
  shows the engine's state, not the person's); a replica cannot leave or remove members (they go to the home, and the panel is disabled with the machine named while it is away).
- **Deviations.** (1) Cleanup of a server that is offline when it is removed cannot reach its engine: the Agents are removed from the home's side when the app knows its account
  (it was connected in this session), its own links are cleaned when it is added again (`heal` removes a link whose engine has no Agent there); otherwise a note in the log and
  the Agents show "another computer" in Members, removable there. (2) `groups.list` has no per-engine errors in its answer: an engine that cannot be read is absent from the
  merge and its state is in `groups.links`. (3) A group's `legacy` flag is known on the detail only (the list lacks `settings`).
- **Verified:** `tests/group-links.test.ts` and `tests/groups-merged.test.ts` (scripted engines in `tests/fake-links.ts`: person link incl. a failing engine, idempotence, removal;
  the add sequence and each partial failure; move incl. a machine that cannot be pointed; forced takeover needs the confirmation; heal; merged rows, routing, queued posts, withdraw,
  presence, the stream switching engines without repeating or dropping), `tests/groups-g2.test.tsx` (pending reconciliation, one timeline across engines, chips, dots, banner, panel,
  dialog, validators), `tests/integration-groups-links.test.ts` (TWO real engines at the vendored commit, driven through `GroupLinks` + `GroupsService`: person link, create on A, add B's
  Agent, a mention of B's Agent answered and seen through the merged view, A stopped: group readable through B and a post queued, A restarted: delivered once), `scripts/e2e-smoke.mts` (the
  Groups rail with an A2A bot selected). **Not verified:** the ssh forwards themselves (both engines ran on loopback), a server added over a real ssh, two servers at once against real engines,
  the forced takeover and the graceful move against real engines (covered by the engine's own two-engine test and by fakes here), the native dialogs under Electron.

## Implementation notes (group chat G3: group memory)

Engine side (VoxLoom `0ca05fb0`, SDK 1.4.20, `docs/group-memory-client-wiring.md` there): capability `groupMemory`. What an Agent learns in a group stays in that
group (L1 notebook on the Agent's engine); the room's agreed facts are pins (`pin.*` events); the only way up into the Agent's memory is the nightly Dream behind
gates and the owner's decision. This is the desktop side. Design: `2026-11-25-group-chat.md` section 4.

- **Capability and words.** `Features.groupMemory` / `BotCapabilities.groupMemory` (`supportsGroupMemory`). Where it is missing: no Pinned button, no pin rows or dock, no Dream card
  (there is no report to read), and the Memory section of Members says "This engine does not keep what Agents learn in groups apart yet. Update VoxLoom (voxloom update)..."
  through `engineWords` (a bundled engine is told to install the latest Flybots, never a bare `voxloom update`), with no control. The calls themselves answer `unsupported` in the
  same words.
- **Main** (`main/group-memory.ts`, `GroupMemoryService`, Electron-free, injectable; `core.groupMemory`; pin calls are `GroupsService.pinDecide / pinRemove`). Routing is G2's:
  the group's own record (pins, `settings.memory`) goes to the group's HOME (`routeHome`); everything that belongs to an Agent (`groupMemorySettings`, `dreamReport`, `decideDream`,
  `forgetGroupMemory`, `setMemoryShareable`) goes to the engine the AGENT lives on (`routeOwner`, by the owner account), and only YOUR Agents (`isMine`: its owner account is one
  this app runs an engine for) are asked; another person's Agent is `not_granted` ("Only the owner of an Agent decides what it keeps") before the engine is bothered.
  The overview (`groups.memory.get`) reads the group once, takes its agent members that are mine, and asks each one's engine for its settings in parallel (one that cannot be
  asked shows its reason on its own row, the others are unaffected).
- **Projections** (`main/project-memory.ts`): pins at most 100 and proposals at most 20 (text at most 1,000 characters, ids one token of at most 128), the confirmer is
  `you` or a person by display name (the member list's, never an account id), a proposal's `sources` is a count; the Dream report keeps at most 10 sections, 50 candidates each
  and 20 skipped groups, candidate text at most 1,000 characters, `kind`, `state`, gate names and skipped reasons are known enums (`room_logistics`, `held` and anything unknown
  are dropped, not drawn), provenance is `{ seqs, days, chains, ownerConfirmed, authors: [{ kind: you|person|agent, name }] }` (authors are named by the member list of the
  candidate's group, read on the Agent's engine; otherwise "Someone" / "An Agent"), no run id, no account id, no seq list. `pin.proposed / added / rejected / removed` are
  projected log events (`GroupEventView`), who decided is `you` or a person (the event carries no display name: "A member").
- **IPC** (chat window only; the quick-ask window is refused every one): `groups.pins.decide { botId, groupId, pinId, decision: confirm|reject }` and `groups.pins.remove` (answer
  the group as it is now), `groups.memory.get { botId, groupId }`, `groups.memory.set` (either `{ policy }` or `{ agent, promote?, onLeave? }`, never both), `groups.memory.forget
  { botId, groupId, agent, alsoPromoted }`, `dream.report.get { botId, agent }` (null when no night looked at a group), `dream.report.decide { botId, agent, reportId, decisions
  [≤100], groupPolicy?: "never", groupId? }` (answers the engine's refusal per candidate in words, plus the report as it is now) and `memory.shareable.set { botId, agent, entryId,
  shareable: null|"groups"|"group:<id>" }`. Account hints gained `pins` (`{ botId, kind: "pins", groupId }`, from `pin.changed`) and `dream` (`{ botId, kind: "dream", agent }`, from
  `dream.report`; the Agent is named as the page already knows it, the report id does not cross), coalesced per group and per Agent.
- **Native confirmation.** `groups.memory.forget` with `alsoPromoted: true` removes entries of the Agent's long-term memory, so the main process asks through
  `DesktopHooks.confirmForget` (a native dialog, `main.ts`) before it calls the engine; refused, or with no hook, nothing is removed ("Nothing was removed: it was not
  confirmed."). The page asks first in its own words (a checkbox "Also remove what <Agent> already keeps in its memory because of this group"); it cannot skip the dialog.
  Forgetting only the notebook and proposals needs no native dialog.
- **Group view.** `GroupDetailView.memory { supported, policy, pins, proposals }`. The header has "Pinned N" (a panel like Members: each pin with who confirmed it, the day when this
  window saw it, Remove; Remove is off with the reason while the group's home is away). A pin proposal is a compact row in the timeline at its seq ("<Agent> proposes to pin: <text>",
  Confirm / Reject, the approval dock's `.ask` row) AND is listed in a dock above the composer (`PinDock`) while it waits; where it stands is the group's own list of waiting
  proposals (the truth), else the log (`GroupTimeline.pinFates`, the newest event of a pin wins in any order); a settled proposal is one quiet line ("<Agent> proposed to pin: ...
  Pinned by you."). Agent text is plain text everywhere (never Markdown or HTML). A refusal (a proposal decided elsewhere, a limit) is said under the row in the engine's closed words.
- **Dream card** (`DreamCard.tsx`, `use-dream.ts`, `state/dream.ts`): in the Agent's OWN conversation only, one compact card in the approval dock's mechanism above the composer. It reads
  `dream.report.get` when the conversation opens and on a `dream` hint naming this Agent, and shows a line per group with something waiting ("From <group> <Agent> would like to
  remember N things": Approve all = one call with every waiting candidate of that group, Review, Not from this group again = `groupPolicy: "never"`). Review lists each candidate: its
  text, its kind in words, "You said this on 2 days" / "You and Reviewer said this in 2 separate conversations", its state in words (waiting for you; on probation: "It will be confirmed
  after it proves useful, or approve it again to confirm now"; confirmed; rejected), "Why it was proposed" (the gates it passed) and its own Approve / Reject (on probation: Confirm
  now / Withdraw). After the owner decides, the card stays for that report (until Done) so probation and confirmation can be seen and acted on. Groups the Agent did not look at are listed
  quietly with the reason. Nothing here is drawn from a model's message text (design D9): only the structured report. A group whose policy is `stays_here` or whose owner setting is
  `never` has nothing to decide and is not drawn.
- **Memory list (3d).** The app has no UI that lists an Agent's long-term memory (the memory is the engine's, `2026-11-21-agent-memory.md`), so none was built. `shareable` is set from the
  card on a CONFIRMED candidate that carries its entry: "May be used in groups: No / All my groups / Only <this group>" (`memory.shareable.set`). The report does not say what an entry's
  `shareable` already is, so the control shows what was set in this window and "No" otherwise.
- **Members -> Memory** (`GroupMemorySection.tsx`, `use-group-memory.ts`): the group's policy ("What is said here may be learnt by members' Agents" / "stays here", changed at the home;
  disabled with the reason while the home is away) and per Agent of yours: where its learning goes (Ask me / Automatically for skills and facts / Never, with a sentence), what happens to
  its notes when it leaves (Keep 30 days / Delete), and "Forget what <Agent> learnt in this group...".
- **Deviations.** (1) The pin confirmer of another person is shown by their member display name when the group view has it; the event line says "A member". (2) The card's "Approve all" is
  per group, not per report (one card, one line per group). (3) `dream.report.decide` is capped at 100 decisions (10 sections of at most 50 candidates cannot all be proposed at once by the engine).
- **Verified:** `tests/group-memory.test.ts` (projections, the pin calls and the memory service against `FakeGroupsBackend`, routing, the owner door, the native confirmation, hints, validators and channel
  lists), `tests/group-memory-ui.test.tsx` (the pin row, trace, dock and panel, where a proposal stands, the Dream card's states and its handlers, the Memory section, an engine without group memory),
  `tests/account-events.test.ts` (the `pins` and `dream` hints), and `tests/integration-group-memory.test.ts` against a real `voxloom up` at the vendored commit (see the report of the change for what
  ran). **Not verified:** the native `confirmForget` dialog under Electron, the cards in a real window beyond `scripts/e2e-smoke.mts`, pins and the Dream across two machines (the engine routes are
  covered by fakes and by VoxLoom's own tests), the nightly clock (the test plays the scheduler with `dream_now`), a real model's choice to note or pin.

## Implementation notes (group chat G4: files and images)

Engine side (VoxLoom `226bc2d9`, SDK 1.4.21, `docs/group-files-client-wiring.md` there): capabilities `groupFiles` (blobs in groups: upload, ranges, `file.removed`, limits and usage, an Agent's
`group_share` behind the owner's approval) and `runImages` (`POST /runs` with `images`). This is the desktop side. Design: `2026-11-25-group-chat.md` sections 5 and 7. `AGENTS.md` carries the one
amendment to "Files never pass through the page" this needs: the page may DISPLAY an attachment's pixels through a read-only, handle-addressed image protocol served by the main process; it still
never gets a path and cannot read the bytes back.

- **Capabilities and words.** `Features.groupFiles` / `runImages` and the same two `BotCapabilities`. A group on an engine without `groupFiles` shows no Attach button (a note says why, through
  `engineWords`: "Update VoxLoom (`voxloom update`)" for a system engine, "install the latest Flybots" for a bundled one) and Members, Files says so; an Agent's conversation on an engine without
  `runImages` shows a disabled Attach button whose tooltip says why. The calls answer `unsupported` in the same words.
- **Handles and the image protocol** (`main/blob-handles.ts`, Electron-free; `main.ts` registers the scheme before ready with `{ secure: true }` and passes each request to `serveBlob`). A handle is
  128 random bits (`base64url`, 22 characters) minted for ONE window (the window's run/group sink is the owner) and means nothing to any other; the same attachment of the same message is the same handle for
  a window. A handle maps either to a group blob (`botId`, `groupId`, `sha256`, name, size, type from the event, message seq) or to bytes held in memory (an inline thumbnail, a staged picture's preview;
  only if they sniff as a picture; 64 MiB per window, the oldest go first). Handles are revoked when the window closes or reloads, and a removed file's handles answer 410. `serveBlob` takes GET and HEAD for
  exactly `flybots-blob://<handle>` (a path, a query, a fragment, a traversal, another scheme, a guessed token: 404 and nothing fetched), serves only `png | jpeg | webp | gif` as the BYTES sniff (an engine or
  an event that calls an SVG a PNG gets 415; the event's own type must also be a picture), at most 40 MiB (413 beyond; "Save as…" is the way for the rest), with `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, no-store`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cross-Origin-Resource-Policy: same-origin`. Full pictures stream from the engine through
  `getGroupBlob` of the engine the group is read through NOW (`GroupsService.routeRead`: home, else a copy, so a moved home needs no new handle), into an in-memory LRU of 64 MiB (a removed file leaves it).
  There is no disk cache: a closed window leaves nothing behind. Inline thumbnails are drawn through the same protocol (the CSP allows no `data:`); the event's `thumb` never reaches the page.
- **What the page is given of an attachment** (`shared/attachments.ts`, `main/project-files.ts`): `{ handle, thumbHandle?, name, mediaType, typeWords, size, kind, width?, height?, private? }`. The hash never
  crosses. The projection is a whitelist (hash 64 hex, name one printable line of at most 255, type a media-type token, only the four picture types are `kind: image`, a thumbnail only if it is a real
  WebP of at most 48 KiB, at most 10 per message). The raw part (hash, thumbnail bytes) lives on the projected event as NON-ENUMERABLE properties, and `localizeEvent` turns it into this window's handles at
  every exit (the live stream per window, `groups.history`, `groups.post`): a path that forgets to localize loses the attachments instead of leaking them (a structured clone drops them; tested).
  `file.removed { sha256, messageSeq }` becomes `{ type: "file.removed", messageSeq, handle? }` (the handle this window holds for it) and marks every window's handle removed.
- **Staging** (`main/attachments.ts`, `Attachments`, Electron-free with injected native parts). `Attach…` is a native multi-select dialog in main; a drop is a real drop whose `File`s the PRELOAD resolves with
  `webUtils.getPathForFile` (the one place a path is learnt; the page can only pass `File`s, and the channel validates absolute single-line paths); a paste (`onPaste` sees a picture on the clipboard, prevents
  the default and asks main) is read by main from the clipboard when asked (`clipboard.read()`, Electron 45's asynchronous API) and kept in memory as a PNG. The page gets `{ handle, name, size, kind, typeWords,
  previewHandle?, private }`. A chosen or dropped file is NOT copied: it is read at send time from where it is (a changed file is refused by the engine's hash check). Bounds: 10 per composer, a pasted picture
  at most 32 MiB and 96 MiB of pasted pictures per window, files at most 100 MiB (the engine's own maximum: the group's limit is checked at send time against `GET /groups/:id` -> `files`), a staged file
  expires after 2 hours; dropped on send (once the post is accepted), remove, conversation switch (`useStaging` removes what is still in the composer), window close or reload, expiry. Kind is what the
  bytes are (a text file called `photo.png` is a file; SVG is a file). Empty files, folders, missing or unreadable files are problems in words, not errors.
- **Sending** (`Attachments.prepareGroup`, called by the `groups.post` handler): routes to the engine the post goes through, reads the group's `files` limits and `fileUsage`, makes every file ready (picture
  bytes; metadata; thumbnail; SHA-256, streamed from the file) and checks them against the limit and quota BEFORE anything is sent (a refusal leaves nothing half done), then uploads each in resumable ranges
  of 2 MiB (`headGroupBlob` first: held = nothing to send, partial = continue from `received`; `putGroupBlob` with `Content-Range`; `offset_mismatch` continues from `details.received`; a bounded number of
  puts), with a progress event per file (`flybots:attach.progress { handle, sent, total }`, at most one per 100 ms and always the last) and posts `attachments: [{ sha256, name, thumb?, private? }]` (only
  those keys), with an empty text allowed. A post the engine refuses is worded (`wordRefusal`); the staged files stay for a retry (the pending post keeps their handles). On a copy of the group the post is
  `202 pending` and the engine sends the files to the home first (a queued post shows its files). Refusals come with their numbers ("This file is 31.2 MB; this group allows 25 MB per file. Send a smaller
  file, or ask a group admin to raise the limit in Members, Files."; "This group holds 980 MB of 1 GB of files; adding 31.2 MB would go over..."; hash mismatch, thumbnail refused, blob missing, removed, expired).
- **Thumbnails: what this Electron (45.2.1) can do.** `nativeImage` can decode, resize and encode PNG and JPEG (`toPNG`, `toJPEG`, `toBitmap`, `toDataURL`) and has NO WebP encoder, and the engine wants
  its inline thumbnails as WebP. What does encode WebP is Chromium itself (`OffscreenCanvas.convertToBlob({ type: "image/webp", quality })`), so `main/electron-image-codec.ts` runs a hidden, sandboxed
  window (no preload, no Node, no network, a blank page under `default-src 'none'`, created on demand, destroyed after a minute of rest, one call at a time, 30 s each) that decodes (honouring the Exif
  orientation), scales down (never up) and encodes; the picture is therefore decoded by Chromium inside the renderer sandbox, not in the main process. The core asks for a thumbnail by attempts from
  640 px at quality 0.8 down to 120 px at 0.4 and keeps the first WebP that is a real RIFF/WEBP of at most 48 KiB and 1,024 px a side (checked here, not trusted); an image whose thumbnail cannot be made
  (undecodable, over budget, a picture over 24 MiB which is not handed to the window) is sent WITHOUT one and drawn from the file itself. The same codec makes the 256 px preview of a staged chip.
- **Metadata** (`main/attachment-bytes.ts`; setting "Remove location and camera data from images", on by default, `settings.json` `stripImageMetadata`, Settings, Pictures and files). Applies to JPEG and PNG
  only and is NOT a re-encode: the containers are rewritten and every pixel byte stays exactly as it was (a JPEG loses APP1 (Exif, XMP), APP13 (IPTC), the other APPn except JFIF (APP0), the ICC profile
  (APP2) and Adobe's colour flag (APP14), and comments; a PNG loses `tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`). A picture with no such data is sent as it is. The one exception: a photo whose Exif orientation is
  not upright cannot lose its Exif without showing sideways, so that photo (and only that) is re-encoded by the codec (JPEG at quality 0.95, which is lossy; PNG lossless) with the rotation applied; if the
  codec cannot do it the send is REFUSED ("Could not remove location and camera data from <name>... turn off the setting or choose another picture"), never sent with its metadata. Animated GIF, WebP (animated
  or not), an animated PNG (APNG) and every non-picture file are left untouched, and the setting says so. The hash is of what is sent. Deviation from the brief: it said "re-encoding through nativeImage";
  container surgery is lossless for every case but the rotated one and needs no decoder.
- **Viewing.** Pictures in bubbles are a grid of 1 to 4 thumbnails (1: the picture at its proportions up to 360 px; 2 side by side; 3: one tall and two stacked; 4: a square; more than four: four tiles and "+N"
  on the last), a tile opens the lightbox (a modal dialog inside the page, Escape or a click outside closes it, `Save as…` and `Close`, the full picture fetched on that click through the protocol). Other files
  are chips: name, type in words, size, `Save as…`, `Open`, `Remove file` (two-step) for the poster and for an admin; a private file says "private". A removed file is a placeholder ("File removed: <name>"), and
  a message that lost a file this window holds no handle for says "A file was removed from this message." An Agent's shared file is an attachment like any other, under its text.
- **Save and Open.** `attach.save`: native save dialog in main, download in ranges of 4 MiB (`getGroupBlob` with `Range`; a broken piece is retried from where it stopped, three times), SHA-256 checked against
  the name the blob has ("The downloaded file does not match..." and nothing kept), written beside the target as a `.part` file (0600) and linked into place (never over a file the dialog did not confirm; a
  file that appeared meanwhile is refused) or renamed over one the dialog confirmed. `attach.open`: the same download into a per-app temporary folder (mode 0700, removed at start, at quit and on any failure), THEN
  a native confirmation naming the file, its type and size ("Open “notes.txt” with the app your system uses for it?"; programs and scripts, decided by the extension AND by the first bytes (PE, ELF, Mach-O, `#!`),
  get a stronger one: "Open a file that can run code", button "Open anyway", with what it means), then `shell.openPath`. Never automatic; a decline leaves no copy.
- **Removal.** `attach.removeFile { handle }` -> `removeGroupFile(groupId, messageSeq, sha256)` through the engine the group is read through (the engine decides who may); `state: "pending"` on a member
  engine says the removal waits for the home. A message still waiting for its home (seq 0) cannot have its file removed yet. The note says what the engine says: other computers delete their copy when they
  next sync; a copy someone already saved stays with them. The timeline shows the placeholder from the log's `file.removed`.
- **Private flag.** A per-file checkbox in a group's composer ("Agents must not learn from this file") -> `private: true`. It is not offered in an Agent's own conversation.
- **Group files settings.** `GroupDetailView.files { supported, maxFileBytes, quotaBytes, retention, usedBytes, blobs }` from the engine's `files` and `fileUsage`. Members, Files: a usage bar (`role=progressbar`)
  with "256 MB of 1 GB used by 12 files this computer holds", the largest file (5/10/25/50/100 MB), the space (100 MB to 10 GB) and the retention (forever / 90 days / 30 days) for an admin (the engine decides;
  disabled with the reason while the home is away; a member reads them). `groups.update` takes `files` within the engine's bounds (validated again here).
- **An Agent's share approval.** `group_share` parks the turn as `turn.waiting` with an ordinary run approval (`serverId voxloom-group`, `tool share_file`, level high) which the waiting dock already shows; the
  card now reads "<Agent> wants to share notes.txt (12 KB) from its files with this group." (from the approval's own summary, whose file name and size it parses; a summary it cannot read keeps the generic
  line), says everyone in the group can then see it, and offers no standing approval (none applies).
- **Ordinary conversations.** When the engine reports `runImages`, the composer takes pictures only (the same staging; attach, paste, drop on the conversation view). `runs.start` takes `images: [handle]` (at
  most 8, the chat window only), main reads them, applies the metadata rule, bounds them (8 MiB each, 20 MiB in all, PNG/JPEG/WebP/GIF as the bytes sniff) and sends `images: [{ name, mediaType,
  contentBase64 }]`; nothing but names and preview handles comes back. The user's bubble shows the pictures (their previews stay for the session; the engine does not return pictures). After a reload the
  turn is named again from `runImageNames` in `settings.json` (names only, at most 300 runs, safe to lose): a preview where this window still holds it, else `[image: name]` with a quiet line saying why.
  A model without vision is `invalid_request` with `details.toolCode: model_no_vision`, worded "This Agent's model cannot see images. Pick a model with vision, or send text."; the pictures stay staged.
  Pictures cannot go with a steer or a reply to a running turn (a notice says so). Files other than pictures in an ordinary conversation are out of scope.
- **IPC / CSP.** New chat-window channels `attach.choose | paste | drop | remove | list | private | clear | save | open | removeFile` (quick ask and the secure window are refused every one), the event
  `flybots:attach.progress`, and extensions of `groups.post` (`attachments: [handle]`, text may be empty), `runs.start` (`images: [handle]`), `groups.update` (`files`), `settings.update`
  (`stripImageMetadata`). Payloads take scopes (`group:<id>` | `run:<conversation>`) and handles only, strict validators, no extra fields. CSP: `src/renderer/index.html` `img-src 'none'` -> `img-src flybots-blob:`
  and nothing else changed; the quick-ask and secure pages keep `img-src 'none'` (`tests/shell.test.ts` pins the difference to exactly that word; `scripts/e2e-smoke.mts` now also probes, from inside each page,
  that no `data:`, `blob:`, http or `file:` picture loads and no fetch reaches an origin, a file or the scheme).
- **Deviations.** (1) Container surgery instead of a re-encode for metadata (above). (2) The full-size cache is memory only. (3) A drop is resolved by the preload at the moment of the drop; main cannot tell a
  genuine drop from a compromised page calling the same bridge method, but the page can only hand `File` objects to `webUtils.getPathForFile` (which answers only for real files) and the main process only
  stages what it can read as a regular file and shows the page nothing but handles. (4) Names of run pictures are kept in `settings.json` so history can say "[image: name]" after a restart.
- **Verified:** `tests/attachment-bytes.test.ts` (sniffing, sizes, animation, lossless metadata removal), `tests/attachments.test.ts` (staging lifecycle and bounds, hashing, the thumbnail budget with an injected codec,
  chunked and resumed uploads, progress coalescing, `offset_mismatch`, limits and quota in words, run images, save/open/remove incl. the confirmation and the executable warning), `tests/blob-protocol.test.ts` (the
  handler: known handles only, picture types only, nosniff, per-window, revoked, no traversal, SVG refused), `tests/attachments-ipc.test.ts`, `tests/project-files.test.ts`, `tests/attachments-handlers.test.ts`,
  `tests/attachments-ui.test.tsx`, `tests/run-images-ui.test.tsx`, `tests/shell.test.ts` (CSP), `tests/integration-group-files.test.ts` against a real `voxloom up` at the vendored commit, and
  `scripts/e2e-files.mts` (real Electron, the real engine, the real UI: a native-dialog choose, a real CDP drop, a paste from the clipboard, the hidden codec's WebP thumbnails, the protocol in the page, the
  lightbox, Save as, Open and its confirmation, Remove file, Members, Files, a run with a picture). **Not verified:** the native dialogs themselves (stubbed as the smoke script does), an OS file-manager drag (CDP
  stands in), macOS and Windows (clipboard image, `webUtils`, the opener), a model that really sees (the engine accepts the run; the model here is a dead URL or the scripted endpoint), a file over 100 MiB end to end
  (ranges are tested against a fake engine at small sizes), two machines (a copy of the group fetching from the home is the engine's, covered by VoxLoom's tests), `Open` of a real program.

## Implementation notes (group chat G5: other people)

Engine: VoxLoom `e40e553d` (SDK 1.4.22), capability `groupInvitations`; the client sequences are in `../voxloom/docs/group-people-client-wiring.md`. Services: `src/main/presence.ts`, `src/main/group-people.ts`; shared words and types: `src/shared/group-people.ts`.

- **Presence** (`PresenceService`). Reported to EVERY connected engine that offers `groupInvitations`: `online` when a chat or quick window was focused or typed in during the last 5 minutes, else `away`; a beat every 30 s with a 90 s time to live, so quitting the app (nothing is sent) lapses the owner to offline by itself; a change online/away and a new engine are reported at once. "Appear offline in groups" (`appearOffline` in settings.json, a Settings switch) is pushed with every beat and at once when changed. Presence of other people is never inferred in main: it is read from the group view (`presence.owners`), and shown as a dot per person.
- **Invitation code handling.** The code (`vxgi1_…`: the home's public origin, certificate pin, key and a one-time secret) is a capability. It is treated like the A2A share string: `groups.invite` returns only an opaque handle, a short fingerprint (of the code's sha256) and the expiry; `groups.invite.copy` makes the MAIN process write it to the clipboard; the handle expires in 10 minutes or when the dialog closes (`groups.invite.discard`). The page never receives, logs or stores it, and the log shows no code. A joiner's code is read by main from the clipboard on a button press (`groups.join.preview` with `{mode:"clipboard"}`) or typed (`{mode:"text"}`, validated), held in main under a handle, and the page gets the card only (names, counts, fingerprints; no engine id, key, origin or pin).
- **What must be on for a public link.** `meta.engine.links` holds a `public` entry only when the engine was started with `VOXLOOM_PERSONAL_A2A_ORIGIN`, `_CERT` and `_KEY`: Flybots sets them for the engine on THIS computer when "Share Agents over A2A" is on in Network (`a2aSharing.enabled`, default on in a packaged build; its TLS identity is under `<userData>/a2a`). A server engine added over ssh gets no public address, so a group living there cannot invite. Without it the dialog says exactly this (`NO_PUBLIC_ORIGIN`).
- **Which engine a joiner uses.** The consent card lists the connected engines that offer `groupInvitations`, this computer first; the copy of the group is held by the one chosen (default: this computer). A server engine works only if it can reach the home's public origin itself; if it cannot, the engine's `home_unreachable` is shown in words.
- **People.** Members of a group with `multiPerson` are shown grouped by person (role chip, presence dot, "(you)", their Agents). A person is an opaque per-group handle that main maps back to an account id; an Agent ref necessarily still carries its owner id (it is how it is mentioned). Role changes and removal go to the home; removal asks a native confirmation (`confirmRemovePerson`) that says history already received cannot be recalled; leaving asks `confirmLeaveGroup`. A promoted admin on a MEMBER engine gets `placement_elsewhere`, which is explained in words (and the actions are offered only through the home, otherwise disabled with the reason).
- **Controls and drafts.** Per one of YOUR Agents: Reply (automatic / ask me first), Mute here, daily runs, daily runs from other people's messages, Files from others, with the multi-person defaults (100 / 40, images only) named and today's use shown; all five are sent together. A held draft is a `turn.waiting` of kind `draft`: it is NOT run-backed, so it is not read through the waiting-turn calls; the page asks `groups.drafts.list` (served by the Agent's own engine) and shows "<Agent> drafted a reply" with the text and Approve / Reject (`groups.drafts.decide`).
- **Ended links.** The live `link.closed` frame (left / removed / group deleted) becomes a stream message `linkClosed`; the detail carries `people.closed`; the group shows the sentence, the composer is disabled and the copy stays readable. Pre-join history arrives content-stripped (`redacted`) and is drawn once as "Earlier messages are not shared with new members."
- **IPC added** (chat window only): `groups.invite`, `groups.invite.copy`, `groups.invite.discard`, `groups.invitations`, `groups.invitations.revoke`, `groups.join.preview`, `groups.join.accept`, `groups.join.decline`, `groups.people`, `groups.people.role`, `groups.people.remove`, `groups.leave`, `groups.myAgents.add`, `groups.myAgents.remove`, `groups.controls.get`, `groups.controls.set`, `groups.drafts.list`, `groups.drafts.decide`, and `appearOffline` in `settings.update`.
- **Engines without the capability.** The "+" menu item "Join with an invitation…" and "Invite someone…" are disabled with the engine-words sentence "This VoxLoom is too old to hold groups with other people. Update it (voxloom update)…".
- **F3 (a picture run against a dead model).** Reproduced against the real engine (`tests/integration-run-image-dead-model.test.ts`): with a REFUSING endpoint a text run fails in about 8.6 s and a picture run in about 7.6 s (both through the engine's retries); with a BLACK-HOLE endpoint (accepts, never answers: `FLYBOTS_DEAD_MODE=hang`) a text run is still `running` after 120 s. So the hang is not specific to pictures and not in Flybots' upload, staging or await path: the engine has no bound on a model call that never answers (the call is made by the Runtime inside the executor; no timeout was found in `../voxloom/src`). Flybots does not time a run out by itself.
- **Key-leak scan.** The engine's own `runtime/runtime-credentials.json` (0600) may hold a provider key besides `provisions.json`; `tests/real-model-flow.ts` allows exactly those two, inside the engine data dir and mode 0600.

## Implementation notes (themes)

Settings > Appearance chooses the colour theme: `system` (default), `light`, `dark`, `dracula`, `nord`. Stored as `theme` in settings.json (absent reads as `system`; an unknown value is ignored by the parser and refused by the `settings.update` validator). The pure mapping lives in `src/shared/theme.ts`; the mobile build has no main process and no setting, and keeps the system light/dark media-query palettes untouched.

- **Native side.** The main process sets `nativeTheme.themeSource` (`system` to "system", `light` to "light", the other three to "dark"). Every existing `prefers-color-scheme` rule, native scrollbars and form controls follow it with no CSS change. This is also why the named themes build on the dark palette.
- **Named themes.** `dracula` and `nord` additionally put `data-theme="dracula" | "nord"` on `<html>` of every window. `styles.css` overrides the variables under `:root[data-theme="..."]`; `qca.css` overrides the `.qca` variable set under `:root[data-theme="..."] .qca` (and the default `--bot-accent`; a Bot's own accent is inline and still wins). The selectors out-rank the dark media block by specificity and also sit after it. `--muted` is lighter than the official "comment" colour so text keeps 4.5:1 on `--bg`, `--panel`, `--user` and `--agent`; Dracula's #6272a4 is used for borders only. Nord's aurora red is lightened for the same reason (`--bad`). `tests/theme.test.tsx` parses both stylesheets and checks every theme defines every variable and meets those ratios.
- **Before first paint.** There is one preload for all four windows (chat, quick ask, secure input, QCA workspace). `createWindow` (main.ts) passes the theme as `webPreferences.additionalArguments` (`--flybots-theme=<name>`) and sets the `BrowserWindow` `backgroundColor` to the theme's `--bg`/`--qbg` (`themeBackground`). The preload reads `process.argv` and sets `data-theme` on `<html>` as soon as the element exists (a `MutationObserver` on the document at document start; the CSP forbids inline script). No invoke channel is involved, so the secure window gained none.
- **Live changes.** `settings.update` with `theme` stores it, then the main process sets `nativeTheme`, repaints the window backgrounds, and sends `EVENT_THEME_CHANGED` (`flybots:app.themeChanged`, payload: the theme name only) to every window (listed for all four surfaces in `EVENT_SURFACES`). The preload validates it and updates `data-theme`; the page needs no code. It is a one-way event: the secure window receives it but can call nothing new. Each window is also sent the current theme on `dom-ready`, because a page loaded later in the same window (the chat window switching between the QCA and local pages) keeps the arguments the window was created with. `nativeTheme`'s `updated` event repaints the backgrounds when the system flips and the theme is `system`.
- **Known limit.** A page switch after a theme change can show the old `data-theme` for the moment before `dom-ready`; the window background is already the new one.
- **Adding a theme.** (1) Add the name to `THEMES`, its label to `THEME_LABELS`, to `THEME_ATTRIBUTE_VALUES` (that is what puts `data-theme` on the page) and `BACKGROUNDS` in `src/shared/theme.ts`, and make `nativeThemeSource` return "light" or "dark" to match its base. (2) Add a `:root[data-theme="name"]` block to `styles.css` and a `:root[data-theme="name"] .qca` block to `qca.css`, defining every variable of the dark palettes (the test fails otherwise) with `color-scheme: dark` in the `.qca` one. (3) Add a `.theme-swatch-name` rule to `styles.css`. (4) Extend `tests/theme.test.tsx` (the lists of names are in its `for` loops). No change to the preload, the IPC validator or the settings parser is needed: they all read `THEMES`.

## Implementation notes (group chat: free conversation, @all, Stop)

Engine: VoxLoom (SDK 1.4.25), capability `groupOpenRouting`; the contract is `../voxloom/docs/group-open-routing-client-wiring.md`. The user-facing behaviour is in `docs/design/2026-11-25-group-chat.md` section 3. The vendored SDK was synced with `bun scripts/sync-agent-client.ts --working-tree` because the engine change was not committed yet (PROVENANCE says so); `tests/vendor.test.ts` compares with the sibling's COMMITTED tree and stays red until that commit exists and the sync is repeated without the flag.

- **Types and plumbing.** `GroupRoutingPolicy` gains `open`; `GroupRoutingView.unbounded?: true` (only with `open`; `routingView` drops it elsewhere, the `groups.create`/`groups.update` validator refuses `unbounded: true` with another policy and `facilitator` with `open`, and `unbounded: false` is normalised away). `GroupGrantReason` gains `routing.open`; `floor.stopped` is a projected event with its author (and is in `parseGroupStreamView`'s list; an event type the page does not know is still dropped there and is `other` in the projection, keeping its seq). `GroupDetailView` gains `floor` (the engine's word, else derived from the open turns) and `openRouting`. `Features.groupOpenRouting` and `BotCapabilities.groupOpenRouting` come from `supportsGroupOpenRouting(meta)`.
- **`openRouting` is a boolean.** `GroupsService.#detail` sets it from the engine the group is read through and, when that is a copy and the home is an engine this app runs and has connected, also from the home (the home routes and acts on `open`, `@all` and Stop). No engine id, origin or version reaches the page. `create` and `update` refuse `open` in the app's own words (`NO_OPEN_ROUTING`) before an engine without the capability can answer with a bare `invalid_request`.
- **Stop** is `groups.stop` (`{ botId, groupId }`, chat window only, answers `{ stopped, floor, pending }`), `GroupsService.stopConversation` (not `stop`: that one ends the service). It is routed like `post`: `#readBot`, the home when connected, else a copy (which hands it to the home: `pending`). The page words a `pending` stop (`stopWords`: "passed on to <home>", or "waiting for <home>, which is away").
- **Running or quiet** is `floorOf(timeline)`: any open grant (a seed from the group view plus `turn.granted` / `turn.ended` events). The engine writes the next free-conversation grant in the same batch as the end of the previous turn, so no delay and no polling. "Stopping" is a grant older than the newest `floor.stopped` seq.
- **Timeline.** A `silent` end of a `routing.open` grant is not drawn (decided at draw time from `openGrants`, so an older page that brings the grant later is honoured); a `cancelled` end with reason `stopped` says nothing; `floor.stopped` is one notice, "<who> stopped the conversation."; a settings notice for `open` says what the routing now does.
- **`@all`.** The renderer imports `GROUP_EVERYONE_TOKENS` from the vendored `constants.ts` through `shared/groups.ts` (the same way `shared/ipc.ts` imports the bundle constants). `everyoneWords(detail)` is the engine's list minus any word a member's handle already is (case-insensitive, every kind of member): empty without the capability. `mentionOptions` puts the first matching word first; `mentionsIn` never expands it, so the 16-mention limit and the `mentions` array are the engine's contract unchanged. Rendered messages do not style any mention, so `@all` is not styled either.
- **Not done on purpose.** The members panel keeps one Save for the three-way choice (the group view's switch saves at once); a group of one Agent gets the same switch in Members instead of radios.
- **Tests.** `tests/group-open-state.test.ts`, `tests/group-open-main.test.ts`, `tests/group-open-ui.test.tsx`; one case in `tests/integration-groups.test.ts` (three Agents: `@all`, then a free conversation heard one Agent at a time, then Stop) that runs against the sibling's working tree (`FLYBOTS_VOXLOOM_WORKING_TREE=1`) and is skipped against a VoxLoom without the feature. The scripted model slows a group's turns when the transcript carries `SLOW-PLEASE`, so a conversation is still running when Stop is pressed.

## Implementation notes (A2A Agents in groups)

SDK 1.4.26 (capability `groupA2aMembers`) lets a person add an Agent they imported over A2A to a group; the earlier rule that the importer "never owns" it no longer applies to groups (publishing, export and replication stay owner-only; see `2026-11-25-group-chat.md`). The invariants of `AGENTS.md` are unchanged: the page sees only the boolean `groupA2aMembers` on a bot's capabilities and `a2aMembers` on a group (the home, and the engine it is read through, take A2A members), never a card address, key or engine id.

- **Admission** is `GroupsService.memberSources(hint, agents, home)`. An Agent of the person's own account whose catalog `kind` is `a2a` is admitted with `expectedKind: "a2a"` only when it is enabled, callable (the engine's `callable.submitTask`, true only with a card; `AgentInfo` carries no `a2aCardUrl`, only `a2aSummary`) and both the engine that holds it and the group's home advertise the capability (checked fresh); the refusal names the machine to update. `expectedKind` is carried by `RemoteMember`, checked against `AgentAttestation.body.kind` in `GroupLinks.prepareMembers`, and by `GroupPeople.addMyAgents` (the home is read with `routeHome`, falling back to the engine in use when another person's home is not one this app runs). Joining an invitation lists the person's imports in `myAgents` (flag `a2a`) when that machine's engine takes them.
- **SSH replicas are not imports.** `ssh-agent-cards.ts` and `server-peer-pairs.ts` replicate an SSH server's Agents into the desktop engine as pinned A2A cards named "Builder @devbox". They are recognised by the stored card refs (`sshAgentCards`, `serverPeerCards`: `src/main/ssh-replicas.ts#sshReplicasOn`, also what the Agents list already hides from the page) and, as a fallback after a settings reset, by their shape (`looksLikeSshReplica`: pinned, bearer, `127.0.0.1:<port>`, no `allowPrivate`). `memberSources` refuses them with "This is your Agent on devbox: pick it under devbox instead." A managed Qoder Cloud Agent keeps its `qca` path; a standalone A2A bot that exists only in Flybots is listed disabled with "Import this Agent into VoxLoom (Import Agent… next to Agents) to add it to a group." (that button opens the dialog whose remote tab is the engine's A2A import, `CHANNELS.a2aImport*`).
- **The page** decides in pure functions: `joinProblem` (`state/group-members.ts`) for New group, Members and "New group…" from a chat (`owned` is true for the importer's own import: the engine's `ownerAccountId` is the importing account; someone else's stays `NOT_OWNER_TEXT`). Rows carry `A2aChip` and the `A2A_LINE` disclosure (`shared/groups.ts`); New group repeats it once above Create when an A2A Agent is picked (a note, not a confirm).
- **In the room** `GroupMemberView.agentKind` is `qca | a2a`, validated against the SDK's `GROUP_MEMBER_AGENT_KINDS`; the chip appears on the member (Members, the people section) and on its messages' author line. For such a member the memory section says "External Agent: it keeps no group memory here." instead of controls. The owner's controls (mute, budget, ask me) apply as for a local Agent.
- **Words**: the `a2a_*` turn reasons (`reasonText`) and the refusals `a2a_unsupported`, `a2a_card_missing` and the old-engine answers (`a2aRefusalText`, `a2a-members.ts`) are sentences that say what the owner can do; an unknown reason still shows the engine's own `detail`.
