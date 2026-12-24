// What an Agent asks of this person's friends (VoxLoom `capabilities.friendAsks`): "add ann as a friend" in a conversation. The engine the Agent
// runs on does not know where the person's friends are, so it asks this app, which does the same as its own windows for friends and contacts.
// The person has already approved it there. Electron-free and injectable.
import { AgentApiError, type FriendAsk, type FriendAskAnswer } from "../../vendor/voxloom-agent-client/src/index.ts"
import { parseFriendAddress } from "../shared/friends.ts"
import type { BackendRegistry } from "./backends.ts"
import type { Contacts } from "./contacts.ts"
import type { Friends } from "./friends.ts"

export interface FriendDeskOptions {
  registry: Pick<BackendRegistry, "call">
  friends: Pick<Friends, "accept" | "ask" | "list" | "remove">
  contacts: Pick<Contacts, "accept" | "decline" | "list" | "requestRow">
  /** The engine that holds this person's contacts, and this computer's own. No other engine may read or change who their friends are. */
  home(): string
  local: string
  nameOf(botId: string): string
  /** A server this person only visits: it is asked for by no Agent of theirs. */
  visiting(botId: string): boolean
  /** Something changed that the open windows show. */
  onChange?(): void
  log?(message: string, error: unknown): void
}

const refused = (code: string, message: string): FriendAskAnswer => ({ ok: false, code, message })
const NO_SERVER = "你没有登录服务器，只凭用户名找不到人。请问对方要“用户名@服务器地址”这样的好友地址，例如 ann@192.168.1.20。"

export class FriendDesk {
  readonly #o: FriendDeskOptions
  constructor(options: FriendDeskOptions) { this.#o = options }

  /** `friend.asked` of one engine. Another computer of the same person may take it first; then there is nothing to do here. */
  async asked(botId: string, askId: string): Promise<void> {
    if (this.#o.visiting(botId)) return
    let ask: FriendAsk | undefined
    try { ask = await this.#o.registry.call(botId, async (backend) => await backend.takeFriendAsk?.(askId)) } catch (error) {
      if (!(error instanceof AgentApiError && error.code === "not_found")) this.#o.log?.("friends: an Agent's ask could not be read", error)
      return
    }
    if (ask === undefined) return
    const answer = await this.#do(botId, ask).catch((error: unknown) => this.#refusal(error))
    await this.#o.registry.call(botId, async (backend) => { await backend.answerFriendAsk?.(askId, answer) }).catch((error: unknown) => this.#o.log?.("friends: an Agent's ask could not be answered", error))
    if (ask.action !== "list" && answer.ok) this.#o.onChange?.()
  }

  #refusal(error: unknown): FriendAskAnswer {
    if (!(error instanceof AgentApiError)) this.#o.log?.("friends: an Agent's ask failed", error)
    const code = error instanceof AgentApiError ? error.toolCode ?? error.code : "internal_error"
    return refused(/^[a-z][a-z0-9_]{1,63}$/u.test(code) ? code : "internal_error", error instanceof AgentApiError && error.message.trim() !== "" ? error.message.replace(/\s+/gu, " ").trim().slice(0, 400) : "没有成功，请稍后再试。")
  }

  async #do(botId: string, ask: FriendAsk): Promise<FriendAskAnswer> {
    const home = this.#o.home()
    if (botId !== home && botId !== this.#o.local) return refused("friends_elsewhere", `你的好友在「${this.#o.nameOf(home)}」上，「${this.#o.nameOf(botId)}」上的 Agent 不能替你加。请跟「${this.#o.nameOf(home)}」或这台电脑上的 Agent 说。`)
    if (ask.action === "list") return await this.#list()
    if (ask.action === "add") return await this.#add(ask.to, ask.note)
    return await this.#answer(ask.requestId, ask.accept)
  }

  async #list(): Promise<FriendAskAnswer> {
    const [friends, contacts] = await Promise.all([this.#o.friends.list(), this.#o.contacts.list()])
    const address = friends.places.find((place) => place.address !== null)?.address
    const problem = [...friends.places.flatMap((place) => place.problem === null ? [] : [`${place.name}：${place.problem}`]), ...(contacts.reason === null ? [] : [contacts.reason])].join(" ").slice(0, 400)
    return { ok: true, list: {
      friends: contacts.contacts.filter((row) => row.state === "active").map((row) => row.name),
      requests: [
        ...friends.requests.map((row) => ({ requestId: row.requestId, name: row.name, direction: row.direction, state: row.state, ...(row.note === null ? {} : { note: row.note }) })),
        ...contacts.contacts.filter((row) => row.state === "pending_in" || row.state === "pending_out")
          .map((row) => ({ requestId: row.contactId, name: row.name, direction: row.state === "pending_in" ? "in" as const : "out" as const, state: "pending" as const, ...(row.note === null ? {} : { note: row.note }) })),
      ].slice(0, 200),
      ...(address == null ? {} : { address }), ...(problem === "" ? {} : { problem }),
    } }
  }

  async #add(to: string, note?: string): Promise<FriendAskAnswer> {
    const { places } = await this.#o.friends.list()
    let username = to, usable = places
    if (to.includes("@")) {
      const address = parseFriendAddress(to)
      if (address === null) return refused("address_invalid", "这个好友地址不完整或写错了，应该像 ann@192.168.1.20 这样。")
      // Somebody on the very server this person is on is found by the username alone.
      const own = places.filter((place) => place.address !== null && parseFriendAddress(place.address)?.server === address.server)
      if (own.length === 0) {
        try { const row = await this.#o.contacts.requestRow(to, note); return { ok: true, outcome: row.state === "active" ? "connected" : "sent", name: address.username } } catch (error) {
          if (!(error instanceof AgentApiError && error.toolCode === "own_server")) throw error
        }
      }
      username = address.username
      usable = own.length > 0 ? own : places.filter((place) => place.botId === this.#o.home())
    }
    if (usable.length === 0) return refused("no_server", NO_SERVER)
    const home = this.#o.home()
    if (usable.some((place) => place.botId === home)) {
      const { contacts, yourFingerprint } = await this.#o.contacts.list()
      if (yourFingerprint !== null && contacts.some((row) => row.state === "active" && row.fingerprint === yourFingerprint && row.name === username)) return { ok: true, outcome: "connected", name: username }
    }
    let missing: unknown
    for (const place of usable) {
      try { return { ok: true, outcome: (await this.#o.friends.ask(place.botId, { username, ...(note === undefined ? {} : { note }) })).outcome, name: username } } catch (error) {
        // Not on this server: perhaps on the other one this person is on.
        if (!(error instanceof AgentApiError && error.toolCode === "user_not_found")) throw error
        missing = error
      }
    }
    throw missing
  }

  async #answer(requestId: string, accept: boolean): Promise<FriendAskAnswer> {
    const asked = (await this.#o.friends.list()).requests.find((row) => row.requestId === requestId && row.direction === "in")
    if (asked !== undefined) {
      if (accept) return { ok: true, outcome: (await this.#o.friends.accept(asked.botId, requestId)).outcome, name: asked.name }
      await this.#o.friends.remove(asked.botId, requestId)
      return { ok: true, outcome: "declined", name: asked.name }
    }
    const row = (await this.#o.contacts.list()).contacts.find((item) => item.contactId === requestId && item.state === "pending_in")
    if (row === undefined) return refused("request_not_found", "这条申请已经不在了。")
    await (accept ? this.#o.contacts.accept(requestId) : this.#o.contacts.decline(requestId))
    return { ok: true, outcome: accept ? "connected" : "declined", name: row.name }
  }
}
