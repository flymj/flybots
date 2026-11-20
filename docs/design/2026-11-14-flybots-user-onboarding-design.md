# Flybots — creating Agents and managing everything by conversation

Date: 2026-11-14. Status: proposed, revision 3 (owner review pending). Revision 1
(commit 9ad6f98) was reviewed against VoxLoom `69b0fda8`; the findings are in
"Review of revision 1". Revision 2 answered them point by point; revision 3
replaces its three confirmation mechanisms with one and is the proposal.
Scope: this repository plus an additive VoxLoom Agent API revision 4. Builds on
`2026-11-14-flybots-design.md` (F1–F3), VoxLoom's
`2026-11-14-self-contained-agent-design.md` (D1–D11) and the conversational
administration program (`voxloom/docs/superpowers/specs/2026-11-04-conversational-administration-design.md`,
`…-phase2-design.md`, verified on box in
`voxloom/docs/verification/2026-11-04-conversational-admin-box.md`).

## Goal

- **R1 — Create an Agent in flybots.** A new Agent persona under the same owner
  account, usable the moment it exists, with the platform default model and the
  skills the owner picks (all of them by default). The owner then shapes it by
  talking to it: the Agent interviews, proposes its own instructions, and the
  owner confirms the exact text in flybots.
- **R2 — Everything the Console can do, through conversation.** The standing
  goal of the administration program ("任何管理需求都能通过和 Agent 对话完成")
  reaches flybots: a chat can manage agents, skills, models, knowledge, memory,
  MCP servers, schedules, conversations, connections and — for the operator —
  users, groups, channels, installations and platform settings. Widening
  changes are confirmed in flybots; secrets are typed into flybots, never into
  the conversation.

What stays fixed: an Agent created here is an ordinary Agent (same registry,
memory store and revision rules; visible and editable in the Console). Personal
mode stays single-owner. flybots keeps no private agent definitions and no
state the server needs.

## Review of revision 1

Revision 1's reading of the code was mostly right: both doors admit runs as
provider `"mcp"` (`control/task-ops.ts:101`), `adminRefusal` refuses that
provider as a delegated run (`accounts/personal-tools/admin-protocol.ts:45`),
`decideTaskApproval` refuses host-only approvals for both doors
(`task-ops.ts:118`), the local key is management preset
(`personal/local-key.ts:40`), and the Agent API has no creation route. The
direction — reuse the control plane, add a provable door, close parity by
inventory — is kept. Six things need to change.

1. **Skills cannot be attached at creation.** `AdminService.createAgent`
   throws on a non-empty `skills` (`admin/admin-service.ts:826`) and the
   catalog's `create_agent` refuses it (`control/agent-writes.ts:64`). Skills
   are an explicit `{name, digest}` list (`domain.ts:278`); there is no
   "all skills" mode. "Attached at creation" is therefore two writes, and the
   second one is a capability-widening change that needs its own confirmation
   and its own failure story.
2. **The door marker does not check the key's preset.** `submitTask` receives
   only `{userId, anonymous, guest}`; the Agent API accepts usage-preset keys
   (self-contained D2), and the chat admin port hard-codes
   `preset: "management"` for every eligible run (administration design §3.3).
   As written, a usage key on the Agent API would reach management tools.
3. **The door is not the trust boundary; the model is the new risk.** The same
   management key already calls the catalog directly over `/api/mcp/v1`, so
   the marker protects nothing against a key holder. What actually changes is
   that a *model* now holds management tools in runs that carry untrusted
   text: quick-ask clipboard selections, `file` and `selection` context items,
   uploaded files, web and knowledge results. Revision 1 says "the quick-ask
   window keeps its current subset", but eligibility is decided on the server
   per door, so quick-ask runs would be eligible too.
4. **A model can rewrite standing instructions without confirmation.**
   `instructions` is a direct-tier key for chat `update_agent` and
   `agent_self.update_config`. Revision 1 notes this and routes around it with
   a private endpoint, but once flybots runs are eligible the hole is open in
   every flybots chat: injected text can make the Agent persist new
   instructions for itself or for another Agent. That is the persistence step
   of a prompt injection and should be closed where it is, not avoided.
