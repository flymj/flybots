// Contacts with people on other computers (C1, docs/design/2026-12-10-p2p-contacts.md) in the main process. Electron-free and injectable.
//
// Contacts live on this computer's VoxLoom (the local engine): it holds the cards, the requests and the contacts, and talks to the other
// person's engine itself. What never leaves this process: a contact card (it holds a one-time secret: a capability, kept here under a short-
// lived handle and copied to the clipboard here, exactly like a group invitation), and anything the engine knows about the other computer
// beyond its name and fingerprint.
import { randomBytes } from "node:crypto"
import { AgentApiError, type AgentBackend, type ContactView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { fingerprintOf } from "../shared/group-people.ts"
import {
  CONTACT_CODE, CONTACT_DAYS, CONTACT_HANDLE, CONTACT_NOTE_MAX, CONTACT_REFUSALS, NO_CONTACT_ORIGIN, NO_CONTACTS_ENGINE,
  type ContactCardOutcome, type ContactCardsView, type ContactPreviewOutcome, type ContactRowView, type ContactsView, type ContactStateView,
} from "../shared/contacts.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ClipboardLike } from "./desktop.ts"
import { line, seqOf } from "./project.ts"
import { systemClock, type Clock } from "./sidecar.ts"

const HANDLE_TTL_MS = 10 * 60_000
const MAX_HELD = 8
const GONE = "That contact card is no longer held here. Make a new one, or copy theirs again."
const STATES: readonly ContactStateView[] = ["pending_in", "pending_out", "active", "declined", "removed"]

export interface ContactsConfirm {
  /** Native, never the page: ending a contact cannot be undone from this side alone (a new card is needed). */
  removeContact?(input: { name: string; state: ContactStateView }): Promise<boolean>
}

export interface ContactsOptions {
  registry: Pick<BackendRegistry, "call" | "features">
  clipboard: ClipboardLike & { writeText?(text: string): Promise<void> | void }
  confirm?: ContactsConfirm
  clock?: Clock
  newHandle?: () => string
  /** The bot whose engine holds this person's contacts (this computer's VoxLoom). */
  localBotId: string
}

interface Held { code: string; kind: "card" | "preview"; allowPrivate: boolean; timer: unknown; expiresAt: number }

/** An engine's refusal in the app's words; anything else keeps its own message. */
export function contactError(error: unknown): unknown {
  if (!(error instanceof AgentApiError)) return error
  const code = error.toolCode
  return code !== undefined && CONTACT_REFUSALS[code] !== undefined ? new AgentApiError(error.code, CONTACT_REFUSALS[code]!, error.status, code) : error
}

/** One contact as the page may see it. */
export function contactRow(view: ContactView): ContactRowView {
  return {
    contactId: typeof view.contactId === "string" ? view.contactId : "",
    state: STATES.includes(view.state as ContactStateView) ? view.state as ContactStateView : "removed",
    name: line(view.peer?.displayName, 80, "Someone"),
    fingerprint: fingerprintOf(view.peer?.engineFingerprint ?? ""),
    note: typeof view.note === "string" ? line(view.note, CONTACT_NOTE_MAX) || null : null,
    endedBy: view.endedBy === "you" || view.endedBy === "them" ? view.endedBy : null,
    noticePending: view.noticePending === true,
    updatedAt: seqOf(view.updatedAt),
  }
}

export class Contacts {
  readonly #o: ContactsOptions
  readonly #clock: Clock
  readonly #held = new Map<string, Held>()
  readonly #newHandle: () => string

  constructor(options: ContactsOptions) {
    this.#o = options
    this.#clock = options.clock ?? systemClock
    this.#newHandle = options.newHandle ?? (() => randomBytes(12).toString("base64url"))
  }

  dispose(): void { for (const held of this.#held.values()) this.#clock.clearTimeout(held.timer); this.#held.clear() }

  #hold(entry: Omit<Held, "timer" | "expiresAt">): string {
    if (this.#held.size >= MAX_HELD) {
      const oldest = [...this.#held.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0]
      if (oldest !== undefined) { this.#clock.clearTimeout(oldest[1].timer); this.#held.delete(oldest[0]) }
    }
    const handle = this.#newHandle()
    const timer = this.#clock.setTimeout(() => { this.#held.delete(handle) }, HANDLE_TTL_MS)
    ;(timer as { unref?: () => void } | null)?.unref?.()
    this.#held.set(handle, { ...entry, timer, expiresAt: this.#clock.now() + HANDLE_TTL_MS })
    return handle
  }

  #take(handle: string, kind: Held["kind"]): Held {
    const held = CONTACT_HANDLE.test(handle) ? this.#held.get(handle) : undefined
    if (held === undefined || held.kind !== kind) throw new AgentApiError("not_found", GONE, 404)
    return held
  }

  #yours: { value: string | null; at: number } | null = null

  /**
   * This computer's fingerprint, from its VoxLoom's engine identity. Kept for a minute only: a restart of VoxLoom on another data directory
   * (Settings) is another engine with another key, and the panel must never show a stale one.
   */
  async #yourFingerprint(): Promise<string | null> {
    const now = this.#clock.now()
    if (this.#yours !== null && now - this.#yours.at < 60_000) return this.#yours.value
    let value: string | null = null
    try {
      const meta = await this.#o.registry.call(this.#o.localBotId, (backend) => backend.meta())
      const raw = meta.engine?.fingerprint
      value = typeof raw === "string" && raw !== "" ? fingerprintOf(raw) : null
    } catch { value = null }
    this.#yours = { value, at: now }
    return value
  }

  async #supported(): Promise<boolean> {
    try { return (await this.#o.registry.features(this.#o.localBotId)).contacts === true } catch { return false }
  }

  async #call<T>(fn: (backend: AgentBackend) => Promise<T> | undefined): Promise<T> {
    try {
      return await this.#o.registry.call(this.#o.localBotId, async (backend) => {
        if (!(await this.#supported())) throw new AgentApiError("unsupported", NO_CONTACTS_ENGINE, 0)
        const pending = fn(backend)
        if (pending === undefined) throw new AgentApiError("unsupported", NO_CONTACTS_ENGINE, 0)
        return await pending
      })
    } catch (error) { throw contactError(error) }
  }

  // ---------------------------------------------------------------- the list

  async list(): Promise<ContactsView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, yourFingerprint: null, contacts: [] }
    const rows = await this.#call((backend) => backend.listContacts?.())
    return { supported: true, reason: null, yourFingerprint: await this.#yourFingerprint(), contacts: rows.slice(0, 500).map(contactRow).filter((row) => row.contactId !== "") }
  }

  /** Asks the other computers now (requests sent, contacts that cannot tell this one about a change), then answers the list. */
  async sync(): Promise<ContactsView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, yourFingerprint: null, contacts: [] }
    const rows = await this.#call((backend) => backend.syncContacts?.())
    return { supported: true, reason: null, yourFingerprint: await this.#yourFingerprint(), contacts: rows.slice(0, 500).map(contactRow).filter((row) => row.contactId !== "") }
  }

  async accept(contactId: string): Promise<ContactsView> {
    await this.#call((backend) => backend.acceptContact?.(contactId))
    return await this.list()
  }

  async decline(contactId: string): Promise<ContactsView> {
    await this.#call((backend) => backend.declineContact?.(contactId))
    return await this.list()
  }

  /** Ends a contact or withdraws a request, after the native confirmation (when the desktop offers one). */
  async remove(contactId: string): Promise<ContactsView | { cancelled: true }> {
    const current = await this.#call((backend) => backend.getContact?.(contactId))
    const row = contactRow(current)
    if (this.#o.confirm?.removeContact !== undefined && !(await this.#o.confirm.removeContact({ name: row.name, state: row.state }))) return { cancelled: true }
    await this.#call((backend) => backend.removeContact?.(contactId))
    return await this.list()
  }

  // ---------------------------------------------------------------- my card

  /** Makes a contact card on this computer's VoxLoom. The card stays here; the page gets a handle and a fingerprint to recognise it by. */
  async createCard(input: { note?: string; expiresInDays?: number }): Promise<ContactCardOutcome> {
    const days = input.expiresInDays ?? CONTACT_DAYS.default
    try {
      const made = await this.#call((backend) => backend.createContactInvite?.({ ...(input.note === undefined || input.note === "" ? {} : { note: input.note }), expiresInDays: days }))
      if (!CONTACT_CODE.test(made.code)) throw new AgentApiError("internal_error", "The engine answered with a contact card this app cannot read.", 0)
      const handle = this.#hold({ code: made.code, kind: "card", allowPrivate: false })
      return { status: "ready", handle, yourFingerprint: await this.#yourFingerprint(), inviteId: made.inviteId, expiresAt: seqOf(made.expiresAt) }
    } catch (error) {
      if (error instanceof AgentApiError && error.toolCode === "no_public_origin") return { status: "no_public_origin", reason: NO_CONTACT_ORIGIN }
      throw error
    }
  }

  /** Writes the card to the clipboard (here, never through the page). */
  async copyCard(handle: string): Promise<null> {
    const held = this.#take(handle, "card")
    if (this.#o.clipboard.writeText === undefined) throw new AgentApiError("unavailable", "Copying needs the desktop app.", 0)
    await this.#o.clipboard.writeText(held.code)
    return null
  }

  /** The card or preview is done with (the dialog closed): it is dropped here. */
  discard(handle: string): null {
    const held = this.#held.get(handle)
    if (held !== undefined) { this.#clock.clearTimeout(held.timer); this.#held.delete(handle) }
    return null
  }

  async cards(): Promise<ContactCardsView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, cards: [] }
    const rows = await this.#call((backend) => backend.contactInvites?.())
    const now = this.#clock.now()
    return {
      supported: true, reason: null,
      cards: rows.slice(0, 40).map((row) => ({
        inviteId: row.inviteId, expiresAt: seqOf(row.expiresAt), note: typeof row.note === "string" ? line(row.note, CONTACT_NOTE_MAX) || null : null,
        state: row.state === "open" && (row.expired === true || seqOf(row.expiresAt) <= now) ? "expired" as const : row.state === "used" || row.state === "revoked" ? row.state : "open" as const,
      })),
    }
  }

  async revokeCard(inviteId: string): Promise<ContactCardsView> {
    await this.#call((backend) => backend.revokeContactInvite?.(inviteId))
    return await this.cards()
  }

  // ---------------------------------------------------------------- someone else's card

  /** Reads the card (from the clipboard on this button press, or as typed); this computer's VoxLoom reads it. Nothing is sent. */
  async preview(source: { mode: "clipboard" } | { mode: "text"; code: string }): Promise<ContactPreviewOutcome> {
    const raw = source.mode === "clipboard" ? await this.#o.clipboard.readText() : source.code
    const code = raw.trim().replace(/\s+/gu, "")
    if (code === "") return { status: "empty", reason: source.mode === "clipboard" ? "The clipboard is empty. Copy the contact card first, then press the button again." : "Paste or type the contact card first." }
    if (!CONTACT_CODE.test(code)) throw new AgentApiError("invalid_request", CONTACT_REFUSALS.invalid_code!, 0, "invalid_code")
    const preview = await this.#call((backend) => backend.previewContactCard?.(code))
    const handle = this.#hold({ code, kind: "preview", allowPrivate: preview.privateAddress === true })
    return {
      status: "ready",
      preview: {
        handle, name: line(preview.peer?.displayName, 80, "Someone"), fingerprint: fingerprintOf(preview.peer?.engineFingerprint ?? ""),
        note: typeof preview.note === "string" ? line(preview.note, CONTACT_NOTE_MAX) || null : null,
        privateAddress: preview.privateAddress === true, existing: preview.existing === null || preview.existing === undefined ? null : contactRow(preview.existing),
      },
    }
  }

  /**
   * Sends the request. A card on a private network needs `allowPrivate: true`, which the page sends only after the person said yes to the
   * sentence that names it; the card is dropped here either way.
   */
  async connect(handle: string, options: { allowPrivate: boolean }): Promise<ContactsView> {
    const held = this.#take(handle, "preview")
    if (held.allowPrivate && !options.allowPrivate) throw new AgentApiError("invalid_request", CONTACT_REFUSALS.private_address!, 0, "private_address")
    try {
      await this.#call((backend) => backend.connectContact?.(held.code, options.allowPrivate ? { allowPrivate: true } : {}))
    } catch (error) {
      // The other computer may be back in a moment: keep the card for one more try. Any other refusal is final for this card.
      if (!(error instanceof AgentApiError && error.code === "unavailable")) this.discard(handle)
      throw error
    }
    this.discard(handle)
    return await this.list()
  }
}
