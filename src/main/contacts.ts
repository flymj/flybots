// Contacts with people on other computers (C1, docs/design/2026-12-10-p2p-contacts.md) in the main process. Electron-free and injectable.
//
// Contacts live on the person's own engine (their account's server, else this computer's): it holds the cards, the requests and the contacts, and
// talks to the other person's engine itself. What never leaves this process: a contact card (it holds a one-time secret: a capability, kept here under a short-
// lived handle and copied to the clipboard here, exactly like a group invitation), and anything the engine knows about the other computer
// beyond its name and fingerprint.
import { randomBytes } from "node:crypto"
import { AgentApiError, type AgentBackend, type ContactGrantsView as SdkContactGrantsView, type ContactGroupInviteView as SdkContactGroupInviteView, type ContactPeerAgentView as SdkContactPeerAgentView, type ContactView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend } from "../../vendor/voxloom-agent-client/src/a2a.ts"
import { conformA2aBackend, conformA2aFetch } from "../shared/a2a-protocol.ts"
import { fingerprintOf } from "../shared/group-people.ts"
import {
  CONTACT_CODE, CONTACT_DAYS, CONTACT_HANDLE, BAD_FRIEND_ADDRESS, CONTACT_NOTE_MAX, CONTACT_REFUSALS, NO_CONTACT_ORIGIN, NO_CONTACT_REQUESTS, NO_CONTACTS_ENGINE, OLD_FRIEND_SERVER,
  type ContactCardOutcome, type ContactCardsView, type ContactChatOutcome, type ContactGrantsInput, type ContactGrantsView,
  type ContactGroupInviteAcceptOutcome, type ContactGroupInviteRowView, type ContactGroupInviteStateView, type ContactGroupInvitesView,
  type ContactPeerAgentView, type ContactPeerAskOutcome, type ContactPreviewOutcome, type ContactRowView, type ContactsView, type ContactStateView,
} from "../shared/contacts.ts"
import { parseFriendAddress } from "../shared/friends.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ClipboardLike } from "./desktop.ts"
import { line, seqOf } from "./project.ts"
import { systemClock, type Clock } from "./sidecar.ts"

const HANDLE_TTL_MS = 10 * 60_000
const MAX_HELD = 8
const DECLINED_SHOWN_MS = 7 * 86_400_000
const GONE = "That contact card is no longer held here. Make a new one, or copy theirs again."
const STATES: readonly ContactStateView[] = ["pending_in", "pending_out", "active", "declined", "removed"]

export interface ContactsConfirm {
  /** Native, never the page: ending a contact cannot be undone from this side alone (the other person has to agree again). */
  removeContact?(input: { name: string; state: ContactStateView }): Promise<boolean>
}

export interface ContactsOptions {
  registry: Pick<BackendRegistry, "call" | "features">
  clipboard: ClipboardLike & { writeText?(text: string): Promise<void> | void }
  confirm?: ContactsConfirm
  clock?: Clock
  newHandle?: () => string
  /** The person's account on that engine (used when resolving C2 grant ownerAccountId). */
  ownAccount?: () => string | null
  /** The bot whose engine holds this person's contacts: their account's, or this computer's. */
  home(): string
}

interface Held { code: string; kind: "card" | "preview"; allowPrivate: boolean; timer: unknown; expiresAt: number }

/** An engine's refusal in the app's words; anything else keeps its own message. */
export function contactError(error: unknown): unknown {
  if (!(error instanceof AgentApiError)) return error
  const code = error.toolCode
  return code !== undefined && CONTACT_REFUSALS[code] !== undefined ? new AgentApiError(error.code, CONTACT_REFUSALS[code]!, error.status, code) : error
}

/**
 * What a person has to see: who is or may become a friend, and who just declined. A friendship that ended is over on both sides and leaves no
 * entry; a declined request goes after a week, or once the same person is asked again.
 */
