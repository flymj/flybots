# Review of 2026-11-25: nine reported issues, what was fixed here, what VoxLoom still owes

Date: 2026-11-25. Flybots side implemented in this change; VoxLoom citations are against `../voxloom` at `093cb0e0`.
Group chat is a separate design: `2026-11-25-group-chat.md`.

## Summary

| # | Reported | Cause found | Fixed in Flybots | Still open (VoxLoom) |
|---|---|---|---|---|
| 1 | The packaged VoxLoom does not stay the one in use next to a system VoxLoom | The engine process itself did stick. What leaked: an Agent's shell `voxloom …` resolved on PATH to the system binary and `~/.voxloom`; the user's `VOXLOOM_*` variables reached the packaged engine (three of them make it attach to another install's executor); hints told the user to run `voxloom update / login / provisions` in a terminal | Environment scrub, the engine's own `voxloom` command first on PATH, hints in the words of the engine in use, Settings says which engine runs | `voxloom update` reads `~/.voxloom/update-url` whatever `--data-dir` says; the embedded Runtime reads `~/.flyclaw` hooks and `~/.aerie` from the real home |
| 2 | Settings/menus differ between macOS and Linux (MCP, skills only on Linux) | Flybots has no per-platform menu code. Skills and MCP are drawn from what the engine reports per Agent, so two machines differ exactly when their engines differ (an older packaged VoxLoom, or an attached system one). The toggle was also labelled only by non-empty counts, so an Agent without skills showed a bare "Capabilities" | The toggle always reads "Skills n · MCP n · Routines n"; Settings → Engine lists what the engine in use supports and why a part is missing | Ship the same VoxLoom revision in both packages (the macOS package is still marked unverified in the design) |
| 3 | "Create an Agent on another machine" in chat creates a local Agent that knows the IP | VoxLoom's create tools have no placement and the model is told nothing about Flybots' servers; it does have an unrelated "remote machines" command tool, which it reached for | Every run is told the machines and the one honest way ("New Agent → Runs on"); the New Agent dialog can create on any engine; replicas are named `Name @machine` | A `placement` argument on `propose_create_agent` echoed in the approval, so the card itself can create on the server (see below) |
| 4 | Skill/plugin installs do not always land in the Agent's own store; the rule is left to the model | The host rule exists (only host-installed, digest-pinned skills are loaded) but the model sees five overlapping, partly contradictory texts, and a `git clone` into `~/.claude/skills` fails silently | One authoritative note with every run | Unify the texts; refuse or flag writes into known skill folders; tell the model why a hand-placed skill is not loaded |
| 5 | Approval cards are huge and clutter the history | Cards were drawn inline, in full, per turn | Dock above the composer: one line and the buttons per request, "Details" on demand; the history keeps a pointer and the existing one-line trace | — |
| 6 | Bots on different machines should talk; verify it works | Wired end to end and covered by VoxLoom's two-engine test. Defects found around it | Offline removal no longer leaves callable dead replicas; a server without `openssl` still gets its engine; replicas carry the machine name | Done here: a busy collaboration port costs collaboration only (the A2A forwards are a second ssh process; the problem is stated and retried; design doc, "Collaboration over ssh is optional") |
| 7 | Agent list not refreshed after a rename in chat | A rename through the Agent's own `update_config` is direct-tier and records no Change, so nothing announced it; Changes proposed through `agent_self.*` (the only way chat creates or deletes an Agent) were not recognised as touching the list | The list is read after every tool batch and twice at run end; every door prefix is understood | Done in VoxLoom (ddf274b1): the account event stream (`agent.changed`), consumed here (design, "account events"). The 15 s poll stays, relaxed to 120 s, as a safety net; engines without the stream keep the poll and the post-run reads |
| 8 | Model list not refreshed after adding/removing providers | VoxLoom applies a provisions change to the catalog a moment after it answers; the lists were read once, immediately. Provider Changes approved in chat triggered nothing | Read now and again at 0.8 / 2 / 5 / 12 s; `models` Changes trigger it from chat and inbox. On an engine with the account event stream, `models.changed` makes one read and the timed settle is not used | Done in VoxLoom (ddf274b1): `models.changed` on the same stream |
| 9 | Change the thinking effort, or turn thinking off | Already possible, but only for models with an OpenAI-style reasoning profile; for every other model the control was silently absent | The control is always shown; without levels it says why. A save-time refusal (`invalid_arguments`, naming the levels the model offers) is shown in the server's own words and the model list is read again, so the control shows what is really offered | VoxLoom ddf274b1 declares reasoning profiles and thinking control for switch-style models in `GET /models` (no shape change) and validates effort at save (the Agent's own path: `self_thinking_unsupported`). Not checked here: which providers declare a profile on a real account, and the control against one |

