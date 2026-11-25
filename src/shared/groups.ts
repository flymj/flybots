// Group chat as the page sees it (design 2026-11-25-group-chat.md, phase G1: one engine, one person; the members are the owner and
// their own local Agents). Types, limits and the small pure helpers both sides share. Free of Node and DOM APIs: it is bundled
// into the preload script and the renderer.
//
// What crosses to the page is a whitelist: names, text, member and event views. Never a token, an origin, an account id of a person
// (the owner is "you"), a raw SDK object or a field a newer engine adds. The only identifiers are `botId`, `groupId` (an opaque
// server id the page needs to address a group) and an Agent's `{ ownerAccountId, agentId }`, which the page already holds from the
// Agent list and sends back to name a member.
import type { AgentTarget } from "./ipc.ts"

/** The engine's own limits (VoxLoom `GROUP_LIMITS`), plus the app's bounds on what it forwards. */
export const GROUP_LIMITS = {
  name: 120,
  message: 16_000,
  /** The engine allows 32 members; the projection bounds a list at 100 whatever a future engine sends. */
  members: 100,
  agentsPerRequest: 16,
  mentions: 16,
  groups: 200,
  /** Events in one `groups.history` answer, and the tail a page asks the live stream to replay when it opens a group. */
  page: 200,
  tail: 100,
  /** A group's last message in the list, cut to this. */
  preview: 160,
  handle: 64,
  reason: 64,
  delta: 16_000,
} as const

/** A group id as VoxLoom mints it: 26 characters of a URL-safe alphabet. */
export const GROUP_ID = /^[A-Za-z0-9_-]{26}$/u
/** An event id the page chooses for a post (idempotency key). */
export const GROUP_EVENT_ID = /^[A-Za-z0-9._-]{8,64}$/u

export type GroupRoutingPolicy = "mention_only" | "facilitator" | "single"
export const GROUP_ROUTING_POLICIES: readonly GroupRoutingPolicy[] = ["mention_only", "facilitator", "single"]
export interface GroupRoutingView { policy: GroupRoutingPolicy; /** Exactly with `facilitator`: the member Agent that answers unaddressed messages. */ facilitator?: AgentTarget }

export type GroupAuthorView = { kind: "you" } | { kind: "agent"; agent: AgentTarget } | { kind: "person" } | { kind: "system" }

export interface GroupSummaryView {
  groupId: string
  name: string
  routing: GroupRoutingView
  memberCount: number
  agentCount: number
  headSeq: number
  lastActivityAt: number
  lastMessage: { at: number; author: GroupAuthorView; text: string } | null
  /** The newest event of the group the owner has read, and the messages from others after it. */
  readSeq: number
  unread: number
}

export type GroupMemberView =
  | { kind: "you"; name: string; handle: string; role: "admin" | "member"; /** The Agents of yours that keep you in the group (owner follows Agent). */ via: AgentTarget[]; own: boolean }
  | { kind: "agent"; agent: AgentTarget; name: string; handle: string; role: "admin" | "member" }
  | { kind: "person"; name: string; handle: string; role: "admin" | "member" }

export interface GroupDetailView extends GroupSummaryView {
  chain: { maxRuns: number; maxRunsPerAgent: number }
  members: GroupMemberView[]
  /** Turns granted and not yet ended ("Builder is thinking"). */
  activeTurns: Array<{ agent: AgentTarget; grantSeq: number }>
}

export type GroupTurnOutcome = "replied" | "silent" | "failed" | "unavailable" | "cancelled"
export const GROUP_TURN_OUTCOMES: readonly GroupTurnOutcome[] = ["replied", "silent", "failed", "unavailable", "cancelled"]
export type GroupGrantReason = "mention" | "relay" | "routing.single" | "routing.facilitator"

