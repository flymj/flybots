// The agents, conversations and runs of the Flybots account, as the shared workspace shows them. The account's Agent API and an A2A peer
// speak the same RunView, so a turn reuses the A2A projection; this adds what only the account has: a conversation list, several messages
// in one turn, other agents' answers, and approvals. Pure data: no credential, origin or URL.
import type { AgentInfo, ApprovalInfo, ConversationInfo, ConversationTurn, PeerReply, RunView } from "../../vendor/voxloom-agent-client/src/types.ts"
import { agentThreadId, HOME_BOT_PREFIX, isInteractiveThread } from "../shared/agent-thread.ts"
import { a2aReconcileHistoryRuns, type A2aStoredFiles } from "./a2a-history.ts"
import type { A2aBot } from "./a2a-model.ts"
import type { QcaEvent, QcaMessage, QcaOutcome, QcaSession } from "./model.ts"

/** How many turns of a conversation the phone reads. */
export const ACCOUNT_TURNS = 50

/** The bot id of one agent. An agent id alone is not unique: another person's agent, shared with this account, may have the same. */
export const accountBotId = (agent: { ownerAccountId: string; agentId: string }): string => `account:${agent.ownerAccountId}/${agent.agentId}`
export const isAccountBot = (botId: string | undefined): boolean => botId?.startsWith("account:") === true

/** The agents a person can talk to, as bots. Like the desktop, an agent that is off or not callable is left out. */
export function accountBots(agents: readonly AgentInfo[], agentUrl: string): A2aBot[] {
  return agents.filter(agent => agent.enabled === true && agent.callable?.submitTask === true).map(agent => ({
    id: accountBotId(agent), kind: "account", name: agent.name || agent.agentId, host: "", agentUrl,
    description: agent.publicProfile?.description ?? "", streaming: true, state: "ready",
  }))
}

/** The conversation the desktop shows as the agent itself: every device writes to the same one. */
const mainThread = (agent: { ownerAccountId: string; agentId: string }): string => agentThreadId(agent, HOME_BOT_PREFIX)

export function runOutcome(status: string): QcaOutcome {
  switch (status) {
    case "completed": return "complete"
    case "failed": return "failed"
    case "cancelled": return "cancelled"
    case "waiting_for_input":
    case "waiting_for_approval": return "waiting"
    case "queued":
    case "running": return "running"
    default: return "unknown"
  }
}

/**
 * The conversation rows of the listed agents. `latest` holds the newest run of conversations that are busy: only it tells working from
 * waiting for the person. Each agent has its main chat, also before anything was said in it.
 */
export function accountSessions(agents: readonly AgentInfo[], conversations: readonly ConversationInfo[], latest: ReadonlyMap<string, RunView>): QcaSession[] {
  const rows: QcaSession[] = []
  for (const agent of agents) {
    const botId = accountBotId(agent), main = mainThread(agent)
    const own = conversations.filter(item => item.agent.agentId === agent.agentId && item.agent.ownerAccountId === agent.ownerAccountId)
    if (!own.some(item => item.id === main)) rows.push({ id: main, botId, title: "Main chat", status: "idle", updatedAt: 0, preview: "", outcome: "unknown" })
    for (const item of own) {
      const outcome = !item.busy ? "complete" : runOutcome(latest.get(item.id)?.status ?? "running")
      rows.push({
        id: item.id, botId, title: item.id === main ? "Main chat" : item.title, status: outcome === "running" ? "running" : "idle",
        updatedAt: item.lastActivityAt, preview: item.id === main ? item.title : "", outcome,
        // The desktop shows these for reading only: they are chats of a DingTalk robot, or from before an agent had one main chat.
        ...(item.id === main || (isInteractiveThread(item.id) && !item.id.startsWith("agent.")) ? {} : { readOnly: true as const }),
      })
    }
  }
  return rows
}

/** Something the person decides: an approval a run waits for, or a change an agent proposed. */
export type AccountAsk = {
  id: string
  runId: string
  title: string
  /** What it would do, one line each. */
  lines: string[]
  /** What the decision quotes: the change's digest, or the revision the card showed. */
  digest?: string
  revision?: number
  /** Approving needs something this device does not have; it can still be rejected here. */
  elsewhere?: string
}

const text = (value: unknown, max = 2_000): string => typeof value === "string" ? value.slice(0, max) : ""
const itemLines = (items: unknown): string[] => (Array.isArray(items) ? items : []).slice(0, 40).flatMap((item: Record<string, unknown> | null) => {
  if (item === null || typeof item !== "object") return []
  const before = text(item.before), after = text(item.text, 20_000) || text(item.after)
  return [`${text(item.label, 200) || text(item.key, 200)}: ${before && after ? `${before} → ${after}` : after || (before ? `remove ${before}` : "—")}`]
})
const PLACEMENT = "This agent would run on another machine. Approve it in Flybots on a computer."
const FIELDS = "Approving this needs a key or file. Do that in Flybots on a computer."