## 1. The packaged engine stays the engine

Rules now kept by `SidecarManager` when the binary in use is the packaged one (and only then; a binary the user chose
keeps the user's environment as it is):

- **Environment** (`host-env.ts#packagedEngineEnv`). Every inherited `VOXLOOM_*` variable is dropped except the ones
  Flybots sets itself and a short list of service credentials (`VOXLOOM_EXA_API_KEY`, `VOXLOOM_BRAVE_API_KEY`, the
  channel secrets, `VOXLOOM_QCA_*`, log level). `FLYBOTS_VOXLOOM_ENV_KEEP=NAME,NAME` passes more on purpose. The names
  dropped are shown in Settings → Engine. The same environment is used for `voxloom endpoint`.
- **The engine's own command** (`engineShimScript`). `<userData>/bin/voxloom` is rewritten at every start: the packaged
  binary with `--data-dir <the directory in use>` (an explicit `--data-dir` first argument passes through). Its
  directory is first on the engine's PATH, and VoxLoom hands that PATH to the executor unchanged, so the `voxloom my …`,
  `voxloom mcp auth …` that VoxLoom's own skills and errors tell an Agent to run reach this engine and this data.
- **Words** (`shared/engine-words.ts`). "voxloom update" becomes "install the latest Flybots", "voxloom login" becomes
  "restart Flybots" (for a server: its own words), in every IPC error and `unsupported` reason and in the renderer's
  own texts. The status line and the failure card offer no terminal command for an engine this app runs.
- **Settings**. The binary and data-directory fields are marked advanced, say what leaving them empty means, and warn
  when the directory looks like another VoxLoom's (`~/.voxloom`): F10's advice to point Flybots at `~/.voxloom` is only
  safe when no other VoxLoom will ever run there; Export / Import is the safe way to move Agents.

Not changed: `voxloomBin` and `FLYBOTS_VOXLOOM_BIN` still win over the packaged binary. They are explicit, and the
Engine card now says in words that the build is then not running its own engine.

## 2. Where an Agent's identity, skills, configuration and credentials live

On the engine, under the tenant root `<data>/users/<accountId>/`:

| What | Where | Notes |
|---|---|---|
| Identity (name, instructions, model, effort, skill selection, MCP mounts, workspace folders) | `registry.sqlite`, table `agents`, versioned in `agent_revisions` | Nothing about identity is a file; a rename is a new revision |
| Home / default working directory | `agent-homes/<agentId>` | A run's working directory is per conversation binding, not this folder |
| Installed skills | `agents/<agentId>/{skills, skill-metadata, skill-snapshots/<digest>, skill-sources}` | Not in the workspace. A run loads only the pinned scope: built-ins, the Agent's selected snapshots, library and group snapshots |
| Account skill library | `skill-library/` | Confirm-tier; attached to an Agent by copy |
| Configuration | `settings.json` (including `mcpServers`) | An Agent references a server by id only |
| Credentials | `credentials.json`, keys `mcp:<serverId>` (bearer, headers, env, oauth), mode 0600, **plain text** | No keyring; see recommendations |

In Flybots, under `<userData>/`: `settings.json` (no secret: servers, icons, card records), `bot-keys.json` (A2A bot
keys, encrypted with the system keyring and refused when there is none), `a2a/` and `ssh-a2a/` (TLS identities),
`voxloom/` (the packaged engine's data directory), `bin/voxloom` (the engine's command).

## 3. What VoxLoom should change (in priority order)

1. **One text for skills.** Today: `run-skill-scope.ts:148`, `agent-awareness.ts:33,42,107`, `host_skills.info`,
   the embedded `voxloom-self-management/SKILL.md:44` (which says "absolute path or Git", contradicting the first), and
   agent-core's legacy "compatibility skill roots: ~/.claude/skills" hint. Keep one. Add to it that a skill placed on
   disk by hand is never loaded.
2. **Make the bypass loud.** When `run_command` or a file write targets `~/.claude/skills`, `~/.agents/skills`,
   `.claude/skills` or an Agent's own `skills/` store, return a tool note naming `host_skills.install`. Outside the
   account-worker sandbox `assertAccountResourcePath` accepts any absolute path as a skill source: restrict it to the
   Agent's home and working directory there too.
3. **Credentials without paths.** `add_stdio_mcp_server` takes free `command` and `cwd` strings, and a server that
   needs a credential *file* can only be given an absolute path in plain `env` (`*_FILE` and `*_PATH` names are never
   sealed). Add `secretFiles: [{ name, env }]`: the owner picks or pastes the file in the approval form, the host
   stores it at `<tenant>/mcp-secrets/<serverId>/<name>` (0600) and sets `env` to that path at spawn. Default `cwd` to
   the Agent's home, resolve `command` on PATH, and add a rotate tool (`update_mcp_server` cannot change a credential).
   Flybots then needs a `file` field kind in the secure-input window, served by a native dialog in the main process.
   **Done on both sides** (VoxLoom `d3c6a654`; Flybots: the secure-input window's file field, read by the main process behind a native dialog,
   and a rotate quick-fill; see the design doc, "credential file fields").
4. **Encrypt `credentials.json` at rest**, or let the host application supply a key (Flybots has the system keyring).
5. **Placement for new Agents.** `propose_create_agent` gains an opaque `placement` (one of the labels the app supplied
   in its note) echoed as a machine field on the approval. Flybots, deciding an `agent_create` approval whose placement
   is another machine, rejects it locally and creates on that server; the card sync makes it callable within seconds.
   **Done on both sides** (VoxLoom `d3c6a654`; Flybots: "Create on <machine>" creates on the target engine first and then rejects the proposal,
   "Create here instead" decides with `placement: "here"`; see the design doc, "placement of new Agents"). The engine's run-approval door cannot carry
   the override, so for "here" Flybots decides the same proposal through its Change. Teaching the model to use `placement`: done (house rules, "house rules and `placement`" in the design doc: only on an engine that reports `agentPlacement`).
6. **Thinking.** Let `add_model_provider` / `update_model_provider` carry a reasoning profile per model (the Runtime
   already accepts `reasoning_profile` with `source: "user"`); stop filtering profiles to `openai_reasoning_effort` and
   `moonshot_reasoning_effort` only (a model with an `enable_thinking` switch should report `levels: ["none", …]`);
   emit `off_allowed`; validate the effort against the model when it is saved, not when a run starts.
7. **Events.** An account event stream on the Agent API (`agent.changed`, `models.changed`, `change.pending`), so the
   app stops re-reading lists on timers. It is also the first building block of group chat.
8. **Collaboration.** (Flybots side done: the A2A forwards are out of `ExitOnForwardFailure`'s reach.) Still VoxLoom's: label the caller Agent and its owner on inbound A2A (today the callee sees a
   token id).

## 4. Verification

Unit and main-process tests: `tests/engine-isolation.test.ts` (the scrub; the command run for real; a real packaged
stand-in started by `SidecarManager` with a system `voxloom` on PATH), `tests/issues-refresh-dock.test.ts`,
`tests/machines.test.ts` (the offline removal, the replica names, the remote command executed with and without
`openssl`). Not verified here: anything against a real VoxLoom (the sibling checkout does not start in this
environment: its `@aerie/agent-core` dependency is out of step), a real second machine over ssh, macOS.

## Follow-up, 2026-11-29

Starting point `17db697`, Bun 1.3.14. Each row identifies the state owner and the regression to run when changing its rule.

| User action | Observed at baseline | Change and verification |
| --- | --- | --- |
| Click Check now or Cancel in Agent A, switch to B, then return to A | B's same-ID Watch became busy. A refusal triggered a list read for B and disappeared. | `755387d` · The renderer's `state/watches.ts` tracks each Bot, Agent and Watch through completion. `bun test tests/watches-ui.test.tsx` passed 12 cases. A mounted App with a deferred IPC fixture also confirmed B stays enabled and A shows the reason and accepts a retry. |
| Arm Delete group in A and open cached group B, or switch away while A's delete is pending | B inherited the armed button. Confirming called deleteGroup(B). A late success closed B's Members panel. | `c58ce5a` · The selected group ID owns the mounted GroupView. `state/group-deletions.ts` keeps a pending request or refusal with its room across visits. The `groups-ui`, `groups-state` and `group-deletions` suites passed (75). A mounted App fixture verified the button, duplicate suppression, late success and retry. The Electron regression enters through QCA → Local agents. |
| Start a QCA conversation for Alpha, select Beta, then send | The header and composer named Beta while the active stream and send targeted Alpha's new session. Alpha's refusal also appeared on Beta. | `9cc4b53` · The shared workspace reducer and gateway hook bind the creation to its Bot and the user's navigation at submission. The mounted Beta composer sent to Beta and subscribed to Beta alone. Returning to Alpha exposed its new row or its refusal, and retry reused the original submission key. The `qca-workspace-state` and `qca-workspace-view` suites passed (54). |
| Hand off Quick Ask to the main window while history and live prompts overlap | An older running summary cleared a newer approval or question. Replaying its sequence left the card missing. | `b94c2bd` · Both windows read through `useConversationHistory`; the chat reducer reconciles each run, and only accepted history reaches the Change inbox. Mounted Quick Ask retained its approval and both choices. The main window recovered a cold handoff in at most two reads, including when the first snapshot was empty or contained only an older turn. Run `bun test tests/renderer-state.test.ts tests/changes-state.test.ts` for reconciliation. |
| Choose, paste or drop a file in A and switch to B before it finishes, or leave A while its send is pending | Late files appeared in B and an accepted A send emptied B's draft. A drop on Changes silently targeted the hidden Agent. A closed document could still publish a preview. | `986135b` · Each composer visit owns its pending operations in `state/staging-session.ts`. The group timeline owns files awaiting retry, and main publishes handles only while their document is current and within its quota. Mounted local and group scenarios covered switch, retry, dismiss and rejection on Changes. The main and handler suite passed 56 cases. `scripts/e2e-files.mts` also exercises both group retry against an updated file limit and dropping onto an auxiliary view. |
| Import an Agent on A, close the success dialog, select B and send while A's Agent list is still loading | Enter sent B's Bot ID with A's imported Agent ID. On the same Bot, a late success replaced a manually selected Agent. A refused list read left the composer without an Agent. | `59ee95a` · `state/agent-lists.ts` owns per-Bot reads and `app-state.ts` applies results and navigation. Mounted App sends now matched Bot, Agent and conversation after import, including same-Bot reselection. Without intervening navigation the imported Agent opened normally. A refused read kept the active conversation and offered **Refresh Agents**. The same-time focus and account hint produced one IPC call, down from two. Confirmed placement on another machine and older engines' 15 s polling remained covered. Run `bun test tests/agent-lists.test.ts tests/renderer-state.test.ts tests/account-events.test.ts`. |

### Cross-platform checks

The QCA desktop and mobile entry points ran through their respective typed adapters against the same simulated sequence. Alpha's late create left Beta active. A history replay restored Beta's approval before the live subscription resumed from `evt_wait`. Allow targeted Beta's tool call once. A failed send preserved the draft and retry reused the same body and submission key. The desktop HTTP fixtures also exercised 503, retry and expired cursors. The portable Swift suite exercised SSE parsing, identifier checks and cached-history folding. Native URLSession 503 and expired-cursor recovery still need a transport-level run on Apple platforms.

### Verification environment

The isolated worktrees have the real sibling VoxLoom checkout at `e641d832` and the sibling Aerie sources for SDK and IME freshness. Bun is pinned to 1.3.14. The baseline's single-process `bun test` completed with 1,476 passes, 2 skips, 75 failures and one unhandled error. Giving the Swift compiler a writable module cache removed one failure. Running every baseline file independently with that cache recorded 1,477 passes, 2 skips and 74 failures.

At `59ee95a`, the unfiltered `bun test` finished in 1,535.64 seconds (exit 1). Across 121 files and 1,604 tests it recorded 1,528 passes, 2 skips and 74 failures, plus the existing unhandled remote-sidecar wait error. The independently run files all finished and produced the same counts. Comparing test names against the baseline found 51 additional passes and the same 74 failures. Of those failures, 41 came from the relay, five from other local listener tests, six from Chromium-based schedule tests, and 22 from real-engine integration suites. Local loopback listeners and Chromium's Mach bootstrap service were denied here, and the real sidecars did not become ready.

Seven mounted renderer scenarios also passed against this final commit using simulated IPC or gateway responses. Frozen install, typecheck, desktop build, mobile Web build and Capacitor iOS sync (including CocoaPods) passed. On this host `bun run e2e` and `node scripts/e2e-files.mts` both stopped at Electron launch; `bun run smoke:qca-ui` stopped at Chromium launch. No UI assertion in those native runs executed. `bun run relay:test` recorded 25 passes and 41 failures at both revisions.

To continue, use a GUI-capable host with loopback access to run the Electron tests, QCA fixture smoke and real-engine/relay suites. An iOS simulator or device is needed for the native app. Live Forward acceptance also provisions a template on an external account, which this local run did not exercise.

## 2026-11-29 · Delegating to an Agent on another machine

Baseline `4bfeeaf`, tested with Bun 1.3.14 and VoxLoom `e641d832`.

| User action | Where the decision is made | Regression coverage | Commit |
|---|---|---|---|
| Read a remote Agent’s delegation receipt in the originating chat | The exchanges handler checks the selected engine’s signed-in owner before and after the read. The renderer keys pending reads by engine and Agent. | `tests/handlers.test.ts`, `tests/renderer-state.test.ts` | `0b0f00b` |
| Start a group containing remote Agents and Qoder members, then mention a peer | `GroupsService` resolves the authenticated source and host before creating or changing membership. Group links carry the signed event history. | `tests/group-links.test.ts`, `tests/groups-g2.test.tsx`, `tests/integration-groups-links.test.ts` | `0177a27` |
| Allow two SSH servers to delegate to one another, then disconnect | `ServerPeerPairs` owns the pair grant, both forwarding processes and the card cleanup journal. Losing either route closes the pair. Removing a server invalidates outstanding native confirmations involving it. | `tests/server-peer-pairs.test.ts`, `tests/ssh-peer-forward.test.ts`, `tests/a2a-publication.test.ts` | `0849217`, `9d1b27f`, `af6fe6f` |
| Enroll a Qoder template and select its private collaboration machine | Template readback checks the two tools defined in `src/shared/qca-collaboration-tools.ts`. `QcaPeerAccess` records native consent, `QcaPeers` checks the remote engine/account and `QcaOutboundWorker` binds each outgoing message to its reviewed destination and current grant. | `tests/qca.test.ts`, `tests/qca-peer-access.test.ts`, `tests/qca-peers.test.ts`, `tests/qca-outbound-worker.test.ts` | `e1a6055` |
| Open a Bot’s collaboration chat from the QCA workspace while discovery is pending | `QcaShellService.navigateToCollaboration` matches the region, template and runtime identity and confirms navigation on the same desktop window. | `tests/qca-shell-handlers.test.ts`, `scripts/qca-ui-smoke.mts` | `694dd8a` |

**Protocol evidence.** Six local diagnostic cases exercised the pinned engine and SQLite with scripted models and in-process transport. The two private SSH directions returned different child task IDs to their original chats. A revoked invitation could no longer read the old task. A selected SSH Agent and a Qoder Bot each received the other’s reply. Two Qoder Bots exchanged mentions in one group while a second group with identical membership received zero messages. The cross-engine group replicas verified the same signed events. Four additional import cases exercised actual VoxLoom tenant Changes, the credential store, SDK readback and replica removal. They cover a short introduction, whitespace, and Unicode across the two profile length limits. Disconnecting a paired card also preserves a manual copy with the same marker. The local replay fixtures and logs are under `.package/ownership-1129/peer-protocol` and `.package/ownership-1129/peer-logs`. The table lists regression tests committed to the repository.

**Verification.** The unfiltered final run at `af6fe6f` (`bun test --parallel=12`) finished all 125 files in 211.43 seconds with 1,579 passes, two skips, 74 failures and the existing unhandled sidecar wait error. Each file was also run independently and produced the same pass, skip and failure totals. Comparing the failed tests by name with the baseline found the same 74 failures and 51 additional passes. Frozen install, typecheck, desktop build, mobile Web build and Capacitor iOS sync with CocoaPods passed. The relay suite recorded 25 passes and 41 listener failures. Electron e2e and Chromium QCA fixture smoke stopped at browser startup on this host. Mounted desktop components separately exercised a declined connection, retry, overlapping selections and navigation to the chosen Qoder identity.

The initial unfiltered `bun test` overlapped implementation and reported 1,535 passes, two skips, 87 failures and two errors across 123 files. Every additional failure from that run passed at the delivered revision. A single-process run of all 106 non-integration files on the completed code recorded 1,579 passes, the 52 baseline failures and the existing sidecar wait error. Swift required a canonical absolute module-cache path. The 19 integration files added two skips and 22 baseline failures.

**Next acceptance.** In a GUI session, run `bun run e2e` and `bun run smoke:qca-ui`. Pair two actual SSH hosts, send a unique test message through each direction, then check the original conversation and repeat after disconnect. Repeat with a real Forward Bot and verify both the native outbound preview and reply. The iOS simulator/device and a live Forward account remain external acceptance environments. The pinned SDK’s account-wide outbound queue does not identify its initiating principal or grant generation. Remote-originated submissions therefore retain per-message review.
