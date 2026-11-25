// Group chat as the page sees it (design 2026-11-25-group-chat.md, phase G1: one engine, one person; the members are the owner and
// their own local Agents). Types, limits and the small pure helpers both sides share. Free of Node and DOM APIs: it is bundled
// into the preload script and the renderer.
//
// What crosses to the page is a whitelist: names, text, member and event views. Never a token, an origin, an account id of a person
// (the owner is "you"), a raw SDK object or a field a newer engine adds. The only identifiers are `botId`, `groupId` (an opaque
// server id the page needs to address a group) and an Agent's `{ ownerAccountId, agentId }`, which the page already holds from the
// Agent list and sends back to name a member.
import type { AgentTarget } from "./ipc.ts"
import type { ApprovalView } from "./model.ts"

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
  /** A Qoder Cloud Agent's `turn.ended.detail` (the engine bounds it at 300 characters). */
  detail: 300,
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
  | { kind: "agent"; agent: AgentTarget; name: string; handle: string; role: "admin" | "member"; /** A Qoder Cloud Agent (runs in Qoder's cloud, called through its owner's Flybots). Absent: a local Agent. */ agentKind?: "qca" }
  | { kind: "person"; name: string; handle: string; role: "admin" | "member" }

/** What a turn waits for from its Agent's owner: a decision on an approval, or the answer to a question. */
export type GroupWaitKind = "approval" | "input"
export const GROUP_WAIT_KINDS: readonly GroupWaitKind[] = ["approval", "input"]

/** A turn parked for you. No run id: it stays in the main process, which maps `{ groupId, agent, grantSeq }` to the run. */
export interface GroupWaitView { agent: AgentTarget; grantSeq: number; kind: GroupWaitKind; sinceSeq: number }

/** How long a turn waits for its owner before it ends (`settings.waiting.ownerTimeoutSeconds`: the engine's own bounds and default). */
export const WAIT_SECONDS = { min: 60, max: 86_400, default: 1_800 } as const
/** The choices the members panel offers (the engine accepts any whole number of seconds in its bounds; a value outside this list is shown as it is). */
export const WAIT_CHOICES: ReadonlyArray<{ seconds: number; label: string }> = [
  { seconds: 300, label: "5 minutes" }, { seconds: 1_800, label: "30 minutes" }, { seconds: 7_200, label: "2 hours" }, { seconds: 86_400, label: "24 hours" },
]
/** A duration in seconds in words ("30 minutes", "2 hours", "90 seconds"). */
export function waitWords(seconds: number): string {
  const known = WAIT_CHOICES.find((choice) => choice.seconds === seconds)
  if (known !== undefined) return known.label
  if (seconds % 3_600 === 0) return seconds === 3_600 ? "1 hour" : `${seconds / 3_600} hours`
  if (seconds % 60 === 0) return seconds === 60 ? "1 minute" : `${seconds / 60} minutes`
  return `${seconds} seconds`
}

export interface GroupDetailView extends GroupSummaryView {
  chain: { maxRuns: number; maxRunsPerAgent: number }
  /** Seconds a turn that needs its owner waits before it ends (an engine without the setting: the default). */
  waitSeconds: number
  members: GroupMemberView[]
  /** Turns granted and not yet ended ("Builder is thinking"). */
  activeTurns: Array<{ agent: AgentTarget; grantSeq: number }>
  /** The active turns waiting for you right now (an engine older than SDK 1.4.18 reports none). */
  waiting: GroupWaitView[]
}

/**
 * What `groups.waiting.*` answers: one waiting turn's run, projected as for an ordinary run (`toRunView`) but without the run id, the
 * Changes or any standing-approval offer ("Always allow" does not exist in a group), and without a placement choice.
 */
