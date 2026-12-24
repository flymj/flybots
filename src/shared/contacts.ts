// Contacts with people on other computers (C1, docs/design/2026-12-10-p2p-contacts.md): what crosses between the chat window and the main
// process. Names, fingerprints, states, times, notes and opaque handles. A contact card (it holds a one-time secret), an engine id, a key, an
// origin or a certificate pin never appears here: the card stays in the main process, which copies it to the clipboard itself.

export const CONTACT_HANDLE = /^[A-Za-z0-9_-]{8,64}$/u
/** A contact card as the engine writes it (`vxc1_…`): one opaque string, never more than this. */
export const CONTACT_CODE = /^vxc1_[!-~]{8,3000}$/u
/** This computer's id of one contact (`ct_…`): local and opaque; it names nobody. */
export const CONTACT_ID = /^ct_[A-Za-z0-9_-]{22}$/u
export const CONTACT_INVITE_ID = /^ci_[A-Za-z0-9_-]{16}$/u
export const CONTACT_GROUP_INVITE_ID = /^cgi_[A-Za-z0-9_-]{16}$/u
export const CONTACT_DAYS = { min: 1, max: 30, default: 7 } as const
export const CONTACT_NOTE_MAX = 280
export const CONTACT_DAILY_RUNS_MAX = 10_000
export const CONTACT_MAX_GRANTED_AGENTS = 64

export const NO_CONTACTS_ENGINE = "This VoxLoom is too old for contacts. Update it (in Settings, Check for updates) to add people from other computers."
/** Why this computer cannot hand out a contact card: its VoxLoom has no public address or relay. */
export const NO_CONTACT_ORIGIN = "This computer cannot hand out a contact card yet: its VoxLoom has no address other people's computers can reach. In Network, turn on “Enable A2A LAN sharing” or configure a P2P relay, press Save, then Restart VoxLoom. You can still add someone else with their card."
export const BAD_FRIEND_ADDRESS = "请填写完整的好友地址，例如 ann@192.168.1.20。"
export const NO_CONTACT_REQUESTS = "你的 VoxLoom 版本太旧，还不能用好友地址加人。更新 Flybots 后再试；如果你登录了服务器，请管理员更新它。"
export const OLD_FRIEND_SERVER = "对方服务器上的 VoxLoom 版本太旧，还不能用好友地址加人。请对方的管理员更新服务器后再试。"
export const CONTACT_NOTE = "Contacts can chat 1:1, invite each other to groups, and call Agents you explicitly share with them. Removing a contact ends it on both computers."

/** Every refusal of a contact call in words (the engine's `toolCode`s). */
export const CONTACT_REFUSALS: Readonly<Record<string, string>> = {
  invalid_code: "That is not a contact card: it looks damaged or cut short. Copy it again, whole.",
  own_code: "That is your own contact card. Give it to the person you want to add.",
  invite_invalid: "This contact card is not right (it was altered, or it belongs to another computer). Ask for a new one.",
  invite_locked: "This contact card was locked after too many wrong tries. Ask for a new one.",
  invite_expired: "This contact card has expired. Ask for a new one.",
  invite_used: "This contact card was already used. Each card works once; ask for another.",
  invite_revoked: "The person took this contact card back. Ask them for a new one.",
  invites_full: "You already have 20 open contact cards. Take some back, or wait until they are used or expire.",
  pending_full: "This person has too many waiting requests. Try again later.",
  contacts_full: "There are too many contacts and requests. Remove some first.",
  engine_key_mismatch: "The computer that answered is not the one this card names. Nothing was added. Compare fingerprints with the person another way before you try again.",
  peer_unreachable: "The other person's computer could not be reached. Check your connection and that their Flybots is running, then try again.",
  peer_unsupported: "The other person's VoxLoom does not offer contacts yet. They need to update it.",
  private_address: "The card's address is on a private network (an office or home network). Only connect if you know whose computer that is.",
  invalid_link: "This computer may not call the address on that card.",
  no_public_origin: NO_CONTACT_ORIGIN,
  state_conflict: "That contact changed meanwhile. Look again.",
  signature_refused: "The other computer did not accept this computer's signature. Try again; if it keeps happening, ask for a new card.",
  own_server: "You are on that server too: enter the username alone.",
  server_unreachable: "Nothing answers at that address. Check it, and that this computer is on the same network.",
  user_not_found: "Nobody on that server has this username. Check the spelling.",
  tries_exceeded: "Too many requests. Try again in an hour.",
  not_found: "That contact is not here any more.",
  not_active: "Only active contacts can do this. Wait until they accept your request.",
  agent_not_granted: "This contact has not shared that Agent with you.",
  budget_exceeded: "You have reached today's daily run budget for this shared Agent. Try again tomorrow (UTC).",
  group_invites_disabled: "This contact does not accept group invitations or direct chats right now.",
  groups_unavailable: "Group chat is not available on that VoxLoom engine.",
  not_group_admin: "Only a group admin can invite contacts to this group.",
  a2a_unavailable: "That Agent cannot be called over the contact link right now.",
  no_engine: NO_CONTACTS_ENGINE,
  unsupported: NO_CONTACTS_ENGINE,
}

