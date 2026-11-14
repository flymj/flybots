# Flybots — new users and full conversational management

Date: 2026-11-14. Status: proposed (owner review pending). Scope: this repository
plus an additive VoxLoom Agent API revision 4. Builds on
`2026-11-14-flybots-design.md` (F1–F3), VoxLoom's
`2026-11-14-self-contained-agent-design.md` (D1–D11) and the conversational
administration program (`voxloom/docs/superpowers/specs/2026-11-04-conversational-administration-design.md`,
`…-phase2-design.md`, verified on box in
`voxloom/docs/verification/2026-11-04-conversational-admin-box.md`).

## Goal

Two requirements, one architecture:

- **R1 — New user.** In flybots, create a "user": a new Agent persona under the
  same owner account. Models and skills are reused, not reconfigured: the
  platform default model and every skill installed in the owner's skill store
  are attached at creation. The user then personalizes the Agent through
  conversation — the Agent interviews them, the persona draft is confirmed in
  flybots and written into the Agent's instructions, and preference facts are
  recorded in the Agent's memory as they come up.
- **R2 — Everything the Console can do, through conversation.** The standing
  goal of the conversational administration program ("任何管理需求都能通过和
  Agent 对话完成") extended to flybots: chatting with an Agent in flybots can
  manage agents, knowledge bases, memory, MCP servers, conversations, account
  connections, and — for the operator — users, groups, channels, installations
  and platform settings, with widening changes confirmed in flybots itself.

A "user" is an Agent, not an account. Personal mode stays single-owner
(`voxloom up` refuses a multi-account data directory); nothing here changes
that. Agents created through flybots are ordinary Agents: visible and editable
in the Console, same registry, same memory store, same revision rules. flybots
keeps no private agent definitions.

## What exists (code facts, read 2026-11-14)

- **Control plane** (`voxloom/src/control/`): one tool catalog with
  `scope: account | operator`, `effect`, `surfaces`; one executor; stable error
  codes; one confirmation model. Chat doors are `voxloom_admin.*`,
  `voxloom_knowledge.*`, `voxloom_operator.*`, generated from the catalog.
  Widening changes return `confirmation_required` with a frozen, host-written
  `details.proposal`; the chat port turns it into a `SelfApprovals` record
  (kinds `agent_config`, `agent_skills`, `control_tool`); approval re-executes
  the tool with the host-only `ownerConfirmed` flag. The model can never
  confirm its own widening change.
- **Chat eligibility** (administration design §3.5):
  `source.provider ∈ {web, workbench, dingtalk}`, no delegation, requester is
  the principal, non-rehearsal. Operator tools additionally require the
  principal in `operatorAccounts`; `voxloom up` lists the owner there.
- **Agent API runs are indistinguishable from remote MCP runs**:
  `AgentApiHttp` admits runs through `submitTask`
  (`voxloom/src/control/task-ops.ts`), which calls
  `service.createTask(userId, …, "mcp")` for both doors. So flybots runs today
  get **no** admin tools — remote MCP is deliberately not "the owner chatting".
- **Host-only approvals**: `decideTaskApproval` (same file) refuses the Agent's
  own configuration proposals and write-tier MCP confirmations for both doors;
  the Agent API reports them in `selfApprovals` / `mcpApprovals` and deciding
  returns `confirmation_required` (self-contained design D2).
- **flybots already renders those cards**: `src/main/project.ts` merges
  `approvals`, `selfApprovals`, `mcpApprovals`; the latter two are shown as
  Console-only (`src/shared/model.ts`, `ApprovalCard.tsx`,
  `use-turn-actions.ts` maps `confirmation_required` to `consoleOnly`).
- **The local key is management preset**: `rotateLocalKey`
  (`voxloom/src/personal/local-key.ts`) issues `{scope: "mcp", preset:
  "management"}` on every `up` start. No new credential flow is needed.
- **`agent_self.update_config`** can write instructions directly (instructions
  are not in its widening list), so it cannot serve as the confirmed persona
  write: confirmation would depend on the model asking first, which the A11
  verification showed is not host-enforced.
- **No agent-creation or instruction-update endpoint exists on the Agent API**
  (revision 3). Bundle import creates but never updates, and carries a static
  snapshot — wrong defaults for R1.

## Decisions

**D1 — A user is a new Agent.** Same owner account, independent memory and
conversations. No multi-account, no app-local profiles.

**D2 — Creation defaults.** Platform default model + all installed skills of
the owner's skill store, attached as a creation-time snapshot (later skill
installs do not auto-attach, same as any other Agent). Zero skills is a valid
creation. When no platform default model resolves, creation refuses with the
existing model-unavailable error, same as the chat `create_agent` tool; the UI
states the reason and the fixing action.

