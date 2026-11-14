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
  `FLYBOTS_VOXLOOM_BIN`, then PATH). It reads the discovery file through the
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

Out of scope for the first version: embedding the Workbench web client,
bundle import/export UI, packaging/signing/auto-update, Windows.

## Stack

Electron (same major as Prism's shell), TypeScript, Bun for install, tests and
bundling; React for the renderer. No server framework, no state library
beyond React.

## Slices

| Slice | Content |
|---|---|
| F1 | **Done** (665829b). Scaffold, vendored SDK + sync + freshness test, sidecar manager, key holder, backend registry, IPC, chat window with streaming, questions, approvals, cancel, conversations |
| F2 | **Done.** Quick-ask window + global shortcut + tray; A2A bots settings (add/remove/test) with safeStorage; Bots and Settings views |
| F3 | Packaging for macOS and Linux, launch-at-login, bundle import/export UI |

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