export function currentContacts(rows: ContactRowView[], now: number): ContactRowView[] {
  const person = (row: ContactRowView): string => `${row.fingerprint} ${row.name}`
  return rows.filter((row, index) => row.state !== "removed" && (row.state !== "declined" || (row.endedBy === "them" && now - row.updatedAt < DECLINED_SHOWN_MS
    && !rows.some((other, at) => at !== index && other.state !== "removed" && person(other) === person(row) && (other.updatedAt > row.updatedAt || (other.updatedAt === row.updatedAt && at < index))))))
}

/** One contact as the page may see it. */
export function contactRow(view: ContactView): ContactRowView {
  const dmGroupId = typeof view.dmGroupId === "string" && view.dmGroupId !== "" ? view.dmGroupId : undefined
  return {
    contactId: typeof view.contactId === "string" ? view.contactId : "",
    state: STATES.includes(view.state as ContactStateView) ? view.state as ContactStateView : "removed",
    name: line(view.peer?.displayName, 80, "Someone"),
    fingerprint: fingerprintOf(view.peer?.engineFingerprint ?? ""),
    note: typeof view.note === "string" ? line(view.note, CONTACT_NOTE_MAX) || null : null,
    endedBy: view.endedBy === "you" || view.endedBy === "them" ? view.endedBy : null,
    noticePending: view.noticePending === true,
    updatedAt: seqOf(view.updatedAt),
    ...(dmGroupId === undefined ? {} : { dmGroupId }),
  }
}

const INVITE_STATES: readonly ContactGroupInviteStateView[] = ["pending", "accepted", "declined", "revoked", "expired"]

function projectGrants(raw: SdkContactGrantsView): ContactGrantsView {
  return {
    contactId: typeof raw.contactId === "string" ? raw.contactId : "",
    allowGroupInvites: raw.allowGroupInvites === true,
    ...(typeof raw.joinGroups === "boolean" ? { joinGroups: raw.joinGroups } : {}),
    agents: (Array.isArray(raw.agents) ? raw.agents : []).slice(0, 64).map((entry) => ({
      agentId: line(entry.agent?.agentId, 128),
      dailyRuns: typeof entry.dailyRuns === "number" && Number.isFinite(entry.dailyRuns) ? Math.max(0, Math.floor(entry.dailyRuns)) : null,
      usedToday: seqOf(entry.usedToday),
    })).filter((entry) => entry.agentId !== ""),
    updatedAt: seqOf(raw.updatedAt),
  }
}

function projectPeerAgent(raw: SdkContactPeerAgentView): ContactPeerAgentView {
  const dailyRuns = typeof raw.dailyRuns === "number" && Number.isFinite(raw.dailyRuns) ? Math.max(0, Math.floor(raw.dailyRuns)) : null
  const usedToday = seqOf(raw.usedToday)
  return {
    agentId: line(raw.agentId, 128),
    name: line(raw.name, 80, raw.agentId),
    description: line(raw.description, 400),
    dailyRuns,
    usedToday,
    remainingToday: dailyRuns === null ? null : Math.max(0, dailyRuns - usedToday),
  }
}

