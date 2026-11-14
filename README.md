# Flybots

Desktop app for talking to your personal agents. It is an Electron shell around a local [VoxLoom](../voxloom): it
starts VoxLoom as a sidecar (or attaches to one that already runs) and speaks to it only through the published Agent API,
via the vendored `@voxloom/agent-client`. The window lists your Agents and their conversations and streams answers,
questions, approvals and cancellation. The design is in `docs/design/2026-11-14-flybots-design.md`; the binding rules are
in `AGENTS.md`.

Status: slices F1 (chat window) and F2 (quick-ask window with a global shortcut, tray, A2A bots with encrypted keys,
Bots and Settings views). Packaging, launch at login and bundle import/export are F3.

## Prerequisites

- `voxloom` on your `PATH` (or `voxloomBin` in `settings.json`, or `FLYBOTS_VOXLOOM_BIN`). Flybots starts
  `voxloom up --exit-with-parent --json` for you and stops it when it quits; a VoxLoom you started yourself is used as it
  is and is never stopped.
- A VoxLoom login on this machine (`voxloom up` creates the owner and a local key; `voxloom login` if the app says so)
  and a shared model (the status line shows the `provisions add-provider` command when it is missing).
- Bun 1.3.14 (`.bun-version`) for install, test and build; Node 22.6+ only for `bun run e2e`.

The app's own files live in its user-data directory (`~/.config/Flybots` on Linux; `FLYBOTS_USER_DATA` moves it):
`settings.json` (the Settings view writes it; you may also edit it) and `bot-keys.json` (encrypted bot keys, see Security).
`settings.json` holds `voxloomBin`, `dataDir`, `bots` (`{id, name, agentUrl}`), `quickAskShortcut` and the quick-ask memory.
`FLYBOTS_VOXLOOM_DATA_DIR` / `FLYBOTS_VOXLOOM_BIN` are used when the setting is absent.

## What it does

- **Chat window.** Bots on the left (the local VoxLoom and any A2A bots you added), their Agents, conversations; streamed
  answers, questions, approvals (VoxLoom only), cancel. The rail's *Chat / Bots / Settings* switch the view.
