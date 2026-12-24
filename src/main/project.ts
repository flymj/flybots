import { createHash, randomBytes } from "node:crypto"
import { publicAgentProfile } from "../../vendor/voxloom-agent-client/src/a2a.ts"
// Projections from SDK objects to the view types in src/shared/model.ts, and error normalisation. Whitelisting fields
// here is what keeps keys, origins and unknown server fields away from the renderer.
import { AgentApiError, GROUP_MEMBER_AGENT_KINDS, type GroupEvent, type GroupStreamMessage, type GroupSummary, type GroupView, type A2aInboundPolicy, type A2aInboxExchange, type A2aInboxSummary, type A2aInviteInfo, type AgentInfo, type ApprovalInfo, type ChangeInfo, type ConversationInfo, type ConversationTurn, type McpOAuthStatus, type RunActivity, type RunView, type ScheduleInfo, type WatchInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { toGroupMemoryHead, toPinEvent } from "./project-memory.ts"
import { toGroupFilesView, toRawAttachments, withRawFiles, withRemovedSha } from "./project-files.ts"
import { GROUP_LIMITS, type GroupFloor, GROUP_ROUTING_POLICIES, type GroupPlaceView, type GroupQueuedPostView, GROUP_TURN_OUTCOMES, GROUP_ID, GROUP_EVENT_ID, GROUP_WAIT_KINDS, WAIT_SECONDS, turnDetailText, type GroupWaitKind, type GroupWaitView, type GroupWaitingView, type GroupAuthorView, type GroupDetailView, type GroupEventView, type GroupGrantReason, type GroupLiveView, type GroupMemberRefView, type GroupMemberView, type GroupPeopleHead, type GroupRoutingView, type GroupSummaryView, type GroupTurnOutcome } from "../shared/groups.ts"
import { sanitizeWireMonologue } from "../../vendor/voxloom-agent-client/src/narration.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import { toPeerReplyViews } from "../shared/peer-reply.ts"
import { ACTIVITY_TOOL_PHASES, CHANGE_STATES, THINKING_EFFORT_LEVELS, type A2aImportSkillView, type A2aInboundModeView, type A2aInboundPolicyView, type A2aInboxExchangeStateView, type A2aInboxExchangeView, type A2aInboxSummaryView, type A2aInviteView, type ActivityItemView, type ActivityToolPhase, type AgentA2aSummaryView, type AgentCallView, type AgentModelView, type AgentView, type ApprovalDetail, type ApprovalView, type ChangeFieldView, type ChangeItemView, type ChangeStateName, type ChangeView, type ConversationView, type IpcError, type McpOAuthStateView, type McpOAuthStatusView, type PlacementView, type RunActivityView, type RunOutcomeKind, type RunViewModel, type ScheduleView, type TurnView, type WatchModeView, type WatchStatusView, type WatchViewModel } from "../shared/model.ts"

const str = (value: unknown, max = 2_000): string | undefined => (typeof value === "string" && value !== "" ? value.slice(0, max) : undefined)
/** A string that may be empty (a `before` that was nothing); anything else is empty. */
const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "")
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0)
const pending = (item: ApprovalInfo): boolean => item.state === undefined || item.state === "pending"

const MAX_ITEMS = 50
const ITEM_ACTIONS = ["set", "add", "change", "remove"] as const
/** The full text of one item (an Agent's instructions): bounded, but larger than any `after`. */
const FULL_TEXT_MAX = 100_000

function toItems(items: unknown): ChangeItemView[] {
  return (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS).map((raw: unknown) => {
    const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
    const full = str(item.text, FULL_TEXT_MAX)
    return {
      label: text(item.label, 200),
      action: (ITEM_ACTIONS as readonly unknown[]).includes(item.action) ? item.action as ChangeItemView["action"] : "change",
      before: text(item.before, 4_000), after: text(item.after, 4_000),
      ...(full === undefined ? {} : { text: full }),
    }
  })
}

const AGENT_LIST_TOOLS: ReadonlySet<string> = new Set([
  "create_agent",
  "delete_agent",
  "import_a2a_agent",
  "import_a2a_agent_with_key",
  "refresh_a2a_agent",
  "restore_agent_revision",
  "update_agent",
  "update_config",
  "add_mcp_server",
  "add_mcp_server_with_headers",
  "add_mcp_server_with_token",
  "add_oauth_mcp_server",
  "add_stdio_mcp_server",
  "update_mcp_server",
  "remove_mcp_server",
  "attach_agent_skills",
  "detach_agent_skills",
])

/**
 * How a server's Change items are read. A server that advertises `changeFields` (Agent API 1.4.3) writes `key` and `field` on every item, and
 * those are the only things the app matches on. `legacyLabels` is for a server that has `changes` but not `changeFields` (VoxLoom before V4),
 * whose items have only host wording: there, and only there, an instructions row is recognised by its label.
 */
export interface ItemReading { legacyLabels?: boolean; /** How a Change's `placement` reads on the bot it lives on (the registry gives it only where the server has `agentPlacement`). */ placementOf?: (raw: unknown) => PlacementView | undefined }

const isInstructionsItem = (item: unknown, reading: ItemReading): boolean => {
  const raw = (item ?? {}) as { field?: unknown; label?: unknown }
  if (typeof raw.field === "string") return raw.field === "instructions"
  if (reading.legacyLabels !== true) return false
  return typeof raw.label === "string" && (raw.label.includes("指令") || /instructions?/iu.test(raw.label))
}
/** Changes of the model catalog: the header's model choices and the Models page read their lists again when one applies. */
const MODEL_LIST_TOOLS: ReadonlySet<string> = new Set([
  "add_model_provider",
  "update_model_provider",
  "remove_model_provider",
  "rotate_model_provider_key",
  "set_default_model",
  "use_discovered_local_model",
  "connect_t_one",
])

/** The doors a model-proposed Change names before its tool (`voxloom_admin.update_agent`, `agent_self.propose_create_agent`); a direct write carries the bare name. */
const TOOL_DOORS = ["voxloom_admin.", "voxloom_operator.", "agent_self."] as const
/** An Agent's own proposals to add or remove an Agent, in the list's words. */
const SELF_TOOLS: Readonly<Record<string, string>> = { propose_create_agent: "create_agent", propose_delete_agent: "delete_agent" }