/** A logged event. `seq` is the group's total order (1, 2, 3 ... without holes); `other` is an event type this app does not draw (it still has its place in the order). */
export type GroupEventView = { seq: number; at: number; eventId: string } & (
  | { type: "group.created"; name: string; routing: GroupRoutingView }
  | { type: "group.deleted" }
  | { type: "settings.changed"; name?: string; routing?: GroupRoutingView; reason?: "agent_added" | "facilitator_removed" }
  | { type: "member.joined"; member: GroupMemberRefView; name: string; handle: string; role: "admin" | "member" }
  | { type: "member.left"; member: GroupMemberRefView; reason: "left" | "owner_follows_agent" }
  | { type: "member.removed"; member: GroupMemberRefView; cascade: GroupMemberRefView[] }
  | { type: "message.posted"; author: GroupAuthorView; text: string; mentions: AgentTarget[]; replyTo?: string }
  | { type: "turn.granted"; agent: AgentTarget; reason: GroupGrantReason; triggerSeq: number }
  | { type: "turn.ended"; agent: AgentTarget; outcome: GroupTurnOutcome; grantSeq: number | null; triggerSeq: number; reason?: string; messageSeq?: number }
  | { type: "other" }
)
export type GroupMemberRefView = { kind: "you" } | { kind: "person" } | { kind: "agent"; agent: AgentTarget }

/** Frames that are never logged or replayed: "is typing" and the streamed text of a reply being written. */
export type GroupLiveView =
  | { type: "turn.typing"; agent: AgentTarget; grantSeq: number }
  | { type: "message.delta"; agent: AgentTarget; grantSeq: number; delta: string }

export type GroupStreamState = "live" | "reconnecting" | "closed"
export type GroupClosedReason = "deleted" | "gone" | "stopped" | "failed"
/** The one message type of the group event channel (`EVENT_GROUP`): projected events of the groups this window has open, and the state of their stream. */
export type GroupStreamView =
  | { type: "event"; botId: string; groupId: string; event: GroupEventView }
  | { type: "live"; botId: string; groupId: string; frame: GroupLiveView }
  | { type: "state"; botId: string; groupId: string; state: GroupStreamState; closed?: GroupClosedReason; message?: string }

export interface GroupPostView { event: GroupEventView; replayed: boolean }
export interface GroupHistoryView {
  events: GroupEventView[]
  /** The newest seq the engine has (what a page that is caught up compares with). */
  headSeq: number
  /** There are earlier events than the first one returned. */
  hasEarlier: boolean
}
export interface GroupReadView { readSeq: number; unread: number }

export const sameAgent = (a: AgentTarget, b: AgentTarget): boolean => a.ownerAccountId === b.ownerAccountId && a.agentId === b.agentId
export const agentKey = (agent: AgentTarget): string => `${agent.ownerAccountId}\u0001${agent.agentId}`

// ---------------------------------------------------------------- the app's own sentences

/** An engine without group chat. The hint is put in the words of the engine in use (shared/engine-words.ts) before it is shown. */
export const NO_GROUPS = "This engine has no group chat yet. Update VoxLoom (voxloom update), then reopen this page."
export const NOT_VOXLOOM_GROUPS = "Group chat is only available with a VoxLoom engine."
export const NOT_OWNER_TEXT = "Only its owner can add this Agent"
export const QCA_TEXT = "Not supported in groups yet"
export const NOT_MEMBER_TEXT = "That Agent is not in this group."

/** Why a turn that did not produce a message ended the way it did, in words. `null`: nothing to say (a reply is its own message). */
export function turnOutcomeText(name: string, outcome: GroupTurnOutcome, reason?: string): string | null {
  switch (outcome) {
    case "replied": return null
    case "silent": return `${name} had nothing to add.`
    case "cancelled": return `${name}'s turn was cancelled.`
    case "failed":
    case "unavailable": return `${name} ${reasonText(outcome, reason)}`
  }
}

