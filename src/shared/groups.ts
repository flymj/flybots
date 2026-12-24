// Group chat as the page sees it (design 2026-11-25-group-chat.md, phase G1: one engine, one person; the members are the owner and
// their own local Agents). Types, limits and the small pure helpers both sides share. Free of Node and DOM APIs: it is bundled
// into the preload script and the renderer.
//
// What crosses to the page is a whitelist: names, text, member and event views. Never a token, an origin, an account id of a person
// (the owner is "you"), a raw SDK object or a field a newer engine adds. The only identifiers are `botId`, `groupId` (an opaque
// server id the page needs to address a group) and an Agent's `{ ownerAccountId, agentId }`, which the page already holds from the
// Agent list and sends back to name a member.
import type { LinkClosedView } from "./group-people.ts"
import type { AgentTarget } from "./ipc.ts"
import type { GroupMemoryHeadView, PinConfirmerView } from "./group-memory.ts"
import type { ApprovalView } from "./model.ts"
import type { GroupAttachmentView, GroupFilesView } from "./attachments.ts"
import { sanitizeWireMonologue } from "../../vendor/voxloom-agent-client/src/narration.ts"
import { GROUP_EVERYONE_TOKENS } from "../../vendor/voxloom-agent-client/src/constants.ts"

/** The words that address every Agent when a person writes `@` before them (`@all`; SDK 1.4.25). The engine reads them from the text; they are never put into a message's `mentions`. */
export { GROUP_EVERYONE_TOKENS }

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

/** `open` (free conversation, SDK 1.4.25, capability `groupOpenRouting`): every Agent hears each unaddressed message, one at a time, and decides by itself whether to speak. */
export type GroupRoutingPolicy = "mention_only" | "facilitator" | "single" | "open"
export const GROUP_ROUTING_POLICIES: readonly GroupRoutingPolicy[] = ["mention_only", "facilitator", "single", "open"]
export interface GroupRoutingView {
  policy: GroupRoutingPolicy
  /** Exactly with `facilitator`: the member Agent that answers unaddressed messages. */
  facilitator?: AgentTarget
  /** Only with `open` ("No limits"): the caps on a chain of runs do not apply. Absent: false. */
  unbounded?: true
}

/** Whether the group is in free conversation, and with no limits. */
export const isFreeConversation = (routing: GroupRoutingView): boolean => routing.policy === "open"
export const isUnbounded = (routing: GroupRoutingView): boolean => routing.policy === "open" && routing.unbounded === true

/** `running`: a turn of the group is open (granted, not ended; one waiting for its owner included). `quiet`: none. */
export type GroupFloor = "running" | "quiet"
/** What Stop answers. `pending`: the stop was handed to the group's home through a copy (it takes effect when the home has it); `stopped` false: nothing was running on the home. */
export interface GroupStopView { stopped: boolean; floor: GroupFloor; pending: boolean }

export type GroupAuthorView = { kind: "you" } | { kind: "agent"; agent: AgentTarget } | { kind: "person" } | { kind: "system" }

/**
 * Where a group lives and how this app reaches it (design group-chat section 2, G2). Names and booleans only: no engine id, key, origin or
 * certificate. `homeBotId` is the bot (machine) the group lives on when that is an engine this Flybots runs.
 */
export interface GroupPlaceView {
  homeBotId: string | null
  /** The machine the group lives on, as named for the user ("This computer", a server's name); null when this app does not know it. */
  homeName: string | null
  /** This app reads and posts through the home itself. Otherwise through a copy (a replica): posts wait for the home when it is away. */
  viaHome: boolean
  /** The home cannot be reached by what this app reads through (or is not connected): posts wait, and management waits for it. */
  away: boolean
  /** Why the home is away or the link needs someone, in words; null when nothing is wrong. */
  reason: string | null
  /** When the home became unreachable (ms), when known. */
  since: number | null
  /** A group made before groups could span machines: its home was never recorded, so Agents of other machines cannot be added to it. */
  legacy: boolean
}