/** The tool of a Change without the door it came through. Never crosses to the page. */
export function bareToolName(tool: unknown): string | null {
  if (typeof tool !== "string") return null
  const door = TOOL_DOORS.find((prefix) => tool.startsWith(prefix))
  const name = door === undefined ? tool : tool.slice(door.length)
  return SELF_TOOLS[name] ?? name
}

/** What the app acts on, from the tool (which never crosses) and the items' machine fields: see ChangeView.affects. */
function affectsOf(raw: Record<string, unknown>, reading: ItemReading): ChangeView["affects"] {
  // A model-proposed Change carries the name of the door it came through: `voxloom_admin.update_agent` (chat port), `voxloom_operator.add_model_provider`,
  // `agent_self.propose_create_agent`, `update_config` (the Agent's own config tool); a direct write and an app-origin Change carry the bare name.
  // Found by tests/integration-real-model-plumbing.test.ts.
  const name = bareToolName(raw.tool)
  if (name === null) return null
  if ((name === "update_agent" || name === "update_config") && Array.isArray(raw.items) && raw.items.some((item) => isInstructionsItem(item, reading))) return "instructions"
  if (MODEL_LIST_TOOLS.has(name)) return "models"
  return AGENT_LIST_TOOLS.has(name) ? "agents" : null
}

/** The Agent a Change targets, when the server says (machine field; absent for platform tools such as add_model_provider). */
export function changeAgentOf(change: ChangeInfo): { ownerAccountId: string; agentId: string } | null {
  const agent = (change as { agent?: { ownerAccountId?: unknown; agentId?: unknown } }).agent
  return typeof agent?.ownerAccountId === "string" && typeof agent.agentId === "string" ? { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId } : null
}

const OAUTH_MCP_TOOLS: ReadonlySet<string> = new Set(["add_oauth_mcp_server", "start_mcp_oauth"])

function oauthServerIdOf(raw: Record<string, unknown>): string | undefined {
  const name = bareToolName(raw.tool)
  if (name === null) return undefined
  if (!OAUTH_MCP_TOOLS.has(name) || !Array.isArray(raw.items)) return undefined
  for (const item of raw.items) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    if (rec.key === "serverId" && typeof rec.after === "string") {
      const id = rec.after.trim()
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id)) return id
    }
    if (rec.key === "mcpServer" && typeof rec.after === "string") {
      const m = rec.after.match(/[（(]([A-Za-z0-9][A-Za-z0-9._-]{0,127})[）)]\s*$/u)
      if (m?.[1] !== undefined) return m[1]
    }
  }
  return undefined
}

/** Connections a user asks for in the conversation, whose only next step is to type the values: their secure window opens by itself. */
const OPENS_INPUT_TOOLS: ReadonlySet<string> = new Set(["add_dingtalk_webhook_robot", "add_dingtalk_chat_robot"])

/** A Change as the card shows it: only host-written fields; the tool name and arguments never cross. */
export function toChangeView(change: ChangeInfo, reading: ItemReading = {}): ChangeView {
  const raw = change as unknown as Record<string, unknown>
  const state = (CHANGE_STATES as readonly unknown[]).includes(raw.state) ? raw.state as ChangeStateName : "unknown"
  const fields = (Array.isArray(raw.fields) ? raw.fields : []).slice(0, 20).flatMap((field: unknown): ChangeFieldView[] => {
    const f = (typeof field === "object" && field !== null ? field : {}) as Record<string, unknown>
    const name = str(f.name, 128)
    return name === undefined ? [] : [{ name, label: text(f.label, 200) || name, secret: f.secret === true, ...(f.kind === "file" ? { kind: "file" as const } : {}) }]
  })
  // A server that sent fields we could not read still means "needs input": never drop that to look simpler.
  const needsInput = Array.isArray(raw.fields) && raw.fields.length > 0 && fields.length === 0
  const failure = typeof raw.failure === "object" && raw.failure !== null ? str((raw.failure as Record<string, unknown>).code, 128) : undefined
  const runId = str(raw.runId, 128)
  const outcome = str(raw.outcome, 2_000)
  const oauthServerId = oauthServerIdOf(raw)
  const placement = reading.placementOf?.(raw.placement)
  const opensInput = raw.origin === "model" && state === "pending" && fields.length > 0 && OPENS_INPUT_TOOLS.has(bareToolName(raw.tool) ?? "")
  return {
    changeId: text(raw.changeId, 128),
    affects: affectsOf(raw, reading),
    origin: raw.origin === "model" ? "model" : "app",
    ...(runId === undefined ? {} : { runId }),
    summary: text(raw.summary, 2_000),
    items: toItems(raw.items),
    fields: needsInput ? [{ name: "unknown", label: "A value only you can supply", secret: true }] : fields,
    tier: raw.tier === "direct" ? "direct" : "confirm",
    state, digest: text(raw.digest, 256),
    createdAt: num(raw.createdAt), expiresAt: num(raw.expiresAt),
    undoable: raw.undoable === true,
    undoneAt: typeof raw.undoneAt === "number" ? raw.undoneAt : null,
    outcome: outcome ?? null,
    ...(failure === undefined ? {} : { failureCode: failure }),
    ...(oauthServerId === undefined ? {} : { oauthServerId }),
    ...(placement === undefined ? {} : { placement }),
    ...(opensInput ? { opensInput: true as const } : {}),
  }
}

export interface ProjectionFeatures { hostApprovals?: boolean; changeFields?: boolean; placementOf?: ((raw: unknown) => PlacementView | undefined) | undefined }

/** Typed detail of a host approval, from the SDK's typed infos; null when the item does not carry the fields. */
function detailOf(item: ApprovalInfo): ApprovalDetail | undefined {
  const raw = item as unknown as Record<string, unknown>
  if (raw.kind === "mcp_tool") {
    const server = str(raw.serverId, 200)
    const tool = str(raw.tool, 200)
    if (server === undefined || tool === undefined) return undefined
    const reason = raw.reason === "destructive" || raw.reason === "external_send" ? raw.reason : undefined
    return { kind: "mcp_tool", agentName: text(raw.agentName, 200), server, tool, args: text(raw.argsSummary, 2_000), level: raw.level === "high" ? "high" : "write", ...(reason === undefined ? {} : { reason }), expiresAt: num(raw.expiresAt) }
  }
  if (raw.kind === "agent_config" || raw.kind === "agent_skills" || raw.kind === "control_tool" || raw.kind === "agent_create" || raw.kind === "agent_delete") return { kind: raw.kind, items: toItems(raw.items), expiresAt: num(raw.expiresAt) }
  return undefined
}