5. **Onboarding as temporary instructions is fragile.** Until confirmation the
   Agent's real `instructions` are an interview script — in the Console, in
   Workbench, in DingTalk and in any bundle export. An abandoned onboarding
   leaves a permanently interviewing Agent. The state that says so lives only
   in flybots settings (lost on reinstall or a second machine). The draft is
   recovered by parsing model text for a fenced block, which the model can
   omit, repeat or half-emit.
6. **Parity is much further than "the catalog already covers the main
   areas".** A first-pass inventory (appendix) finds roughly a third of the
   Console's mutations offered in chat. Skill library, model providers,
   routines, team writes, authenticated MCP servers, channel creation, robots,
   access tokens, grants, plugins, integrations and most platform settings
   have no catalog tool. About thirteen Console mutations take a secret
   (provider API key, channel client secret, MCP bearer, A2A token, …) and the
   catalog accepts none, on purpose. Without a designed secret path R2 is not
   reachable. The first of these is also the new-user wall: with no model
   there is no conversation in which to add a model.

Smaller points: the approval view carries `items` (before/after clipped at
1 200 characters) and no summary, so "the host-written summary" promised for
the card does not exist on the wire yet; the SDK types host approvals as the
loose `ApprovalInfo`; approvals expire after 10 minutes
(`SELF_APPROVAL_TTL_MS`), which the card must show; `POST /agents` in
revision 1 had no `idempotencyKey`, which `create_agent` requires.

## The idea in revision 3