export interface GroupWaitingView {
  agent: AgentTarget
  grantSeq: number
  kind: GroupWaitKind
  /** Send it back unchanged as `expectedRevision` (an approval may carry its own, which wins). */
  revision: number
  /** The run's status word as the engine reports it (`waiting_approval`, `waiting_input`, or what it is doing now). */
  status: string
  question: string | null
  approvals: ApprovalView[]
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
  | { type: "turn.waiting"; agent: AgentTarget; grantSeq: number; kind: GroupWaitKind }
  | { type: "turn.ended"; agent: AgentTarget; outcome: GroupTurnOutcome; grantSeq: number | null; triggerSeq: number; reason?: string; /** The reason in words for a person (a Qoder Cloud Agent's turn), one bounded line. */ detail?: string; messageSeq?: number }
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
/** The bot id of this computer's own VoxLoom (main/backends.ts `LOCAL_VOXLOOM_ID`): the only engine the Qoder connections are registered with. */
export const LOCAL_ENGINE_ID = "voxloom"
export const QCA_LINE = "Runs in Qoder's cloud on your Qoder account"
/** The one-line reason a Qoder Agent cannot be added, by what is missing (see main/qca-group.ts). */
export const QCA_REASONS = {
  not_managed: "Connected without collaboration: it is not registered with VoxLoom. Connect it again with Qoder collaboration turned on.",
  not_local: "Qoder Agents can join groups that live on this computer's VoxLoom.",
  engine_too_old: "This VoxLoom is too old for Qoder Agents in groups. Update VoxLoom (voxloom update).",
  worker_not_running: "Flybots' Qoder connection to VoxLoom is not running, so it cannot be registered. Restart Flybots.",
  engine_not_ready: "VoxLoom is not ready yet, so this Qoder Agent is not registered. Try again in a moment.",
  not_registered: "Not registered with VoxLoom yet. Flybots registers it within a few seconds; try again in a moment.",
} as const
export type QcaGroupReason = keyof typeof QCA_REASONS
/**
 * A Qoder Cloud Agent this Flybots manages, as the group dialogs see it. `agent` is the `{ ownerAccountId, agentId }` the engine knows it by
 * (the account the local engine is signed in as, and the id of the Flybots bot it registered); present only when the Agent can be added.
 */
export interface QcaGroupTargetView { botId: string; name: string; state: "ready" | QcaGroupReason; agent: AgentTarget | null }
export const NO_LONGER_WAITING = "This Agent is not waiting for you any more: the turn ended, or was decided somewhere else."
export const NOT_WAITING_APPROVAL = "This turn is not waiting for an approval."
export const NOT_WAITING_QUESTION = "This turn is not waiting for an answer."
export const NOT_MEMBER_TEXT = "That Agent is not in this group."

/** A turn's `detail` (a Qoder Cloud Agent's reason in words) as shown: one line, bounded, never markup. */
export function turnDetailText(detail: string | undefined): string | null {
  if (detail === undefined) return null
  const clean = detail.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim()
  if (clean === "") return null
  return Array.from(clean).length > GROUP_LIMITS.detail ? `${Array.from(clean).slice(0, GROUP_LIMITS.detail - 1).join("")}…` : clean
}

/** Why a turn that did not produce a message ended the way it did, in words. `null`: nothing to say (a reply is its own message). The turn's `detail`, when there is one, is shown beside it (turnDetailText). */
export function turnOutcomeText(name: string, outcome: GroupTurnOutcome, reason?: string): string | null {
  switch (outcome) {
    case "replied": return null
    case "silent": return `${name} had nothing to add.`
    case "cancelled": return `${name}'s turn was cancelled.`
    case "failed":
    case "unavailable": return `${name} ${reasonText(outcome, reason)}`
  }
}

/** What the timeline says where a turn is parked for you. */
export function waitingText(name: string, kind: GroupWaitKind, active = true): string {
  if (kind === "input") return `${name} asked you a question`
  return active ? `${name} is waiting for you` : `${name} waited for your approval`
}

function reasonText(outcome: "failed" | "unavailable", reason: string | undefined): string {
  switch (reason) {
    // Engines older than SDK 1.4.18 end such a turn at once; this one parks it (`turn.waiting`) and the owner decides in the group.
    case "waiting_for_approval": return "needed your approval, and this VoxLoom cannot ask for it inside a group. Update VoxLoom (voxloom update), or ask it in its own conversation."
    case "waiting_for_input": return "had a question for you, and this VoxLoom cannot ask it inside a group. Update VoxLoom (voxloom update), or ask it in its own conversation."
    case "owner_timeout": return "stopped waiting for you: nobody decided in time, so its turn was cancelled. Ask again; \"Wait for me up to\" in Members sets how long it waits."
    case "chain_runs": return "was not asked: this reply chain reached its limit of runs."
    case "chain_agent_runs": return "was not asked again: it reached its limit of runs in this reply chain."
    case "conversation_busy": return "is still busy with an earlier turn in this group. Try again in a moment."
    case "executor_model_pending": return "could not start: the engine is still loading the new model. Ask again in a moment."
    case "executor_unavailable": return "cannot run right now: VoxLoom's model is not ready. Check Models, then ask again."
    case "agent_unavailable": return "is not available (it may be disabled or deleted)."
    case "not_member": return "is no longer a member of this group."
    case "removed": return "was removed from the group before it could answer."
    case "account_not_connected": return "could not be reached: this account is not connected."
    case "timeout": return "took too long and was stopped. Ask again, or ask something smaller."
    case "poll_failed": return "was interrupted: VoxLoom lost track of the run. Ask again."
    case "start_failed": return "could not start. Check that it has a model, then ask again."
    case "run_failed": return "could not finish its reply. Ask again; if it keeps failing, open its own conversation."
    // A Qoder Cloud Agent runs in Qoder's cloud and is reached through the owner's Flybots.
    case "qca_offline": return "is offline: Qoder Agents are reached through this computer's Flybots, and VoxLoom is not hearing from it. Check that Flybots is running and its Qoder connection is on, then mention it again."
    case "qca_failed": return "was reached, but Qoder reported a failure and gave no answer. Open its own conversation to see why, then mention it again."
    case "qca_egress_denied": return "was not sent the message: Flybots did not authorise sending this group's messages to Qoder. Allow Qoder collaboration, then mention it again."
    case "qca_timeout": return "did not answer in time. Mention it again, or ask something smaller."
    case "qca_needs_input": return "asked a question instead of answering. A group cannot answer it for the turn: open its own conversation, or ask again with the details."
    case "qca_start_failed": return "could not be started: the message did not reach Qoder through Flybots. Mention it again."
    case "qca_unknown_outcome": return "may have received the message, but it is not known: it was not sent again. Open its own conversation to see whether it answered."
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
const EVENT_TYPES: readonly string[] = ["group.created", "group.deleted", "settings.changed", "member.joined", "member.left", "member.removed", "message.posted", "turn.granted", "turn.waiting", "turn.ended", "other"]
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