/** `host`: the Agent's own configuration and write-tier MCP calls; decidable here only when the server advertises `hostApprovals`. */
function approvals(items: readonly ApprovalInfo[] | undefined, consoleOnly: boolean, host: boolean, placementOf?: ProjectionFeatures["placementOf"]): ApprovalView[] {
  // The typed detail and the item's own revision are for deciding here; older servers that omit `hostApprovals` cannot take decisions over Agent API.
  const typed = host && !consoleOnly
  return (Array.isArray(items) ? items : []).filter(pending).flatMap((item) => {
    const approvalId = str(item.approvalId, 128)
    if (approvalId === undefined) return []
    const target = str(item.targetSummary)
    const effect = str(item.effectSummary)
    const detail = typed ? detailOf(item) : undefined
    const rev = (item as unknown as { revision?: unknown }).revision
    const placement = typed && detail?.kind === "agent_create" ? placementOf?.((item as unknown as { placement?: unknown }).placement) : undefined
    return [{
      approvalId, ...(target === undefined ? {} : { target }), ...(effect === undefined ? {} : { effect }), consoleOnly,
      ...(typed && typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0 ? { revision: rev } : {}),
      ...(detail === undefined ? {} : { detail }),
      ...(placement === undefined ? {} : { placement }),
    }]
  })
}

/** The server stores a run's input with the application's context rendered after it (SDK `renderRunInput`). The page gets what the user typed: a clipboard or the setup note never reaches it. */
const CONTEXT_MARKER = "\n\n---\nThe calling application attached the following context."
export function userInput(stored: string): string {
  const at = stored.indexOf(CONTEXT_MARKER)
  return at < 0 ? stored : stored.slice(0, at)
}

const OUTCOME_KINDS: ReadonlySet<string> = new Set(["notify", "silent", "needs_decision", "failed", "uncertain"])

export function toRunView(run: RunView, features: ProjectionFeatures = {}): RunViewModel {
  // Without `hostApprovals` the Agent's own configuration and write-tier tools cannot be decided over Agent API (the server answers `confirmation_required`).
  const consoleOnly = features.hostApprovals !== true
  const outcomeKind = typeof run.outcomeKind === "string" && OUTCOME_KINDS.has(run.outcomeKind) ? run.outcomeKind as RunOutcomeKind : undefined
  const files = Array.isArray(run.files)
    ? run.files.slice(0, 16).flatMap((file) => {
        if (typeof file !== "object" || file === null) return []
        const f = file as Record<string, unknown>
        const name = str(f.name, 255)
        if (name === undefined) return []
        return [{ name, mediaType: str(f.mediaType, 128) ?? "application/octet-stream", sizeBytes: Math.max(0, num(f.sizeBytes)) }]
      })
    : []
  const peerReplies = toPeerReplyViews(run.peerReplies)
  const rawFailure = typeof run.failure === "object" && run.failure !== null ? run.failure as Record<string, unknown> : null
  const failureReasonCode = rawFailure === null ? undefined : str(rawFailure.reasonCode, 64)
  const failureLine = rawFailure === null ? undefined : str(rawFailure.modelFailureLine, 200)
  const failure = failureReasonCode === undefined && failureLine === undefined
    ? undefined
    : { ...(failureReasonCode === undefined ? {} : { reasonCode: failureReasonCode }), ...(failureLine === undefined ? {} : { modelFailureLine: failureLine }) }
  return {
    runId: run.taskId,
    status: String(run.status),
    revision: run.revision,
    title: String(run.title ?? ""),
    input: userInput(String(run.input ?? "")),
    question: typeof run.question === "string" ? run.question : null,
    resultText: typeof run.result?.text === "string" ? run.result.text : null,
    approvals: [...approvals(run.approvals, false, false), ...approvals(run.selfApprovals, consoleOnly, true, features.placementOf), ...approvals(run.mcpApprovals, consoleOnly, true)],
    cancellationRequested: run.cancellationRequested === true,
    conversation: typeof run.conversation === "string" ? run.conversation : null,
    createdAt: Number(run.createdAt) || 0,
    ...(typeof run.result?.completedAt === "number" && Number.isFinite(run.result.completedAt) ? { completedAt: run.result.completedAt } : {}),
    ...(outcomeKind === undefined ? {} : { outcomeKind }),
    ...(failure === undefined ? {} : { failure }),
    ...(files.length === 0 ? {} : { files }),
    ...(peerReplies.length === 0 ? {} : { peerReplies }),
    changes: (Array.isArray(run.changes) ? run.changes : []).slice(0, 20).map((change) => toChangeView(change, { legacyLabels: features.changeFields !== true, ...(features.placementOf === undefined ? {} : { placementOf: features.placementOf }) })),
  }
}

/** `ownAccountId`: the signed-in account of a VoxLoom bot (null for a bot that has none, such as an A2A peer): the Agents it owns can be exported. */
/** The model an owned Agent uses, as the server reports it on the owner's rows: a pinned id (bounded, one line), or the default. */
function modelOf(agent: AgentInfo, ownAccountId: string | null): { model?: AgentModelView } {
  if (ownAccountId === null || agent.ownerAccountId !== ownAccountId) return {}
  const id = agent.modelId
  if (typeof id === "string" && id !== "" && id.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(id)) return { model: { kind: "pinned", id } }
  return agent.modelSource === "platform_default" ? { model: { kind: "default" } } : {}
}

/** The owner's thinking-effort override, only when the server reports a value this app knows (`auto`, a level, or null = default). */
function effortOf(agent: AgentInfo, ownAccountId: string | null): { thinkingEffort?: string | null } {
  if (ownAccountId === null || agent.ownerAccountId !== ownAccountId) return {}
  const effort = agent.thinkingEffort
  if (effort === null) return { thinkingEffort: null }
  if (typeof effort === "string" && (effort === "auto" || (THINKING_EFFORT_LEVELS as readonly string[]).includes(effort))) return { thinkingEffort: effort }
  return {}
}

function stringIdList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw.slice(0, 64)) {
    const clean = str(item, 128)?.trim()
    if (clean !== undefined && clean !== "" && !out.includes(clean)) out.push(clean)
  }
  return out
}

