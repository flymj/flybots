// Group chat in the main process (design 2026-11-25-group-chat.md, G1). Electron-free and injectable.
//
// What this service is for:
//  - the calls of the chat window (`groups.*`): list, get, create, update, delete, add and remove Agents, post, history, read. Each goes
//    through the registry, so a key refresh is retried once, and is projected (project.ts) before it is returned;
//  - one live `groupEvents` subscription per group a window has OPEN. It starts on `open` (from the page's cursor, or the newest
//    `GROUP_LIMITS.tail` events), resumes from the last seq it forwarded, stops on `close`, when the window goes, when the bot is
//    removed, and pauses while the engine is down, backs off on failure and starts again after a key refresh (follows account-events.ts);
//  - nothing else crosses to the page: projected events and a state word. No token, origin, account id of a person or SDK object.
//
// A bot that is not a VoxLoom, or whose engine does not offer `groups`, answers `unsupported` with this app's own sentence.
import { AgentApiError, type AgentBackend, type AgentInfo, type GroupAttachmentInput, type GroupEvent, type GroupStreamMessage, type GroupSummary, type GroupView, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { NO_GROUP_MEMORY, PIN_NOT_FOUND, PIN_TOOL_WORDS } from "../shared/group-memory.ts"
import { A2A_NO_CARD, GROUP_LIMITS, LEGACY_GROUP_TEXT, a2aEngineTooOld, a2aReplicaReason, LOCAL_ENGINE_ID, QCA_REASONS, type QcaGroupTargetView, NO_GROUPS, NO_LONGER_WAITING, NO_OPEN_ROUTING, type GroupStopView, OTHER_COMPUTER, notConnectedText, type GroupPlaceView, type GroupPresenceState, NOT_WAITING_APPROVAL, NOT_WAITING_QUESTION, type GroupWaitKind, type GroupWaitingView, NOT_MEMBER_TEXT, NOT_OWNER_TEXT, NOT_VOXLOOM_GROUPS, sameAgent, type GroupClosedReason, type GroupDetailView, type GroupEventView, type GroupHistoryView, type GroupPostView, type GroupReadView, type GroupRoutingView, type GroupStreamState, type GroupStreamView, type GroupSummaryView } from "../shared/groups.ts"
import { EVENT_GROUP, type AgentTarget } from "../shared/ipc.ts"
import type { EngineProbe } from "./account-events.ts"
import type { BackendRegistry } from "./backends.ts"
import { GroupLinks, type RemoteMember } from "./group-links.ts"
import { a2aRefused } from "./a2a-members.ts"
import { looksLikeSshReplica } from "./ssh-replicas.ts"
import { BlobHandles } from "./blob-handles.ts"
import { localizeEvent, withSeq } from "./project-files.ts"
import type { GroupFilesPatch } from "../shared/attachments.ts"
import { toGroupDetailView, toGroupWaitingView, toGroupEventView, toGroupLiveView, toGroupSummaryView, type Own } from "./project.ts"
import { memorySettingsIo, SettingsStore } from "./settings.ts"
/** One window's end of the group event channel (the same object as its run sink: it forwards any message to its page). */
export interface GroupSink { send(channel: string, message: GroupStreamView): boolean }

export interface GroupsOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "has" | "features">
  /** The machines of this person and the wiring between their engines (person link, group links). Absent: every ready bot is its own machine, and nothing is linked. */
  links?: GroupLinks
  /** The worker's current desktop QCA registrations (separate from ordinary Agents on SSH engines). */
  qcaTargets?(): readonly QcaGroupTargetView[]
  /** The SSH replicas an engine holds (ref -> the machine the real Agent lives on): A2A cards this app issued, never offered as A2A members. */
  sshReplicas?(botId: string): ReadonlyMap<string, string>
  /** The signed-in account of a bot's engine (its owner), or null while unknown. */
  ownAccount(botId: string): string | null
  /** The engines as the app sees them: a new `generation` (the local key rotates on every engine start) restarts that bot's streams. */
  engines(): readonly EngineProbe[]
  log?: (message: string, error: unknown) => void
  /** The handles of the files and pictures the windows are shown (per window). Absent: a registry of its own that nothing serves from. */
  handles?: BlobHandles
  /** Wait after the n-th failure in a row (n from 1). */
  backoffMs?(failures: number): number
  /** Injectable timer: returns its cancel. */
  schedule?(fn: () => void, ms: number): () => void
  /** How long `history` waits for the engine's log before giving up. */
  historyTimeoutMs?: number
}

type Needed = "listGroups" | "createGroup" | "getGroup" | "updateGroup" | "deleteGroup" | "addGroupAgents" | "removeGroupAgent" | "postGroupMessage" | "readGroup" | "groupEvents"
type GroupsBackend = Required<Pick<AgentBackend, Needed>> & AgentBackend
const NEEDED: readonly Needed[] = ["listGroups", "createGroup", "getGroup", "updateGroup", "deleteGroup", "addGroupAgents", "removeGroupAgent", "postGroupMessage", "readGroup", "groupEvents"]

interface Entry {
  /** The bot the stream reads through now: the home when it is connected, else a copy. It changes with the engines; `cursor` does not go back. */
  botId: string
  groupId: string
  sinks: Set<GroupSink>
  abort: AbortController
  /** The newest seq forwarded: where a restart (on this engine or another) resumes. Events are idempotent by seq, so a switch neither repeats nor drops one. */
  cursor: number
  /** The engine generation the running pump was started for; null while the engine is away (the entry waits). */
  generation: string | null
  ended: boolean
  /** The last state sent, so a repeat is not sent twice. */
  state: GroupStreamState | null
}

/** What the app knows of one group across the engines that hold it. */
interface Placement {
  /** The bots whose engines hold the group (the home and its copies), in the order of the machines. */
  holders: string[]
  /** The bot whose engine is the home, when that is one this app runs. */
  homeBot: string | null
  place: GroupPlaceView
}

const defaultBackoff = (failures: number): number => Math.min(30_000, 1_000 * 2 ** (failures - 1))
const defaultSchedule = (fn: () => void, ms: number): (() => void) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer) }
const NO_PLACE: GroupPlaceView = { homeBotId: null, homeName: null, viaHome: false, away: true, reason: null, since: null, legacy: false }

