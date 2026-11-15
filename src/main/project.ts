// Projections from SDK objects to the view types in src/shared/model.ts, and error normalisation. Whitelisting fields
// here is what keeps keys, origins and unknown server fields away from the renderer.
import { AgentApiError, type AgentInfo, type ApprovalInfo, type ChangeInfo, type ConversationInfo, type ConversationTurn, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { CHANGE_STATES, type AgentView, type ApprovalDetail, type ApprovalView, type ChangeFieldView, type ChangeItemView, type ChangeStateName, type ChangeView, type ConversationView, type IpcError, type RunViewModel, type TurnView } from "../shared/model.ts"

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

const AGENT_LIST_TOOLS: ReadonlySet<string> = new Set(["create_agent", "delete_agent"])
/** The instructions row of an Agent edit: the server writes its labels in its own words (Chinese today), so both spellings count. */
const isInstructionsItem = (item: unknown): boolean => {
  const label = (item as { label?: unknown } | null)?.label
  return typeof label === "string" && (label.includes("指令") || /instructions?/iu.test(label))
}
/** What the app acts on, from the tool (which never crosses): see ChangeView.affects. */
function affectsOf(raw: Record<string, unknown>): ChangeView["affects"] {
  const tool = raw.tool
  if (typeof tool !== "string") return null
  if (AGENT_LIST_TOOLS.has(tool)) return "agents"
  if (tool === "update_agent" && Array.isArray(raw.items) && raw.items.some(isInstructionsItem)) return "instructions"
  return null
}

/** A Change as the card shows it: only host-written fields; the tool name and arguments never cross. */
export function toChangeView(change: ChangeInfo): ChangeView {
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
  return {
    changeId: text(raw.changeId, 128),
    affects: affectsOf(raw),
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
  }
}

export interface ProjectionFeatures { hostApprovals?: boolean }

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
  if (raw.kind === "agent_config" || raw.kind === "agent_skills" || raw.kind === "control_tool") return { kind: raw.kind, items: toItems(raw.items), expiresAt: num(raw.expiresAt) }
  return undefined
}

/** `host`: the Agent's own configuration and write-tier MCP calls; decidable here only when the server advertises `hostApprovals`. */
function approvals(items: readonly ApprovalInfo[] | undefined, consoleOnly: boolean, host: boolean): ApprovalView[] {
  // The typed detail and the item's own revision are for deciding here; where only the Console decides, the card keeps its older line.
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
  // Without `hostApprovals` the Agent's own configuration and write-tier tools can only be decided in the Console (the server answers `confirmation_required`).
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
    changes: (Array.isArray(run.changes) ? run.changes : []).slice(0, 20).map(toChangeView),
  }
}

/** `ownAccountId`: the signed-in account of a VoxLoom bot (null for a bot that has none, such as an A2A peer): the Agents it owns can be exported. */
export function toAgentView(agent: AgentInfo, ownAccountId: string | null = null): AgentView {
  const reason = str(agent.callable?.reason)
  const label = str(agent.ownerLabel)
  return {
    ref: agent.ref, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, name: agent.name,
    ...(label === undefined ? {} : { ownerLabel: label }),
    enabled: agent.enabled === true,
    owned: ownAccountId !== null && agent.ownerAccountId === ownAccountId,
    callable: agent.callable?.submitTask === true && agent.enabled === true,
    ...(reason === undefined ? {} : { callableReason: reason }),
  }
}

export function toConversationView(info: ConversationInfo): ConversationView {
  return {
    id: info.id, agent: { ownerAccountId: info.agent.ownerAccountId, agentId: info.agent.agentId }, title: info.title,
    runCount: info.runCount, createdAt: info.createdAt, lastActivityAt: info.lastActivityAt, busy: info.busy === true,
  }
}

export const toTurnView = (turn: ConversationTurn, features: ProjectionFeatures = {}): TurnView => ({ input: turn.input, run: toRunView(turn.run, features) })

/** `{code, message}` only. Anything that is not an AgentApiError is reported as a generic failure (and logged by the caller). */
export function toIpcError(error: unknown): IpcError {
  if (error instanceof AgentApiError) return { code: error.code, message: error.message }
  const coded = error as { code?: unknown; name?: unknown; message?: unknown } | null
  if (coded !== null && typeof coded === "object" && coded.name === "IpcValidationError" && typeof coded.message === "string") return { code: "invalid_request", message: coded.message }
  return { code: "internal_error", message: "Something went wrong inside the app." }
}