function toA2aSummaryView(raw: unknown): AgentA2aSummaryView | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const host = str(r.host, 256)
  if (host === undefined) return undefined
  const skills: A2aImportSkillView[] = Array.isArray(r.skills)
    ? r.skills.slice(0, 64).flatMap((item): A2aImportSkillView[] => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return []
        const s = item as Record<string, unknown>
        const id = str(s.id, 128) ?? ""
        const name = str(s.name, 128) ?? id
        if (name === "") return []
        return [{ id: id || name, name, description: text(s.description, 300) }]
      })
    : []
  return {
    host,
    auth: r.auth === "bearer" ? "bearer" : "none",
    pinned: r.pinned === true,
    allowPrivate: r.allowPrivate === true,
    skills,
  }
}

export function toAgentView(agent: AgentInfo, ownAccountId: string | null = null): AgentView {
  const reason = str(agent.callable?.reason)
  const label = str(agent.ownerLabel)
  const owned = ownAccountId !== null && agent.ownerAccountId === ownAccountId
  const kind: "local" | "a2a" = agent.kind === "a2a" ? "a2a" : "local"
  const revision = typeof agent.revision === "number" && Number.isSafeInteger(agent.revision) && agent.revision >= 1 ? agent.revision : undefined
  const skills = owned && kind === "local" ? stringIdList(agent.skills) : undefined
  const mcpServers = owned && kind === "local" ? stringIdList(agent.mcpServers) : undefined
  const workspaceCount = owned && kind === "local" && typeof agent.workspaceCount === "number" && Number.isSafeInteger(agent.workspaceCount) && agent.workspaceCount >= 0
    ? agent.workspaceCount
    : undefined
  const profile = agent.publicProfile === undefined || agent.publicProfile === null ? undefined : publicAgentProfile(agent.publicProfile as unknown as Record<string, unknown>)
  const a2aSummary = kind === "a2a" ? toA2aSummaryView(agent.a2aSummary) : undefined
  return {
    ref: agent.ref, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, name: agent.name,
    ...(label === undefined ? {} : { ownerLabel: label }),
    enabled: agent.enabled === true,
    owned,
    kind,
    ...(revision === undefined ? {} : { revision }),
    ...modelOf(agent, ownAccountId),
    ...effortOf(agent, ownAccountId),
    callable: agent.callable?.submitTask === true && agent.enabled === true,
    ...(reason === undefined ? {} : { callableReason: reason }),
    ...(skills === undefined ? {} : { skills }),
    ...(mcpServers === undefined ? {} : { mcpServers }),
    ...(workspaceCount === undefined ? {} : { workspaceCount }),
    ...(a2aSummary === undefined ? {} : { a2aSummary }),
    ...(profile === undefined ? {} : { publicProfile: profile }),
  }
}

export function toA2aInviteView(invite: A2aInviteInfo): A2aInviteView {
  const cleanLabel = typeof invite.label === "string" ? invite.label.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 64) : ""
  return {
    tokenId: text(invite.tokenId, 128),
    agentRef: text(invite.agentRef, 256),
    agentName: typeof invite.agentName === "string" && invite.agentName !== "" ? invite.agentName.slice(0, 120) : null,
    label: cleanLabel === "" ? null : cleanLabel,
    wakeOnInbound: invite.wakeOnInbound === true,
    createdAt: num(invite.createdAt),
    expiresAt: num(invite.expiresAt),
    lastUsedAt: typeof invite.lastUsedAt === "number" && Number.isFinite(invite.lastUsedAt) ? invite.lastUsedAt : null,
    revokedAt: typeof invite.revokedAt === "number" && Number.isFinite(invite.revokedAt) ? invite.revokedAt : null,
  }
}

const A2A_INBOX_STATES: ReadonlySet<string> = new Set([
  "submitted",
  "working",
  "waiting_for_input",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
  "rejected",
])

export function toA2aInboxSummaryView(raw: A2aInboxSummary): A2aInboxSummaryView {
  const caller = typeof raw.callerLabel === "string" ? raw.callerLabel.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 64) : ""
  const state: A2aInboxExchangeStateView = typeof raw.state === "string" && A2A_INBOX_STATES.has(raw.state)
    ? raw.state as A2aInboxExchangeStateView
    : "unknown"
  return {
    taskId: text(raw.taskId, 128),
    contextId: text(raw.contextId, 128),
    tokenId: text(raw.tokenId, 128),
    callerLabel: caller === "" ? null : caller,
    state,
    createdAt: num(raw.createdAt),
    updatedAt: num(raw.updatedAt),
    requestExcerpt: body(raw.requestExcerpt, 1_000),
    answerExcerpt: body(raw.answerExcerpt, 1_000),
    requestChars: Math.max(0, Math.trunc(num(raw.requestChars))),
    answerChars: Math.max(0, Math.trunc(num(raw.answerChars))),
  }
}

const A2A_INBOUND_MODE_SET: ReadonlySet<string> = new Set(["inbox_only", "context", "thread"])

export function toA2aInboundPolicyView(raw: A2aInboundPolicy): A2aInboundPolicyView {
  const defaultMode: A2aInboundModeView = typeof raw?.defaultMode === "string" && A2A_INBOUND_MODE_SET.has(raw.defaultMode)
    ? raw.defaultMode as A2aInboundModeView
    : "context"
  const overrides: Record<string, A2aInboundModeView> = {}
  if (typeof raw?.overrides === "object" && raw.overrides !== null && !Array.isArray(raw.overrides)) {
    let count = 0
    for (const [key, value] of Object.entries(raw.overrides)) {
      if (count >= 500) break
      if (key.length > 0 && key.length <= 128 && typeof value === "string" && A2A_INBOUND_MODE_SET.has(value)) {
        overrides[key] = value as A2aInboundModeView
        count += 1
      }
    }
  }
  return { defaultMode, overrides }
}

export function toA2aInboxExchangeView(raw: A2aInboxExchange): A2aInboxExchangeView {
  return {
    ...toA2aInboxSummaryView(raw),
    requestText: body(raw.requestText, 200_000),
    answerText: body(raw.answerText, 200_000),
    truncated: raw.truncated === true,
  }
}

