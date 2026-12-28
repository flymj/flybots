// Teams in the main process: the teams of this computer's VoxLoom, of the account this computer is signed in to, and of one more server it
// signed in to only for its teams. Electron-free and injectable.
//
// A team code lets anybody who has it join, so it never leaves this process: it is copied to the clipboard here, together with the address of
// the server, and one read from the clipboard is held here under a short-lived handle.
import { randomBytes } from "node:crypto"
import { AgentApiError, type AgentBackend, type TeamCodeView as SdkTeamCode, type TeamView as SdkTeam } from "../../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend } from "../../vendor/voxloom-agent-client/src/a2a.ts"
import { conformA2aBackend, conformA2aFetch } from "../shared/a2a-protocol.ts"
import { parseAccountServer } from "../shared/account-server.ts"
import type { ContactPeerAskOutcome } from "../shared/contacts.ts"
import type { AccountHostView, SecureOpenOutcome } from "../shared/model.ts"
import {
  TEAM_CODE, TEAM_DESCRIPTION_MAX, TEAM_HANDLE, TEAM_NAME_MAX, TEAM_REFUSALS,
  type TeamCodeCopied, type TeamCodeInfo, type TeamPlace, type TeamReadOutcome, type TeamRow, type TeamsView,
} from "../shared/teams.ts"
import type { AccountService } from "./account.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ClipboardLike } from "./desktop.ts"
import { line, seqOf } from "./project.ts"
import { systemClock, type Clock } from "./sidecar.ts"
import type { TeamRelayClient } from "./team-relay.ts"

const HELD_MS = 10 * 60_000
const MAX_HELD = 8
const TOO_OLD = "这台电脑上的引擎版本较旧，还没有 team 功能。请更新 Flybots。"

export interface TeamsOptions {
  registry: Pick<BackendRegistry, "call" | "features">
  clipboard: ClipboardLike & { writeText?(text: string): Promise<void> | void }
  /** This computer's VoxLoom. */
  localBotId: string
  account: Pick<AccountService, "current">
  visit: Pick<AccountService, "current" | "signIn" | "signOut">
  /** Whether other computers can sign in to this one, and where. */
  host(): Promise<AccountHostView>
  /** Carries requests to the person's own bots in teams elsewhere. */
  relay?: Pick<TeamRelayClient, "check">
  confirm?(input: { title: string; message: string; detail: string; button: string }): Promise<boolean>
  clock?: Clock
}

interface Held { code: string; botId: string | null; origin: string | null; timer: unknown }

export function teamError(error: unknown): unknown {
  if (!(error instanceof AgentApiError) || error.toolCode === undefined) return error
  const words = TEAM_REFUSALS[error.toolCode]
  return words === undefined ? error : new AgentApiError(error.code, words, error.status, error.toolCode)
}

const infoOf = (code: SdkTeamCode): TeamCodeInfo => ({ codeId: code.codeId, expiresAt: seqOf(code.expiresAt), uses: seqOf(code.uses), maxUses: seqOf(code.maxUses), state: code.state === "expired" || code.state === "full" ? code.state : "open" })

export function teamRow(botId: string, team: SdkTeam): TeamRow {
  return {
    botId, teamId: team.teamId, name: line(team.name, TEAM_NAME_MAX, "Team"), description: line(team.description, TEAM_DESCRIPTION_MAX),
    role: team.role === "owner" || team.role === "admin" ? team.role : "member",
    members: team.members.slice(0, 500).map((member) => ({ accountId: member.accountId, name: line(member.name, 80, "成员"), role: member.role === "owner" || member.role === "admin" ? member.role : "member", you: member.you === true })),
    bots: team.bots.slice(0, 200).map((bot) => ({
      ownerAccountId: bot.ownerAccountId, ownerName: line(bot.ownerName, 80, "成员"), agentId: bot.agentId, name: line(bot.name, 80, bot.agentId), description: line(bot.description, 400),
      dailyRuns: seqOf(bot.dailyRuns), remaining: bot.yours ? null : Math.max(0, seqOf(bot.dailyRuns) - seqOf(bot.usedToday)), yours: bot.yours === true, offline: bot.remote === "offline",
    })),
  }
}