export interface GroupSummaryView {
  groupId: string
  /** The bot this app reads (and posts) through right now: the home when it is connected, else a copy. The page may send it back as a hint; the main process routes by `groupId`. */
  botId: string
  place: GroupPlaceView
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
  | { kind: "agent"; agent: AgentTarget; name: string; handle: string; role: "admin" | "member"; /** `qca`: a Qoder Cloud Agent (runs in Qoder's cloud, called through its owner's Flybots). `a2a`: an external Agent its owner imported over A2A (answered by its provider). Absent: a local Agent. */ agentKind?: "qca" | "a2a"
    /** The machine the Agent runs on (its owner's engine), when it is one this app runs; "another computer" otherwise. */ machine?: string
    /** Whether the engine the Agent runs on is connected to the group, as far as this app can tell. Absent: not asked (a list). */ presence?: GroupPresenceState
    /** Only in a group with other people: whether the Agent is one of yours, and its owner's name (so "waiting for <owner>" can be said of another person's Agent). */
    mine?: boolean; ownerName?: string }
  | { kind: "person"; name: string; handle: string; role: "admin" | "member" }

/** What a turn waits for from its Agent's owner: a decision on an approval, or the answer to a question. */
export type GroupWaitKind = "approval" | "input" | "draft"
/** The waits the owner answers through the ordinary run door. A `draft` is the reply held for the owner (`reply: "ask_me"`): it has no run and is read through the drafts of its Agent. */
export const GROUP_WAIT_KINDS: readonly GroupWaitKind[] = ["approval", "input", "draft"]

/** A turn parked for you. No run id: it stays in the main process, which maps `{ groupId, agent, grantSeq }` to the run. */
export interface GroupWaitView { agent: AgentTarget; grantSeq: number; kind: GroupWaitKind; sinceSeq: number }

/** What the group says about its people (phase G5). `closed`: this computer's link to the group ended (you left, were removed, or the group was deleted): the copy stays readable. */
export interface GroupPeopleHead { multiPerson: boolean; myRole: "admin" | "member" | null; closed: LinkClosedView | null }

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

export type GroupPresenceState = "connected" | "offline" | "unknown"
export const GROUP_PRESENCE_STATES: readonly GroupPresenceState[] = ["connected", "offline", "unknown"]

/** A post this app made through a copy of the group that the home has not logged yet ("waiting for <home machine>"). */
export interface GroupQueuedPostView { eventId: string; text: string; at: number }

export interface GroupDetailView extends GroupSummaryView {
  /** Posts waiting for the home, oldest first (always empty while reading through the home). */
  queued: GroupQueuedPostView[]
  chain: { maxRuns: number; maxRunsPerAgent: number }
  /** The engine the group lives on (its home, or the copy this app reads through while the home is away) offers free conversation, `@all` and Stop. A boolean only: no engine id, origin or version. */
  openRouting: boolean
  /** The home of the group (and the engine it is read through) takes an imported A2A Agent as a member. A boolean only. */
  a2aMembers: boolean
  /** Whether a turn of the group is open, as the engine says (the page keeps it in step from the event stream: `floorOf`). */
  floor: GroupFloor
  /** Seconds a turn that needs its owner waits before it ends (an engine without the setting: the default). */
  waitSeconds: number
  members: GroupMemberView[]
  /** Turns granted and not yet ended ("Builder is thinking"). */
  activeTurns: Array<{ agent: AgentTarget; grantSeq: number }>
  /** The active turns waiting for you right now (an engine older than SDK 1.4.18 reports none). */
  waiting: GroupWaitView[]
  /** The room's pins and pin proposals, and the group's memory policy (phase G3; `supported: false` for an engine without group memory). */
  memory: GroupMemoryHeadView
  /** More than one person, your role, and whether you are out of the group (phase G5). */
  people: GroupPeopleHead
  /** The group's file limits and what it holds (phase G4; `supported: false` for an engine without group files). */
  files: GroupFilesView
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
export type GroupGrantReason = "mention" | "relay" | "routing.single" | "routing.facilitator" | "routing.open"

/** A logged event. `seq` is the group's total order (1, 2, 3 ... without holes); `other` is an event type this app does not draw (it still has its place in the order). */
export type GroupEventView = { seq: number; at: number; eventId: string } & (
  | { type: "group.created"; name: string; routing: GroupRoutingView }
  | { type: "group.deleted" }
  | { type: "settings.changed"; name?: string; routing?: GroupRoutingView; reason?: "agent_added" | "facilitator_removed" }
  | { type: "member.joined"; member: GroupMemberRefView; name: string; handle: string; role: "admin" | "member" }
  | { type: "member.left"; member: GroupMemberRefView; reason: "left" | "owner_follows_agent" }
  | { type: "member.removed"; member: GroupMemberRefView; cascade: GroupMemberRefView[] }
  /** Someone was invited, an invitation was declined or taken back, or a role changed: nothing to draw, the members are read again. */
  | { type: "people.changed"; what: "invited" | "declined" | "revoked" | "role" }
  | { type: "message.posted"; /** The engine sent it without its content (posted before you joined, history `from_join`). */ redacted?: true; author: GroupAuthorView; text: string; mentions: AgentTarget[]; replyTo?: string; /** Files and pictures (phase G4): handles, never hashes or paths. */ attachments?: GroupAttachmentView[] }
  /** An attachment of message `messageSeq` was removed (`handle`: which one, when this window knows it). The message stays; show a placeholder. */
  | { type: "file.removed"; messageSeq: number; handle?: string }
  | { type: "turn.granted"; agent: AgentTarget; reason: GroupGrantReason; triggerSeq: number }
  | { type: "turn.waiting"; agent: AgentTarget; grantSeq: number; kind: GroupWaitKind }
  /** Group memory (phase G3): an Agent proposes a fact for the room's pinboard; a person confirms, rejects or later removes it. `sources`: how many messages it cites. */
  | { type: "pin.proposed"; pinId: string; text: string; proposer: AgentTarget; sources: number }
  | { type: "pin.added"; pinId: string; text: string; by: PinConfirmerView }
  | { type: "pin.rejected"; pinId: string; by: PinConfirmerView }
  | { type: "pin.removed"; pinId: string; by: PinConfirmerView }
  /** A person pressed Stop (SDK 1.4.25): every chain begun before this event grants nothing further and the open turns end (`turn.ended`, `cancelled`, reason `stopped`). */
  | { type: "floor.stopped"; author: GroupAuthorView }
  | { type: "turn.ended"; agent: AgentTarget; outcome: GroupTurnOutcome; grantSeq: number | null; triggerSeq: number; reason?: string; /** The reason in words for a person (a Qoder Cloud Agent's turn), one bounded line. */ detail?: string; messageSeq?: number }
  | { type: "other" }
)
export type GroupMemberRefView = { kind: "you" } | { kind: "person" } | { kind: "agent"; agent: AgentTarget }

/** Frames that are never logged or replayed: "is typing" and the streamed text of a reply being written. */
export type GroupLiveView =
  | { type: "turn.typing"; agent: AgentTarget; grantSeq: number; monologue?: readonly string[] }
  | { type: "message.delta"; agent: AgentTarget; grantSeq: number; delta: string }

export type GroupStreamState = "live" | "reconnecting" | "closed"
export type GroupClosedReason = "deleted" | "gone" | "stopped" | "failed"
/** The one message type of the group event channel (`EVENT_GROUP`): projected events of the groups this window has open, and the state of their stream. */
export type GroupStreamView =
  | { type: "event"; botId: string; groupId: string; event: GroupEventView }
  | { type: "live"; botId: string; groupId: string; frame: GroupLiveView }
  | { type: "state"; botId: string; groupId: string; state: GroupStreamState; closed?: GroupClosedReason; message?: string }
  /** This computer's link to the group ended (`link.closed`): the copy stays readable and stops updating. */
  | { type: "linkClosed"; botId: string; groupId: string; reason: LinkClosedView }

/** `queued`: the engine accepted the post into its outbox (the home is away): `event.seq` is 0 and nothing is logged yet; the logged event arrives on the stream with the same `eventId`. */
export interface GroupPostView { event: GroupEventView; replayed: boolean; queued: boolean }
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
/** The disclosure shown wherever an imported A2A Agent is offered for a group, and next to it in the room. */
export const A2A_LINE = "Answered by its provider: on each of its turns the group's recent messages, including other people's, are sent there."
/** What a person who has no other way to put a standalone A2A bot (one that exists only in Flybots) in a group is told. */
export const A2A_BOT_HINT = "Import this Agent into VoxLoom (Import Agent… next to Agents) to add it to a group."
/** The row of an SSH server's Agent that this computer holds as an A2A card: the real Agent is picked on its own machine. */
export const a2aReplicaReason = (machine: string): string => `This is your Agent on ${machine}: pick it under ${machine} instead.`
/** An imported A2A Agent cannot be added because a VoxLoom is too old: names the machine and what to do. */
export const a2aEngineTooOld = (machine: string, role: "owner" | "home"): string =>
  role === "owner"
    ? `VoxLoom on ${machine} is too old to put an imported A2A Agent in a group. Update VoxLoom there (voxloom update), then reopen this page.`
    : `VoxLoom on ${machine}, where this group lives, is too old to take an imported A2A Agent. Update VoxLoom there (voxloom update), then reopen this page.`
/** An imported A2A Agent has no card address to call. */
export const A2A_NO_CARD = "This imported Agent has no card address to call. Import it again."
/** An engine without imported A2A members refused the Agent (`a2a_unsupported`): which machine is not said, so both are named in kind. */
export const A2A_UNSUPPORTED = "A VoxLoom involved (the one that holds this Agent, or the one this group lives on) does not take imported A2A Agents in groups yet. Update VoxLoom on those machines (voxloom update), then try again."
/** An engine older than SDK 1.4.26 does not know the kind: it answers `not_owner`, `invalid_attestation` or `invalid_body` to an Agent of kind `a2a`. */
export const A2A_OLD_ENGINE = "A VoxLoom involved (the one that holds this Agent, or the one this group lives on) is too old to take an imported A2A Agent. Update VoxLoom on those machines (voxloom update), then try again."
/**
 * The refusal of an add or create that involved an imported A2A Agent, in words; null for any other code (the engine's own message then stands).
 * The old-engine answers are only read as such when an `a2a` Agent was part of the request: the caller says so.
 */
export function a2aRefusalText(code: string | undefined, toolCode: string | undefined, involvedA2a: boolean): string | null {
  const word = toolCode ?? code
  if (word === "a2a_unsupported") return A2A_UNSUPPORTED
  if (word === "a2a_card_missing") return A2A_NO_CARD
  if (involvedA2a && (word === "not_owner" || word === "invalid_attestation" || word === "invalid_body")) return A2A_OLD_ENGINE
  return null
}
/** What an Agent that keeps no group memory shows in place of the memory controls. */
export const A2A_NO_MEMORY = "External Agent: it keeps no group memory here."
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
/** An engine without free conversation, `@all` and Stop. The hint is put in the words of the engine in use (shared/engine-words.ts) before it is shown. */
export const NO_OPEN_ROUTING = "This VoxLoom has no free conversation, @all or Stop for groups yet. Update VoxLoom (voxloom update), then reopen this page."
/** The same, said of the machine the group lives on (the group view's switch). */
export const noOpenRoutingText = (machine: string | null): string => `VoxLoom on ${machine ?? "the machine this group lives on"} has no free conversation, @all or Stop for groups yet. Update VoxLoom (voxloom update), then reopen this page.`
export const NOT_ADMIN_FLOW = "Only an admin of this group can change this."

// ---------------------------------------------------------------- machines and links (phase G2)

/** How the local computer is named in the group dialogs ("Lives on: This computer"). */
export const THIS_COMPUTER = "This computer"
/** What an Agent's machine reads when its owner's engine is not one this Flybots runs (a server that was removed). */
export const OTHER_COMPUTER = "another computer"

/** One machine that runs an engine of this Flybots, as the group dialogs see it. */
export interface GroupMachineView {
  botId: string
  name: string
  local: boolean
  /** `ready`: connected and offers group chat. `no_groups`: this engine has no group chat yet (update VoxLoom). */
  state: "ready" | "not_connected" | "no_groups"
  /** Whether this engine is tied to the others as one person (the person link): `alone` is the only engine, `failed` says why in `reason`. */
  link: "linked" | "alone" | "pending" | "failed" | "unsupported"
  reason?: string
  /** It can be the home of a group other machines join: it advertises where it can be reached. */
  canHost: boolean
  hostReason?: string
}
export interface GroupLinksView { machines: GroupMachineView[] }

/** Why an Agent of this computer and one of the account cannot be in one group. */
export const ACCOUNT_APART = "账号里的群只能加入账号里的 Agent。先在“连接 → 电脑”把这个 Agent 并入账号。"
export const NO_LINK_SUPPORT = "This VoxLoom is too old to link machines. Update VoxLoom (voxloom update), then reconnect."
export const NO_HOST_ADDRESS = "This VoxLoom does not say where other machines can reach it, so it cannot host a group that other machines join. Flybots gives each engine its collaboration address when it starts it: restart Flybots; on a server, check that openssl exists there and that collaboration is connected."
/** The honest line of the New group dialog (design: "When the home is away"). */
export const LIVES_ON_LINE = "Others can post while it is running. If that machine is off, the group stays readable on your other machines and what you post waits there."
export const LEGACY_GROUP_TEXT = "This group was made before groups could span machines, so Agents of other machines cannot be added to it. Make a new group on the machine you want it to live on."
export const livesOnText = (machine: string): string => `Lives on ${machine}`
export const notConnectedText = (machine: string): string => `This group lives on ${machine}, which is not connected`
/** A post waiting in an engine's outbox. */
export const waitingForText = (machine: string | null): string => `waiting for ${machine ?? "its home"}`
export const GROUP_PRESENCE_WORDS: Record<GroupPresenceState, string> = { connected: "connected", offline: "offline", unknown: "unknown" }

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
    // Stop (SDK 1.4.25): the group says "<who> stopped the conversation" once; each turn it ended says nothing more.
    case "cancelled": return reason === "stopped" ? null : reason === "members_changed" ? `${name} was stopped because someone else joined the group. With other people here it can only chat: mention it again.` : reason === "draft_rejected" ? `${name}'s owner did not send the drafted reply.` : reason === "removed" ? `${name} was removed from the group, so its turn ended.` : `${name}'s turn was cancelled.`
    case "failed":
    case "unavailable": return `${name} ${reasonText(outcome, reason)}`
  }
}

