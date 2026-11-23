# Conversation-as-Configuration: capability diagnosis

Date: 2026-11-23
Status: diagnosis only (no code changed)
Scope: the Flybots desktop shell + the VoxLoom sidecar management surface that agents
call when they configure themselves in conversation ("对话即配置").

## Method and evidence

- Live Flybots window, `flyclaw` conversation (read via accessibility tree).
- Ground-truth tool calls: `~/Library/Application Support/flybots/voxloom/traces/personal/<userId>/<requestId>.jsonl`
  (`model.tool.request.completed` carries the exact arguments; `tool.failed` carries `error_code` + summary).
- Control state: `control/personal-tools.sqlite` (`personal_operations`, `personal_request_actions`,
  `personal_changes`, `personal_accounts`), `control/capability-grants.sqlite`, `registry.sqlite`
  (`host_capability_grants`, `agents`). Read-only queries only.
- Source citations are against the sibling `../voxloom` checkout at `master` (`d71bf746`).
  **Version skew caveat:** the running sidecar is the Flybots-bundled VoxLoom `0.1.6`, which is not
  this checkout. Error strings observed at runtime (`control_request_invalid`,
  "Invalid Host Skill management arguments") do not exist verbatim in `master`, so the control-layer
  validator cited below is inferred from behaviour + the worker-side schema that does match.
  Any fix must be verified against the bundled binary's actual schema, not only `master`.

## Executive summary

The agents are willing and able to narrate configuration, but every self-configuration loop dies at
the **tool-contract layer**, not at intent. Three defects compound:

1. **Non-diagnostic, fixed-sentence argument errors.** Strict, non-coercing validators reject the
   model's calls, but the refusal carries no field name and no expected type, so the model cannot
   self-correct. It then misattributes the failure to "a host-side bug" (flyclaw said exactly this).
2. **Cooldown applied to deterministic shape errors.** After 3 failures the tool is locked for
   several rounds, so a mistake the model could fix in one retry instead ends the conversation's
   attempt and defers to "next message" — forever.
3. **A weak model amplifies both.** The configured model is a flash-tier POC
   (`bailian-mu dtu-poc-qwen3.8-flash-ptg`). It consistently emits stringified booleans/integers,
   literal `"null"` strings and double-JSON-encoded strings. A management surface that expects
   perfect scalar typing from such a model, and punishes imperfection opaquely, cannot converge.

This is systemic, not specific to skills: the same signature appears across agents and across
`twin_context`, `host_skills.install`, `update_agent`, `update_plan_item`, `agent_call.call`,
`create_agent`, `install_library_skill`.

## Cross-agent failure inventory

All traces belong to one account; `task.admitted.detail.agent` + `.source` attribute each run.
Counts are `tool.failed` events over 437 requests.

| tool | error_code | count | where |
|---|---|---:|---|
| `agent_self.twin_context` | `invalid_arguments` / `tool_cooldown` / `self_invalid_input` / `model_tool_arguments_invalid` | 191 / 88 / 14 / 2 | mostly agent `47c5d24d…` **routine** (the 15-min SLT monitor): 277 failures in that source alone |
| `host_skills.install` | `control_request_invalid` / `tool_cooldown` | 44 / 9 | agents `47c5d24d…`, `20d7517f…`, `f509d9d6…`, `f51b3ac6…` (mcp door) |
| `voxloom_admin.update_agent` | `host_capability_failed` | 30 | `47c5d24d…` mcp |
| `control.update_plan_item` | `control_request_invalid` | 19 | several agents |
| `voxloom_admin.connect_account` | `revision_conflict` / `unavailable` | 17 / 2 | `47c5d24d…` mcp |
| `agent_call.call` / `.submit` | `invalid_arguments` / `tool_cooldown` | 15+5 / 7 | `20d7517f…` (outbound collaboration) |
| `voxloom_admin.install_library_skill` | `invalid_arguments` / `skill_changed` / `host_capability_failed` / `tool_cooldown` | 10 / 4 / 3 / 2 | `f509d9d6…` etc. |
| `agent_self.propose_create_agent` / `propose_delete_agent` | `self_failed` | 10 / 9 | `47c5d24d…` |
| `voxloom_admin.create_agent` | `invalid_arguments` / `tool_cooldown` | 9 / 2 | |
| `agent_artifacts.list` | `invalid_arguments` / `tool_cooldown` | 8 / 6 | `03eeb070…` |
| `personal_tools.execute` | `personal_call_redacted` | 10 | |
| `voxloom_knowledge.remember` / `preview_dingtalk_knowledge` | `invalid_arguments` / `dingtalk_unavailable` / `permission_statement` | 5 / 5 / 2 | |