function reasonText(outcome: "failed" | "unavailable", reason: string | undefined): string {
  switch (reason) {
    case "waiting_for_approval": return "needs your approval, which groups do not support yet — ask it in its own conversation."
    case "waiting_for_input": return "has a question for you, which groups do not support yet — ask it in its own conversation."
    case "chain_runs": return "was not asked: this reply chain reached its limit of runs."
    case "chain_agent_runs": return "was not asked again: it reached its limit of runs in this reply chain."
    case "conversation_busy": return "is still busy with an earlier turn in this group. Try again in a moment."
    case "executor_unavailable": return "cannot run right now: VoxLoom's model is not ready. Check Models, then ask again."
    case "agent_unavailable": return "is not available (it may be disabled or deleted)."
    case "not_member": return "is no longer a member of this group."
    case "removed": return "was removed from the group before it could answer."
    case "account_not_connected": return "could not be reached: this account is not connected."
    case "timeout": return "took too long and was stopped. Ask again, or ask something smaller."
    case "poll_failed": return "was interrupted: VoxLoom lost track of the run. Ask again."
    case "start_failed": return "could not start. Check that it has a model, then ask again."
    case "run_failed": return "could not finish its reply. Ask again; if it keeps failing, open its own conversation."
    default:
      // The engine passes on the reason of the run itself (`executor_run_failed`, `executor_disconnected`, ...): VoxLoom's executor, not the group, failed.
      if (reason !== undefined && reason.startsWith("executor_")) return "could not finish: VoxLoom's executor stopped the run. Ask again in a moment."
      return outcome === "failed" ? "could not answer." : "is unavailable."
  }
}

/** The routing policy in words, for the New group dialog and the members panel. */
export const ROUTING_LABELS: Record<Exclude<GroupRoutingPolicy, "single">, { label: string; sentence: string }> = {
  mention_only: { label: "Only when mentioned", sentence: "Agents answer only when you @mention them (or another Agent does)." },
  facilitator: { label: "One Agent answers unaddressed messages", sentence: "A message without an @mention goes to the Agent you pick; it can pass the turn on." },
}

// ---------------------------------------------------------------- the event channel's shape check (preload)

const BOT_ID = /^[A-Za-z0-9._:@-]{1,128}$/u
const EVENT_TYPES: readonly string[] = ["group.created", "group.deleted", "settings.changed", "member.joined", "member.left", "member.removed", "message.posted", "turn.granted", "turn.ended", "other"]
const object = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null)

/**
 * What arrived on the group event channel, or null when it is not one: the main process projected it already, this is the page-side
 * guard that a frame of another shape (or an event of a type the page does not know) is dropped rather than folded.
 */
export function parseGroupStreamView(raw: unknown): GroupStreamView | null {
  const r = object(raw)
  if (r === null || typeof r.botId !== "string" || !BOT_ID.test(r.botId) || typeof r.groupId !== "string" || !GROUP_ID.test(r.groupId)) return null
  if (r.type === "event") {
    const event = object(r.event)
    if (event === null || typeof event.seq !== "number" || !Number.isSafeInteger(event.seq) || event.seq < 1 || typeof event.at !== "number" || typeof event.eventId !== "string" || typeof event.type !== "string" || !EVENT_TYPES.includes(event.type)) return null
    return { type: "event", botId: r.botId, groupId: r.groupId, event: event as unknown as GroupEventView }
  }
  if (r.type === "live") {
    const frame = object(r.frame)
    if (frame === null || (frame.type !== "turn.typing" && frame.type !== "message.delta") || object(frame.agent) === null || typeof frame.grantSeq !== "number") return null
    if (frame.type === "message.delta" && typeof frame.delta !== "string") return null
    return { type: "live", botId: r.botId, groupId: r.groupId, frame: frame as unknown as GroupLiveView }
  }
  if (r.type === "state") {
    if (r.state !== "live" && r.state !== "reconnecting" && r.state !== "closed") return null
    const closed = r.closed === "deleted" || r.closed === "gone" || r.closed === "stopped" || r.closed === "failed" ? r.closed : undefined
    return { type: "state", botId: r.botId, groupId: r.groupId, state: r.state, ...(closed === undefined ? {} : { closed }), ...(typeof r.message === "string" ? { message: r.message.slice(0, 300) } : {}) }
  }
  return null
}