/** What the timeline says where a turn is parked for you. */
export function waitingText(name: string, kind: GroupWaitKind, active = true, ownerName?: string): string {
  // Another person's Agent: the wait is theirs, in words only (there is never a dock for it).
  if (ownerName !== undefined) return active ? `${name} is waiting for ${ownerName}` : `${name} waited for ${ownerName}`
  if (kind === "input") return `${name} asked you a question`
  if (kind === "draft") return active ? `${name} drafted a reply and is waiting for you` : `${name} drafted a reply for you to decide`
  return active ? `${name} is waiting for you` : `${name} waited for your approval`
}

function reasonText(outcome: "failed" | "unavailable", reason: string | undefined): string {
  switch (reason) {
    // Engines older than SDK 1.4.18 end such a turn at once; this one parks it (`turn.waiting`) and the owner decides in the group.
    case "waiting_for_approval": return "needed your approval, and this VoxLoom cannot ask for it inside a group. Update VoxLoom (voxloom update), or ask it in its own conversation."
    case "waiting_for_input": return "had a question for you, and this VoxLoom cannot ask it inside a group. Update VoxLoom (voxloom update), or ask it in its own conversation."
    case "owner_timeout": return "stopped waiting for you: nobody decided in time, so its turn was cancelled. Ask again; \"Wait for me up to\" in Members sets how long it waits."
    case "owner_offline": return "did not run: its owner is offline, so nothing ran on their model. Ask again when they are back."
    case "muted": return "did not run: its owner muted it in this group."
    case "budget_used_up": return "did not run: its owner's daily limit for this group is used up. It starts again tomorrow (UTC)."
    case "chain_runs": return "was not asked: this reply chain reached its limit of runs."
    case "chain_agent_runs": return "was not asked again: it reached its limit of runs in this reply chain."
    case "conversation_busy": return "is still busy with an earlier turn in this group. Try again in a moment."
    case "executor_model_pending": return "could not start: VoxLoom's executor has not read the new model yet; it switches once its running work has finished. Nothing was sent. Ask again in a moment."
    case "executor_unavailable": return "cannot run right now: VoxLoom's model is not ready. Check Models, then ask again."
    case "agent_unavailable": return "is not available (it may be disabled or deleted)."
    case "engine_offline": return "is on a machine that is not connected to this group right now (its Flybots is closed, or the connection is down). Start Flybots there or reconnect that machine, then mention it again."
    case "replica_behind": return "is on a machine whose copy of the group had not caught up yet, so it did not answer. Mention it again in a moment."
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
    // An Agent its owner imported over A2A (SDK 1.4.26): answered by its provider, called by its owner's VoxLoom with the owner's own key.
    case "a2a_gone": return "could not be called: the import was deleted or disabled, or has no card address. Its owner can remove it from the group, or import it again."
    case "a2a_unavailable": return "could not be called: this VoxLoom cannot reach A2A Agents right now (the A2A feature is off or not ready). Try again later."
    case "a2a_key_missing": return "could not be called: its key is not on its owner's VoxLoom. Its owner can import the Agent again with a valid key."
    case "a2a_auth_refused": return "did not answer: its provider refused the key. Its owner can import the Agent again with a valid key."
    case "a2a_unreachable": return "could not be reached: its provider did not answer, or its card is gone, unreadable or moved. Its owner can check the Agent, or import it again."
    case "a2a_certificate": return "was not called: its provider's certificate does not match the one pinned when it was imported, or is expired or missing. Its owner can check the Agent, then import it again."
    case "a2a_needs_input": return "asked a question instead of answering. Answer it in the group and mention the Agent again."
    case "a2a_rejected": return "was refused by its provider: it did not accept the message. Mention it again, or ask something different."
    case "a2a_cancelled_by_provider": return "was cancelled by its provider before it answered. Mention it again."
    case "a2a_failed": return "was reached, but its provider reported a failure and gave no answer. Its owner can check the Agent; then mention it again."
    case "a2a_unknown_outcome": return "may have received the message, but it is not known: VoxLoom restarted while it was being sent, and did not send it again. Mention it again if it does not answer."
    default:
      // The engine passes on the reason of the run itself (`executor_run_failed`, `executor_disconnected`, ...): VoxLoom's executor, not the group, failed.
      if (reason !== undefined && reason.startsWith("executor_")) return "could not finish: VoxLoom's executor stopped the run. Ask again in a moment."
      if (reason !== undefined && reason.startsWith("acp_")) return "could not finish: the coding CLI it runs on failed. Open its own conversation to see why, then ask again."
      return outcome === "failed" ? "could not answer." : "is unavailable."
  }
}

