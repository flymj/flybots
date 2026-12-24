// The person's own Agents in a team on somebody else's server. That server cannot reach this computer, so Flybots keeps a stream open to it
// and carries each request to the person's own engine, which decides: it keeps the list of what is open, counts, and only lets it chat.
import { AgentApiError, type AwayTeamBotRef, type TeamRelayMessage } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { AccountService } from "./account.ts"
import type { BackendRegistry } from "./backends.ts"

const CHECK_MS = 10_000
const ANSWER_MAX = 4_000_000

export interface TeamRelayOptions {
  registry: Pick<BackendRegistry, "call">
  /** The engine whose Agents this person opens: their account's, or this computer's. */
  home(): string
  visit: Pick<AccountService, "current">
  checkMs?: number
}

export class TeamRelayClient {
  readonly #o: TeamRelayOptions
  #timer: ReturnType<typeof setInterval> | undefined
  #open: { key: string; abort: AbortController } | null = null
  #checking: Promise<void> | null = null

  constructor(options: TeamRelayOptions) { this.#o = options }

  start(): void { this.#timer ??= setInterval(() => { void this.check() }, this.#o.checkMs ?? CHECK_MS); this.#timer.unref?.(); void this.check() }
  stop(): void { clearInterval(this.#timer); this.#timer = undefined; this.#close() }
  #close(): void { this.#open?.abort.abort(); this.#open = null }

  /** Makes the stream fit what is open and who is signed in. A stream that ended is opened again by the next check. */
  check(): Promise<void> { return this.#checking ??= this.#check().catch(() => undefined).finally(() => { this.#checking = null }) }

  async #check(): Promise<void> {
    const visit = this.#o.visit.current, home = this.#o.home()
    if (visit?.token == null) { this.#close(); return }
    const { id, serverId } = visit.record
    const agents = [...new Set((await this.#o.registry.call(home, async (backend) => await backend.awayTeamBots?.() ?? [])).filter((bot) => bot.serverId === serverId).map((bot) => bot.agentId))].sort()
    const key = JSON.stringify([id, home, agents])
    if (this.#open?.key === key) return
    this.#close()
    if (agents.length === 0 || this.#timer === undefined) return
    const open = { key, abort: new AbortController() }
    this.#open = open
    void this.#carry(id, home, serverId, agents, open.abort.signal).catch(() => undefined).finally(() => { if (this.#open === open) this.#open = null })
  }

  async #carry(there: string, home: string, serverId: string, agents: readonly string[], signal: AbortSignal): Promise<void> {
    const { registry } = this.#o
    await registry.call(there, async (backend) => {
      if (backend.teamRelay === undefined) return
      for await (const message of backend.teamRelay(agents, { signal })) {
        if (message.type === "ready") await this.#forgetClosed(there, home, serverId)
        else if (message.type === "cancel") void registry.call(home, async (own) => { await own.cancelAwayTeamBot?.({ serverId, teamId: message.teamId, agentId: message.agentId }, message.accountId) }).catch(() => undefined).then(() => message.accountId === null ? this.#forgetClosed(there, home, serverId) : undefined)
        else void this.#answer(there, home, serverId, message).catch(() => undefined)
      }
    })
  }

  async #answer(there: string, home: string, serverId: string, { requestId, teamId, agentId, caller, request }: Extract<TeamRelayMessage, { type: "request" }>): Promise<void> {
    const { registry } = this.#o
    let answer: { status: number; body: string }
    try {
      const body = await registry.call(home, async (own) => await (await own.awayTeamBotRpc!({ serverId, teamId, agentId }, { caller, request })).text())
      answer = Buffer.byteLength(body) > ANSWER_MAX ? { status: 502, body: "" } : { status: 200, body }
    } catch (error) { answer = { status: 502, body: error instanceof AgentApiError ? error.toolCode ?? "" : "" } }
    await registry.call(there, async (backend) => await backend.answerTeamRelay?.(requestId, answer))
  }

  /** What the team closed, or a team this person is no longer in, while this computer was away. */
  async #forgetClosed(there: string, home: string, serverId: string): Promise<void> {
    const teams = await this.#o.registry.call(there, async (backend) => await backend.listTeams?.()).catch(() => undefined)
    if (teams === undefined) return
    const open = new Set(teams.flatMap((team) => team.bots.filter((bot) => bot.yours && bot.remote !== undefined).map((bot) => `${team.teamId}/${bot.agentId}`)))
    await this.#o.registry.call(home, async (own) => {
      for (const { teamId, agentId } of (await own.awayTeamBots?.() ?? []).filter((bot) => bot.serverId === serverId && !open.has(`${bot.teamId}/${bot.agentId}`))) await own.closeAwayTeamBot?.({ serverId, teamId, agentId } satisfies AwayTeamBotRef)
    }).catch(() => undefined)
  }
}