/** What a person sends to the others: it names the server too, so that one paste is enough. */
export const teamInvitation = (name: string, code: string, origin: string | null): string =>
  [`邀请你加入 Flybots team「${name}」`, ...(origin === null ? [] : [`服务器：${origin}`]), `team 号：${code}`, "复制这整段文字，在 Flybots 的“联系人 › Team”里点“加入 team”。"].join("\n")

export class Teams {
  readonly #o: TeamsOptions
  readonly #clock: Clock
  readonly #held = new Map<string, Held>()

  constructor(options: TeamsOptions) { this.#o = options; this.#clock = options.clock ?? systemClock }

  dispose(): void { for (const held of this.#held.values()) this.#clock.clearTimeout(held.timer); this.#held.clear() }

  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T> | undefined): Promise<T> {
    try {
      return await this.#o.registry.call(botId, async (backend) => {
        const pending = fn(backend)
        if (pending === undefined) throw new AgentApiError("unsupported", TOO_OLD, 0)
        return await pending
      })
    } catch (error) { throw teamError(error) }
  }

  /** The VoxLooms whose teams are shown. A call names one of them, so no other bot can be reached through here. */
  #places(): Omit<TeamPlace, "problem" | "opens">[] {
    const { account, visit, localBotId } = this.#o
    const signedIn = (service: Pick<AccountService, "current">, visiting: boolean) => {
      const record = service.current?.record
      return record === undefined ? [] : [{ botId: record.id, name: record.name, host: new URL(record.origin).host, username: record.username, visit: visiting }]
    }
    return [...signedIn(account, false), { botId: localBotId, name: "这台电脑", host: null, username: null, visit: false }, ...signedIn(visit, true)]
  }
  /** The engine whose Agents this person opens: their account's, or this computer's. */
  get #home(): string { return this.#o.account.current?.record.id ?? this.#o.localBotId }
  #place(botId: string): string {
    if (!this.#places().some((place) => place.botId === botId)) throw new AgentApiError("not_found", TEAM_REFUSALS.team_not_found!, 404)
    return botId
  }
  #origin(botId: string): string | null {
    return [this.#o.account.current, this.#o.visit.current].find((current) => current?.record.id === botId)?.record.origin ?? null
  }

  async list(): Promise<TeamsView> {
    const read = await Promise.all(this.#places().map(async (place) => {
      try {
        const features = await this.#o.registry.features(place.botId, { fresh: true })
        if (features.teams !== true) return { place: { ...place, problem: TOO_OLD, opens: null }, teams: [] }
        const opens = !place.visit ? place.botId : features.teamRemoteBots === true && (await this.#o.registry.features(this.#home).catch(() => null))?.teamRemoteBots === true ? this.#home : null
        const teams = await this.#call(place.botId, (backend) => backend.listTeams?.())
        return { place: { ...place, problem: null, opens }, teams: teams.slice(0, 100).map((team) => teamRow(place.botId, team)) }
      } catch (error) { return { place: { ...place, problem: error instanceof AgentApiError ? error.message : "现在连不上。", opens: null }, teams: [] } }
    }))
    return { places: read.map((item) => item.place), teams: read.flatMap((item) => item.teams) }
  }

  async create(botId: string, input: { name: string; description?: string }): Promise<TeamsView & { created: string }> {
    const team = await this.#call(this.#place(botId), (backend) => backend.createTeam?.(input))
    return { ...await this.list(), created: team.teamId }
  }

  async #ask(input: { title: string; message: string; detail: string; button: string }): Promise<boolean> { return await this.#o.confirm?.(input) ?? true }
  async #team(botId: string, teamId: string): Promise<TeamRow> {
    const team = (await this.#call(this.#place(botId), (backend) => backend.listTeams?.())).find((item) => item.teamId === teamId)
    if (team === undefined) throw new AgentApiError("not_found", TEAM_REFUSALS.team_not_found!, 404)
    return teamRow(botId, team)
  }

  /** The person who made the team ends it; everybody else leaves it. */
  async leave(botId: string, teamId: string): Promise<TeamsView | { cancelled: true }> {
    const team = await this.#team(botId, teamId), owner = team.role === "owner"
    if (!(await this.#ask(owner
      ? { title: "解散 team", message: `解散「${team.name}」？`, detail: "所有成员都会失去这个 team 和里面的 bot，正在进行的请求会停止。不能恢复。", button: "解散" }
      : { title: "退出 team", message: `退出「${team.name}」？`, detail: "你开放给它的 bot 会一起收回。要再加入，需要有效的 team 号。", button: "退出" }))) return { cancelled: true }
    await this.#call(botId, (backend) => owner ? backend.deleteTeam?.(teamId) : backend.leaveTeam?.(teamId))
    if (this.#visited(botId) !== null) for (const bot of team.bots) if (bot.yours) await this.#closeAway(botId, teamId, bot.agentId)
    return await this.list()
  }

  // ---------------------------------------------------------------- the team code

  async code(botId: string, teamId: string): Promise<TeamCodeInfo | null> {
    const code = await this.#call(this.#place(botId), (backend) => backend.teamCode?.(teamId))
    return code === null ? null : infoOf(code)
  }

  /** Copies the invitation. `reset` makes a new code first: the old one stops working, and nobody is removed. */
  async copyCode(botId: string, teamId: string, reset: boolean): Promise<TeamCodeCopied | { cancelled: true }> {
    if (this.#o.clipboard.writeText === undefined) throw new AgentApiError("unavailable", "复制需要桌面版 Flybots。", 0)
    const team = await this.#team(botId, teamId)
    if (reset && !(await this.#ask({ title: "重置 team 号", message: `重置「${team.name}」的 team 号？`, detail: "旧的 team 号立即失效。已经加入的成员不受影响。", button: "重置" }))) return { cancelled: true }
    let code = reset ? null : await this.#call(botId, (backend) => backend.teamCode?.(teamId))
    if (code === null || code.state !== "open") code = await this.#call(botId, (backend) => backend.resetTeamCode?.(teamId))
    let origin = this.#origin(botId), notice: string | null = null
    if (botId === this.#o.localBotId) {
      const host = await this.#o.host().catch(() => null)
      origin = host?.origin ?? null
      notice = origin === null ? "这台电脑还没有开放登录，别人暂时加入不了。先到“我的电脑”里点一次“显示登录码”，允许开放登录，再复制一次。"
        : host?.notListening === true ? "这台电脑的登录服务没有启动，别人暂时加入不了。请到 Network 的“我的电脑”里查看。"
          : host?.noNewAccounts === true ? "这台电脑不接受新账号。先到 Network 的“我的电脑”里停止开放，再重新开放一次。" : null
    }
    await this.#o.clipboard.writeText(teamInvitation(team.name, code.code, origin))
    return { info: infoOf(code), notice }
  }

  #hold(entry: Omit<Held, "timer">): string {
    const oldest = this.#held.size >= MAX_HELD ? this.#held.keys().next().value : undefined
    if (oldest !== undefined) this.discard(oldest)
    const handle = randomBytes(12).toString("base64url")
    const timer = this.#clock.setTimeout(() => { this.#held.delete(handle) }, HELD_MS)
    ;(timer as { unref?: () => void } | null)?.unref?.()
    this.#held.set(handle, { ...entry, timer })
    return handle
  }
  #take(handle: string): Held {
    const held = TEAM_HANDLE.test(handle) ? this.#held.get(handle) : undefined
    if (held === undefined) throw new AgentApiError("not_found", "这个 team 号已经不在这里了，请重新读取一次。", 404)
    return held
  }
  discard(handle: string): null {
    const held = this.#held.get(handle)
    if (held !== undefined) { this.#clock.clearTimeout(held.timer); this.#held.delete(handle) }
    return null
  }

  /** Finds a team code in the clipboard and says which team it is. Nothing is joined. */
  async read(): Promise<TeamReadOutcome> {
    const text = (await this.#o.clipboard.readText()).slice(0, 20_000)
    const code = TEAM_CODE.exec(text)?.[0]
    if (code === undefined) return { status: "empty", reason: "剪贴板里没有 team 号。先复制对方发来的整段文字，再点一次。" }
    const origin = parseAccountServer(/https?:\/\/[^\s，。；）)]+/u.exec(text.replace(code, ""))?.[0])
    const places = this.#places()
    if (origin !== null) {
      const there = places.find((place) => this.#origin(place.botId) === origin)
        ?? ((await this.#o.host().catch(() => null))?.origin === origin ? places.find((place) => place.botId === this.#o.localBotId) : undefined)
      if (there === undefined) return { status: "elsewhere", handle: this.#hold({ code, botId: null, origin }), host: new URL(origin).host }
      return await this.#preview(there.botId, code)
    }
    // Without an address: whichever of the connected servers knows the code.
    let refusal: unknown = new AgentApiError("not_found", "在已连接的服务器上没有找到这个 team 号。它可能已经重置，也可能属于另一台服务器。请复制对方发来的整段文字，里面带有服务器地址。", 404)
    for (const place of places) { try { return await this.#preview(place.botId, code) } catch (error) { if (error instanceof AgentApiError && error.toolCode !== undefined && error.toolCode !== "code_invalid") refusal = error } }
    throw refusal
  }
  async #preview(botId: string, code: string): Promise<TeamReadOutcome> {
    const team = await this.#call(botId, (backend) => backend.previewTeam?.(code))
    return { status: "ready", handle: this.#hold({ code, botId, origin: null }), name: line(team.name, TEAM_NAME_MAX, "Team"), description: line(team.description, TEAM_DESCRIPTION_MAX), ownerName: line(team.ownerName, 80, "成员"), memberCount: seqOf(team.memberCount), joined: team.joined === true }
  }

  async join(handle: string): Promise<TeamsView & { joined: string }> {
    const { code, botId } = this.#take(handle)
    if (botId === null) throw new AgentApiError("invalid_request", "先登录这个 team 所在的服务器。", 0)
    const team = await this.#call(this.#place(botId), (backend) => backend.joinTeam?.(code))
    this.discard(handle)
    return { ...await this.list(), joined: team.teamId }
  }

  /** Signs in to the server a team is on, only for its teams, and joins. The team code itself makes a new account there. */
  async signIn(handle: string, input: { username: string; register: boolean }): Promise<SecureOpenOutcome> {
    const { code, origin } = this.#take(handle), before = this.#o.visit.current?.record
    if (origin === null) throw new AgentApiError("invalid_request", "这台电脑已经登录了那台服务器，直接加入就可以。", 0)
    if (before !== undefined && before.origin !== origin) throw new AgentApiError("invalid_request", `目前一次只能连接一台别人的服务器。先断开 ${before.name}，再加入这个 team。`, 0)
    return await this.#o.visit.signIn({
      origin, username: input.username, ...(input.register ? { register: true as const, code } : {}),
      after: async () => { const botId = this.#o.visit.current?.record.id; if (botId !== undefined) { await this.#call(botId, (backend) => backend.joinTeam?.(code)); this.discard(handle) } },
    })
  }
  async disconnect(): Promise<TeamsView | { cancelled: true }> {
    const record = this.#o.visit.current?.record
    if (record !== undefined && !(await this.#ask({ title: "断开服务器", message: `断开 ${record.name}？`, detail: `这台电脑会退出账号 ${record.username}。你仍是那里各个 team 的成员，你开放的 bot 会显示离线。用同一个账号重新登录就会回来。`, button: "断开" }))) return { cancelled: true }
    await this.#o.visit.signOut()
    return await this.list()
  }

  // ---------------------------------------------------------------- members

  async removeMember(botId: string, teamId: string, accountId: string): Promise<TeamsView | { cancelled: true }> {
    const team = await this.#team(botId, teamId), member = team.members.find((item) => item.accountId === accountId)
    if (member === undefined) throw new AgentApiError("not_found", TEAM_REFUSALS.member_not_found!, 404)
    if (!(await this.#ask({ title: "移出成员", message: `把 ${member.name} 移出「${team.name}」？`, detail: "对方开放的 bot 会一起移出，正在进行的请求会停止。如果 team 号可能还在对方手里，请再重置一次 team 号。", button: "移出" }))) return { cancelled: true }
    await this.#call(botId, (backend) => backend.removeTeamMember?.(teamId, accountId))
    return await this.list()
  }
  /** After a leaked code: a new code, and everybody who came in with the old one goes. */
  async revokeCode(botId: string, teamId: string): Promise<(TeamsView & { removed: number }) | { cancelled: true }> {
    const team = await this.#team(botId, teamId), code = await this.#call(botId, (backend) => backend.teamCode?.(teamId))
    if (!(await this.#ask({ title: "team 号泄露", message: `重置「${team.name}」的 team 号，并移出用它加入的人？`, detail: "所有用当前这个 team 号加入的普通成员都会被移出，管理员不受影响。", button: "重置并移出" }))) return { cancelled: true }
    await this.#call(botId, (backend) => backend.resetTeamCode?.(teamId))
    const removed = code === null ? 0 : (await this.#call(botId, (backend) => backend.removeTeamMembersByCode?.(teamId, code.codeId))).removed
    return { ...await this.list(), removed }
  }
  async setRole(botId: string, teamId: string, accountId: string, role: "admin" | "member"): Promise<TeamsView> {
    await this.#call(this.#place(botId), (backend) => backend.setTeamRole?.(teamId, accountId, role))
    return await this.list()
  }

  // ---------------------------------------------------------------- bots

  /** Opens one of the person's own bots, or changes how many requests a day the team has. */
  async openBot(botId: string, teamId: string, agentId: string, dailyRuns?: number): Promise<TeamsView> {
    if (this.#visited(this.#place(botId)) !== null) return await this.#openAway(botId, teamId, agentId, dailyRuns)
    await this.#call(this.#place(botId), (backend) => backend.agents().then(async (agents) => {
      const own = agents.find((agent) => agent.agentId === agentId && agent.kind !== "a2a")
      if (own === undefined || backend.openTeamBot === undefined) throw new AgentApiError("not_found", TEAM_REFUSALS.agent_not_found!, 404)
      return await backend.openTeamBot(teamId, { ownerAccountId: own.ownerAccountId, agentId }, dailyRuns === undefined ? {} : { dailyRuns })
    }))
    return await this.list()
  }
  /** The server that is used only for its teams: the person's bots are not there. */
  #visited(botId: string): string | null { const record = this.#o.visit.current?.record; return record?.id === botId ? record.serverId : null }
  async #closeAway(botId: string, teamId: string, agentId: string): Promise<void> {
    await this.#call(this.#home, (backend) => backend.closeAwayTeamBot?.({ serverId: this.#visited(botId)!, teamId, agentId }))
    await this.#o.relay?.check()
  }
  /** The person's own engine allows it first; then the team's server shows it, and its requests come here. */
  async #openAway(botId: string, teamId: string, agentId: string, dailyRuns?: number): Promise<TeamsView> {
    const team = await this.#team(botId, teamId), me = team.members.find((member) => member.you)
    if (me === undefined) throw new AgentApiError("not_found", TEAM_REFUSALS.team_not_found!, 404)
    const limit = dailyRuns === undefined ? {} : { dailyRuns }
    const opened = await this.#call(this.#home, (backend) => backend.openAwayTeamBot?.({ serverId: this.#visited(botId)!, teamId, agentId }, limit))
    try {
      await this.#call(botId, (backend) => backend.openTeamBot?.(teamId, { ownerAccountId: me.accountId, agentId }, { ...limit, remote: { name: line(opened.name, 80, "Bot"), description: line(opened.description, 400) } }))
    } catch (error) {
      if (!team.bots.some((bot) => bot.yours && bot.agentId === agentId)) await this.#closeAway(botId, teamId, agentId).catch(() => undefined)
      throw error
    }
    await this.#o.relay?.check()
    return await this.list()
  }
  async closeBot(botId: string, teamId: string, agent: { ownerAccountId: string; agentId: string }): Promise<TeamsView> {
    const own = this.#visited(this.#place(botId)) !== null && (await this.#team(botId, teamId)).bots.some((bot) => bot.yours && bot.agentId === agent.agentId && bot.ownerAccountId === agent.ownerAccountId)
    if (own) await this.#closeAway(botId, teamId, agent.agentId)
    await this.#call(botId, (backend) => backend.closeTeamBot?.(teamId, agent))
    return await this.list()
  }

  /** One message to a team's bot, over A2A 1.0 inside the team route. */
  async askBot(botId: string, teamId: string, agent: { ownerAccountId: string; agentId: string }, input: { message: string; conversationId?: string }): Promise<ContactPeerAskOutcome> {
    const listed = (await this.#call(this.#place(botId), (backend) => backend.listTeams?.())).find((team) => team.teamId === teamId)?.bots.find((bot) => bot.ownerAccountId === agent.ownerAccountId && bot.agentId === agent.agentId)
    if (listed === undefined) throw new AgentApiError("not_granted", TEAM_REFUSALS.agent_not_open!, 403)
    // An Agent on its owner's own computer takes single requests only.
    const here = listed.remote === undefined
    let refusal: unknown
    const conversationId = input.conversationId ?? `team-${randomBytes(6).toString("hex")}`
    const rpc = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>
      return await this.#call(botId, (backend) => backend.teamBotRpc?.(teamId, agent, body, init?.signal ? { signal: init.signal } : undefined)).catch((error) => { refusal = error; throw error })
    }) as typeof fetch
    const teamCard = { name: "team bot", capabilities: { streaming: here } }
    const peer = conformA2aBackend(createA2aBackend({ agentUrl: `https://team.invalid/a2a/agents/${encodeURIComponent(agent.agentId)}`, card: teamCard, fetch: conformA2aFetch(rpc, { card: teamCard }) as typeof fetch, pollIntervalMs: here ? 200 : 1_000 }))
    try {
      const started = await peer.startRun({ agent, input: input.message, conversation: conversationId })
      let final = started, committed = started.result?.text ?? "", question = started.question
      if (!["completed", "failed", "cancelled", "waiting_for_input"].includes(started.status)) {
        for await (const logged of peer.events(started.taskId, { signal: AbortSignal.timeout(300_000) })) {
          if (logged.event.kind === "body.commit" && typeof logged.event.text === "string" && logged.event.text !== "") committed = logged.event.text
          if (logged.event.kind === "question" && typeof logged.event.text === "string") question = logged.event.text
        }
        final = await peer.getRun(started.taskId).catch(() => started)
      }
      return { taskId: final.taskId, conversationId, status: final.status, answer: final.result?.text || committed || "", question: final.question ?? question ?? null }
    // The A2A client puts a refusal inside a sentence of its own.
    } catch (error) { throw refusal instanceof AgentApiError && refusal.toolCode !== undefined ? refusal : teamError(error) }
  }
}