export function toScheduleView(info: ScheduleInfo): ScheduleView {
  const destKind = info.destination?.kind
  const destinationKind: ScheduleView["destinationKind"] =
    destKind === "task_page" || destKind === "agent_thread" || destKind === "conversation" ? destKind : "unknown"
  const title = str(info.title, 120)
  return {
    scheduleId: text(info.scheduleId, 128),
    revision: Number.isSafeInteger(info.revision) ? info.revision : 0,
    agentId: text(info.agentId, 128),
    ...(title === undefined ? {} : { title }),
    summary: text(info.summary, 300),
    enabled: info.enabled === true,
    nextRunAt: typeof info.nextRunAt === "string" && info.nextRunAt !== "" ? info.nextRunAt.slice(0, 64) : null,
    destinationKind,
    lastDeliveryOutcome: text(info.lastDeliveryOutcome, 200),
  }
}

const OAUTH_STATES: ReadonlySet<string> = new Set(["none", "pending", "completed", "expired", "failed"])

export function toMcpOAuthStatusView(info: McpOAuthStatus): McpOAuthStatusView {
  const status: McpOAuthStateView = OAUTH_STATES.has(info.status) ? info.status : "failed"
  const expiresAt = typeof info.expiresAt === "number" && Number.isFinite(info.expiresAt) ? info.expiresAt : undefined
  const error = str(info.error, 400)
  return {
    serverId: text(info.serverId, 128),
    status,
    configured: info.configured === true,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(error === undefined ? {} : { error }),
  }
}

export function toConversationView(info: ConversationInfo): ConversationView {
  return {
    id: info.id, agent: { ownerAccountId: info.agent.ownerAccountId, agentId: info.agent.agentId }, title: info.title,
    runCount: info.runCount, createdAt: info.createdAt, lastActivityAt: info.lastActivityAt, busy: info.busy === true,
  }
}

export function toTurnView(turn: ConversationTurn, features: ProjectionFeatures = {}): TurnView {
  const progress = Array.isArray(turn.progress) ? turn.progress.slice(-20).flatMap((note) => {
    const id = str(note?.id, 128), text = str(note?.text, 1_500), at = num(note?.at)
    return id === undefined || text === undefined || at < 1 ? [] : [{ id, text, at }]
  }) : []
  const steers = Array.isArray(turn.steers) ? turn.steers.slice(-128).flatMap(note => {
    const id = str(note?.id, 128), text = str(note?.text, 64_000), at = num(note?.at)
    return id === undefined || text === undefined || at < 1 ? [] : [{ id, text, at }]
  }) : []
  const routine = turn.origin === "routine"
  // A wake turn is the host's notice, not something the user typed: no input, and only the kind and the title of what finished.
  const wakeInfo = turn.wake ?? turn.run?.wake
  const woke = !routine && (turn.origin === "wake" || turn.run?.origin === "wake")
  const wakeKind = wakeInfo?.kind === "watch" ? "watch" as const : wakeInfo?.kind === "a2a" ? "a2a" as const : "background" as const
  const wake = woke ? { kind: wakeKind, title: str(wakeInfo?.title, 160) ?? "" } : undefined
  const run = toRunView(turn.run, features)
  return {
    input: routine || woke ? "" : turn.input,
    run: routine || woke ? { ...run, input: "" } : run,
    ...(routine ? { origin: "routine" as const } : {}),
    ...(wake === undefined ? {} : { origin: "wake" as const, wake }),
    ...(progress.length === 0 ? {} : { progress }),
    ...(steers.length === 0 ? {} : { steers }),
  }
}

/** `{code, message}` only. Anything that is not an AgentApiError is reported as a generic failure (and logged by the caller). */
export function toIpcError(error: unknown): IpcError {
  if (error instanceof AgentApiError) return { code: error.code, message: error.message }
  const coded = error as { code?: unknown; name?: unknown; message?: unknown } | null
  if (coded !== null && typeof coded === "object" && coded.name === "IpcValidationError" && typeof coded.message === "string") return { code: "invalid_request", message: coded.message }
  return { code: "internal_error", message: "Something went wrong inside the app." }
}

// ---------------------------------------------------------------- run activity

const ACTIVITY_ITEMS_MAX = 500
const ACTIVITY_CALLS_MAX = 64
const ACTIVITY_TEXT_MAX = 4_000
const ACTIVITY_PREVIEW_MAX = 2_000
const CALL_STATES: ReadonlySet<string> = new Set(["submitted", "running", "input_required", "auth_required", "completed", "failed", "cancelled", "unknown"])
const OPAQUE = /^[A-Za-z0-9._:@-]{1,128}$/u

function toActivityItem(raw: unknown): ActivityItemView | null {
  const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  if (typeof item.seq !== "number" || !Number.isSafeInteger(item.seq) || item.seq < 1) return null
  const base = { seq: item.seq, at: num(item.at) }
  if (item.kind === "thinking") {
    const body = str(item.text, ACTIVITY_TEXT_MAX)
    return body === undefined ? null : { ...base, kind: "thinking", text: body }
  }
  if (item.kind === "tool") {
    if (!(ACTIVITY_TOOL_PHASES as readonly unknown[]).includes(item.phase)) return null
    const optional = (key: "callId" | "input" | "summary" | "output" | "errorCode", max: number): Record<string, string> => { const value = str(item[key], max); return value === undefined ? {} : { [key]: value } }
    return {
      ...base, kind: "tool", phase: item.phase as ActivityToolPhase, name: str(item.name, 128) ?? "tool",
      ...optional("callId", 128), ...optional("input", ACTIVITY_PREVIEW_MAX), ...optional("summary", 300), ...optional("output", ACTIVITY_PREVIEW_MAX), ...optional("errorCode", 128),
    }
  }
  if (item.kind === "notice" && (item.code === "model_failover" || item.code === "model_retry")) return { ...base, kind: "notice", code: item.code }
  // A kind a newer server adds is not drawn: the page shows only what it has words for.
  return null
}

function toAgentCall(raw: unknown): AgentCallView | null {
  const call = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const callId = str(call.callId, 128)
  if (callId === undefined) return null
  const agent = (typeof call.agent === "object" && call.agent !== null ? call.agent : {}) as Record<string, unknown>
  const child = typeof call.childRunId === "string" && OPAQUE.test(call.childRunId) ? call.childRunId : null
  return {
    callId, agentName: str(agent.name, 128) ?? null, remote: call.remote === true, state: typeof call.state === "string" && CALL_STATES.has(call.state) ? call.state : "unknown",
    detached: call.detached === true, childRunId: child, createdAt: num(call.createdAt), updatedAt: num(call.updatedAt), reason: str(call.reason, 300) ?? null,
    request: text(call.request, ACTIVITY_PREVIEW_MAX), result: str(call.result, ACTIVITY_PREVIEW_MAX) ?? null, question: str(call.question, ACTIVITY_PREVIEW_MAX) ?? null,
  }
}