**D3 — Two narrow endpoints, thin AdminService projections.** Agent API
revision 4, both owner-only and management-preset, same core the Console and
bundle import use:

```
POST /api/agent/v1/agents
     {name, instructions?}
     → the new Agent view + applied {modelId, skillCount}
POST /api/agent/v1/agents/:owner/:agentId/persona
     {instructions, expectedRevision}
     → {revision}
```

`persona` writes only `instructions`, with the existing `revision_conflict`
optimistic lock. Confirmation is enforced by flybots: the app calls `persona`
only after the user clicks confirm on the draft card. The endpoint is not a
chat tool — the model cannot reach it, so the "model never confirms" invariant
holds. No new error codes unless one proves necessary; any addition is
contract-listed.

**D4 — Onboarding through temporary instructions (A1).** flybots passes a
built-in onboarding instruction text at creation: interview the user in their
language (name, how to address them, what the Agent is for, preferences),
record preference facts with the existing memory tools as they are learned
(the usual learning gate applies), and when there is enough, output the full
persona draft in a fenced ```` ```persona ```` block. flybots parses the
committed body (the last such block wins), shows a confirm card (draft text +
confirm / keep chatting);
confirm calls `persona`, replacing the temporary instructions. A "finish with
a default" action writes one generic persona line through the same endpoint.
Onboarding state (`pending | done`, per agent ref) lives in flybots settings;
the server has no onboarding concept. An abandoned onboarding shows a badge in
the agent list and can be resumed or finished any time.

**D5 — Agent API runs become "the owner chatting", provably.** `submitTask`
records a door marker on the run source for Agent API admissions (a new
additive source field; exact name settled in the plan). Chat eligibility
extends to `provider === "mcp"` **with that marker**, keeping every other
§3.5 rule (no delegation, requester is principal, non-rehearsal). Remote MCP
`submit_task` runs (no marker) stay ineligible — a model host is not the owner
chatting. The marker is visible in the run's source, so Console and audit can
tell the doors apart.

**D6 — The owner door may decide host-only approvals.** This revises
self-contained D2 ("stay Console-only") for the owner door only: with a
management-preset key, `POST /runs/:id/approvals/:aid` on the Agent API accepts
decisions on `selfApprovals` and `mcpApprovals`, through the existing
SelfApprovals decide path (frozen proposal, re-classification on apply,
`ownerConfirmed` re-execution). Trust argument: the key is the owner's own
management credential held by the owner's app; flybots shows the host-written
frozen proposal, never model text — the same decision Workbench makes with a
cookie. The remote MCP door and A2A are unchanged: MCP still answers
`confirmation_required`, A2A approvals stay owner-side by design.

**D7 — Console parity is closed by inventory, not by promise.** The catalog
already covers the main Console areas (agents, knowledge bases, memory, MCP
servers, Workbench conversations, account connections; operator: users,
groups, channels, installations, platform settings). A dedicated slice
inventories every Console route against the catalog and produces the gap
list; each gap is either added to the catalog (one entry serves chat, MCP and
CLI alike) or explicitly excluded with a reason the owner accepts. Full
parity is the acceptance bar; exclusions are decisions, not silent omissions.

**D8 — Capability-gated UI.** Revision 4 advertises `agentCreation: true` and
`hostApprovals: true`. flybots reads `meta()` and shows only what the server
can do: against an older VoxLoom, "New user" is disabled with the reason
("needs VoxLoom ≥ …") and host approval cards keep their Console-only line.
A2A bots never show management affordances.

## flybots flow

1. Rail: **New user** (VoxLoom backend only) → dialog: name + the static line
   "uses the platform default model and all your skills". Inline errors,
   retryable.
2. Main calls `createAgent(name, onboardingInstructions)`; the new Agent
   appears in the list like any other; a new conversation opens and one fixed
   first input starts the interview.
3. The interview runs as ordinary streamed turns; preference facts go to
   memory through the Agent's existing tools.
4. The persona draft block becomes a confirm card. Confirm → `persona` →
   onboarding done. Keep chatting → no write. Finish with default → one-line
   persona → done.
5. Any later management request ("建个知识库挂上", "停掉那个 Agent", "改默认
   模型") is the Agent calling control-plane tools; widening proposals render
   as actionable approval cards in the conversation (approve / reject), with
   the host-written summary and before/after items. Results and refusals are
   the tool's own receipts, shown honestly.

The quick-ask window keeps its current subset; management happens in the chat
window. Keys, files and origins stay in the main process; the IPC surface
gains only the two new calls and the approval decision it already has.

## Error handling

- Old server: capability-gated refusal with the fixing action (D8).
- No model at creation: explicit refusal, nothing created (D2).
- Console edited the Agent mid-onboarding: `revision_conflict` → refetch,
   tell the user, re-show the draft card against the new revision.
- Agent never emits a persona block: no card, chat unaffected; the user can
   ask for the draft again or finish with the default.
- Approval expired / already decided / stale: the server's existing codes
   surfaced as-is; the card updates to the decided state.
- Skill store empty: creation succeeds with `skillCount: 0`, said plainly.

## Slices

VoxLoom first (each its own commit, contract and SDK in lockstep):

| Slice | Content | Depends on |
|---|---|---|
| V1 | Door marker on Agent API admissions; chat eligibility extended to it; tests (marker eligible, plain MCP refused, delegation/shared refused) | — |
| V2 | Owner-door host approval decisions; MCP/A2A unchanged; tests (applied / stale / failed, remote MCP still refused) | — |
| V3 | `POST /agents` + `persona`, contract revision 4 (`agentCreation`, `hostApprovals`), SDK `createAgent` / `updatePersona`, contract tests | — |
| V4 | Console-route inventory → gap list → close each gap in the catalog or record the accepted exclusion; coverage note | V1, V2 |
| F4 | flybots: vendor sync (`bun scripts/sync-agent-client.ts`), New user flow (dialog, onboarding, persona card, settings state), actionable approval cards, capability gating, tests | V2, V3 |

## Testing

- VoxLoom: route and contract tests for D2/D3 (defaults, all-skills snapshot,
  no-model refusal, usage-key and non-owner refusal, revision conflict);
  eligibility and approval tests for D5/D6 including the negative cases
  (remote MCP, A2A, delegated runs); SDK contract test against the generated
  contract; catalog guard tests for V4 additions.
- flybots: IPC validators, persona-block parser, onboarding reducer, approval
  card gating unit tests; integration against a real `voxloom up` (the F3
  pattern) for create → persona → approval-decide plumbing; the freshness
  test pins the vendored SDK. The model-dependent interview loop is verified
  on a real install with a real model and recorded as a verification note —
  automated tests fake the model at the SDK boundary and say so.
- Review: two-level review with mutation testing proving the tests are not
  vacuous (standing rule).

## Out of scope

Multi-account personal mode; management over A2A; operator identity for
non-owner accounts in chat; new CLI commands (Console and `voxloom my`
already cover the catalog); embedding the Workbench; anything in the
flybots design's existing out-of-scope list.

## Open items settled in the plan

The exact source-marker field name; the onboarding instruction template's
final wording; the V4 gap list (the inventory's output, reviewed by the owner
before closure).