- **Quick ask.** A small always-on-top window on a global shortcut (default `CommandOrControl+Shift+Space`). Type, Enter,
  the answer streams in place; Enter again continues the same conversation (one per bot/Agent, remembered across
  restarts); *New* starts a fresh one; Esc hides it (a run in progress keeps running; cancel it with *Cancel*). A selector
  picks the bot/Agent (default: the last used, first run: the local VoxLoom's first Agent). Questions are answered inline;
  an approval shows *Open in Flybots*, which shows that conversation in the chat window. If the shortcut cannot be
  registered (another app owns it) the status line and the Settings view say so.
- **Clipboard context.** The toggle under the quick-ask input is off by default, is never remembered as on, and switches
  itself off after a send. When on, the main process reads the clipboard text when you press Enter and sends it as one
  `selection` context item labelled `clipboard`. The window shows only the character count, never the text. More than
  32 000 characters is refused with a message (nothing is cut); an empty clipboard is refused too. For an A2A bot the
  SDK renders the item into the message text.
- **Bots (A2A).** *Bots* lists them, adds (name, address, optional key), tests (reads the agent card, bounded to 10 s; with
  a key it also makes one harmless authenticated call, because most cards are public) and removes (with confirmation;
  the key goes too). An A2A bot shows what its card allows: answers arrive as whole messages (no token streaming), there is
  no approval card (a question card works), no conversation list: chats live in the window for this session and the bot
  "does not keep conversation history". The local VoxLoom cannot be removed.
- **Tray.** Show Flybots, Quick ask, the sidecar state in words, Quit. Closing the window hides it to the tray and the app
  keeps running (the tray tooltip says so); Quit from the tray or the app menu quits and stops a sidecar this app started.
  Where no tray can be created the app behaves as before: closing the window quits.
- **Settings.** The shortcut (applied at once; stored only if the system accepted it; empty turns it off) and the VoxLoom
  binary path and data directory (stored, **applied after restart**; a new binary path asks for a system confirmation).

## Commands

```bash
bun install --frozen-lockfile   # also downloads the Electron binary (a failure is reported, not fatal)
bun test                        # unit tests + integration tests against the real `voxloom up` and VoxLoom's real inbound A2A server
                                # from ../voxloom (skipped without the sibling checkout and its node_modules)
bun run typecheck
bun run build                   # dist/main.cjs, dist/preload.cjs, dist/renderer/
bun run start                   # electron .   (in a container add: -- --no-sandbox)
bun run dev                     # build, start, rebuild on change (reload the window to see renderer changes)
bun run e2e                     # launches the built app headlessly (xvfb) and drives it with Playwright; needs node
                                # (also uses xdotool, when present, to press the real global shortcut)
bun scripts/make-tray-icons.ts  # regenerates assets/tray-*.png (a test checks the committed files equal its output)
bun run sync:agent-client       # re-vendor the SDK from ../voxloom (commit the result)
```

## Security model

1. The renderer runs with `contextIsolation`, no Node integration and a sandbox, under a CSP with no remote content and no inline script or style.
2. The renderer never holds a key or an address it can call: every call goes through the typed IPC surface in `src/shared/ipc.ts`; the main process validates every payload and answers `{code, message}` only.
3. The VoxLoom key is read with `voxloom endpoint --with-token`, kept in main-process memory, refreshed on `unauthorized`, and never logged or sent over IPC.
4. Navigation and new windows are denied; only `http(s)` links are opened, in the system browser, through the main process.
5. Child processes are spawned without a shell; only the app's own two pages (chat, quick ask) may call the IPC handlers,
   and each is served only its own channels: the quick-ask window cannot add bots, change settings or decide approvals,
   the chat window cannot use the quick-ask calls (`CHANNEL_SURFACES` in `src/shared/ipc.ts`).
6. The quick-ask window is built from the same `webPreferences`, navigation denial and CSP as the chat window
   (`src/main/secure-window.ts`; a test compares the policies).

### A2A bots and their keys

- **Where keys live.** A bot's key is encrypted with Electron `safeStorage` (the OS keychain / DPAPI / a Linux keyring)
  and stored as base64 ciphertext in `bot-keys.json` in the user-data directory, mode 0600. It is never in `settings.json`,
  never logged, never in an error message, never sent to the page: the renderer only learns *whether* a key is stored.
  Removing a bot removes its key. Where `safeStorage` is unavailable (a Linux session without a keyring; Linux's
  plain-text "basic" backend does not count) a key is **refused** with an explanation, never stored in the clear; a bot
  without a key can still be saved. The key is held decrypted in main-process memory while the bot is in use.
- **Address rule.** `https:` only, except `http:` for loopback hosts (`localhost`, `127.0.0.0/8`, `[::1]`) so a bot on this
  machine works. No credentials, query or fragment in the address. Private-network addresses over https
  (`https://10.0.0.8/...`, an intranet name) are accepted: where your bot lives is your choice, https still protects the
  key; nothing is resolved or blocked by IP range. The page never receives the address, only its host.
- **Where the key goes.** To the bot's own origin only: every A2A request goes through a guard that refuses any other
  origin and refuses redirects, and the SDK ignores an agent card that names another origin. Requests have a deadline
  for the response headers (30 s); `Test` is bounded to 10 s overall.
- **Clipboard.** Read in the main process at send time, only for a send from the quick-ask window with the toggle on;
  the chat window cannot request it; the page receives a character count and nothing else.
- **Settings.** `settings.update` can point the app at another `voxloom` binary; because that is a program the app will
  start, a change to the binary path needs a native confirmation dialog the page cannot click.

## Not there yet

F3: packaging, launch at login, bundle import/export. No Windows support. macOS behaviour of the tray, the global shortcut
and `safeStorage` is written to the platform's documented behaviour but was only exercised on Linux.

`vendor/voxloom-agent-client/` is a verbatim copy; never edit it, run the sync script (see `PROVENANCE.md`).