/** A page of a run's activity as the page may hold it: known kinds only, every string bounded, no account or Agent id. */
export function toActivityView(activity: RunActivity): RunActivityView {
  const items = (Array.isArray(activity?.items) ? activity.items : []).slice(0, ACTIVITY_ITEMS_MAX).flatMap((raw: unknown) => { const item = toActivityItem(raw); return item === null ? [] : [item] })
  const agentCalls = (Array.isArray(activity?.agentCalls) ? activity.agentCalls : []).slice(0, ACTIVITY_CALLS_MAX).flatMap((raw: unknown) => { const call = toAgentCall(raw); return call === null ? [] : [call] })
  return { items, agentCalls, nextAfter: Math.max(0, Math.trunc(num(activity?.nextAfter))), hasMore: activity?.hasMore === true }
}

// ---------------------------------------------------------------- group chat
// Whitelists and bounds every field of a group, its members and its events. The owner is "you": no account id of a person crosses, only
// an Agent's `{ ownerAccountId, agentId }` (which the page also holds from the Agent list) and the group id the page addresses it by.

const AGENT_PART = /^[A-Za-z0-9._:@-]{1,128}$/u
export const seqOf = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0)
/** One line of text: control characters become spaces. */
export const line = (value: unknown, max: number, fallback = ""): string => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max) : "") || fallback
/** Message text keeps its line breaks; only other control characters are dropped. */
export const body = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").slice(0, max) : "")

export function agentTarget(raw: unknown): AgentTarget | null {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  return typeof r.ownerAccountId === "string" && typeof r.agentId === "string" && AGENT_PART.test(r.ownerAccountId) && AGENT_PART.test(r.agentId) ? { ownerAccountId: r.ownerAccountId, agentId: r.agentId } : null
}

/** The account(s) that are "you": the signed-in account of the engine read through, or (several engines of one person) the accounts of every engine linked to it. */
export type Own = string | readonly string[] | null
/** A human member is "you" when it is one of your accounts (or when that is not known yet: the group has one person). */
export const isYou = (accountId: unknown, own: Own): boolean => own === null || (typeof own === "string" ? accountId === own : own.length === 0 || own.includes(accountId as string))

const PERSON_SALT = randomBytes(16)
const whoOf = (accountId: unknown): string => createHash("sha256").update(PERSON_SALT).update(String(accountId)).digest("base64url").slice(0, 14)

function memberRef(raw: unknown, own: Own): GroupMemberRefView | null {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  if (r.kind === "human") return isYou(r.accountId, own) ? { kind: "you" } : { kind: "person", who: whoOf(r.accountId) }
  if (r.kind === "agent") { const agent = agentTarget(r); return agent === null ? null : { kind: "agent", agent } }
  return null
}

function authorView(raw: unknown, own: Own): GroupAuthorView {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  if (r.kind === "system") return { kind: "system" }
  const ref = memberRef(raw, own)
  return ref === null ? { kind: "system" } : ref
}

function routingView(raw: unknown): GroupRoutingView {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const policy = (GROUP_ROUTING_POLICIES as readonly unknown[]).includes(r.policy) ? r.policy as GroupRoutingView["policy"] : "mention_only"
  const facilitator = policy === "facilitator" ? agentTarget(r.facilitator) : null
  if (policy === "open") return r.unbounded === true ? { policy, unbounded: true } : { policy }
  return facilitator === null ? { policy } : { policy, facilitator }
}

/** Where the app read a group from: the bot, and what it knows of the group's home (decided by the service, which knows the machines). */
export interface GroupRead { botId: string; place: GroupPlaceView }
export function toGroupSummaryView(raw: GroupSummary, own: Own, at: GroupRead): GroupSummaryView | null {
  if (typeof raw?.groupId !== "string" || !GROUP_ID.test(raw.groupId)) return null
  const last = raw.lastMessage
  return {
    groupId: raw.groupId, botId: at.botId, place: at.place,
    name: line(raw.name, GROUP_LIMITS.name, "Group"),
    routing: routingView(raw.routing),
    memberCount: seqOf(raw.memberCount), agentCount: seqOf(raw.agentCount), headSeq: seqOf(raw.headSeq),
    lastActivityAt: seqOf(raw.lastActivityAt),
    lastMessage: last === null || last === undefined || typeof last !== "object" ? null : { at: seqOf(last.at), author: authorView(last.author, own), text: line(last.text, GROUP_LIMITS.preview) },
    readSeq: seqOf(raw.readSeq), unread: seqOf(raw.unread),
  }
}

function memberView(raw: unknown, own: Own): GroupMemberView | null {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const ref = memberRef(r.ref, own)
  if (ref === null) return null
  const role = r.role === "admin" ? "admin" : "member"
  const name = line(r.displayName, GROUP_LIMITS.handle, "Member")
  const handle = line(r.handle, GROUP_LIMITS.handle, name)
  const agentKind = (GROUP_MEMBER_AGENT_KINDS as readonly unknown[]).includes(r.agentKind) ? (r.agentKind as "qca" | "a2a") : undefined
  if (ref.kind === "agent") return { kind: "agent", agent: ref.agent, name, handle, role, ...(agentKind === undefined ? {} : { agentKind }) }
  if (ref.kind === "person") return { ...ref, name, handle, role }
  const via = (Array.isArray(r.via) ? r.via : []).slice(0, GROUP_LIMITS.agentsPerRequest).flatMap((item) => { const agent = agentTarget(item); return agent === null ? [] : [agent] })
  return { kind: "you", name, handle, role, via, own: r.own === true }
}

