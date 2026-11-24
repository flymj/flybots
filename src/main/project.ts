import { publicAgentProfile } from "../../vendor/voxloom-agent-client/src/a2a.ts"
// Projections from SDK objects to the view types in src/shared/model.ts, and error normalisation. Whitelisting fields
// here is what keeps keys, origins and unknown server fields away from the renderer.
import { AgentApiError, type A2aInviteInfo, type AgentInfo, type ApprovalInfo, type ChangeInfo, type ConversationInfo, type ConversationTurn, type McpOAuthStatus, type RunActivity, type RunView, type ScheduleInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { ACTIVITY_TOOL_PHASES, CHANGE_STATES, THINKING_EFFORT_LEVELS, type A2aImportSkillView, type A2aInviteView, type ActivityItemView, type ActivityToolPhase, type AgentA2aSummaryView, type AgentCallView, type AgentModelView, type AgentView, type ApprovalDetail, type ApprovalView, type ChangeFieldView, type ChangeItemView, type ChangeStateName, type ChangeView, type ConversationView, type IpcError, type McpOAuthStateView, type McpOAuthStatusView, type RunActivityView, type RunViewModel, type ScheduleView, type TurnView } from "../shared/model.ts"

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
export interface ItemReading { legacyLabels?: boolean }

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

/** A Change as the card shows it: only host-written fields; the tool name and arguments never cross. */
export function toChangeView(change: ChangeInfo, reading: ItemReading = {}): ChangeView {
  const raw = change as unknown as Record<string, unknown>
  const state = (CHANGE_STATES as readonly unknown[]).includes(raw.state) ? raw.state as ChangeStateName : "unknown"
  const fields = (Array.isArray(raw.fields) ? raw.fields : []).slice(0, 20).flatMap((field: unknown): ChangeFieldView[] => {
    const f = (typeof field === "object" && field !== null ? field : {}) as Record<string, unknown>
    const name = str(f.name, 128)
    return name === undefined ? [] : [{ name, label: text(f.label, 200) || name, secret: f.secret === true }]
  })
  // A server that sent fields we could not read still means "needs input": never drop that to look simpler.
  const needsInput = Array.isArray(raw.fields) && raw.fields.length > 0 && fields.length === 0
  const failure = typeof raw.failure === "object" && raw.failure !== null ? str((raw.failure as Record<string, unknown>).code, 128) : undefined
  const runId = str(raw.runId, 128)
  const outcome = str(raw.outcome, 2_000)
  const oauthServerId = oauthServerIdOf(raw)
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
  }
}

export interface ProjectionFeatures { hostApprovals?: boolean; changeFields?: boolean }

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
function approvals(items: readonly ApprovalInfo[] | undefined, consoleOnly: boolean, host: boolean): ApprovalView[] {
  // The typed detail and the item's own revision are for deciding here; older servers that omit `hostApprovals` cannot take decisions over Agent API.
  const typed = host && !consoleOnly
  return (Array.isArray(items) ? items : []).filter(pending).flatMap((item) => {
    const approvalId = str(item.approvalId, 128)
    if (approvalId === undefined) return []
    const target = str(item.targetSummary)
    const effect = str(item.effectSummary)
    const detail = typed ? detailOf(item) : undefined
    const rev = (item as unknown as { revision?: unknown }).revision
    return [{
      approvalId, ...(target === undefined ? {} : { target }), ...(effect === undefined ? {} : { effect }), consoleOnly,
      ...(typed && typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0 ? { revision: rev } : {}),
      ...(detail === undefined ? {} : { detail }),
    }]
  })
}

/** The server stores a run's input with the application's context rendered after it (SDK `renderRunInput`). The page gets what the user typed: a clipboard or the setup note never reaches it. */
const CONTEXT_MARKER = "\n\n---\nThe calling application attached the following context."
export function userInput(stored: string): string {
  const at = stored.indexOf(CONTEXT_MARKER)
  return at < 0 ? stored : stored.slice(0, at)
}

export function toRunView(run: RunView, features: ProjectionFeatures = {}): RunViewModel {
  // Without `hostApprovals` the Agent's own configuration and write-tier tools cannot be decided over Agent API (the server answers `confirmation_required`).
  const consoleOnly = features.hostApprovals !== true
  return {
    runId: run.taskId,
    status: String(run.status),
    revision: run.revision,
    title: String(run.title ?? ""),
    input: userInput(String(run.input ?? "")),
    question: typeof run.question === "string" ? run.question : null,
    resultText: typeof run.result?.text === "string" ? run.result.text : null,
    approvals: [...approvals(run.approvals, false, false), ...approvals(run.selfApprovals, consoleOnly, true), ...approvals(run.mcpApprovals, consoleOnly, true)],
    cancellationRequested: run.cancellationRequested === true,
    conversation: typeof run.conversation === "string" ? run.conversation : null,
    createdAt: Number(run.createdAt) || 0,
    ...(typeof run.result?.completedAt === "number" && Number.isFinite(run.result.completedAt) ? { completedAt: run.result.completedAt } : {}),
    changes: (Array.isArray(run.changes) ? run.changes : []).slice(0, 20).map((change) => toChangeView(change, { legacyLabels: features.changeFields !== true })),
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
  return {
    tokenId: text(invite.tokenId, 128),
    agentRef: text(invite.agentRef, 256),
    agentName: typeof invite.agentName === "string" && invite.agentName !== "" ? invite.agentName.slice(0, 120) : null,
    audience: text(invite.audience, 128),
    createdAt: num(invite.createdAt),
    expiresAt: num(invite.expiresAt),
    lastUsedAt: typeof invite.lastUsedAt === "number" && Number.isFinite(invite.lastUsedAt) ? invite.lastUsedAt : null,
    revokedAt: typeof invite.revokedAt === "number" && Number.isFinite(invite.revokedAt) ? invite.revokedAt : null,
  }
}

export function toScheduleView(info: ScheduleInfo): ScheduleView {
  const destKind = info.destination?.kind
  const destinationKind: ScheduleView["destinationKind"] =
    destKind === "task_page" || destKind === "agent_thread" || destKind === "conversation" ? destKind : "unknown"
  return {
    scheduleId: text(info.scheduleId, 128),
    agentId: text(info.agentId, 128),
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
  return { input: turn.input, run: toRunView(turn.run, features), ...(progress.length === 0 ? {} : { progress }), ...(steers.length === 0 ? {} : { steers }) }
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
