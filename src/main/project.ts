// Projections from SDK objects to the view types in src/shared/model.ts, and error normalisation. Whitelisting fields
// here is what keeps keys, origins and unknown server fields away from the renderer.
import { AgentApiError, type AgentInfo, type ApprovalInfo, type ConversationInfo, type ConversationTurn, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { AgentView, ApprovalView, ConversationView, IpcError, RunViewModel, TurnView } from "../shared/model.ts"

const str = (value: unknown, max = 2_000): string | undefined => (typeof value === "string" && value !== "" ? value.slice(0, max) : undefined)
const pending = (item: ApprovalInfo): boolean => item.state === undefined || item.state === "pending"

function approvals(items: readonly ApprovalInfo[] | undefined, consoleOnly: boolean): ApprovalView[] {
  return (Array.isArray(items) ? items : []).filter(pending).flatMap((item) => {
    const approvalId = str(item.approvalId, 128)
    if (approvalId === undefined) return []
    const target = str(item.targetSummary)
    const effect = str(item.effectSummary)
    return [{ approvalId, ...(target === undefined ? {} : { target }), ...(effect === undefined ? {} : { effect }), consoleOnly }]
  })
}

export function toRunView(run: RunView): RunViewModel {
  return {
    runId: run.taskId,
    status: String(run.status),
    revision: run.revision,
    title: String(run.title ?? ""),
    input: String(run.input ?? ""),
    question: typeof run.question === "string" ? run.question : null,
    resultText: typeof run.result?.text === "string" ? run.result.text : null,
    // `approvals` can be decided through the API; the Agent's own configuration and write-tier tools only in the Console.
    approvals: [...approvals(run.approvals, false), ...approvals(run.selfApprovals, true), ...approvals(run.mcpApprovals, true)],
    cancellationRequested: run.cancellationRequested === true,
    conversation: typeof run.conversation === "string" ? run.conversation : null,
    createdAt: Number(run.createdAt) || 0,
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

export const toTurnView = (turn: ConversationTurn): TurnView => ({ input: turn.input, run: toRunView(turn.run) })

/** `{code, message}` only. Anything that is not an AgentApiError is reported as a generic failure (and logged by the caller). */
export function toIpcError(error: unknown): IpcError {
  if (error instanceof AgentApiError) return { code: error.code, message: error.message }
  const coded = error as { code?: unknown; name?: unknown; message?: unknown } | null
  if (coded !== null && typeof coded === "object" && coded.name === "IpcValidationError" && typeof coded.message === "string") return { code: "invalid_request", message: coded.message }
  return { code: "internal_error", message: "Something went wrong inside the app." }
}
