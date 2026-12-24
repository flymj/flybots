// Groups with other people (phase G5): what crosses between the chat window and the main process. Only opaque ids, names, enums and bounded
// text. No engine id, key, origin, certificate pin, token, account id of another person or invitation secret ever appears here: another
// person is named by an opaque per-group handle that the main process maps back.
import type { AgentTarget } from "./ipc.ts"

export const INVITE_HANDLE = /^[A-Za-z0-9_-]{8,64}$/u
/** An invitation code as the engine writes it (`vxgi1_…`): one opaque string, never more than this. */
export const INVITATION_CODE = /^vxgi1_[!-~]{8,8000}$/u
export const INVITE_DAYS = { min: 1, max: 30, default: 7 } as const
export const PERSON_HANDLE = /^p[A-Za-z0-9_-]{6,40}$/u
export const INVITATION_ID = /^[A-Za-z0-9_.:-]{1,128}$/u

export const NO_PEOPLE_ENGINE = "This VoxLoom is too old to hold groups with other people. Update it (voxloom update) to invite people or join a group."
/** Why a group cannot invite: its home has no public address. The exact switch: Network, "Share Agents over A2A" (the public listener and its certificate). */
export const NO_PUBLIC_ORIGIN = "This group cannot invite people yet: its home VoxLoom has no public address other people's computers can reach. In Network, turn on “Share Agents over A2A” (it starts the public listener with its own certificate; Flybots then restarts VoxLoom with it), and set a host name or address other people can reach if you are not on a shared network. Only the VoxLoom on this computer gets that address; a group living on a server you added cannot invite people."
export const PEOPLE_NEED_HOME = "Only the home of a group can invite people or change who is in it, and an administrator does it. This computer holds only a copy."
export const REMOVAL_NOTE = "What their computer already received (the messages and files of the group) cannot be recalled."

/** Every refusal of an invitation in words (the engine's `toolCode`s). */
export const INVITATION_REFUSALS: Readonly<Record<string, string>> = {
  invalid_code: "That is not an invitation code: it looks damaged or cut short. Copy it again, whole.",
  invitation_invalid: "This invitation code is not right (it was altered, or it is for another invitation). Ask for a new one.",
  invitation_locked: "This invitation was locked after too many wrong tries. Ask the person who invited you for a new one.",
  invitation_expired: "This invitation has expired. Ask the person who invited you for a new one.",
  invitation_used: "This invitation was already used. Each one works once; ask for another.",
  invitation_revoked: "The person who invited you took this invitation back. Ask them for a new one.",
  invitation_declined: "This invitation was declined already. Ask for a new one if you changed your mind.",
  no_public_origin: "The group's home has no public address, so it cannot take new people. Ask its administrator to turn on A2A sharing in Network.",
  home_unreachable: "The computer that holds the group could not be reached from here. Check your connection and that its owner's Flybots is running, then try again.",
  home_key_mismatch: "The computer that answered is not the one the invitation names. Nothing was joined. Ask for a new invitation.",
  already_member: "You are already in this group.",
  same_engine: "This group lives on the same VoxLoom as you, and that version cannot add a second person of its own yet. Ask whoever runs it to update it.",
  not_owner: "That Agent is not yours: only Agents you own or imported yourself can join. Someone else's Agent cannot be added by a person who merely can call it.",
  not_granted: "That Agent cannot join: only your own Agents, and Agents you imported yourself over A2A, can.",
  choose_agents: "Choose at least one of your Agents, or choose “Just me”.",
  invalid_consent: "The VoxLoom that holds the group did not accept this computer's consent. Nothing was joined. Try again, or ask for a new invitation.",
  member_limit: "This group is full: it has the most people it can hold.",
  private_address: "The invitation's address is on a private network. Only accept it if you know whose computer that is.",
  unsupported: NO_PEOPLE_ENGINE,
}

export type InviteExpiry = 1 | 3 | 7 | 14 | 30
export const INVITE_EXPIRIES: ReadonlyArray<{ days: InviteExpiry; label: string }> = [{ days: 1, label: "1 day" }, { days: 3, label: "3 days" }, { days: 7, label: "7 days" }, { days: 14, label: "14 days" }, { days: 30, label: "30 days" }]

/** A short, readable fingerprint to compare out of band (the first 16 hex characters in groups of four). */
export function fingerprintOf(value: string): string { const clean = value.replace(/[^0-9a-fA-F]/gu, "").toLowerCase().slice(0, 16); return clean.match(/.{1,4}/gu)?.join(":") ?? "" }