/** What a run asks of the person now. A change also appears as an approval of the same id while the run waits for it: it is shown once. */
export function accountAsks(run: RunView, now: number): AccountAsk[] {
  const runId = run.taskId
  const changes: AccountAsk[] = (run.changes ?? []).filter(change => change.state === "pending" && change.expiresAt > now).map(change => {
    const elsewhere = change.fields?.length ? FIELDS : typeof change.placement === "string" ? PLACEMENT : undefined
    return { id: change.changeId, runId, title: change.summary, lines: itemLines(change.items), digest: change.digest, ...(elsewhere === undefined ? {} : { elsewhere }) }
  })
  if (run.status !== "waiting_for_approval") return changes
  const known = new Set(changes.map(ask => ask.id))
  const pending = (items: readonly ApprovalInfo[] | undefined): readonly ApprovalInfo[] =>
    (items ?? []).filter(item => (item.state === undefined || item.state === "pending") && !known.has(item.approvalId))
  const host = [...pending(run.selfApprovals), ...pending(run.mcpApprovals)].map((item): AccountAsk => {
    const tool = item.kind === "mcp_tool"
    return {
      id: item.approvalId, runId,
      title: tool ? `Allow ${text(item.agentName, 200) || "the agent"} to use ${text(item.tool, 200)} (${text(item.serverId, 200)})?` : text(item.targetSummary) || "The agent proposes a change",
      lines: tool ? [text(item.argsSummary)].filter(Boolean) : [text(item.effectSummary), ...itemLines(item.items)].filter(Boolean),
      // These carry a revision of their own; every other approval is decided against the run's.
      revision: typeof item.revision === "number" ? item.revision : run.revision,
      ...(typeof item.placement === "string" ? { elsewhere: PLACEMENT } : {}),
    }
  })
  return [...changes, ...host, ...pending(run.approvals).map((item): AccountAsk => ({
    id: item.approvalId, runId, title: text(item.targetSummary) || "The agent asks for your approval", lines: [text(item.effectSummary)].filter(Boolean), revision: run.revision,
  }))]
}

export const peerReplyEvent = (sessionId: string, runId: string, reply: PeerReply): QcaEvent =>
  ({ id: `a2a:${runId}:peer:${reply.callId}`, sessionId, type: "agent.message", at: reply.at, text: `**${reply.agent.name.replace(/[*_`\\]/gu, "")}**\n\n${reply.text}` })
export const steerEvent = (sessionId: string, runId: string, steer: { id: string; at: number; text: string }): QcaEvent =>
  ({ id: `a2a:${runId}:steer:${steer.id}`, sessionId, type: "user.message", at: steer.at, text: steer.text })

/** The end of a turn, with the server's own reason for a failure. */
function endEvent(sessionId: string, run: RunView, mark: string): QcaEvent[] {
  const outcome = runOutcome(run.status)
  const base = { id: `a2a:${run.taskId}:status:${run.status}${mark}`, sessionId, at: run.result?.completedAt ?? run.createdAt }
  if (outcome === "running") return [{ ...base, type: "session.status_running" }]
  if (outcome === "unknown") return []
  const reason = run.failure?.modelFailureLine || run.failure?.reasonCode
  return [{
    ...base, type: "session.status_idle",
    stopReason: outcome === "complete" ? "end_turn" : outcome === "waiting" ? "requires_action" : outcome === "cancelled" ? "cancelled" : "error",
    ...(outcome === "failed" && reason ? { text: reason } : {}),
  }]
}

/**
 * The turns of a conversation as events, oldest first, on top of what is held: each message has one id for good, so reading again adds
 * nothing. A turn nobody typed (a schedule, finished background work) has no user bubble, and a silent one is not shown at all.
 */
export function accountHistory(sessionId: string, turns: readonly ConversationTurn[], held: readonly QcaMessage[], heldFiles: A2aStoredFiles | undefined, now: number): {
  events: QcaEvent[]; files: A2aStoredFiles | undefined; asks: AccountAsk[]; latest: RunView | undefined
} {
  const events: QcaEvent[] = [], asks: AccountAsk[] = []
  let files = heldFiles, latest: RunView | undefined
  for (const turn of turns) {
    const run: RunView = { ...turn.run, input: turn.input }
    const proactive = turn.origin !== undefined && turn.origin !== "user"
    if (proactive && run.outcomeKind === "silent" && !turn.steers?.length && !run.peerReplies?.length) continue
    const read = a2aReconcileHistoryRuns(sessionId, [run], held, files)
    files = read.files
    latest = run
    const replies = (run.peerReplies ?? []).map(reply => peerReplyEvent(sessionId, run.taskId, reply))
    const steers = (turn.steers ?? []).map(steer => steerEvent(sessionId, run.taskId, steer))
    const notes = (turn.progress ?? []).map((note): QcaEvent => ({ id: `a2a:${run.taskId}:progress:${note.id}`, sessionId, type: "session.stage", at: note.at, text: note.text }))
    events.push(...[...read.events.filter(event => !event.type.startsWith("session.")), ...steers, ...replies, ...notes].sort((a, b) => a.at - b.at), ...endEvent(sessionId, run, ""))
    asks.push(...accountAsks(run, now))
  }
  // What the conversation is doing is the newest turn's to say, also when an older one ended since the last time.
  if (latest !== undefined) events.push(...endEvent(sessionId, latest, `:${latest.revision}:${now}`))
  return { events, files, asks, latest }
}