Revision 2 fixed the findings above but did it with three separate
mechanisms: host approvals decided on the owner door, a digest-confirmed
control endpoint for the app's own buttons, and input requests for secrets.
They are the same thing seen from three sides — *someone proposes a
configuration change, the host freezes it, the owner completes it* — and
VoxLoom already has most of that object: a `control_tool` self-approval
re-runs any catalog tool once the owner agrees (`admin-port.ts`, "Any tool may
answer with a structured proposal"). The administration design names the
generalization (`ChangeProposal`, §3.4) but it is not in `src/` yet.

Revision 3 builds on that one object, the **Change**, and adds two rules that
make conversation a safe and sufficient management surface:

- every write is either **undoable or confirmed**;
- the tool surface is **searched, not preloaded**, so parity does not mean
  150 tools in every run.

## Decisions

**D1 — An Agent, named as one.** The rail action is **New Agent**. It creates
an Agent under the owner's account with its own memory and conversations. It
is a persona, not a security boundary: any managing chat acts with the owner's
full rights. Restricted identities for other people are multi-account work and
out of scope.

**D2 — The Change is the only way configuration is written from flybots.**
A Change is a host-held record:

```
{ changeId, origin: "model" | "app", runId?, tool, summary,
  items:  [{label, action, before, after, text?}],      host-written, frozen
  fields: [{name, label, secret}],                      what only the owner can supply
  tier: "direct" | "confirm", state, digest, expiresAt, undoable }
```

Two initiators, one path:

- *The model* calls a control-plane tool in an eligible run (D5). A direct
  change with no fields is applied and reported as a receipt. Anything else
  becomes a pending Change; the model is told `awaiting_owner` and nothing
  more.
- *The app* calls `POST /api/agent/v1/changes {tool, args}` for its own
  buttons. Same executor, same classification, same result: applied, or a
  pending Change.

The owner completes a pending Change with
`POST /changes/:id {decision, digest, fields?}`. Approval re-executes the tool
with the host-only `ownerConfirmed` flag and the supplied field values; the
digest binds the decision to what was shown (`confirmation_mismatch`
otherwise). `GET /changes?state=pending` lists what is waiting, and a run view
reports its own Changes. Management preset only.

This is `SelfApprovals` generalized, not a new subsystem: the existing kinds
(`agent_config`, `agent_skills`, `control_tool`) become Changes; what is added
is `fields`, the app origin (no run), the full-text item, and the owner-door
routes. `selfApprovals` stays on the run view for older clients. Write-tier
MCP confirmations (`mcpApprovals`) are a different object — a held tool call,
not a configuration change — and the owner door may decide them over the
existing approvals route (revising self-contained D2 for this door only; MCP
and A2A are unchanged).

What this replaces from revision 2: the `/control` endpoint with digest
confirmation, the separate input-request object and route, and the persona
endpoint from revision 1. The renderer never names a tool: IPC exposes
specific typed calls and the main process maps them.

**D3 — Undoable or confirmed.** Each catalog write declares one of two things:
an inverse the host can run, or the confirm tier. Agent definition changes are
undoable by revision (the Console's restore route already exists); enable /
disable, retire / restore and pause / resume are their own inverses.
Widening changes, irreversible ones (`forget_memory`, deletes, unbinding) and
any change with a secret field are confirm tier. A catalog guard test fails
for a write that is neither. Applied Changes keep `undoable` while their
target is still at the revision they produced; `POST /changes/:id/undo` is
refused as `stale` after that.

A model's change to an Agent's **instructions** is confirm tier on every chat
door (`voxloom_admin.update_agent` and `agent_self.update_config`), with the
full proposed text in the Change. Undo alone is not enough there: injected
text that rewrites standing instructions keeps working until someone notices.
This changes behaviour for Workbench and DingTalk owners (an instruction edit
by conversation now shows a card) and is an owner decision; the fallback is to
leave it direct-and-undoable and record the risk.

**D4 — Secrets are fields, typed into flybots.** A catalog tool marks secret
inputs in its schema. The model cannot supply them — a secret-looking value in
model arguments is refused — so the call always becomes a Change with
`fields`. flybots collects them in a secure-input window (its own frame, one
IPC call, like quick ask) and sends them main process → decide route. The
value is in no transcript, event, receipt, tool result or flybots setting; the
model learns `applied` or `declined`.

The same Change serves the case with no model at all: the status line's "no
model yet" and the creation dialog offer **Add a model**, which posts
`add_model_provider` as an app-origin Change and opens the same window. That
removes the CLI step between a new install and its first answer. A typed
secret does exist in that one renderer until submit — a deliberate, narrow
amendment to "the renderer never holds a key", recorded in `AGENTS.md` with
the slice.

**D5 — Eligibility: the owner door, a management key, and an explicit ask.**
`POST /runs` gains an optional `management: true`. A run may use the control
plane when it was admitted through the Agent API, the key is management
preset, the run asked for it, and every other §3.5 rule holds (no delegation,
requester is the principal, not shared, not rehearsal). Door and flag are
recorded on the run source at admission. Remote MCP runs, A2A runs and usage
keys stay ineligible.

flybots sets the flag in the main process: on for the chat window, never for
quick ask, and off for a message that carries a `selection` or `file` context
item or an upload (the header says "management paused for this message"). The
conversation header shows whether this chat can manage VoxLoom, with a switch.

**D6 — Search, then invoke.** Today each catalog tool is its own model-visible
operation: about 80 entries, in namespaces because the Runtime caps a provider
at 16 operations. Parity roughly doubles that, and every eligible run would
carry all of it. New catalog entries are therefore reached through two
operations:

```
voxloom_admin.search {query | area}   → matching tools: name, what it does, argument schema, tier
voxloom_admin.invoke {tool, args}     → the tool's own result, receipt or awaiting_owner
```

`invoke` validates against the catalog schema and goes through the same
executor and the same Change rules as a first-class tool. Existing first-class
tools stay as they are in this program; moving them behind search is a later
clean-up. The app's dialogs read the same specs (`GET /changes/tools`), so a
parity addition needs no contract revision.

**D7 — Creation: a real Agent first, skills as a second Change.** The dialog
asks for a name and an optional one-line purpose and lists the owner's
installed skills, all ticked. Main posts `create_agent {name, instructions:
starter, idempotencyKey}` — a short real persona, so the Agent is useful at
once. Then, if any skill is ticked, it posts `update_agent {skills}`; that is
a confirm-tier Change whose items are exactly the list the dialog showed, and
the dialog's **Create** click approves it with the digest. If the second step
fails, the Agent exists without skills and the dialog says so, with a retry.
No default model → `default_model_unavailable`, nothing created, **Add a
model** offered.

**D8 — Onboarding is a conversation mode.** The first conversation attaches a
built-in onboarding text as a `note` context item to its runs only: interview
the owner in their language, record preferences with the usual memory tools,
and when there is enough, propose the Agent's own instructions with
`update_agent`. By D3 that proposal is a Change showing the full text.
Nothing is written into the Agent to make the interview happen and nothing
has to be undone if it is abandoned. The server has no onboarding concept.

**D9 — One card, one inbox.** flybots renders a Change in app chrome from its
structured fields, never from message text, so a model cannot draw a
look-alike. The card has four states: *receipt* (applied, with **Undo** while
`undoable`), *confirm* (items, approve / reject, expiry), *needs input*
(opens the secure window) and *settled* (approved, rejected, expired, stale,
failed — the server's word). In the conversation only the two kinds that wait
for the owner (*confirm*, *needs input*) are cards; an applied or settled
Change is one small line at the right, like the trace of a call to another
Agent, keeping **Undo** and **Ask again** where they still mean something. The
inbox keeps the card for all four. Pending Changes also appear in a rail inbox with
a count, including ones raised from Workbench or DingTalk conversations, so
flybots is where the owner answers for their Agents wherever the question
came from.

**D10 — Parity is a ranked backlog with owner-accepted exclusions.** Each line
of the appendix ends as a catalog entry (reached by D6, written by D2), or an
exclusion with a reason the owner accepts.

| Tier | Areas | Why first |
|---|---|---|
| P0 | model providers and models (secret); skill library and an Agent's skills in chat; authenticated MCP servers (secret, OAuth); routines; the Agent fields chat refuses today (limits, workspace, access, continuous task) | a new user hits these in the first hour |
| P1 | team writes; access tokens; grants and capability shares; channel create/configure (secret); integrations (secret); installation guards, run policy and web access; plugins; digital twin | regular Console use |
| P2 / exclusion candidates | ops targets (private keys), robots and announcements, password reset | rare, or better kept to the Console |

The same slice re-checks chat `create_agent`, which accepts `mcpServers` where
the Console asks for an acknowledgement.

**D11 — Capability-gated UI.** Revision 4 advertises `changes`, `management`
and `hostApprovals`. Against an older VoxLoom, **New Agent** is disabled with
the reason ("needs VoxLoom ≥ …"), host approvals keep their Console-only line
and no run asks for management. A2A bots never show management affordances.

## flybots flow

1. Rail → **New Agent**: name, optional purpose, skill checklist. "No model"
   offers **Add a model**.
2. The Agent appears; a conversation opens in onboarding mode and the
   interview runs as ordinary streamed turns.
3. The Agent proposes its instructions; a confirm card shows the full text.
   Approve writes it; reject or expiry writes nothing; **Ask again** sends one
   fixed message.
4. Later requests ("建个知识库挂上", "停掉那个 Agent", "把默认模型换成…") are
   the Agent finding and invoking control-plane tools. Small changes land as
   receipts with **Undo**; widening or irreversible ones wait on a confirm
   card; ones that need a secret open the secure window.
5. Asking any managing chat to create an Agent works too, and the result
   appears in the rail.

Keys, files and origins stay in the main process. New IPC: the typed change
calls, the decide and undo calls, the secure window's single call, the
management switch.

## Other chat doors

The work that makes "everything by conversation" possible is in VoxLoom's
control plane, not in flybots, so the other chat doors share it. flybots is
one host of the Change among several.

**Inherited by every eligible door** (Workbench, DingTalk; no extra work):

- every catalog entry added for parity (D10) — one entry serves all doors;
- search-then-invoke (D6), which runs inside the Agent's run;
- the undoable-or-confirmed rule (D3), which sits on the catalog;
- instructions in the confirm tier, if the owner accepts it (D3).

**Per door: how a Change is shown and completed.** The Change and its states
are the same everywhere; each channel renders what it can and hands off the
rest.

| Change state | flybots | Workbench | DingTalk / other chat channels |
|---|---|---|---|
| confirm | card, approve / reject | approval card (exists) | "确认 码" card (exists) |
| receipt with undo | card with **Undo** | card action (new) | a fixed reply command or card action (new); until built, the receipt names the Console and flybots |
| needs input (secret) | secure-input window | Console form (new) | **never in the channel**: the reply says to finish in flybots or the Console, and the Change waits in the inbox (D9) |

Secrets are the hard line. A value typed into a channel message is stored in
that platform's history and passes through its servers, so no channel door
ever collects a secret field; the catalog refuses a secret-looking model
argument on every door (D4), and the hand-off above is the only path. This is
why the flybots inbox lists Changes from other doors: the owner asks in
DingTalk, and completes the one step that needs a secret on their own
machine.

**Feishu is not a chat door for management yet.** VoxLoom has a Feishu
channel adapter (`channels/feishu/`, feature `channel:feishu`), but the
personal-task core has no Feishu source: `PersonalRequestSource.provider`
does not list it and nothing under `accounts/personal-tools/` refers to it, so
§3.5 eligibility cannot apply. Making Feishu a managing door is its own
VoxLoom slice (V6), in three parts: Feishu conversations admitted to the
personal-task core with a provider of their own; an owner-identity rule
equal to DingTalk's (the requester is the principal's bound account — not a
group's shared identity, not a delegated run); and a confirm card. The Feishu
adapter itself was not read for this design; V6 starts with that reading.

**Group conversations stay non-managing.** Other people's messages are in a
group's context. The existing refusals — shared-group identity, delegation,
requester not the principal — are what keep a group member from steering the
owner's Agent into management, and every new door must pass the same negative
tests before it is eligible.

## Error handling

- Old server: capability-gated refusal with the fixing action (D11).
- No model at creation: nothing created; **Add a model** offered.
- Skills step fails after the Agent exists: said plainly, retry offered.
- `confirmation_mismatch`: the Change was re-frozen; re-show it, as bundle
  import does with `plan_changed`.
- Console edited the target meanwhile: the Change is `stale`; the card says
  the Agent changed and offers **Ask again**. Undo on a moved target is
  refused with the same word.
- Expired, already decided or failed: the server's state on the card.
- Management refused for a run (usage key, old server, paused for context):
  the header states the reason; the Agent's own refusal is shown as received.
- The model never proposes instructions: the starter persona stays; nothing
  is pending anywhere.

## Slices

VoxLoom first (each its own commit, contract and SDK in lockstep):

| Slice | Content | Depends on |
|---|---|---|
| V1 | Run `management` flag and door marker; eligibility = door + management preset + flag + §3.5; tests (eligible; refused: usage key, flag absent, remote MCP, A2A, delegated, shared) | — |
| V2 | Changes: `SelfApprovals` generalized (app origin, `fields`, full-text item, digest); `GET/POST /changes`, decide, undo for Agent changes; owner-door decisions for `mcpApprovals`; contract revision 4; SDK | — |
| V3 | Undoable-or-confirmed guard over the catalog; instructions in the confirm tier for model-initiated changes (owner decision) | V2 |
| V4 | `search` / `invoke`; secret fields with `add_model_provider` as the first tool | V1, V2 |
| V5 | Parity backlog P0, then P1; exclusions recorded; coverage note | V1–V4 |
| V6 | Other doors: undo and secret hand-off replies on Workbench and DingTalk; Feishu as a managing door (personal-task source, owner-identity rule, confirm card, the negative tests) | V2–V4 |
| V7 | Durable pending Changes: persisted instead of in memory, a lifetime long enough for a cross-door hand-off (hours, not 10 minutes), surviving a restart; the model-origin path already ends its tool call with `awaiting_user_approval`, so no run is held open | V2 |
| F4 | flybots: vendor sync, New Agent, onboarding note, the Change card and inbox, management switch and context rule, capability gating | V1–V3 |
| F5 | flybots: secure-input window, **Add a model** from the status line and the dialog | V4 |

F4 is useful without V4 and V5; R2 is complete only when V5 closes. V6 is
independent of flybots and can be scheduled separately.

V7 comes from comparing this design with Anthropic's "Building always-on
agents" (2026-11-13): a call that needs the owner should end and be resumed by
the owner's answer as a later event, not wait in memory. Today a pending
self-approval is in memory with a 10-minute lifetime (`self-approvals.ts`), so
"finish this in flybots" from DingTalk only works within 10 minutes and
without a VoxLoom restart. V2 keeps that behaviour; V7 removes the limit.

## As built (2026-11-15)

Local commits, not pushed. VoxLoom branch `flybots-changes`: V1 `515f5cd9`,
V2 `f62d28a9`, V3 `5d18ce47`, V4 `1d63dd92`. flybots branch `flybots-changes`:
F4a `13143dc`, F4b `338da4a`, F5 `3dd6ddb`, vendored SDK 1.4.3 `65cc322`.
V5 and V6 are not started; V7 was built afterwards (see "Follow-up fixes").

Where the build differs from the decisions above:

- **D5 marker.** The run source records `agentApi: {management: true}` only
  when management was granted, not on every Agent API run: a field on every
  run would have turned an idempotent replay across the upgrade into a
  conflict. Audit therefore cannot tell an ordinary Agent API run from a
  remote MCP run.
- **D2 storage.** Changes are `SelfApprovals` records in memory. Pending ones
  live 10 minutes; app-origin ones are kept 24 hours after they end so a
  receipt can be listed and undone. A VoxLoom restart forgets all of them,
  undo included (V7).
- **D2 scope of `update_agent`.** Through `/changes` it takes the chat field
  set only; skills go through the separate confirm-tier tool
  `attach_agent_skills` (bound to the library digests the owner saw), with
  `GET /skills` for the dialog.
- **D3 is stricter in practice than it reads.** Tools with no clean inverse
  became confirm tier on every chat door, including mild ones
  (`set_conversation_mode`, `dream_now`, `update_group`, …): 17 tools that
  applied directly on Workbench and DingTalk now ask first. The remedy for a
  chatty tool is to give it an inverse, not to relax the rule.
  `agent_self.update_config` direct writes are not recorded as receipts.
- **D4.** A Change with fields can be approved only through `/changes/:id`;
  DingTalk answers with a pointer to the app. A secret a model was told in
  chat is refused as an argument but remains in the Runtime's own tool-call
  trace. In flybots a second secure-input request is refused as busy rather
  than queued.
- **Add a model needs no restart.** `voxloom up` now replaces its supervised
  executor when the model configuration changes; runs in flight at that
  moment end as `executor_disconnected`. flybots cannot read the tool's
  `restartRequired` from the approve reply and infers it from the sidecar's
  executor type.
- **D6.** The Runtime's cap is 32 operations per provider, not 16.
  `add_model_provider` is reachable in chat only through `search` / `invoke`.
- **Wire facts added for the app.** Change items carry `key` and `field`, a
  Change names its target `agent`, and a refused Change carries the tool's
  code in `details.toolCode`; flybots matches on these, and parses labels
  only against a server older than V4.
- **D8.** The first input is a one-click "Start setup" card, not an automatic
  message. Setup mode ends when an approved instructions Change targets the
  setup conversation's Agent, or on "End setup".
- **Found and fixed in flybots.** The server stores a run's input with its
  context appended, so quick-ask clipboard text reached the page in the run
  view; the view now cuts the input at the context marker.

Verified against a real VoxLoom at the vendored commit: management admission;
Change list / decide / undo, bad digest and stale refusals; skill listing and
attach; Add a model end to end on a modelless server followed by a successful
Agent creation; the e2e through the real UI including the secure window.
flybots: 425 tests pass, typecheck and build clean.

Not verified: anything that needs a real model (the onboarding interview, a
model proposing a Change, search-then-invoke, a model answering after a
provider is added); a held MCP approval decided from the app; the
external-executor restart path; undo of a skills attach against a real
worker; macOS. VoxLoom's full test suite was not re-run after V4 (it is
flaky at baseline with about 70 unrelated failures; V4 was committed on a
179-file targeted set). `docs/contracts/voxloom-aerie-bridge.v1.json` changed
in V3 and V4 and has not been mirrored into Aerie.

## Follow-up fixes after the merge with main

VoxLoom main gained the always-on / park work while the slices were built.
The slices were merged onto it (`bf2e0575`, two hunks in `service.ts`), and
these fixes sit on top, on VoxLoom branch `flybots-fixes` (local, not pushed):

- `ffddc8b0` — a new model provider replaces the supervised executor only
  when it has no running and no parked task; otherwise the replacement waits.
  The tool result says which case applies. A parked task can delay it up to
  the park lifetime.
- `c9d72133` — `set_conversation_mode`, `set_installation_mode`,
  `set_channel_default_agent` and `set_channel_task_permission` record the
  prior value and are direct-and-undoable again. `update_group` stays
  confirmed (its writes cannot be restored atomically).
- `d0a31cb4` — a call refused as `secret_detected` leaves no arguments in
  VoxLoom's trace, receipts or run events. The embedded Runtime's own journal
  is outside VoxLoom's control and may still hold them.
- `59323a72`, `0f41c989` — Changes are durable (this is V7): persisted beside
  the park store, pending for the park lifetime (72 h) instead of 10 minutes,
  restored after a restart, and decidable after their run has ended. A reply
  code quoted in DingTalk after the task ended is answered with a pointer to
  the app or Console. Owner-typed secret values are still never stored. SDK
  1.4.4 (README only); flybots has not re-vendored it.

flybots (branch `flybots-changes`, local): `32beebc` reads model-proposed
Changes by their door's tool name (`voxloom_admin.update_agent`), without
which an approved instructions proposal did not end setup mode; `7120c69`
adds the opt-in real-model integration test (`FLYBOTS_REAL_MODEL_*`), run so
far only on its skip path and against a scripted fake model; `9f0dc88` makes
the setup note name the instructions tool the way the model's tool list
shows it.

Still open: no run against a real model; the Aerie copy of the bridge
contract; V5 and V6.

## Testing

- VoxLoom: the eligibility matrix with every negative door; Change lifecycle
  (applied, pending, approved, rejected, expired, stale, failed, undone) for
  both origins; digest mismatch; secret tests proving the value appears in no
  event, log, transcript, receipt or tool result and that a model-supplied
  secret is refused; the catalog guard for D3; `invoke` equals the first-class
  call for the same tool; guard tests for each V5 addition.
- flybots: IPC validators, creation reducer including the half-created state,
  management-flag policy per window and per context, card states, secure
  window channel isolation; integration against a real `voxloom up` for
  create → skills → approve → undo → add provider; the freshness test pins
  the vendored SDK. The model-dependent interview and the search-then-invoke
  loop are verified on a real install with a real model and recorded as a
  verification note; automated tests fake the model at the SDK boundary and
  say so.
- Review: two-level review with mutation testing (standing rule).

## Out of scope

Multi-account personal mode and restricted identities for other people;
management over A2A or remote MCP; operator identity for non-owner accounts in
chat; moving the existing first-class tools behind search; embedding the
Workbench; anything in the flybots design's existing out-of-scope list.

## Open items

- Owner decisions: instructions in the confirm tier on Workbench and DingTalk
  (D3) or its fallback; the D4 amendment to the renderer invariant; the P2
  exclusions. (The inbox showing Changes from other doors is required by the
  secret hand-off in "Other chat doors", not optional.)
- Settled in the plan: source field names; the onboarding note's wording; how
  the app learns a Change appeared (run event or refetch on status); the
  search ranking and result size; whether `voxloom up` picks up a new provider
  without a restart (its fix text today says to restart).

## Appendix — first-pass Console inventory (VoxLoom 69b0fda8)

One reading pass over `admin/console-server.ts`, the account routes and
`control/catalog.ts`; the skills, chat-key and eligibility lines were checked
again by hand, the rest must be re-verified line by line in V6.

| Area | In chat today | Missing |
|---|---|---|
| Agents | create, update (name, model, instructions, service profile, thinking effort, KBs, MCP mounts, enabled), delete, publish/unpublish | skills, workspace, limits, continuous task, access, A2A publication and token, revision restore |
| Skills | Dream drafts (promote, dismiss, propose/revert revision) | library upload/import/update/remove, access levels, attaching to an Agent |
| Models | `list_models`; `set_default_model` (operator) | providers, models, API keys, discovery, test |
| Knowledge | build jobs from DingTalk or attachments, cancel/retry, shares | token-bearing sources, platform provisions, group knowledge |
| Memory | list, get, remember, recall, retire, restore, forget, metrics, Dream | confirming a pending entry |
| MCP servers | add (unauthenticated, read-only), remove, test | bearer, secret headers, OAuth, write access |
| Schedules | `control_loop` for continuous tasks | routines: create, edit, enable, run now |
| Teams | — (`list_teams` is MCP-only) | create, update, delete |
| Users, groups | enable/disable, channel-task permission, group CRUD (operator) | password reset, grants, capability shares |
| Channels, installations | enable, default Agent, bind, state, mode (operator); own conversations | channel create/configure, text guards, run policy, web access, sharing, robots, announcements |
| Account | `connect_account` (dws, a1, github) | access tokens, password, plugins, digital twin |
| Platform | `get_platform_settings`, `set_operator_accounts` | features, web access, integrations, other settings |
| Operations | Agent export/import | ops targets, task retry |

Secret-taking Console mutations, none with a catalog equivalent: model
provider API key (two routes), channel client secret (three routes),
integration keys, A2A token, robot token and secret, MCP bearer and secret
headers (admin and personal), knowledge source token, user password reset and
change, ops target private key.