Reading: the **largest** cluster is not skill install but `twin_context` — the very tool that reads
group messages for the user's original goal (SLT group summaries). The monitor routine burns every
15-minute occurrence on argument validation and cooldown.

## Root causes, with evidence

### R1 — Opaque fixed-code errors + strict non-coercing validators + model scalar mangling

- `host_skills.install`: every observed call passed `enable:"true"`, `force:"false"` (strings) or
  `subdirectory:""`, `ref:""` (empty strings). The worker schema is
  `force: z.boolean().default(false)`, `enable: z.boolean().default(false)`, `.strict()`, optional
  strings `min(1)` — zod does not coerce `"true"`→`true`, and empty strings fail `min(1)`
  (`src/skills/agent-skill-manager.ts:90-98`). Refusal surfaces as one sentence,
  "Invalid Host Skill management arguments", with no field/type detail.
- `agent_self.twin_context`: paired argument→failure examples from the monitor routine:
  - `{"limit":"100"}` → `invalid_arguments` (schema wants integer, `src/executor/self-capability.ts:107`)
  - `{"since":"null","limit":100}` → `self_invalid_input` (literal string `"null"` is not an ISO time)
  - `{"since":"\"2026-11-21T17:03:00Z\"","limit":100}` → `self_invalid_input` (double-encoded JSON string)
  - refusal text: "自我管理操作的参数无效。" (`src/executor/self-capability.ts:217`) — again no field/type.
- The opacity is a deliberate security policy: "fixed codes only; the cause text (paths, URLs, git
  output) never leaves" (`src/admin/host-skills-route.ts:32-62`). That policy is right for
  **source/IO** errors but is wrongly applied to **argument-shape** errors, which are safe to
  describe precisely (field name + expected type) and are exactly what the model needs to self-correct.

### R2 — Cooldown does not distinguish shape errors from transient errors

`tool_cooldown` summaries: "failed 3 times in a row and is cooling down for 4 more round(s)… Last
failure: Invalid Host Skill management arguments". A deterministic schema mistake is treated like a
flaky network call. The model is forbidden to retry the one thing it could fix immediately, so the
loop defers to the next user message and re-fails there. Observed on `host_skills.install` (9),
`twin_context` (88), `agent_call.call` (7), `agent_artifacts.list` (6), `create_agent` (2),
`install_library_skill` (2).

### R3 — Optimistic-revision self-conflict in account connect / config writes