export const FREE_CONVERSATION = "Free conversation"
export const NO_LIMITS = "No limits"
/** The short help of the "Free conversation" switch: what it does and what it costs, truthfully. */
export const FREE_CONVERSATION_HELP = "Every message with no @mention lets each Agent decide, one at a time, whether to speak; each decision is a model run on its owner's account. Turning it on asks every Agent about the newest message at once."
/** The help of "No limits", and what ends such a conversation. */
export const NO_LIMITS_HELP = "No limits removes the caps on runs per conversation, so it goes on until the Agents have nothing more to say, you press Stop, or you address them with @ (for example @all)."
export const ONE_AGENT_FLOW_NOTE = "With one Agent, turning free conversation off goes back to that Agent answering every message."

/** The routing policy in words, for the New group dialog and the members panel. */
export const ROUTING_LABELS: Record<Exclude<GroupRoutingPolicy, "single">, { label: string; sentence: string }> = {
  open: { label: FREE_CONVERSATION, sentence: "Every message with no @mention lets each Agent decide, one at a time, whether to speak. Each decision is a model run on its owner's account." },
  mention_only: { label: "Only when mentioned", sentence: "Agents answer only when you @mention them (or another Agent does)." },
  facilitator: { label: "One Agent answers unaddressed messages", sentence: "A message without an @mention goes to the Agent you pick; it can pass the turn on." },
}