function projectGroupInvite(raw: SdkContactGroupInviteView): ContactGroupInviteRowView {
  return {
    inviteId: typeof raw.inviteId === "string" ? raw.inviteId : "",
    contactId: typeof raw.contactId === "string" ? raw.contactId : "",
    contactName: line(raw.peer?.displayName, 80, "Someone"),
    contactFingerprint: fingerprintOf(raw.peer?.engineFingerprint ?? ""),
    direction: raw.direction === "in" ? "in" : "out",
    kind: raw.kind === "dm" ? "dm" : "group",
    groupId: typeof raw.groupId === "string" ? raw.groupId : "",
    groupName: line(raw.groupName, 80, "Group"),
    note: typeof raw.note === "string" ? line(raw.note, CONTACT_NOTE_MAX) || null : null,
    state: INVITE_STATES.includes(raw.state as ContactGroupInviteStateView) ? raw.state as ContactGroupInviteStateView : "expired",
    expiresAt: seqOf(raw.expiresAt),
    createdAt: seqOf(raw.createdAt),
    updatedAt: seqOf(raw.updatedAt),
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

  #yours: { home: string; value: string | null; relay: { configured: boolean; connected: boolean } | undefined; at: number } | null = null

  /**
   * This computer's fingerprint (and live relay status when reported), from its VoxLoom's engine identity. Kept for a minute only:
   * a restart of VoxLoom on another data directory (Settings) is another engine with another key, and the panel must never show a stale one.
   */
  async #engineSnapshot(): Promise<{ fingerprint: string | null; relay: { configured: boolean; connected: boolean } | undefined }> {
    const now = this.#clock.now()
    const home = this.#o.home()
    if (this.#yours !== null && this.#yours.home === home && now - this.#yours.at < 60_000) return { fingerprint: this.#yours.value, relay: this.#yours.relay }
    let value: string | null = null
    let relay: { configured: boolean; connected: boolean } | undefined
    try {
      const meta = await this.#o.registry.call(this.#o.home(), (backend) => backend.meta())
      const raw = meta.engine?.fingerprint
      value = typeof raw === "string" && raw !== "" ? fingerprintOf(raw) : null
      if (meta.engine?.relay !== undefined) {
        relay = { configured: meta.engine.relay.configured === true, connected: meta.engine.relay.connected === true }
      }
    } catch { value = null; relay = undefined }
    this.#yours = { home, value, relay, at: now }
    return { fingerprint: value, relay }
  }

  async #yourFingerprint(): Promise<string | null> {
    return (await this.#engineSnapshot()).fingerprint
  }

  async #supported(): Promise<boolean> {
    try { return (await this.#o.registry.features(this.#o.home())).contacts === true } catch { return false }
  }

  async #call<T>(fn: (backend: AgentBackend) => Promise<T> | undefined): Promise<T> {
    try {
      return await this.#o.registry.call(this.#o.home(), async (backend) => {
        if (!(await this.#supported())) throw new AgentApiError("unsupported", NO_CONTACTS_ENGINE, 0)
        const pending = fn(backend)
        if (pending === undefined) throw new AgentApiError("unsupported", NO_CONTACTS_ENGINE, 0)
        return await pending
      })
    } catch (error) { throw contactError(error) }
  }

  // ---------------------------------------------------------------- the list

  async list(): Promise<ContactsView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, homeBotId: this.#o.home(), yourFingerprint: null, contacts: [] }
    const rows = await this.#call((backend) => backend.listContacts?.())
    const snap = await this.#engineSnapshot()
    return { supported: true, reason: null, homeBotId: this.#o.home(), yourFingerprint: snap.fingerprint, ...(snap.relay === undefined ? {} : { relay: snap.relay }), contacts: currentContacts(rows.map(contactRow), this.#clock.now()).filter((row) => row.contactId !== "").slice(0, 500) }
  }

  /** Asks the other computers now (requests sent, contacts that cannot tell this one about a change), then answers the list. */
  async sync(): Promise<ContactsView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, homeBotId: this.#o.home(), yourFingerprint: null, contacts: [] }
    const rows = await this.#call((backend) => backend.syncContacts?.())
    const snap = await this.#engineSnapshot()
    return { supported: true, reason: null, homeBotId: this.#o.home(), yourFingerprint: snap.fingerprint, ...(snap.relay === undefined ? {} : { relay: snap.relay }), contacts: currentContacts(rows.map(contactRow), this.#clock.now()).filter((row) => row.contactId !== "").slice(0, 500) }
  }

  /** Asks somebody on an account server by `username@address`. This computer's engine goes there, so it needs no address of its own. */
  async request(address: string, note?: string): Promise<ContactsView> {
    await this.requestRow(address, note)
    return await this.list()
  }

  /** The same, and answers only the request it made. */
  async requestRow(address: string, note?: string): Promise<ContactRowView> {
    const to = parseFriendAddress(address)
    if (to === null) throw new AgentApiError("invalid_request", BAD_FRIEND_ADDRESS, 0)
    if ((await this.#o.registry.features(this.#o.home())).contactRequests !== true) throw new AgentApiError("unsupported", NO_CONTACT_REQUESTS, 0)
    try { return contactRow(await this.#call((backend) => backend.requestContact?.({ ...to, ...(note === undefined || note === "" ? {} : { note }) }))) } catch (error) {
      if (!(error instanceof AgentApiError)) throw error
      if (error.toolCode === "own_code") throw new AgentApiError(error.code, CONTACT_REFUSALS.own_server!, error.status, "own_server")
      if (error.toolCode === "peer_unsupported") throw new AgentApiError(error.code, OLD_FRIEND_SERVER, error.status, error.toolCode)
      throw error
    }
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

  /** Makes a contact card on this computer's VoxLoom. Defaults to reusable + instant mutual friend until rotated or revoked. */
  async createCard(input: { note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }): Promise<ContactCardOutcome> {
    const reusable = input.reusable !== false
    const days = input.expiresInDays ?? (reusable ? undefined : CONTACT_DAYS.default)
    try {
      const made = await this.#call((backend) => backend.createContactInvite?.({
        ...(input.note === undefined || input.note === "" ? {} : { note: input.note }),
        ...(days === undefined ? {} : { expiresInDays: days }),
        ...(reusable ? { reusable: true, friend: true } : {}),
        ...(input.rotate === true ? { rotate: true } : {}),
      }))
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
    if (code.startsWith("vxa1_")) throw new AgentApiError("invalid_request", "这是一张 Agent 名片，请到「网络 → 导入 Agent」里添加。", 0, "invalid_code")
    if (code.startsWith("vxgi1_")) throw new AgentApiError("invalid_request", "这是一张团队名片，请到「群聊 → 加入团队」里添加。", 0, "invalid_code")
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

  // ---------------------------------------------------------------- 1-click DM

  /** Opens or creates the 1:1 direct-chat group with an active contact. */
  async openChat(contactId: string): Promise<ContactChatOutcome> {
    const result = await this.#call((backend) => backend.openContactChat?.(contactId))
    return {
      botId: this.#o.home(),
      groupId: result.groupId,
      created: result.created === true,
      pending: result.pending === true,
    }
  }

  // ---------------------------------------------------------------- C2 grants & peer Agents

  async grants(contactId: string): Promise<ContactGrantsView> {
    return projectGrants(await this.#call((backend) => backend.contactGrants?.(contactId)))
  }

  async setGrants(contactId: string, input: ContactGrantsInput): Promise<ContactGrantsView> {
    return projectGrants(await this.#call(async (backend) => {
      if (backend.setContactGrants === undefined) throw new AgentApiError("unsupported", NO_CONTACTS_ENGINE, 0)
      let ownerAccountId = this.#o.ownAccount?.() ?? null
      const agentOwners = new Map<string, string>()
      if (ownerAccountId === null && input.agents.length > 0 && typeof backend.agents === "function") {
        try {
          for (const row of await backend.agents()) {
            if (row.kind === "local" || row.kind === undefined) agentOwners.set(row.agentId, row.ownerAccountId)
          }
          ownerAccountId = agentOwners.values().next().value ?? null
        } catch { /* fall back to empty */ }
      }
      return await backend.setContactGrants(contactId, {
        allowGroupInvites: input.allowGroupInvites,
        ...(input.joinGroups === undefined ? {} : { joinGroups: input.joinGroups }),
        agents: input.agents.map((entry) => ({
          ownerAccountId: agentOwners.get(entry.agentId) ?? ownerAccountId ?? "",
          agentId: entry.agentId,
          dailyRuns: entry.dailyRuns,
        })),
      })
    }))
  }

  async peerAgents(contactId: string): Promise<ContactPeerAgentView[]> {
    const rows = await this.#call((backend) => backend.contactPeerAgents?.(contactId))
    return rows.slice(0, 128).map(projectPeerAgent).filter((row) => row.agentId !== "")
  }

  /** Calls a contact's shared Agent over A2A 1.0 carried inside the signed contact link (never exposes peer origin/key). */
  async askPeerAgent(contactId: string, agentId: string, input: { message: string; conversationId?: string }): Promise<ContactPeerAskOutcome> {
    const conversationId = input.conversationId ?? `c2-${randomBytes(6).toString("hex")}`
    const card = await this.#call((backend) => backend.contactPeerAgentCard?.(contactId, agentId))
    const rpcFetch: typeof fetch = (async (_url, init) => {
      const rawBody = typeof init?.body === "string" ? init.body : "{}"
      let parsedBody: Record<string, unknown> = {}
      try {
        const raw = JSON.parse(rawBody) as unknown
        if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) parsedBody = raw as Record<string, unknown>
      } catch { parsedBody = {} }
      return await this.#call((backend) => backend.contactPeerAgentRpc?.(contactId, agentId, parsedBody, init?.signal ? { signal: init.signal } : undefined))
    }) as typeof fetch
    const peer = conformA2aBackend(createA2aBackend({
      agentUrl: `https://contact.invalid/a2a/agents/${encodeURIComponent(agentId)}`,
      card,
      fetch: conformA2aFetch(rpcFetch, { card }) as typeof fetch,
      pollIntervalMs: 200,
    }))
    try {
      const started = await peer.startRun({
        agent: { ownerAccountId: "contact.invalid", agentId },
        input: input.message,
        conversation: conversationId,
      })
      let final = started
      let lastCommitted = started.result?.text ?? ""
      let lastQuestion = started.question
      const settled = (status: string): boolean => status === "completed" || status === "failed" || status === "cancelled" || status === "waiting_for_input"
      if (!settled(started.status)) {
        for await (const logged of peer.events(started.taskId, { signal: AbortSignal.timeout(120_000) })) {
          if (logged.event.kind === "body.commit" && typeof logged.event.text === "string" && logged.event.text !== "") lastCommitted = logged.event.text
          if (logged.event.kind === "question" && typeof logged.event.text === "string") lastQuestion = logged.event.text
        }
        final = await peer.getRun(started.taskId).catch(() => started)
      }
      return {
        taskId: final.taskId,
        conversationId,
        status: final.status,
        answer: final.result?.text || lastCommitted || "",
        question: final.question ?? lastQuestion ?? null,
      }
    } catch (error) {
      throw contactError(error)
    }
  }

  // ---------------------------------------------------------------- C4 contact group invitations

  async inviteToGroup(contactId: string, input: { groupId: string; note?: string; expiresInDays?: number }): Promise<ContactGroupInviteRowView> {
    const raw = await this.#call((backend) => backend.inviteContactToGroup?.(contactId, {
      groupId: input.groupId,
      ...(input.note === undefined || input.note === "" ? {} : { note: input.note }),
      expiresInDays: input.expiresInDays ?? CONTACT_DAYS.default,
    }))
    return projectGroupInvite(raw)
  }

  async groupInvites(): Promise<ContactGroupInvitesView> {
    if (!(await this.#supported())) return { supported: false, reason: NO_CONTACTS_ENGINE, invites: [] }
    const rows = await this.#call((backend) => backend.contactGroupInvites?.())
    return {
      supported: true,
      reason: null,
      invites: rows.slice(0, 200).map(projectGroupInvite).filter((row) => row.inviteId !== ""),
    }
  }

  async acceptGroupInvite(inviteId: string, input: { agents: AgentTarget[]; asHumanOnly: boolean }): Promise<ContactGroupInviteAcceptOutcome> {
    const result = await this.#call((backend) => backend.acceptContactGroupInvite?.(inviteId, input))
    return {
      botId: this.#o.home(),
      groupId: result.groupId,
      joinSeq: seqOf(result.joinSeq),
      history: result.history === "all" ? "all" : "from_join",
    }
  }

  async declineGroupInvite(inviteId: string): Promise<ContactGroupInvitesView> {
    await this.#call((backend) => backend.declineContactGroupInvite?.(inviteId))
    return await this.groupInvites()
  }
}
