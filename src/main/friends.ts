// Friends by username in the main process. The account server knows who asked whom; the friendship itself is a contact between the two people's
// own engines, which reach each other through that server's relay. So asking and accepting are calls to both: the server, and the engine that
// holds this person's contacts. Contact cards pass through here and never reach a page. Electron-free and injectable.
import { AgentApiError, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { FRIEND_NAME_MAX, FRIEND_NOTE_MAX, FRIEND_REFUSALS, friendAddress, NO_FRIEND_PLACE, type FriendAsked, type FriendPlace, type FriendRequestRow, type FriendsView } from "../shared/friends.ts"
import type { AccountService } from "./account.ts"
import type { BackendRegistry } from "./backends.ts"
import { contactError } from "./contacts.ts"
import { line, seqOf } from "./project.ts"
import { systemClock, type Clock } from "./sidecar.ts"

const CHECK_MS = 20_000
/** The server forgets an engine that has not been seen for long, and this computer's engine may have been replaced. */
const REGISTER_AGAIN_MS = 10 * 60_000
/** As long as the server keeps a request. */
const CARD_DAYS = 30
const MAX_ACCEPTED = 100
const TOO_OLD = "引擎版本较旧，还不能按用户名加好友。请更新 Flybots。"

export interface FriendsOptions {
  /** Writes to the clipboard. */
  copy?(text: string): Promise<void> | void
  registry: Pick<BackendRegistry, "call" | "features">
  /** The engine that holds this person's contacts: their account's, or this computer's. */
  home(): string
  /** How that engine is shown when it is itself the server people are found on. */
  homeName(): { name: string; username: string | null }
  visit: Pick<AccountService, "current">
  /** Requests accepted here that still have to be connected. Another computer of the same person must not connect them to its own engine. */
  accepted: { get(): readonly string[]; set(ids: readonly string[]): void }
  onChange?(): void
  clock?: Clock
  checkMs?: number
}

export function friendError(error: unknown): unknown {
  if (!(error instanceof AgentApiError) || error.toolCode === undefined) return error
  const words = FRIEND_REFUSALS[error.toolCode]
  return words === undefined ? contactError(error) : new AgentApiError(error.code, words, error.status, error.toolCode)
}

type SdkFriends = Awaited<ReturnType<NonNullable<AgentBackend["friends"]>>>

const rowsOf = (botId: string, view: SdkFriends): FriendRequestRow[] => view.requests.slice(0, 200).map((request) => ({
  botId, requestId: request.requestId, direction: request.direction === "in" ? "in" : "out", name: line(request.name, FRIEND_NAME_MAX, "?"),
  state: request.state === "accepted" ? "connecting" : "pending", note: request.note === undefined ? null : line(request.note, FRIEND_NOTE_MAX) || null, createdAt: seqOf(request.createdAt),
}))

export class Friends {
  readonly #o: FriendsOptions
  readonly #clock: Clock
  readonly #connecting = new Map<string, Promise<void>>()
  #timer: ReturnType<typeof setInterval> | undefined
  #checking: Promise<void> | null = null
  /** The engine that was introduced to the server, and when; the engine alone once it was told that there is no server any more. */
  #linked: { key: string; at: number } | null = null

  constructor(options: FriendsOptions) { this.#o = options; this.#clock = options.clock ?? systemClock }

  start(): void { this.#timer ??= setInterval(() => { void this.check() }, this.#o.checkMs ?? CHECK_MS); this.#timer.unref?.(); void this.check() }
  stop(): void { clearInterval(this.#timer); this.#timer = undefined }

  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T> | undefined): Promise<T> {
    try {
      return await this.#o.registry.call(botId, async (backend) => {
        const pending = fn(backend)
        if (pending === undefined) throw new AgentApiError("unsupported", TOO_OLD, 0)
        return await pending
      })
    } catch (error) { throw friendError(error) }
  }

  /** The servers this person can be found on: their own engine when it takes sign-ins, and the one they signed in to for its teams. */
  async #places(): Promise<{ botId: string; name: string; username: string | null }[]> {
    const home = this.#o.home(), record = this.#o.visit.current?.record
    const own = (await this.#o.registry.features(home).catch(() => null))?.friends === true
    return [...(own ? [{ botId: home, ...this.#o.homeName() }] : []), ...(record === undefined ? [] : [{ botId: record.id, name: record.name, username: record.username }])]
  }
  async #place(botId: string): Promise<string> {
    if (!(await this.#places()).some((place) => place.botId === botId)) throw new AgentApiError("not_found", "这台服务器已经断开了。", 404)
    return botId
  }

  /** Introduces the person's own engine to the server they are signed in to, whose relay then carries what their friends send. */
  async #link(botId: string): Promise<void> {
    const home = this.#o.home()
    if (botId === home) return
    const key = `${home} ${botId}`
    if (this.#linked?.key === key && this.#clock.now() - this.#linked.at < REGISTER_AGAIN_MS) return
    if ((await this.#o.registry.features(home)).friendLink !== true) throw new AgentApiError("unavailable", FRIEND_REFUSALS.link_unavailable!, 0)
    const { relayUrl, name } = await this.#call(botId, (backend) => backend.friends?.())
    const { engine } = await this.#call(home, (backend) => backend.setFriendLink?.({ relayUrl, name }))
    if (engine === null) throw new AgentApiError("unavailable", FRIEND_REFUSALS.link_unavailable!, 0)
    await this.#call(botId, (backend) => backend.registerFriendEngine?.(engine))
    this.#linked = { key, at: this.#clock.now() }
  }

  /** Keeps the introduction fresh and connects accepted friends whose computer was off. */
  check(): Promise<void> { return this.#checking ??= this.#check().catch(() => undefined).finally(() => { this.#checking = null }) }
  async #check(): Promise<void> {
    const visit = this.#o.visit.current
    if (visit === undefined) {
      const home = this.#o.home()
      if (this.#linked?.key !== home && (await this.#o.registry.features(home).catch(() => null))?.friendLink === true) {
        await this.#o.registry.call(home, async (backend) => { if ((await backend.friendLink?.())?.link != null) await backend.setFriendLink?.(null) })
        this.#linked = { key: home, at: this.#clock.now() }
      }
    } else if (visit.token !== null) await this.#link(visit.record.id).catch(() => undefined)
    if (this.#o.accepted.get().length === 0) return
    for (const { botId } of await this.#places()) {
      const view = await this.#call(botId, (backend) => backend.friends?.()).catch(() => null)
      if (view === null) continue
      const ready = view.requests.filter((request) => request.direction === "in" && request.state === "accepted" && this.#o.accepted.get().includes(request.requestId))
      await Promise.all(ready.map((request) => this.#connect(botId, request.requestId).catch(() => undefined)))
    }
  }

  // ---------------------------------------------------------------- what the page sees

  async list(): Promise<FriendsView> {
    const read = await Promise.all((await this.#places()).map(async (place): Promise<{ place: FriendPlace; requests: FriendRequestRow[] }> => {
      try {
        const view = await this.#call(place.botId, (backend) => backend.friends?.())
        await this.#link(place.botId)
        return { place: { ...place, username: view.name || place.username, address: place.botId === this.#o.home() ? friendAddress(view.name, view.relayUrl) : null, problem: null, blocked: view.blocked.slice(0, 500).map((name) => line(name, FRIEND_NAME_MAX)).filter(Boolean) }, requests: rowsOf(place.botId, view) }
      } catch (error) { return { place: { ...place, address: null, problem: error instanceof AgentApiError ? error.message : "现在连不上。", blocked: [] }, requests: [] } }
    }))
    return { places: read.map((item) => item.place), reason: read.length === 0 ? NO_FRIEND_PLACE : null, requests: read.flatMap((item) => item.requests) }
  }

  async copyAddress(botId: string): Promise<null> {
    const address = (await this.list()).places.find((place) => place.botId === botId)?.address
    if (address == null || this.#o.copy === undefined) throw new AgentApiError("unavailable", "没能复制，请手动选中。", 0)
    await this.#o.copy(address)
    return null
  }

  /** Asks somebody by their exact username. When they had already asked, their request is accepted instead. */
  async ask(botId: string, input: { username: string; note?: string }): Promise<FriendAsked> {
    await this.#place(botId)
    await this.#link(botId)
    const home = this.#o.home()
    const made = await this.#call(home, (backend) => backend.createContactInvite?.({ friend: true, expiresInDays: CARD_DAYS }))
    const revoke = async (): Promise<void> => { await this.#call(home, (backend) => backend.revokeContactInvite?.(made.inviteId)).catch(() => undefined) }
    let crossed: string | null
    try { crossed = (await this.#call(botId, (backend) => backend.requestFriend?.({ username: input.username, card: made.code, ...(input.note === undefined ? {} : { note: input.note }) }))).crossed } catch (error) { await revoke(); throw error }
    if (crossed === null) return { ...await this.list(), outcome: "sent" }
    await revoke()
    return await this.accept(botId, crossed)
  }

  async accept(botId: string, requestId: string): Promise<FriendAsked> {
    await this.#place(botId)
    await this.#link(botId)
    this.#o.accepted.set([...this.#o.accepted.get().filter((id) => id !== requestId), requestId].slice(-MAX_ACCEPTED))
    let outcome: FriendAsked["outcome"] = "connected"
    // Their computer is off: agreed all the same, and `check` connects the two later.
    try { await this.#connect(botId, requestId) } catch (error) { if (!(error instanceof AgentApiError && error.code === "unavailable" && error.toolCode === "peer_unreachable")) { this.#forget(requestId); throw error } outcome = "connecting" }
    return { ...await this.list(), outcome }
  }
  #forget(requestId: string): void { this.#o.accepted.set(this.#o.accepted.get().filter((id) => id !== requestId)) }

  #connect(botId: string, requestId: string): Promise<void> {
    const running = this.#connecting.get(requestId)
    if (running !== undefined) return running
    const started = this.#connectNow(botId, requestId).finally(() => { this.#connecting.delete(requestId) })
    this.#connecting.set(requestId, started)
    return started
  }
  async #connectNow(botId: string, requestId: string): Promise<void> {
    const home = this.#o.home()
    const engineId = (await this.#call(home, (backend) => backend.meta())).engine?.id
    if (engineId === undefined) throw new AgentApiError("unsupported", TOO_OLD, 0)
    const { card } = await this.#call(botId, (backend) => backend.acceptFriend?.(requestId, engineId))
    try { await this.#call(home, (backend) => backend.connectContact?.(card, { friend: true, allowPrivate: true })) } catch (error) {
      // A card that will never work again would keep the request here for good.
      if (error instanceof AgentApiError && ["invite_expired", "invite_invalid", "invite_revoked", "invite_used", "invite_locked"].includes(error.toolCode ?? "")) {
        await this.#call(botId, (backend) => backend.removeFriendRequest?.(requestId)).catch(() => undefined)
        throw new AgentApiError("not_found", "这条申请已经失效。请让对方再加你一次，或者由你去加对方。", 404)
      }
      throw error
    }
    await this.#call(botId, (backend) => backend.finishFriend?.(requestId))
    this.#forget(requestId)
    this.#o.onChange?.()
  }

  /** Withdraws one's own request, or refuses somebody else's, who is not told. */
  async remove(botId: string, requestId: string): Promise<FriendsView> {
    await this.#place(botId)
    const own = (await this.#call(botId, (backend) => backend.friends?.())).requests.find((request) => request.requestId === requestId && request.direction === "out")
    await this.#call(botId, (backend) => backend.removeFriendRequest?.(requestId))
    if (own?.inviteId !== undefined) { const { inviteId } = own; await this.#call(this.#o.home(), (backend) => backend.revokeContactInvite?.(inviteId)).catch(() => undefined) }
    this.#forget(requestId)
    return await this.list()
  }

  async block(botId: string, username: string, on: boolean): Promise<FriendsView> {
    await this.#place(botId)
    await this.#call(botId, (backend) => on ? backend.blockFriend?.(username) : backend.unblockFriend?.(username))
    return await this.list()
  }
}