export function toGroupDetailView(raw: GroupView, own: Own, at: GroupRead): GroupDetailView | null {
  const summary = toGroupSummaryView(raw, own, at)
  if (summary === null) return null
  const chain = raw.settings?.chain
  const multi = raw.multiPerson === true
  const ownerNames = new Map<string, string>()
  if (multi) for (const member of Array.isArray(raw.members) ? raw.members : []) if (member?.ref?.kind === "human") ownerNames.set(member.ref.accountId, line(member.displayName, GROUP_LIMITS.handle, "Someone"))
  const members = (Array.isArray(raw.members) ? raw.members : []).slice(0, GROUP_LIMITS.members).flatMap((member): GroupMemberView[] => {
    const view = memberView(member, own)
    if (view === null) return []
    if (multi && view.kind === "agent" && member.ref.kind === "agent") return [{ ...view, mine: isYou(member.ref.ownerAccountId, own), ownerName: ownerNames.get(member.ref.ownerAccountId) ?? "its owner" }]
    return [view]
  })
  const activeTurns = (Array.isArray(raw.activeTurns) ? raw.activeTurns : []).slice(0, GROUP_LIMITS.members).flatMap((turn) => {
    const agent = agentTarget(turn?.agent)
    return agent === null || seqOf(turn.grantSeq) < 1 ? [] : [{ agent, grantSeq: seqOf(turn.grantSeq) }]
  })
  const waiting = (Array.isArray(raw.waiting) ? raw.waiting : []).slice(0, GROUP_LIMITS.members).flatMap((turn): GroupWaitView[] => {
    const agent = agentTarget(turn?.agent)
    const kind = (GROUP_WAIT_KINDS as readonly unknown[]).includes(turn?.kind) ? (turn.kind as GroupWaitKind) : null
    return agent === null || kind === null || seqOf(turn.grantSeq) < 1 ? [] : [{ agent, grantSeq: seqOf(turn.grantSeq), kind, sinceSeq: seqOf(turn.sinceSeq) }]
  })
  const seconds = raw.settings?.waiting?.ownerTimeoutSeconds
  const waitSeconds = typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds >= WAIT_SECONDS.min && seconds <= WAIT_SECONDS.max ? seconds : WAIT_SECONDS.default
  const queued = (Array.isArray(raw.pending) ? raw.pending : []).slice(0, GROUP_LIMITS.groups).flatMap((post): GroupQueuedPostView[] =>
    typeof post?.eventId === "string" && GROUP_EVENT_ID.test(post.eventId) ? [{ eventId: post.eventId, text: body(post.text, GROUP_LIMITS.message), at: seqOf(post.at) }] : [])
  const closedReason = raw.home?.state === "refused" ? raw.home.reason : undefined
  const people: GroupPeopleHead = { multiPerson: raw.multiPerson === true, myRole: raw.myRole === "admin" ? "admin" : raw.myRole === "member" ? "member" : null, closed: closedReason === "left" || closedReason === "removed" || closedReason === "group_deleted" ? closedReason : raw.myRole === null && raw.multiPerson === true ? "removed" : null }
  // `floor` is the engine's word; an engine that predates it has none, and the open turns say the same thing.
  const floor: GroupFloor = raw.floor === "running" || raw.floor === "quiet" ? raw.floor : activeTurns.length > 0 ? "running" : "quiet"
  return { ...summary, people, openRouting: false, a2aMembers: false, floor, chain: { maxRuns: seqOf(chain?.maxRuns) || 12, maxRunsPerAgent: seqOf(chain?.maxRunsPerAgent) || 3 }, waitSeconds, members, activeTurns, waiting, queued, memory: toGroupMemoryHead(raw, own), files: toGroupFilesView(raw) }
}

const GRANT_REASONS: readonly unknown[] = ["mention", "relay", "routing.single", "routing.facilitator", "routing.open"]

/** An event id as the engine writes it: the ones it makes itself (a turn's grant is named after the message and the Agent) are longer and use more characters than the ids a client may choose for a post. */
const LOGGED_EVENT_ID = /^[^\s\u0000-\u001f\u007f]{1,200}$/u

/** A logged event, or null when it is not one (no id, no seq, a bad id). An event type this app does not draw is `other`: it keeps its place in the order. */
export function toGroupEventView(raw: GroupEvent, own: Own): GroupEventView | null {
  const seq = seqOf(raw?.seq)
  if (seq < 1 || typeof raw.eventId !== "string" || !LOGGED_EVENT_ID.test(raw.eventId)) return null
  const base = { seq, at: seqOf(raw.at), eventId: raw.eventId }
  const b = ((raw as { body?: unknown }).body ?? {}) as Record<string, any>
  switch (raw.type) {
    case "group.created": return { ...base, type: "group.created", name: line(b.name, GROUP_LIMITS.name, "Group"), routing: routingView(b.routing) }
    case "group.deleted": return { ...base, type: "group.deleted" }
    case "settings.changed": return {
      ...base, type: "settings.changed",
      ...(typeof b.name === "string" ? { name: line(b.name, GROUP_LIMITS.name, "Group") } : {}),
      ...(b.routing === undefined ? {} : { routing: routingView(b.routing) }),
      ...(b.reason === "agent_added" || b.reason === "facilitator_removed" ? { reason: b.reason as "agent_added" | "facilitator_removed" } : {}),
    }
    case "member.joined": {
      const member = memberRef(b.member, own)
      return member === null ? { ...base, type: "other" } : { ...base, type: "member.joined", member, name: line(b.displayName, GROUP_LIMITS.handle, "Member"), handle: line(b.handle, GROUP_LIMITS.handle, "Member"), role: b.role === "admin" ? "admin" : "member" }
    }
    case "member.left": {
      const member = memberRef(b.member, own)
      return member === null ? { ...base, type: "other" } : { ...base, type: "member.left", member, reason: b.reason === "owner_follows_agent" ? "owner_follows_agent" : "left" }
    }
    case "member.removed": {
      const member = memberRef(b.member, own)
      const cascade = (Array.isArray(b.cascade) ? b.cascade : []).slice(0, GROUP_LIMITS.members).flatMap((item) => { const ref = memberRef(item, own); return ref === null ? [] : [ref] })
      return member === null ? { ...base, type: "other" } : { ...base, type: "member.removed", member, cascade }
    }
    case "message.posted": {
      const mentions = (Array.isArray(b.mentions) ? b.mentions : []).slice(0, GROUP_LIMITS.mentions).flatMap((item) => { const agent = agentTarget(item); return agent === null ? [] : [agent] })
      const replyTo = typeof b.replyTo === "string" && LOGGED_EVENT_ID.test(b.replyTo) ? b.replyTo : undefined
      const redacted = (b as { redacted?: unknown }).redacted !== undefined && (b as { redacted?: unknown }).redacted !== null
      return withRawFiles({ ...base, type: "message.posted", ...(redacted ? { redacted: true as const } : {}), author: authorView(raw.author, own), text: body(b.text, GROUP_LIMITS.message), mentions, ...(replyTo === undefined ? {} : { replyTo }) }, toRawAttachments(b.attachments))
    }
    case "file.removed": {
      const sha = typeof b.sha256 === "string" && /^[a-f0-9]{64}$/u.test(b.sha256) ? b.sha256 : null
      return seqOf(b.messageSeq) < 1 || sha === null ? { ...base, type: "other" } : withRemovedSha({ ...base, type: "file.removed", messageSeq: seqOf(b.messageSeq) }, sha)
    }
    case "turn.granted": {
      const agent = agentTarget(b.agent)
      return agent === null ? { ...base, type: "other" } : { ...base, type: "turn.granted", agent, reason: (GRANT_REASONS.includes(b.reason) ? b.reason : "mention") as GroupGrantReason, triggerSeq: seqOf(b.triggerSeq) }
    }
    case "member.invited": return { ...base, type: "people.changed", what: "invited" }
    case "member.declined": return { ...base, type: "people.changed", what: "declined" }
    case "invitation.revoked": return { ...base, type: "people.changed", what: "revoked" }
    case "role.changed": return { ...base, type: "people.changed", what: "role" }
    case "turn.waiting": {
      const agent = agentTarget(b.agent)
      const grantSeq = seqOf(b.grantSeq)
      return agent === null || grantSeq < 1 || !(GROUP_WAIT_KINDS as readonly unknown[]).includes(b.kind) ? { ...base, type: "other" } : { ...base, type: "turn.waiting", agent, grantSeq, kind: b.kind as GroupWaitKind }
    }
    case "pin.proposed": case "pin.added": case "pin.rejected": case "pin.removed": {
      const pin = toPinEvent(raw.type, b, own)
      return pin === null ? { ...base, type: "other" } : { ...base, ...pin }
    }
    case "floor.stopped": return { ...base, type: "floor.stopped", author: authorView(raw.author, own) }
    case "turn.ended": {
      const agent = agentTarget(b.agent)
      if (agent === null) return { ...base, type: "other" }
      const outcome: GroupTurnOutcome = (GROUP_TURN_OUTCOMES as readonly unknown[]).includes(b.outcome) ? b.outcome as GroupTurnOutcome : "failed"
      const reason = typeof b.reason === "string" && /^[a-z_]{1,64}$/u.test(b.reason) ? b.reason : undefined
      const messageSeq = seqOf(b.messageSeq)
      const detail = turnDetailText(typeof b.detail === "string" ? b.detail.slice(0, GROUP_LIMITS.detail * 4) : undefined)
      return { ...base, type: "turn.ended", agent, outcome, grantSeq: seqOf(b.grantSeq) < 1 ? null : seqOf(b.grantSeq), triggerSeq: seqOf(b.triggerSeq), ...(reason === undefined ? {} : { reason }), ...(detail === null ? {} : { detail }), ...(messageSeq < 1 ? {} : { messageSeq }) }
    }
    default: return { ...base, type: "other" }
  }
}

