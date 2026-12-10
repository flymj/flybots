// Contacts with people on other computers (C1, docs/design/2026-12-10-p2p-contacts.md): what crosses between the chat window and the main
// process. Names, fingerprints, states, times, notes and opaque handles. A contact card (it holds a one-time secret), an engine id, a key, an
// origin or a certificate pin never appears here: the card stays in the main process, which copies it to the clipboard itself.

export const CONTACT_HANDLE = /^[A-Za-z0-9_-]{8,64}$/u
/** A contact card as the engine writes it (`vxc1_…`): one opaque string, never more than this. */
export const CONTACT_CODE = /^vxc1_[!-~]{8,3000}$/u
/** This computer's id of one contact (`ct_…`): local and opaque; it names nobody. */
export const CONTACT_ID = /^ct_[A-Za-z0-9_-]{22}$/u
export const CONTACT_INVITE_ID = /^ci_[A-Za-z0-9_-]{16}$/u
export const CONTACT_DAYS = { min: 1, max: 30, default: 7 } as const
export const CONTACT_NOTE_MAX = 280

export const NO_CONTACTS_ENGINE = "This VoxLoom is too old for contacts. Update it (in Settings, Check for updates) to add people from other computers."
/** Why this computer cannot hand out a contact card: its VoxLoom has no public address. The exact switch: Network, "Share Agents over A2A". */
export const NO_CONTACT_ORIGIN = "This computer cannot hand out a contact card yet: its VoxLoom has no address other people's computers can reach. In Network → A2A sharing, turn on “Enable A2A LAN sharing”, press Save A2A sharing, then Restart VoxLoom. You can still add someone else with their card."
export const CONTACT_NOTE = "A contact can see your name and your computer's fingerprint, nothing else yet. Removing a contact ends it on both computers."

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
  not_found: "That contact is not here any more.",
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
}
export interface ContactsView {
  supported: boolean
  reason: string | null
  /** This computer's own fingerprint (its VoxLoom's engine key), to read to the other person; null when the engine does not say. */
  yourFingerprint: string | null
  contacts: ContactRowView[]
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