/** The engine's own reason for a refused or broken link, in words. */
function linkReason(state: string | undefined, reason: string | undefined, home: string): string | null {
  if (state === "unreachable") return `${home} cannot be reached right now. The group stays readable here; what you post waits for it.`
  if (state === "connecting") return `Connecting to ${home}…`
  if (state === "not_linked") return `This machine is not linked to ${home} yet. Flybots links it by itself when both are connected.`
  if (state === "refused") {
    if (reason === "home_moved") return "The group's home moved. This machine is being pointed at the new home."
    if (reason === "token_refused" || reason === "removed") return `${home} no longer lets this machine read the group: none of its Agents is a member.`
    return `${home} refused this machine${reason === undefined ? "" : ` (${reason.replace(/[\u0000-\u001f]/gu, " ").slice(0, 120)})`}.`
  }
  return null
}

export class GroupsService {
  readonly #o: GroupsOptions
  readonly #links: GroupLinks
  readonly #entries = new Map<string, Entry>()
  readonly #places = new Map<string, Placement>()
  readonly #wait = new Set<() => void>()
  readonly #handles: BlobHandles
  /** The owner of handles minted for a call that names no window (tests, diagnostics). */
  readonly #anonymous = {}
  #stopped = false

  constructor(options: GroupsOptions) {
    this.#o = options
    this.#handles = options.handles ?? new BlobHandles()
    this.#links = options.links ?? new GroupLinks({
      registry: options.registry, engines: options.engines, ownAccount: options.ownAccount,
      machines: () => options.engines().filter((engine) => options.registry.has(engine.botId)).map((engine) => ({ botId: engine.botId, name: engine.botId, local: engine.botId === "voxloom" })),
      personId: (() => { const store = new SettingsStore(memorySettingsIo()); return { get: () => store.read().personId ?? null, set: (id: string) => { store.update((raw) => { raw.personId = id }) } } })(),
    })
  }

  /** The `botId/groupId` pairs with a live subscription (tests and diagnostics). */
  get open(): string[] { return [...this.#entries.values()].map((entry) => `${entry.botId}/${entry.groupId}`) }
  get links(): GroupLinks { return this.#links }

  // ---------------------------------------------------------------- where a group lives

  /** The accounts that are this person across the engines: what "you" means in a group. */
  #own(botId: string): Own {
    const accounts = this.#links.ownAccounts()
    if (accounts.length > 1) return accounts
    return this.#o.ownAccount(botId)
  }

  /** The bots that can be asked about groups: connected VoxLoom engines with the capability. */
  async #groupBots(): Promise<string[]> {
    const out: string[] = []
    await Promise.all(this.#links.machines().map(async (machine) => {
      if (!this.#links.ready(machine.botId) || this.#o.registry.get(machine.botId)?.kind !== "voxloom") return
      try { if ((await this.#o.registry.features(machine.botId)).groups) out.push(machine.botId) } catch { /* not asked: it will not be listed */ }
    }))
    const order = this.#links.machines().map((machine) => machine.botId)
    return out.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  }

  /** The place of a group as the page sees it, from the view of the engine it was read through. */
  #placeOf(view: GroupView, readBot: string): GroupPlaceView {
    if (view.isHome !== false) {
      return { homeBotId: readBot, homeName: this.#links.nameOf(readBot), viaHome: true, away: false, reason: null, since: null, legacy: view.settings?.home === null }
    }
    const engineId = view.home?.engineId ?? null
    const homeBot = engineId === null ? undefined : this.#links.botOfEngine(engineId)
    const name = homeBot === undefined ? null : this.#links.nameOf(homeBot)
    const reachable = view.home?.reachable === true
    return {
      homeBotId: homeBot ?? null, homeName: name, viaHome: false, away: !reachable,
      reason: reachable ? null : linkReason(view.home?.state, view.home?.reason, name ?? OTHER_COMPUTER) ?? `${name ?? OTHER_COMPUTER} is not connected.`,
      since: reachable ? null : view.home?.since ?? null, legacy: false,
    }
  }

  /**
   * Every group of the connected engines as ONE row each (de-duplicated by `groupId`): read through the home when it is connected, else
   * through a copy. The index of where each group lives is rebuilt from the same answers.
   */
  async list(): Promise<GroupSummaryView[]> {
    const bots = await this.#groupBots()
    if (bots.length === 0) {
      const voxloom = this.#links.machines().some((machine) => this.#o.registry.get(machine.botId)?.kind === "voxloom")
      throw new AgentApiError("unsupported", voxloom ? NO_GROUPS : NOT_VOXLOOM_GROUPS, 0)
    }
    const answers = await Promise.allSettled(bots.map(async (bot) => ({ bot, rows: await this.#call(bot, (backend) => backend.listGroups()) })))
    const fulfilled = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []))
    if (fulfilled.length === 0) throw (answers[0] as PromiseRejectedResult).reason
    const byGroup = new Map<string, Array<{ bot: string; row: GroupSummary }>>()
    for (const { bot, rows } of fulfilled) for (const row of rows) { const list = byGroup.get(row.groupId) ?? []; list.push({ bot, row }); byGroup.set(row.groupId, list) }
    const out: GroupSummaryView[] = []
    const seen = new Set<string>()
    for (const [groupId, held] of byGroup) {
      seen.add(groupId)
      const home = held.find((item) => item.row.isHome !== false)
      const chosen = home ?? held[0]!
      let place: GroupPlaceView
      if (home !== undefined) place = { homeBotId: home.bot, homeName: this.#links.nameOf(home.bot), viaHome: true, away: false, reason: null, since: null, legacy: false }
      else {
        // Only copies are connected: ask one where the home is and whether it answers.
        const view = await this.#call(chosen.bot, (backend) => backend.getGroup(groupId)).catch(() => null)
        place = view === null ? { ...NO_PLACE } : this.#placeOf(view, chosen.bot)
      }
      this.#places.set(groupId, { holders: held.map((item) => item.bot), homeBot: home?.bot ?? place.homeBotId, place })
      const view = toGroupSummaryView(chosen.row, this.#own(chosen.bot), { botId: chosen.bot, place })
      if (view !== null) out.push(view)
    }
    // A group no connected engine lists any more is forgotten (its machine is away: it comes back with the machine).
    for (const groupId of [...this.#places.keys()]) if (!seen.has(groupId)) this.#places.delete(groupId)
    return out.slice(0, GROUP_LIMITS.groups).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  /** The bot a group is read and posted through now: its home when that is connected, else a connected copy. `hint` serves a group the index does not know yet. */
  async #readBot(groupId: string, hint?: string): Promise<string> {
    let placement = this.#places.get(groupId)
    if (placement === undefined) {
      if (hint !== undefined && this.#links.ready(hint)) return hint
      await this.list().catch(() => undefined)
      placement = this.#places.get(groupId)
      // Its machine is connecting: that does not mean the group is gone.
      if (placement === undefined && hint !== undefined && this.#links.machines().some((machine) => machine.botId === hint)) throw new AgentApiError("unavailable", notConnectedText(this.#links.nameOf(hint)), 0)
    }
    const bot = placement === undefined ? undefined : this.#routeOf(placement)
    if (bot === undefined) throw new AgentApiError(placement === undefined ? "not_found" : "unavailable", placement === undefined ? "No such group." : notConnectedText(placement.place.homeName ?? OTHER_COMPUTER), placement === undefined ? 404 : 0)
    return bot
  }

  #routeOf(placement: Placement): string | undefined {
    if (placement.homeBot !== null && this.#links.ready(placement.homeBot)) return placement.homeBot
    return placement.holders.find((bot) => this.#links.ready(bot))
  }

  /** Management goes to the home: when it is not connected, the reason says so with the machine's name. */
  async #homeBot(groupId: string, hint?: string): Promise<string> {
    let placement = this.#places.get(groupId)
    if (placement === undefined) { await this.#readBot(groupId, hint).catch(() => undefined); placement = this.#places.get(groupId) }
    if (placement === undefined) {
      if (hint !== undefined && this.#links.ready(hint)) return hint
      throw new AgentApiError("not_found", "No such group.", 404)
    }
    if (placement.homeBot !== null && this.#links.ready(placement.homeBot)) return placement.homeBot
    throw new AgentApiError("unavailable", notConnectedText(placement.place.homeName ?? OTHER_COMPUTER), 0)
  }

  // ---------------------------------------------------------------- calls

  async get(botId: string, groupId: string): Promise<GroupDetailView> {
    const bot = await this.#readBot(groupId, botId)
    const view = await this.#call(bot, (backend) => backend.getGroup(groupId))
    return await this.#detail(bot, view)
  }

  /**
   * Creates a group that lives on `botId` (its machine), with that machine's Agents; Agents that live on other machines of this person are
   * then added through the group links. The group exists once the first step is done: a failure of a later step says so.
   */
  async create(botId: string, input: { name: string; agents: AgentTarget[]; routing?: GroupRoutingView }): Promise<GroupDetailView> {
    const owner = this.#o.ownAccount(botId)
    const generation = this.#generationOf(botId)
    const { local, remote, a2a } = await this.#split(botId, input.agents)
    // The creator is the human admin, and there may be no Agent: a group with friends only. Validate the remote choices before creating even a temporary empty room.
    const join = remote.length === 0 ? null : await this.#links.prepareMembers(botId, remote)
    const routing = input.routing ?? (input.agents.length === 1 ? { policy: "single" as const } : { policy: "mention_only" as const })
    await this.#needOpenRouting(botId, routing)
    let view = await this.#call(botId, (backend) => {
      // With only remote members there is no home-owned Agent in createGroup for the engine to check.
      // Recheck inside the call so a credential refresh also validates the original home.
      if (owner === null || generation === null || this.#o.ownAccount(botId) !== owner || this.#generationOf(botId) !== generation) {
        throw new AgentApiError("unavailable", "The group home or its signed-in account changed. Refresh the machine list and create the group again.", 0)
      }
      return backend.createGroup({ name: input.name.trim(), agents: local, ...(join === null ? { routing } : {}) })
    }).catch((error: unknown) => { throw a2aRefused(error, a2a) })
    this.#places.set(view.groupId, { holders: [botId], homeBot: botId, place: this.#placeOf(view, botId) })
    if (join !== null) {
      const existing = `The group “${view.name}” was created on ${this.#links.nameOf(botId)}.`
      try { view = await join(view.groupId) } catch (error) {
        throw new AgentApiError(error instanceof AgentApiError ? error.code : "unavailable", `${existing} ${error instanceof Error ? error.message : ""} Open the existing group and add any missing Agents in Members.`, 0)
      }
      if (view.routing.policy !== routing.policy || (view.routing.unbounded === true) !== (routing.unbounded === true) || (routing.facilitator !== undefined && (view.routing.facilitator === undefined || !sameAgent(view.routing.facilitator, routing.facilitator)))) {
        try { view = await this.#call(botId, (backend) => backend.updateGroup(view.groupId, { routing })) } catch (error) {
          throw new AgentApiError(error instanceof AgentApiError ? error.code : "unavailable", `${existing} Its Agents joined, but the routing could not be saved. ${error instanceof Error ? error.message : ""} Open Members to set who answers.`, 0)
        }
      }
    }
    return await this.#detail(botId, view)
  }

  async update(botId: string, groupId: string, patch: { name?: string; routing?: GroupRoutingView; waitSeconds?: number; files?: GroupFilesPatch }): Promise<GroupDetailView> {
    const home = await this.#homeBot(groupId, botId)
    if (patch.routing !== undefined) await this.#needOpenRouting(home, patch.routing)
    return await this.#detail(home, await this.#call(home, (backend) => backend.updateGroup(groupId, {
      ...(patch.name === undefined ? {} : { name: patch.name.trim() }), ...(patch.routing === undefined ? {} : { routing: patch.routing }),
      ...(patch.waitSeconds === undefined && patch.files === undefined ? {} : { settings: { ...(patch.waitSeconds === undefined ? {} : { waiting: { ownerTimeoutSeconds: patch.waitSeconds } }), ...(patch.files === undefined ? {} : { files: patch.files }) } }),
    })))
  }

  async delete(botId: string, groupId: string): Promise<void> {
    const home = await this.#homeBot(groupId, botId)
    await this.#call(home, (backend) => backend.deleteGroup(groupId))
    this.#end(this.#entries.get(groupId), "deleted")
    this.#places.delete(groupId)
  }

  /** Agents of the engine the group lives on are added there; Agents of the person's other engines through the group links. */
  async addAgents(botId: string, groupId: string, agents: AgentTarget[]): Promise<GroupDetailView> {
    const home = await this.#homeBot(groupId, botId)
    const { local, remote, a2a } = await this.#split(home, agents)
    let view: GroupView | null = null
    if (local.length > 0) view = await this.#call(home, (backend) => backend.addGroupAgents(groupId, local)).catch((error: unknown) => { throw a2aRefused(error, a2a) })
    if (remote.length > 0) {
      const current = view ?? await this.#call(home, (backend) => backend.getGroup(groupId))
      if (current.settings?.home === null) throw new AgentApiError("invalid_request", LEGACY_GROUP_TEXT, 0)
      const join = await this.#links.prepareMembers(home, remote)
      view = await join(groupId)
    }
    if (view === null) throw new AgentApiError("invalid_request", "Nothing to add.", 0)
    return await this.#detail(home, view)
  }

  async removeAgent(botId: string, groupId: string, agent: AgentTarget): Promise<GroupDetailView> {
    const home = await this.#homeBot(groupId, botId)
    return await this.#detail(home, await this.#call(home, (backend) => backend.removeGroupAgent(groupId, agent)))
  }

  /** Moves the group's home to another machine of this person: the old home hands it over, every other engine is pointed at the new one. */
  async move(groupId: string, to: string): Promise<GroupDetailView> {
    const from = await this.#homeBot(groupId)
    if (from === to) throw new AgentApiError("invalid_request", `The group already lives on ${this.#links.nameOf(to)}.`, 0)
    let view: GroupView
    try { view = await this.#links.move(groupId, from, to) } catch (error) {
      // The hand-over may have happened before the failure (an engine that could not be pointed): where the group lives is read again.
      await this.list().catch(() => undefined)
      this.reconcile()
      throw error
    }
    await this.list().catch(() => undefined)
    this.reconcile()
    return await this.#detail(to, view)
  }

  /** The home cannot be reached: a connected copy takes the group over after the native confirmation (main/group-links.ts). */
  async takeover(groupId: string, to: string): Promise<GroupDetailView> {
    if (!this.#places.has(groupId)) await this.#readBot(groupId).catch(() => undefined)
    const placement = this.#places.get(groupId)
    if (placement === undefined) throw new AgentApiError("not_found", "No such group.", 404)
    if (!placement.holders.includes(to) || !this.#links.ready(to)) throw new AgentApiError("unavailable", `${this.#links.nameOf(to)} does not hold a connected copy of this group.`, 0)
    const name = (await this.#call(to, (backend) => backend.getGroup(groupId))).name
    let view: GroupView
    try { view = await this.#links.takeover(groupId, to, name) } catch (error) {
      await this.list().catch(() => undefined)
      this.reconcile()
      throw error
    }
    await this.list().catch(() => undefined)
    this.reconcile()
    return await this.#detail(to, view)
  }

  /**
   * Posts as the owner, through the home when it is connected, else through a copy (the engine queues the post: `queued`). The page names the
   * Agents it addressed by the refs the member list gave it; they are checked against the group's CURRENT members here, so a stale or invented
   * ref never reaches the engine as a mention.
   */
  async post(botId: string, groupId: string, input: { eventId: string; text: string; mentions: AgentTarget[]; replyTo?: string; attachments?: GroupAttachmentInput[] }, owner: object = this.#anonymous): Promise<GroupPostView> {
    const bot = await this.#readBot(groupId, botId)
    const result = await this.#call(bot, async (backend) => {
      if (input.mentions.length > 0) {
        const group = await backend.getGroup(groupId)
        const members = (group.members ?? []).flatMap((member) => (member.ref.kind === "agent" ? [{ ownerAccountId: member.ref.ownerAccountId, agentId: member.ref.agentId }] : []))
        if (input.mentions.some((mention) => !members.some((member) => sameAgent(member, mention)))) throw new AgentApiError("invalid_request", NOT_MEMBER_TEXT, 0)
      }
      return await backend.postGroupMessage(groupId, { eventId: input.eventId, text: input.text, ...(input.mentions.length === 0 ? {} : { mentions: input.mentions }), ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }), ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }) })
    })
    // A copy of the group that takes the post into its outbox answers it with seq 0 (it has no place in the log yet): the view keeps that.
    const queued = result.pending !== undefined || result.event.seq === 0
    const projected = toGroupEventView(queued ? { ...result.event, seq: 1 } : result.event, this.#own(bot))
    if (projected === null) throw new AgentApiError("internal_error", "The engine answered with a message this app cannot read.", 0)
    const shown = localizeEvent(this.#handles, owner, { botId: bot, groupId }, queued ? withSeq(projected, 0) : projected)
    return { event: shown, replayed: result.replayed === true, queued }
  }

  /**
   * Stop (SDK 1.4.25): any member ends what is running in the group. Routed like a post: through the home when it is connected, else through
   * a copy, which hands it to the home (`pending`). An engine without the capability is refused in the app's own words, not with a 404.
   */
  async stopConversation(botId: string, groupId: string): Promise<GroupStopView> {
    const bot = await this.#readBot(groupId, botId)
    const result = await this.#call(bot, async (backend) => {
      if (!(await this.#o.registry.features(bot)).groupOpenRouting || backend.stopGroup === undefined) throw new AgentApiError("unsupported", NO_OPEN_ROUTING, 0)
      return await backend.stopGroup(groupId)
    })
    return { stopped: result.stopped === true, floor: result.floor === "running" ? "running" : "quiet", pending: result.pending === true }
  }

  /** Free conversation is only asked of an engine that offers it: an older one would refuse with a bare `invalid_request`. */
  async #needOpenRouting(bot: string, routing: GroupRoutingView): Promise<void> {
    if (routing.policy === "open" && !(await this.#o.registry.features(bot, { fresh: true })).groupOpenRouting) throw new AgentApiError("unsupported", NO_OPEN_ROUTING, 0)
  }

  /**
   * Whether free conversation, `@all` and Stop are offered for a group: the engine it is read through offers them and, when that is a copy,
   * so does the home (the home is what routes and acts on them; a home this app does not run is not asked: the copy's answer stands).
   */
  async #openRouting(bot: string, place: GroupPlaceView): Promise<boolean> {
    try {
      if (!(await this.#o.registry.features(bot)).groupOpenRouting) return false
      if (place.viaHome || place.homeBotId === null || place.homeBotId === bot || !this.#links.ready(place.homeBotId)) return true
      return (await this.#o.registry.features(place.homeBotId)).groupOpenRouting
    } catch { return false }
  }

  /** Takes back a post that is still waiting for the home (it is in the outbox of the copy it was posted on). */
  async withdraw(botId: string, groupId: string, eventId: string): Promise<GroupDetailView> {
    if (!this.#places.has(groupId)) await this.#readBot(groupId, botId).catch(() => undefined)
    const placement = this.#places.get(groupId)
    const copies = (placement?.holders ?? [botId]).filter((bot) => bot !== placement?.homeBot && this.#links.ready(bot))
    for (const bot of copies) {
      const view = await this.#call(bot, (backend) => backend.getGroup(groupId)).catch(() => null)
      if (view === null || !(view.pending ?? []).some((post) => post.eventId === eventId)) continue
      try { await this.#call(bot, (backend) => backend.withdrawGroupPost!(groupId, eventId)) } catch (error) {
        if (error instanceof AgentApiError && error.code === "already_delivered") throw new AgentApiError("conflict", "It was already delivered to the group, so it cannot be taken back.", 409)
        if (error instanceof AgentApiError && error.code === "in_flight") throw new AgentApiError("conflict", "It is being delivered right now, so it cannot be taken back. Try again in a moment.", 409)
        throw error
      }
      return await this.get(bot, groupId)
    }
    throw new AgentApiError("not_found", "That post is not waiting any more: it was delivered, or taken back already.", 404)
  }

  async read(botId: string, groupId: string, seq: number): Promise<GroupReadView> {
    const bot = await this.#readBot(groupId, botId)
    const result = await this.#call(bot, (backend) => backend.readGroup(groupId, seq))
    return { readSeq: Number.isSafeInteger(result.readSeq) ? result.readSeq : 0, unread: Number.isSafeInteger(result.unread) && result.unread >= 0 ? result.unread : 0 }
  }

  /**
   * A bounded page of the log: the events just before `before`, or after `after`, or (neither) the newest ones. The log has no holes, so a
   * page is exactly the seqs between two bounds; it is read from the engine's own event stream, and the stream is closed at the bound.
   */
  async history(botId: string, groupId: string, input: { after?: number; before?: number; limit?: number }, owner: object = this.#anonymous): Promise<GroupHistoryView> {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), GROUP_LIMITS.page)
    const bot = await this.#readBot(groupId, botId)
    return await this.#call(bot, async (backend) => {
      const head = (await backend.getGroup(groupId)).headSeq
      let start: number
      let end: number
      if (input.before !== undefined) { end = Math.min(input.before - 1, head); start = Math.max(0, end - limit) } else if (input.after !== undefined) { start = Math.min(input.after, head); end = Math.min(head, start + limit) } else { end = head; start = Math.max(0, head - limit) }
      const events = end > start ? await this.#collect(backend, bot, groupId, start, end, owner) : []
      return { events, headSeq: head, hasEarlier: (events[0]?.seq ?? start + 1) > 1 }
    })
  }

  // ---------------------------------------------------------------- pins (phase G3)

  /** A person confirms or rejects an Agent's pin proposal. It goes to the group's home (a decision on the room's own record), and answers the group as it is now. */
  async pinDecide(botId: string, groupId: string, pinId: string, decision: "confirm" | "reject"): Promise<GroupDetailView> {
    const home = await this.#homeBot(groupId, botId)
    return await this.#pinCall(home, groupId, (backend) => backend.decideGroupPin!(groupId, pinId, decision))
  }

  /** A person takes a pin off the board. */
  async pinRemove(botId: string, groupId: string, pinId: string): Promise<GroupDetailView> {
    const home = await this.#homeBot(groupId, botId)
    return await this.#pinCall(home, groupId, (backend) => backend.removeGroupPin!(groupId, pinId))
  }

  async #pinCall(bot: string, groupId: string, fn: (backend: GroupsBackend) => Promise<unknown>): Promise<GroupDetailView> {
    try {
      await this.#memoryCall(bot, fn)
    } catch (error) {
      if (error instanceof AgentApiError && error.toolCode !== undefined && PIN_TOOL_WORDS[error.toolCode] !== undefined) throw new AgentApiError(error.code, PIN_TOOL_WORDS[error.toolCode]!, error.status, error.toolCode)
      if (error instanceof AgentApiError && error.code === "not_found") throw new AgentApiError("not_found", PIN_NOT_FOUND, 404)
      throw error
    }
    return await this.#detail(bot, await this.#call(bot, (backend) => backend.getGroup(groupId)))
  }

  /** A call on an engine that has group memory (the capability is read fresh: an older engine says so in the app's words). */
  async #memoryCall<T>(botId: string, fn: (backend: GroupsBackend) => Promise<T>): Promise<T> {
    return await this.#call(botId, async (backend) => {
      if (!(await this.#o.registry.features(botId)).groupMemory || backend.decideGroupPin === undefined || backend.removeGroupPin === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return await fn(backend)
    })
  }

  /** The engine a group is read through now (its home when connected, else a copy): where its files are fetched from and uploaded to. */
  routeRead(groupId: string, hint: string): Promise<string> { return this.#readBot(groupId, hint) }
  // The routes the memory service (main/group-memory.ts) uses: the same engine routing as the group calls above.
  /** The engine a group's own record is changed on (its home). */
  routeHome(groupId: string, hint?: string): Promise<string> { return this.#homeBot(groupId, hint) }
  /** The engine an Agent lives on (its owner's), else the hint. */
  routeOwner(agent: AgentTarget, hint: string): string { return this.#ownerBot(agent, hint) }
  /** Whether an Agent is one of this person's (its owner's account is one this app runs an engine for). */
  isMine(agent: AgentTarget): boolean { return this.#links.botOfAccount(agent.ownerAccountId) !== undefined }
  /** The group as the engine the group is read through answers, read raw (the memory service projects what it needs). */
  async groupRaw(botId: string, groupId: string): Promise<GroupView> { const bot = await this.#readBot(groupId, botId); return await this.#call(bot, (backend) => backend.getGroup(groupId)) }

  // ---------------------------------------------------------------- turns waiting for the owner

  /**
   * The run of a turn parked for its owner, as an ordinary run view without its id. The page names `{ groupId, agent, grantSeq }`; the run
   * id comes from the group's own `waiting` list (owner-scoped) and stays here. A turn that no longer waits is `not_found`, in words.
   */
  async waitingGet(botId: string, groupId: string, agent: AgentTarget, grantSeq: number): Promise<GroupWaitingView> {
    const bot = this.#ownerBot(agent, botId)
    return await this.#call(bot, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      return await this.#waitingView(bot, wait, await backend.getRun(wait.runId))
    })
  }

  /** Decides one approval of a waiting turn through the ordinary run door (`approve`). Only approve or reject: a group run takes no standing approval. */
  async waitingDecide(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, input: { approvalId: string; expectedRevision: number; decision: "approve" | "reject" }): Promise<GroupWaitingView> {
    const bot = this.#ownerBot(agent, botId)
    return await this.#call(bot, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      if (wait.kind !== "approval") throw new AgentApiError("invalid_request", NOT_WAITING_APPROVAL, 0)
      const run = await backend.approve(wait.runId, input.approvalId, { expectedRevision: input.expectedRevision, decision: input.decision })
      return await this.#waitingView(bot, wait, run)
    })
  }

  /** Answers the question of a waiting turn (`reply`). */
  async waitingReply(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, input: { expectedRevision: number; message: string }): Promise<GroupWaitingView> {
    const bot = this.#ownerBot(agent, botId)
    return await this.#call(bot, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      if (wait.kind !== "input") throw new AgentApiError("invalid_request", NOT_WAITING_QUESTION, 0)
      const run = await backend.reply(wait.runId, { expectedRevision: input.expectedRevision, message: input.message })
      return await this.#waitingView(bot, wait, run)
    })
  }

  /** The group's current waiting entry for the turn the page names, with its run id (which never leaves here). */
  async #waitOf(backend: GroupsBackend, groupId: string, agent: AgentTarget, grantSeq: number): Promise<{ agent: AgentTarget; grantSeq: number; kind: GroupWaitKind; runId: string }> {
    const group = await backend.getGroup(groupId)
    for (const entry of group.waiting ?? []) {
      if (entry.grantSeq !== grantSeq || entry.agent.ownerAccountId !== agent.ownerAccountId || entry.agent.agentId !== agent.agentId) continue
      if (typeof entry.runId !== "string" || entry.runId === "" || (entry.kind !== "approval" && entry.kind !== "input")) break
      return { agent: { ownerAccountId: entry.agent.ownerAccountId, agentId: entry.agent.agentId }, grantSeq: entry.grantSeq, kind: entry.kind, runId: entry.runId }
    }
    throw new AgentApiError("not_found", NO_LONGER_WAITING, 404)
  }

  async #waitingView(botId: string, wait: { agent: AgentTarget; grantSeq: number; kind: GroupWaitKind }, run: RunView): Promise<GroupWaitingView> {
    return toGroupWaitingView(run, wait, await this.#o.registry.features(botId))
  }

  // ---------------------------------------------------------------- live subscriptions

  /**
   * Starts (or restarts) the live subscription of one group for `sink`, through the engine the group is read through now. `after`: the page's
   * newest seq; absent, the newest events are replayed. The subscription follows the home: it moves to another engine (and back) without
   * repeating or dropping an event, because the cursor is a seq and the log has no holes.
   */
  async openGroup(botId: string, groupId: string, sink: GroupSink, after?: number): Promise<void> {
    if (this.#stopped) return
    const bot = await this.#readBot(groupId, botId)
    // The capability is checked (and the group must exist) before anything is started.
    const start = await this.#call(bot, async (backend) => { const head = (await backend.getGroup(groupId)).headSeq; return Math.min(after ?? Math.max(0, head - GROUP_LIMITS.tail), head) })
    const previous = this.#entries.get(groupId)
    previous?.abort.abort()
    const entry: Entry = { botId: bot, groupId, sinks: new Set(previous?.sinks ?? []), abort: new AbortController(), cursor: start, generation: this.#generationOf(bot), ended: false, state: null }
    entry.sinks.add(sink)
    this.#entries.set(groupId, entry)
    if (entry.generation === null) { this.#state(entry, "reconnecting", { message: "The engine is not running." }); return }
    void this.#run(entry, entry.abort)
  }

  /** The window stops watching this group. */
  closeGroup(_botId: string, groupId: string, sink: GroupSink): void {
    const entry = this.#entries.get(groupId)
    if (entry === undefined) return
    entry.sinks.delete(sink)
    if (entry.sinks.size === 0) this.#drop(entry)
  }

  /** The window behind `sink` is gone (closed, reloaded): drop it everywhere, stop streams nobody watches. */
  detach(sink: GroupSink): void {
    for (const entry of [...this.#entries.values()]) {
      entry.sinks.delete(sink)
      if (entry.sinks.size === 0) this.#drop(entry)
    }
  }

  /** A bot was removed or its engine will not come back: its streams move to a copy on another engine, or end when there is none. */
  stopBot(botId: string): void { for (const entry of [...this.#entries.values()]) if (entry.botId === botId && !this.#retarget(entry)) this.#end(entry, "gone") }

  /**
   * Brings the subscriptions in line with the engines: a stream follows the home when it is connected and a copy when it is not (and goes
   * back), pauses while no engine holds the group, starts again after a new key, and ends when the bot it reads through was removed and no
   * other engine holds the group.
   */
  reconcile(): void {
    if (this.#stopped) return
    for (const entry of [...this.#entries.values()]) {
      if (!this.#retarget(entry)) this.#end(entry, "gone")
    }
  }

  /** Points the entry at the engine it should read through now. False: the bot is gone and nothing else holds the group. */
  #retarget(entry: Entry): boolean {
    const placement = this.#places.get(entry.groupId)
    const desired = placement === undefined ? (this.#o.registry.has(entry.botId) ? entry.botId : undefined) : this.#routeOf(placement)
    if (desired === undefined) {
      if (!this.#o.registry.has(entry.botId)) return false
      if (entry.generation !== null) { entry.abort.abort(); entry.generation = null; this.#state(entry, "reconnecting", { message: placement === undefined ? "The engine is not running." : notConnectedText(placement.place.homeName ?? OTHER_COMPUTER) }) }
      return true
    }
    const generation = this.#generationOf(desired)
    if (desired === entry.botId && generation === entry.generation) return true
    entry.abort.abort()
    entry.botId = desired
    entry.generation = generation
    if (generation === null) { this.#state(entry, "reconnecting", { message: "The engine is not running." }); return true }
    entry.abort = new AbortController()
    void this.#run(entry, entry.abort)
    return true
  }

  /** The app is quitting. */
  stop(): void {
    this.#stopped = true
    for (const entry of this.#entries.values()) entry.abort.abort()
    this.#entries.clear()
    for (const cancel of [...this.#wait]) cancel()
  }

  // ---------------------------------------------------------------- internals

  #generationOf(botId: string): string | null { return this.#o.engines().find((engine) => engine.botId === botId)?.generation ?? null }

  /** A call on a backend that has groups: not an A2A bot, and an engine that advertises them (else the app's own words, not a 404). */
  async #call<T>(botId: string, fn: (backend: GroupsBackend) => Promise<T>): Promise<T> {
    if (this.#o.registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", NOT_VOXLOOM_GROUPS, 0)
    if (!(await this.#o.registry.features(botId, { fresh: true })).groups) throw new AgentApiError("unsupported", NO_GROUPS, 0)
    return await this.#o.registry.call(botId, async (backend) => {
      if (NEEDED.some((name) => backend[name] === undefined)) throw new AgentApiError("unsupported", NO_GROUPS, 0)
      return await fn(backend as GroupsBackend)
    })
  }

  /** The Agents of `agents` that live on `host`'s engine, and the rest with the machine each lives on. An Agent of an account no machine runs is refused. */
  async #split(host: string, agents: readonly AgentTarget[]): Promise<{ local: AgentTarget[]; remote: RemoteMember[]; a2a: boolean }> {
    const local: AgentTarget[] = []
    const remote: RemoteMember[] = []
    const sources = await this.memberSources(host, agents)
    for (const source of sources) {
      if (source.bot === host) local.push(source.agent)
      else remote.push(source)
    }
    return { local, remote, a2a: sources.some((source) => source.expectedKind === "a2a") }
  }

  /** Resolve each pick on its owner. Only the desktop group registration admits a QCA. Private QCA targets
   * are also visible to an SSH engine's group resolver, but never in its directory of ordinary local Agents. */
  async memberSources(hint: string, agents: readonly AgentTarget[], home: string = hint): Promise<RemoteMember[]> {
    const directories = new Map<string, AgentInfo[]>()
    const sources: RemoteMember[] = []
    const desktop = this.#o.ownAccount(LOCAL_ENGINE_ID)
    const targets = this.#o.qcaTargets?.() ?? []
    for (const agent of agents) {
      const registered = agent.ownerAccountId === desktop ? targets.find(target => target.botId === agent.agentId) : undefined
      if (registered !== undefined) {
        if (registered.state !== "ready" || registered.agent === null || !sameAgent(registered.agent, agent)) {
          throw new AgentApiError("unavailable", registered.state === "ready" ? QCA_REASONS.not_registered : QCA_REASONS[registered.state], 0)
        }
        sources.push({ bot: LOCAL_ENGINE_ID, agent, expectedKind: "qca" })
        continue
      }
      const bot = this.#links.botOfAccount(agent.ownerAccountId) ?? (this.#o.ownAccount(hint) === agent.ownerAccountId ? hint : undefined)
      if (bot === undefined) throw new AgentApiError("not_granted", `${NOT_OWNER_TEXT}: ask its owner to add it from their own account.`, 0)
      let directory = directories.get(bot)
      if (directory === undefined) {
        directory = await this.#o.registry.call(bot, backend => backend.agents())
        directories.set(bot, directory)
      }
      const row = directory.find(item => sameAgent(item, agent))
      if (row !== undefined && row.kind === "a2a") {
        if (!row.enabled) throw new AgentApiError("not_granted", "This imported Agent is disabled. Turn it on, then add it.", 0)
        await this.#a2aAdmission(bot, home, row)
        sources.push({ bot, agent, expectedKind: "a2a" })
        continue
      }
      if (row === undefined || !(row.kind === "local" && row.enabled && row.access !== "imported" && row.a2aSummary === undefined)) {
        throw new AgentApiError("not_granted", "Choose an enabled Agent you own on that machine, an enabled A2A Agent you imported, or a Qoder Cloud Agent registered on This computer.", 0)
      }
      sources.push({ bot, agent, expectedKind: "local" })
    }
    return sources
  }

  /**
   * An Agent its owner imported over A2A may join when it is one the person imported (not a replica this app made of an SSH server's Agent), it has
   * a card to call, and both the engine that holds it and the group's home take A2A members: else the words say which machine needs updating.
   */
  async #a2aAdmission(bot: string, home: string, row: AgentInfo): Promise<void> {
    const machine = this.#links.nameOf(bot)
    const replica = this.#o.sshReplicas?.(bot).get(row.ref)
    if (replica !== undefined || looksLikeSshReplica(row)) throw new AgentApiError("not_granted", a2aReplicaReason(replica ?? "its own machine"), 0)
    if (row.callable?.submitTask !== true || row.a2aSummary === undefined || row.a2aSummary.host === "") throw new AgentApiError("invalid_request", A2A_NO_CARD, 0)
    if (!(await this.#a2aEngine(bot))) throw new AgentApiError("unsupported", a2aEngineTooOld(machine, "owner"), 0)
    if (home !== bot && !(await this.#a2aEngine(home))) throw new AgentApiError("unsupported", a2aEngineTooOld(this.#links.nameOf(home), "home"), 0)
  }

  async #a2aEngine(bot: string): Promise<boolean> {
    try { return (await this.#o.registry.features(bot, { fresh: true })).groupA2aMembers } catch { return false }
  }

  /** Whether the group's home (and the engine it is read through) takes imported A2A Agents: the same rule as `#openRouting`. */
  async #a2aMembers(bot: string, place: GroupPlaceView): Promise<boolean> {
    try {
      if (!(await this.#o.registry.features(bot)).groupA2aMembers) return false
      if (place.viaHome || place.homeBotId === null || place.homeBotId === bot || !this.#links.ready(place.homeBotId)) return true
      return (await this.#o.registry.features(place.homeBotId)).groupA2aMembers
    } catch { return false }
  }

  /** The bot whose engine runs an Agent (its owner's account), else the hint. */
  #ownerBot(agent: AgentTarget, hint: string): string { return this.#links.botOfAccount(agent.ownerAccountId) ?? hint }

  /**
   * The detail the page sees: the engine's view projected, the place of the group, the Agents' machines and presence, and the turns waiting
   * for the owner on every engine of the person (an Agent on another machine parks its turn there).
   */
  async #detail(bot: string, view: GroupView): Promise<GroupDetailView> {
    const place = this.#placeOf(view, bot)
    const detail = toGroupDetailView(view, this.#own(bot), { botId: bot, place })
    if (detail === null) throw new AgentApiError("internal_error", "The engine answered with a group this app cannot read.", 0)
    const placement = this.#places.get(detail.groupId)
    const others = (placement?.holders ?? []).filter((holder) => holder !== bot && this.#links.ready(holder))
    const waiting = [...detail.waiting]
    for (const other of others) {
      const raw = await this.#call(other, (backend) => backend.getGroup(detail.groupId)).catch(() => null)
      const projected = raw === null ? null : toGroupDetailView(raw, this.#own(other), { botId: other, place })
      for (const wait of projected?.waiting ?? []) if (!waiting.some((known) => known.grantSeq === wait.grantSeq && sameAgent(known.agent, wait.agent))) waiting.push(wait)
    }
    const members = detail.members.map((member) => {
      if (member.kind !== "agent") return member
      const owner = this.#links.botOfAccount(member.agent.ownerAccountId)
      return { ...member, machine: owner === undefined ? OTHER_COMPUTER : this.#links.nameOf(owner), presence: this.#presenceOf(view, bot, owner) }
    })
    return { ...detail, members, waiting: waiting.slice(0, GROUP_LIMITS.members), openRouting: await this.#openRouting(bot, place), a2aMembers: await this.#a2aMembers(bot, place) }
  }

  /**
   * Whether the engine an Agent runs on is connected to the group, as far as this app can tell: the engine it reads through is connected;
   * an engine this app runs that is not connected is offline; another is what the home (or, from a copy, what the home last said through it)
   * reports, and `unknown` when the app only sees a copy whose own link is down.
   */
  #presenceOf(view: GroupView, readBot: string, ownerBot: string | undefined): GroupPresenceState {
    if (ownerBot === undefined) return "unknown"
    if (ownerBot === readBot) return "connected"
    if (!this.#links.ready(ownerBot)) return "offline"
    const engineId = this.#links.engineIdOf(ownerBot)
    if (view.isHome === false && view.home?.engineId === engineId) return view.home?.reachable === true ? "connected" : "unknown"
    const state = view.presence?.engines.find((engine) => engine.engineId === engineId)?.state
    return state === "connected" || state === "offline" ? state : "unknown"
  }

  /** The logged events with `start < seq <= end`, read from the engine's stream and projected. */
  async #collect(backend: GroupsBackend, botId: string, groupId: string, start: number, end: number, owner: object): Promise<GroupEventView[]> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), this.#o.historyTimeoutMs ?? 15_000)
    const events: GroupEventView[] = []
    const own = this.#own(botId)
    try {
      for await (const frame of backend.groupEvents(groupId, { after: start, signal: abort.signal })) {
        if (!isLogged(frame)) continue
        const view = toGroupEventView(frame, own)
        if (view !== null && frame.seq > start && frame.seq <= end) events.push(localizeEvent(this.#handles, owner, { botId, groupId }, view))
        if (frame.seq >= end) break
      }
    } catch (error) {
      if (abort.signal.aborted) throw new AgentApiError("unavailable", "The group's history did not arrive in time. Try again.", 0)
      throw error
    } finally { clearTimeout(timer); abort.abort() }
    return events.slice(0, GROUP_LIMITS.page)
  }

  async #run(entry: Entry, abort: AbortController): Promise<void> {
    const { signal } = abort
    let failures = 0
    while (!signal.aborted && !entry.ended) {
      const botId = entry.botId
      const bot = this.#o.registry.get(botId)
      if (bot === undefined) { if (!this.#retarget(entry)) this.#end(entry, "gone"); return }
      try {
        const backend = await bot.backend()
        if (signal.aborted) return
        if (backend.groupEvents === undefined || backend.getGroup === undefined) { this.#end(entry, "failed", NO_GROUPS); return }
        // A copy that is behind what was already shown waits to catch up: nothing is shown twice, and nothing is skipped.
        if ((await backend.getGroup(entry.groupId)).headSeq < entry.cursor) throw new BehindError()
        for await (const frame of backend.groupEvents(entry.groupId, { after: entry.cursor, signal })) {
          if (signal.aborted) return
          failures = 0
          this.#frame(entry, botId, frame)
          if (entry.ended) return
        }
        if (entry.ended) return
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof BehindError) this.#state(entry, "reconnecting", { message: "This copy of the group is catching up." })
        else if (error instanceof AgentApiError && error.code === "unauthorized") await bot.refreshCredential().catch(() => false)
        else if (error instanceof AgentApiError && error.status >= 400 && error.status < 500) {
          // A final verdict of the engine (an unknown group, a cursor ahead of the log, no right to read it): it will not change by asking again.
          this.#end(entry, error.status === 404 ? "gone" : "failed", error.status === 404 ? undefined : error.message)
          return
        } else this.#o.log?.("group stream failed", error)
      }
      if (signal.aborted || entry.ended) return
      failures += 1
      this.#state(entry, "reconnecting")
      await this.#sleep((this.#o.backoffMs ?? defaultBackoff)(failures), signal)
    }
  }

  #frame(entry: Entry, botId: string, frame: GroupStreamMessage): void {
    const own = this.#own(botId)
    if (frame.type === "ready") { this.#state(entry, "live"); return }
    if (isLogged(frame)) {
      if (frame.seq <= entry.cursor) return
      entry.cursor = frame.seq
      const event = toGroupEventView(frame, own)
      if (event !== null) this.#send(entry, { type: "event", botId: entry.botId, groupId: entry.groupId, event })
      if (frame.type === "group.deleted") this.#end(entry, "deleted")
      return
    }
    // `link.closed` (SDK 1.4.22): the home ended this computer's link (left, removed, group deleted). The copy stays readable; the page says so.
    if ((frame as { type: string }).type === "link.closed") {
      const reason = (frame as { reason?: unknown }).reason
      if (reason === "left" || reason === "removed" || reason === "group_deleted") this.#send(entry, { type: "linkClosed", botId: entry.botId, groupId: entry.groupId, reason })
      return
    }
    const live = toGroupLiveView(frame, own)
    if (live !== null) this.#send(entry, { type: "live", botId: entry.botId, groupId: entry.groupId, frame: live })
  }

  #send(entry: Entry, message: GroupStreamView): void {
    for (const sink of [...entry.sinks]) {
      // Each window is shown its own handles for the files of an event.
      const shown = message.type === "event" ? { ...message, event: localizeEvent(this.#handles, sink, { botId: entry.botId, groupId: entry.groupId }, message.event) } : message
      if (!sink.send(EVENT_GROUP, shown)) entry.sinks.delete(sink)
    }
    if (entry.sinks.size === 0) this.#drop(entry)
  }

  #state(entry: Entry, state: GroupStreamState, extra: { closed?: GroupClosedReason; message?: string } = {}): void {
    if (entry.state === state && extra.closed === undefined) return
    entry.state = state
    this.#send(entry, { type: "state", botId: entry.botId, groupId: entry.groupId, state, ...(extra.closed === undefined ? {} : { closed: extra.closed }), ...(extra.message === undefined ? {} : { message: extra.message.slice(0, 300) }) })
  }

  /** Stops the stream and forgets the entry without telling anyone (nobody is watching). */
  #drop(entry: Entry): void {
    entry.ended = true
    entry.abort.abort()
    if (this.#entries.get(entry.groupId) === entry) this.#entries.delete(entry.groupId)
  }

  /** The group's stream is over for a reason the page should know. */
  #end(entry: Entry | undefined, closed: GroupClosedReason, message?: string): void {
    if (entry === undefined || entry.ended) return
    this.#state(entry, "closed", { closed, ...(message === undefined ? {} : { message }) })
    this.#drop(entry)
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const cancel = (this.#o.schedule ?? defaultSchedule)(() => { this.#wait.delete(cancel); signal.removeEventListener("abort", onAbort); resolve() }, ms)
      const onAbort = (): void => { cancel(); this.#wait.delete(cancel); resolve() }
      this.#wait.add(cancel)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }
}

/** A copy of the group that has not reached the seq already shown (a switch of engine): wait, do not show a gap or a repeat. */
class BehindError extends Error {}

/** A logged event (it has an id and a seq); a live frame has neither. */
function isLogged(frame: GroupStreamMessage): frame is GroupEvent {
  return typeof (frame as { eventId?: unknown }).eventId === "string" && typeof (frame as { seq?: unknown }).seq === "number"
}