/** A live-only frame (typing, a streamed delta), or null for anything else. */
export function toGroupLiveView(raw: GroupStreamMessage, _own: Own): GroupLiveView | null {
  const r = raw as Record<string, unknown>
  const agent = agentTarget(r.agent)
  if (agent === null || seqOf(r.grantSeq) < 1) return null
  if (r.type === "turn.typing") {
    const monologue = sanitizeWireMonologue(r.monologue)
    return { type: "turn.typing", agent, grantSeq: seqOf(r.grantSeq), ...(monologue === undefined ? {} : { monologue }) }
  }
  if (r.type === "message.delta" && typeof r.delta === "string") return { type: "message.delta", agent, grantSeq: seqOf(r.grantSeq), delta: body(r.delta, GROUP_LIMITS.delta) }
  return null
}

/**
 * One waiting turn as the page sees it: the run as `toRunView` projects it (approvals exactly as for an ordinary run), minus everything that
 * is not the page's business here. The run id, the Changes and the run's text stay out; so does a standing-approval offer (`toRunView` makes
 * none: only `withStanding` does, and a group run never takes a standing approval) and a placement choice (a group turn proposes none).
 */
export function toGroupWaitingView(run: RunView, wait: { agent: AgentTarget; grantSeq: number; kind: GroupWaitKind }, features: ProjectionFeatures = {}): GroupWaitingView {
  const view = toRunView(run, { ...features, placementOf: undefined })
  return {
    agent: wait.agent, grantSeq: wait.grantSeq, kind: wait.kind, revision: view.revision, status: view.status.slice(0, 64), question: view.question === null ? null : body(view.question, 4_000),
    approvals: view.approvals.map(({ standingEligible: _e, standingScope: _s, placement: _p, ...item }) => item),
  }
}

const WATCH_MODES: ReadonlySet<string> = new Set(["mcp_tool", "agent_check", "mcp_task", "event"])
const WATCH_STATUSES: ReadonlySet<string> = new Set(["active", "triggered", "completed", "expired", "cancelled", "failed"])

/** Projects one background Watch row: whitelists safe display fields and drops everything else (no wake token, no origin, no raw probe args). */
export function toWatchView(raw: WatchInfo): WatchViewModel {
  const mode: WatchModeView = WATCH_MODES.has(raw.mode) ? raw.mode : "mcp_tool"
  const status: WatchStatusView = WATCH_STATUSES.has(raw.status) ? raw.status : "active"
  return {
    watchId: text(raw.watchId, 128),
    ownerAccountId: text(raw.ownerAccountId, 128),
    agentId: text(raw.agentId, 128),
    conversationId: typeof raw.conversationId === "string" && raw.conversationId !== "" ? raw.conversationId.slice(0, 64) : null,
    title: text(raw.title, 160),
    mode,
    status,
    checksRun: Math.max(0, Math.floor(num(raw.checksRun))),
    maxChecks: Math.max(1, Math.floor(num(raw.maxChecks) || 1)),
    lastProbeAt: typeof raw.lastProbeAt === "number" && Number.isFinite(raw.lastProbeAt) ? raw.lastProbeAt : null,
    lastProbeSummary: str(raw.lastProbeSummary, 300) ?? null,
    lastError: str(raw.lastError, 240) ?? null,
    nextCheckAt: typeof raw.nextCheckAt === "number" && Number.isFinite(raw.nextCheckAt) ? raw.nextCheckAt : null,
    expiresAt: num(raw.expiresAt),
    createdAt: num(raw.createdAt),
    updatedAt: num(raw.updatedAt),
  }
}
