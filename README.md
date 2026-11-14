# Flybots

Desktop app for talking to your personal agents. It is an Electron shell around a local [VoxLoom](../voxloom): it
starts VoxLoom as a sidecar (or attaches to one that already runs) and speaks to it only through the published Agent API,
via the vendored `@voxloom/agent-client`. The window lists your Agents and their conversations and streams answers,
questions, approvals and cancellation. The design is in `docs/design/2026-11-14-flybots-design.md`; the binding rules are
in `AGENTS.md`.

Status: slice F1 (chat window). The quick-ask hotkey, tray and A2A bots are F2; packaging and bundle import/export are F3.

## Prerequisites

- `voxloom` on your `PATH` (or `voxloomBin` in `settings.json`, or `FLYBOTS_VOXLOOM_BIN`). Flybots starts
  `voxloom up --exit-with-parent --json` for you and stops it when it quits; a VoxLoom you started yourself is used as it
  is and is never stopped.
- A VoxLoom login on this machine (`voxloom up` creates the owner and a local key; `voxloom login` if the app says so)
  and a shared model (the status line shows the `provisions add-provider` command when it is missing).
- Bun 1.3.14 (`.bun-version`) for install, test and build; Node 22.6+ only for `bun run e2e`.

Optional `settings.json` in the app's user-data directory (`~/.config/Flybots` on Linux): `{"voxloomBin": "/path/to/voxloom", "dataDir": "/abs/path"}`.
`FLYBOTS_VOXLOOM_DATA_DIR` sets the data directory when the setting is absent; `FLYBOTS_USER_DATA` moves the app's own data.

## Commands

```bash
bun install --frozen-lockfile   # also downloads the Electron binary (a failure is reported, not fatal)
bun test                        # unit tests + an integration test against the real `voxloom up` from ../voxloom (skipped without it)
bun run typecheck
bun run build                   # dist/main.cjs, dist/preload.cjs, dist/renderer/
bun run start                   # electron .   (in a container add: -- --no-sandbox)
bun run dev                     # build, start, rebuild on change (reload the window to see renderer changes)
bun run e2e                     # launches the built app headlessly (xvfb) and drives it with Playwright; needs node
bun run sync:agent-client       # re-vendor the SDK from ../voxloom (commit the result)
```

## Security model

1. The renderer runs with `contextIsolation`, no Node integration and a sandbox, under a CSP with no remote content and no inline script or style.
2. The renderer never holds a key or an address it can call: every call goes through the typed IPC surface in `src/shared/ipc.ts`; the main process validates every payload and answers `{code, message}` only.
3. The VoxLoom key is read with `voxloom endpoint --with-token`, kept in main-process memory, refreshed on `unauthorized`, and never logged or sent over IPC.
4. Navigation and new windows are denied; only `http(s)` links are opened, in the system browser, through the main process.
5. Child processes are spawned without a shell; only the app's own page may call the IPC handlers.

## Not there yet

F2: quick-ask window with a global shortcut, tray, A2A bots with safeStorage-held keys. F3: packaging, launch at login, bundle
import/export. No settings UI (edit `settings.json`), no Windows support.

`vendor/voxloom-agent-client/` is a verbatim copy; never edit it, run the sync script (see `PROVENANCE.md`).