`voxloom_admin.connect_account` failed 17× `revision_conflict` ("The object changed since the
expected revision.") plus 2× `unavailable`, across `check`/`begin` handshake calls. The handshake's
read-then-write races its own revision bumps, and the error does not teach the model how to refresh.
`voxloom_admin.update_agent` failed 30× `host_capability_failed`. Net effect: connectors and config
writes cannot be completed from inside the conversation. (DWS did eventually reach
`connected`/`ready` in `personal_accounts`, but only after the conversation gave up on self-service.)

### R4 — The group-read capability exists but is misreported and broken; channel binding is operator-only

- Contrary to flyclaw's claim that "group chat read has no open entry on my line",
  `agent_self.twin_context` **is** the group-read path: "只读查看你的数字分身在群里保留的最近消息"
  (`src/executor/self-capability.ts:105-108`). It fails for R1/R2 reasons and because the twin is not
  subscribed/bound to the target groups. So the original goal is reachable in principle; the
  conversation's "impossible" conclusion was wrong.
- The DWS provider subset granted at admission is only
  `dws.doc.search / dws.doc.fetch / dws.todo.self.create`
  (`src/accounts/personal-tools/runtime-catalog.ts:71`, `dws-driver.ts:23`, and
  `task.admitted.detail.actions`). No group-chat action exists in that provider, so "add DWS auth"
  alone would never have satisfied the goal either.
- DingTalk channel connections and group binding are operator/Console-only
  (`src/control/catalog.ts:424-430` `list_channels` / `set_channel_*` "Operator only"). The agent can
  create the 15-minute schedule but can never bind the bot to the groups, so the monitor reports
  "群尚未绑定" forever. There is no "propose a binding on the owner's behalf" entry.

### R5 — Skill discovery is disconnected from the account library

`skill.search` (runtime index) returned empty while `list_library_skills` shows 94 skills.
"find-skill" therefore degrades to the model manually matching task text against descriptions.

### R6 — Configuration feels non-immediate

Current run is frozen (`current_run_frozen`, `enable: "future_run"`): renames and skill installs apply
"from the next message". Style preferences land in long-term memory rather than agent config. Both
weaken the "conversation IS configuration" feel even when a write succeeds.

## Approval cards: current state

- Two card components, both one-off: `ChangeCard.tsx:105` and `ApprovalCard.tsx:55` render only
  **Approve / Reject**; the decision union is `"approve" | "reject"`
  (`Chat.tsx:21`, `use-turn-actions.ts:48` → `window.flybots.approve(...)`).
- Usage: `personal_changes` = 62 applied model-origin, 10 rejected, 9 failed, 7 applied app-origin.
  The overwhelming majority of model-origin cards are "记住一条记忆" (memory writes) — i.e. the card
  is being spent on low-risk, repetitive approvals, one click each.
- The gate is per-call: `gateConfirmTier` returns `confirmation_required` + a host-written
  `ControlProposal` unless `context.ownerConfirmed === true`
  (`src/control/confirm-tier.ts:29-48, 259-272`). `ownerConfirmed` is set only when the host re-runs
  an approved call; there is **no standing / "always approve" policy** anywhere in this path.
- Existing grant stores do not cover this: `capability-grants.sqlite` families are
  `mcp | plugin | skill` (sharing grants, audience `installation_members | self | a2a_key | schedule |
  child_of`); `registry.sqlite host_capability_grants` is per-`client_request_id` conversation-scoped
  and currently has **0 rows**. Neither is a reusable "auto-approve this class of change" mechanism.

## Design proposals

### D1 — Self-correcting management contract (fixes R1+R2; highest leverage)

- Tolerant scalar coercion at the management-tool boundary: `"true"/"false"`→boolean,
  numeric strings→integer, literal `"null"`/`""` for optional fields→omit, unwrap one level of
  double-JSON-encoded string scalars. Coercion is shape-only; it never widens authority.
- Split error taxonomy: **argument-shape** errors return field-level diagnostics
  (`field`, `expected`, `received-kind`) with no paths/URLs/cause text; **source/IO/authority** errors
  keep the existing opaque fixed codes. This preserves the security intent of
  `host-skills-route.ts` while making shape errors self-correctable.
- Cooldown only for transient/IO/authority failures; never for deterministic shape errors.
- Verify by replaying the recorded failing arguments (this doc's tables) against the new validator,
  and by extending `tests/skill-install-conversation-e2e.test.ts`.

### D2 — Connect handshake that cannot self-conflict (fixes R3)

Idempotent `begin` (returns the same pending step for the same provider+generation), and `check`
must not bump the revision that a subsequent `begin`/`check` requires; or accept
`expectedRevision: null` meaning "latest". Error text should name the refresh action.

### D3 — Make the group goal actually reachable (fixes R4)

Repair `twin_context` contract (D1) + twin subscription to the target groups; optionally widen the
DWS provider subset with a read-only group action; add an agent-callable **proposal** to bind a
channel bot to a group that the owner approves via the existing card (keeps operator authority,
removes the Console-only dead end).

### D4 — Union skill discovery (fixes R5)

`skill.search` should search runtime-installed **and** account-library skills (and group-shared),
returning provenance per hit.

### D5 — Approval cards v2 + a standing "always approve" option (user-requested)

Goal: stop spending one click per low-risk change, without handing the agent blanket authority.

- **Card UX**: keep Approve / Reject; add a third, clearly-labelled action
  "Approve & always allow this kind" (批准并以后同类自动批准). Show the exact scope it will create
  (agent + tool class) and its expiry/revoke path on the card itself.
- **Host-side standing policy**: a new `standing_approvals` store keyed by
  `(account, agent, tool-class)`, consulted by `gateConfirmTier` and the executor confirm path
  *before* returning `confirmation_required`. Auto-approval re-runs the call with `ownerConfirmed`
  exactly as a manual approval does, and writes an audit row (who/what/when/digest) so every
  auto-applied change is reviewable and undoable where the underlying operation supports undo.
- **Scoping (security tradeoff)**: standing approval is per-agent and per-class, never account-wide
  by default. Eligible classes: memory writes (`memory_note`/`remember`), self skill install
  (`host_skills.install`), `schedule_create`, non-destructive `update_config`. **Never** auto-approve
  irreversible/destructive or authority-widening classes: `delete_agent`, `forget_memory`,
  `remove_library_skill`, `revoke_a2a_invite`, `connect_account(revoke)`, publish/audience widening,
  MCP credential changes. Skill-install standing approval should still pin the digest shown on the
  card (reuse the existing `skill_changed` guard) so a swapped source is not auto-applied.
- **Controls**: list/revoke standing approvals in Settings; optional TTL; a global kill-switch.
  Revocation takes effect on the next run (consistent with the frozen-run model).
- **Flybots surface**: extend the typed IPC decision union and add standing-policy read/write
  handlers in the main process; renderer still holds no credential and no origin (invariant
  preserved). `ChangeCard`/`ApprovalCard` gain the third button; `state/changes.ts` gains the
  standing-scope view.
- **Why this is the right "always approve"**: it converts the current flood of one-off memory-write
  cards into a single informed decision, while keeping the destructive tail one-off. It directly
  serves "对话即配置" by removing per-click friction from the repetitive, low-risk part of the loop.

## Suggested order

D1 (unblocks every self-config loop, incl. the monitor) → D5 (approval friction + standing option)
→ D2 → D3 → D4 → R6 immediacy polish.

## Open questions

- Confirm the bundled `0.1.6` control-layer validator and `twin_context` schema before fixing
  (version skew, see Method). Some `master` citations may not match the shipped binary.
- Whether standing approval should be offerable for `install_library_skill` (account-wide effect)
  or remain one-off; recommendation: remain one-off initially.
- Whether the flash-tier model should be swapped for self-management runs, or the contract made
  robust enough that model tier no longer matters (recommend the latter; D1).

## Implementation status (2026-11-23, in flight)

- Landed + green (8 targeted tests, `voxloom/tests/personal-standing-approvals.test.ts`):
  `standing-store.ts` (additive `standing_approvals` table on the control db), `standing-approvals.ts`
  (per owner+Agent+tool scope, eligible low-risk classes only, revoke/TTL, durable round-trip),
  `self-approvals.ts` (`approve_always` decision creates the grant; `standing_not_eligible` refusal;
  `standingEligible`/`standingScope` on both views).
- In progress via parallel agents (file-mutex, no commits): D1 runtime coercion/diagnostics/cooldown
  (flyclaw-runtime); D1-provider+D2+D3(twin/dws)+D4 (voxloom); D5 Flybots cards/IPC/Settings;
  D5 voxloom wiring (gate consult, auto-apply receipts, decision channel, management tools).
- Second wave (after file hand-back): D3 channel-bind proposal entry (task #7).
- R6 (frozen-run immediacy) intentionally preserved: it is a safety invariant; friction is reduced
  by D5 standing approvals instead of unfreezing the current run.