export type InvitationStateView = "open" | "used" | "declined" | "revoked" | "expired"
export interface InvitationView { invitationId: string; state: InvitationStateView; expiresAt: number; note: string | null; byYou: boolean }
/** A code just made: the page gets a handle and a short fingerprint to recognise it by; the code itself stays in the main process, which copies it. */
export type InviteOutcome =
  | { status: "ready"; handle: string; fingerprint: string; invitationId: string; expiresAt: number }
  | { status: "no_public_origin"; reason: string }
export interface InvitationsView { supported: boolean; reason: string | null; invitations: InvitationView[] }

export interface PreviewPerson { name: string; handle: string; role: "admin" | "member"; fingerprint: string | null; agents: Array<{ name: string; handle: string; kind: "local" | "qca" | "a2a" }> }
export interface JoinEngineChoice { botId: string; name: string; local: boolean; ready: boolean; myAgents: Array<{ agent: AgentTarget; name: string; /** An Agent you imported over A2A: answered by its provider. */ a2a?: boolean }> }
export interface JoinPreviewView {
  handle: string
  /** The machine that will hold the copy of the group, and that previewed the code. */
  botId: string
  group: { name: string; routing: "single" | "mention_only" | "facilitator" | "all" | string; memory: "may_be_learnt" | "stays_here"; history: "all" | "from_join"; files: { maxFileBytes: number; quotaBytes: number; retention: "forever" | "90d" | "30d" }; peopleCount: number; agentCount: number }
  invitedBy: { name: string; handle: string; fingerprint: string }
  home: { fingerprint: string }
  people: PreviewPerson[]
  expiresAt: number
  note: string | null
  /** The sentence the engine always shows. */
  standing: string
  alreadyMember: boolean
  /** The address is on a private network: joining needs the person to say they know it. */
  privateAddress: boolean
  engines: JoinEngineChoice[]
}
export type JoinPreviewOutcome = { status: "ready"; preview: JoinPreviewView } | { status: "empty"; reason: string }
export interface JoinResult { groupId: string; botId: string; history: "all" | "from_join" }

export type PersonRole = "admin" | "member"
export type PersonPresenceState = "online" | "away" | "offline" | "unknown"
/** One person of a group, with their Agents, as the members panel draws them. `handle` is this app's own opaque name for the person in this group. */
export interface GroupPersonView {
  handle: string
  name: string
  role: PersonRole
  you: boolean
  presence: PersonPresenceState
  agents: Array<{ agent: AgentTarget; name: string; presence?: PersonPresenceState; ownerReachable?: boolean; qca: boolean; /** An imported A2A Agent (answered by its provider). */ a2a?: boolean }>
}

export type ReplyMode = "automatic" | "ask_me"
export type FilesFromOthers = "all" | "images_only" | "none"
export interface AgentControlsView { reply: ReplyMode; muted: boolean; dailyRuns: number | null; dailyRunsFromOthers: number | null; files: FilesFromOthers }
export interface AgentControlsState { controls: AgentControlsView; defaults: AgentControlsView; usedToday: { runs: number; runsFromOthers: number } }
export const CONTROL_LIMITS = { maxRuns: 10_000 } as const

export interface GroupDraftView { agent: AgentTarget; grantSeq: number; text: string; createdAt: number }
export const DRAFT_TEXT_MAX = 20_000

export type LinkClosedView = "left" | "removed" | "group_deleted"
export const LINK_CLOSED_WORDS: Readonly<Record<LinkClosedView, string>> = {
  left: "You left this group. It stays readable here, and no new messages arrive.",
  removed: "You were removed from this group. It stays readable here, and no new messages arrive.",
  group_deleted: "This group was deleted by its administrator. What you already received stays readable here.",
}
export const PRE_JOIN_WORDS = "Earlier messages are not shared with new members."

/** The engine's `pin_self_confirm` rule in words: in a group with other people, the owner of the proposing Agent cannot confirm its proposal unless they are an admin. */
export const PIN_SELF_CONFIRM_WORDS = "Your own Agent proposed this, and in a group with other people someone else (or an administrator) must confirm it."
export function pinSelfConfirmReason(detail: { people?: { multiPerson: boolean; myRole: "admin" | "member" | null }; members: ReadonlyArray<{ kind: string; agent?: AgentTarget; mine?: boolean }> }, proposer: AgentTarget): string | null {
  if (detail.people?.multiPerson !== true || detail.people.myRole === "admin") return null
  const mine = detail.members.some((member) => member.kind === "agent" && member.agent?.ownerAccountId === proposer.ownerAccountId && member.agent.agentId === proposer.agentId && member.mine === true)
  return mine ? PIN_SELF_CONFIRM_WORDS : null
}