export type ContactStateView = "pending_in" | "pending_out" | "active" | "declined" | "removed"
export interface ContactRowView {
  contactId: string
  state: ContactStateView
  name: string
  /** The other computer's fingerprint, `xxxx:xxxx:xxxx:xxxx`: compare it with what the other person reads on their screen. */
  fingerprint: string
  note: string | null
  endedBy: "you" | "them" | null
  /** This side changed and the other computer was not told yet (it is retried). */
  noticePending: boolean
  updatedAt: number
  /** Existing 1:1 direct-chat group id with this contact, when one has been opened. */
  dmGroupId?: string
}
export interface ContactsView {
  supported: boolean
  reason: string | null
  /** The bot whose engine holds these contacts; only a group that lives there can take them in. */
  homeBotId: string
  /** This computer's own fingerprint (its VoxLoom's engine key), to read to the other person; null when the engine does not say. */
  yourFingerprint: string | null
  contacts: ContactRowView[]
  /** Live C3 relay status of this computer's engine when available. */
  relay?: { configured: boolean; connected: boolean }
}

/** 1-click direct chat (DM) with an active contact. */
export interface ContactChatOutcome {
  botId: string
  groupId: string
  created: boolean
  pending: boolean
}

/** C2: one local Agent granted to a contact, with optional UTC daily run budget. */
export interface ContactAgentGrantView {
  agentId: string
  dailyRuns: number | null
  usedToday: number
}

export interface ContactGrantsView {
  contactId: string
  allowGroupInvites: boolean
  /** Their group invitations are accepted at once, without any Agent. Absent: the engine is too old for it. */
  joinGroups?: boolean
  agents: ContactAgentGrantView[]
  updatedAt: number
}

export interface ContactGrantsInput {
  allowGroupInvites: boolean
  /** Their group invitations are accepted at once, without any Agent. Absent: the engine is too old for it. */
  joinGroups?: boolean
  agents: Array<{ agentId: string; dailyRuns: number | null }>
}

/** C2: an Agent a contact has shared with this person over the signed contact link. */
export interface ContactPeerAgentView {
  agentId: string
  name: string
  description: string
  dailyRuns: number | null
  usedToday: number
  remainingToday: number | null
}

/** C2: answer from asking a contact's shared Agent over A2A 1.0 on the signed contact link. */
export interface ContactPeerAskOutcome {
  taskId: string
  conversationId: string
  status: string
  answer: string
  question: string | null
}

export type ContactGroupInviteStateView = "pending" | "accepted" | "declined" | "revoked" | "expired"
/** C4: a group or DM invitation delivered over the contact link (no invitation code crosses IPC). */
export interface ContactGroupInviteRowView {
  inviteId: string
  contactId: string
  contactName: string
  contactFingerprint: string
  direction: "in" | "out"
  kind: "group" | "dm"
  groupId: string
  groupName: string
  note: string | null
  state: ContactGroupInviteStateView
  expiresAt: number
  createdAt: number
  updatedAt: number
}

export interface ContactGroupInvitesView {
  supported: boolean
  reason: string | null
  invites: ContactGroupInviteRowView[]
}

export interface ContactGroupInviteAcceptOutcome {
  botId: string
  groupId: string
  joinSeq: number
  history: "from_join" | "all"
}

export type ContactCardStateView = "open" | "used" | "revoked" | "expired"
export interface ContactCardRow { inviteId: string; state: ContactCardStateView; expiresAt: number; note: string | null }
export interface ContactCardsView { supported: boolean; reason: string | null; cards: ContactCardRow[] }
/** A card just made: the page gets a handle; the card stays in the main process, which copies it. `yourFingerprint`: what the other person will see. */
export type ContactCardOutcome =
  | { status: "ready"; handle: string; yourFingerprint: string | null; inviteId: string; expiresAt: number }
  | { status: "no_public_origin"; reason: string }

export interface ContactPreviewView {
  handle: string
  name: string
  fingerprint: string
  note: string | null
  /** The card's address is on a private network: connecting needs the person's explicit yes. */
  privateAddress: boolean
  existing: ContactRowView | null
}
export type ContactPreviewOutcome = { status: "empty"; reason: string } | { status: "ready"; preview: ContactPreviewView }