// ---------------------------------------------------------------- the event channel's shape check (preload)

const BOT_ID = /^[A-Za-z0-9._:@-]{1,128}$/u
const EVENT_TYPES: readonly string[] = ["group.created", "group.deleted", "settings.changed", "member.joined", "member.left", "member.removed", "message.posted", "file.removed", "turn.granted", "turn.waiting", "pin.proposed", "pin.added", "pin.rejected", "pin.removed", "turn.ended", "floor.stopped", "people.changed", "other"]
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
    if (frame.type === "message.delta") {
      if (typeof frame.delta !== "string") return null
      return { type: "live", botId: r.botId, groupId: r.groupId, frame: frame as unknown as GroupLiveView }
    }
    const monologue = sanitizeWireMonologue(frame.monologue)
    const clean: GroupLiveView = {
      type: "turn.typing",
      agent: frame.agent as unknown as AgentTarget,
      grantSeq: frame.grantSeq,
      ...(monologue === undefined ? {} : { monologue }),
    }
    return { type: "live", botId: r.botId, groupId: r.groupId, frame: clean }
  }
  if (r.type === "linkClosed") {
    if (r.reason !== "left" && r.reason !== "removed" && r.reason !== "group_deleted") return null
    return { type: "linkClosed", botId: r.botId, groupId: r.groupId, reason: r.reason }
  }
  if (r.type === "state") {
    if (r.state !== "live" && r.state !== "reconnecting" && r.state !== "closed") return null
    const closed = r.closed === "deleted" || r.closed === "gone" || r.closed === "stopped" || r.closed === "failed" ? r.closed : undefined
    return { type: "state", botId: r.botId, groupId: r.groupId, state: r.state, ...(closed === undefined ? {} : { closed }), ...(typeof r.message === "string" ? { message: r.message.slice(0, 300) } : {}) }
  }
  return null
}
