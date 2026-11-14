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
| F1 | Scaffold, vendored SDK + sync + freshness test, sidecar manager, key holder, backend registry, IPC, chat window with streaming, questions, approvals, cancel, conversations |
| F2 | Quick-ask window + global shortcut + tray; A2A bots settings (add/remove/test) with safeStorage |
| F3 | Packaging for macOS and Linux, launch-at-login, bundle import/export UI |
