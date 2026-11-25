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
import { AgentApiError, type AgentBackend, type GroupEvent, type GroupStreamMessage, type GroupView, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { GROUP_LIMITS, NO_GROUPS, NO_LONGER_WAITING, NOT_WAITING_APPROVAL, NOT_WAITING_QUESTION, type GroupWaitKind, type GroupWaitingView, NOT_MEMBER_TEXT, NOT_OWNER_TEXT, NOT_VOXLOOM_GROUPS, sameAgent, type GroupClosedReason, type GroupDetailView, type GroupEventView, type GroupHistoryView, type GroupPostView, type GroupReadView, type GroupRoutingView, type GroupStreamState, type GroupStreamView, type GroupSummaryView } from "../shared/groups.ts"
import { EVENT_GROUP, type AgentTarget } from "../shared/ipc.ts"
import type { EngineProbe } from "./account-events.ts"
import type { BackendRegistry } from "./backends.ts"
import { toGroupDetailView, toGroupWaitingView, toGroupEventView, toGroupLiveView, toGroupSummaryView } from "./project.ts"
/** One window's end of the group event channel (the same object as its run sink: it forwards any message to its page). */
export interface GroupSink { send(channel: string, message: GroupStreamView): boolean }

export interface GroupsOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "has" | "features">
  /** The signed-in account of a bot's engine (its owner), or null while unknown. */
  ownAccount(botId: string): string | null
  /** The engines as the app sees them: a new `generation` (the local key rotates on every engine start) restarts that bot's streams. */
  engines(): readonly EngineProbe[]
  log?: (message: string, error: unknown) => void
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
  botId: string
  groupId: string
  sinks: Set<GroupSink>
  abort: AbortController
  /** The newest seq forwarded: where a restart resumes. */
  cursor: number
  /** The engine generation the running pump was started for; null while the engine is away (the entry waits). */
  generation: string | null
  ended: boolean
  /** The last state sent, so a repeat is not sent twice. */
  state: GroupStreamState | null
}

const defaultBackoff = (failures: number): number => Math.min(30_000, 1_000 * 2 ** (failures - 1))
const defaultSchedule = (fn: () => void, ms: number): (() => void) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer) }
const keyOf = (botId: string, groupId: string): string => `${botId}\0${groupId}`

export class GroupsService {
  readonly #o: GroupsOptions
  readonly #entries = new Map<string, Entry>()
  readonly #wait = new Set<() => void>()
  #stopped = false

  constructor(options: GroupsOptions) { this.#o = options }

  /** The `botId/groupId` pairs with a live subscription (tests and diagnostics). */
  get open(): string[] { return [...this.#entries.values()].map((entry) => `${entry.botId}/${entry.groupId}`) }

  // ---------------------------------------------------------------- calls

  async list(botId: string): Promise<GroupSummaryView[]> {
    const rows = await this.#call(botId, (backend) => backend.listGroups())
    const own = this.#o.ownAccount(botId)
    return rows.slice(0, GROUP_LIMITS.groups).map((row) => toGroupSummaryView(row, own)).filter((row): row is GroupSummaryView => row !== null).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  async get(botId: string, groupId: string): Promise<GroupDetailView> {
    return this.#detail(botId, await this.#call(botId, (backend) => backend.getGroup(groupId)))
  }

  async create(botId: string, input: { name: string; agents: AgentTarget[]; routing?: GroupRoutingView }): Promise<GroupDetailView> {
    this.#ownedBySelf(botId, input.agents)
    return this.#detail(botId, await this.#call(botId, (backend) => backend.createGroup({ name: input.name.trim(), agents: input.agents, ...(input.routing === undefined ? {} : { routing: input.routing }) })))
  }

  async update(botId: string, groupId: string, patch: { name?: string; routing?: GroupRoutingView; waitSeconds?: number }): Promise<GroupDetailView> {
    return this.#detail(botId, await this.#call(botId, (backend) => backend.updateGroup(groupId, {
      ...(patch.name === undefined ? {} : { name: patch.name.trim() }), ...(patch.routing === undefined ? {} : { routing: patch.routing }),
      ...(patch.waitSeconds === undefined ? {} : { settings: { waiting: { ownerTimeoutSeconds: patch.waitSeconds } } }),
    })))
  }

  // ---------------------------------------------------------------- turns waiting for the owner

  /**
   * The run of a turn parked for its owner, as an ordinary run view without its id. The page names `{ groupId, agent, grantSeq }`; the run
   * id comes from the group's own `waiting` list (owner-scoped) and stays here. A turn that no longer waits is `not_found`, in words.
   */
  async waitingGet(botId: string, groupId: string, agent: AgentTarget, grantSeq: number): Promise<GroupWaitingView> {
    return await this.#call(botId, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      return await this.#waitingView(botId, wait, await backend.getRun(wait.runId))
    })
  }

  /** Decides one approval of a waiting turn through the ordinary run door (`approve`). Only approve or reject: a group run takes no standing approval. */
  async waitingDecide(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, input: { approvalId: string; expectedRevision: number; decision: "approve" | "reject" }): Promise<GroupWaitingView> {
    return await this.#call(botId, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      if (wait.kind !== "approval") throw new AgentApiError("invalid_request", NOT_WAITING_APPROVAL, 0)
      const run = await backend.approve(wait.runId, input.approvalId, { expectedRevision: input.expectedRevision, decision: input.decision })
      return await this.#waitingView(botId, wait, run)
    })
  }

  /** Answers the question of a waiting turn (`reply`). */
  async waitingReply(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, input: { expectedRevision: number; message: string }): Promise<GroupWaitingView> {
    return await this.#call(botId, async (backend) => {
      const wait = await this.#waitOf(backend, groupId, agent, grantSeq)
      if (wait.kind !== "input") throw new AgentApiError("invalid_request", NOT_WAITING_QUESTION, 0)
      const run = await backend.reply(wait.runId, { expectedRevision: input.expectedRevision, message: input.message })
      return await this.#waitingView(botId, wait, run)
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

  async delete(botId: string, groupId: string): Promise<void> {
    await this.#call(botId, (backend) => backend.deleteGroup(groupId))
    this.#end(this.#entries.get(keyOf(botId, groupId)), "deleted")
  }

  async addAgents(botId: string, groupId: string, agents: AgentTarget[]): Promise<GroupDetailView> {
    this.#ownedBySelf(botId, agents)
    return this.#detail(botId, await this.#call(botId, (backend) => backend.addGroupAgents(groupId, agents)))
  }

  async removeAgent(botId: string, groupId: string, agent: AgentTarget): Promise<GroupDetailView> {
    return this.#detail(botId, await this.#call(botId, (backend) => backend.removeGroupAgent(groupId, agent)))
  }

  /**
   * Posts as the owner. The page names the Agents it addressed by the refs the member list gave it; they are checked against the group's
   * CURRENT members here, so a stale or invented ref never reaches the engine as a mention.
   */
  async post(botId: string, groupId: string, input: { eventId: string; text: string; mentions: AgentTarget[]; replyTo?: string }): Promise<GroupPostView> {
    const result = await this.#call(botId, async (backend) => {
      if (input.mentions.length > 0) {
        const group = await backend.getGroup(groupId)
        const members = (group.members ?? []).flatMap((member) => (member.ref.kind === "agent" ? [{ ownerAccountId: member.ref.ownerAccountId, agentId: member.ref.agentId }] : []))
        if (input.mentions.some((mention) => !members.some((member) => sameAgent(member, mention)))) throw new AgentApiError("invalid_request", NOT_MEMBER_TEXT, 0)
      }
      return await backend.postGroupMessage(groupId, { eventId: input.eventId, text: input.text, ...(input.mentions.length === 0 ? {} : { mentions: input.mentions }), ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }) })
    })
    const event = toGroupEventView(result.event, this.#o.ownAccount(botId))
    if (event === null) throw new AgentApiError("internal_error", "The engine answered with a message this app cannot read.", 0)
    return { event, replayed: result.replayed === true }
  }

  async read(botId: string, groupId: string, seq: number): Promise<GroupReadView> {
    const result = await this.#call(botId, (backend) => backend.readGroup(groupId, seq))
    return { readSeq: Number.isSafeInteger(result.readSeq) ? result.readSeq : 0, unread: Number.isSafeInteger(result.unread) && result.unread >= 0 ? result.unread : 0 }
  }

  /**
   * A bounded page of the log: the events just before `before`, or after `after`, or (neither) the newest ones. The log has no holes, so a
   * page is exactly the seqs between two bounds; it is read from the engine's own event stream, and the stream is closed at the bound.
   */
  async history(botId: string, groupId: string, input: { after?: number; before?: number; limit?: number }): Promise<GroupHistoryView> {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), GROUP_LIMITS.page)
    return await this.#call(botId, async (backend) => {
      const head = (await backend.getGroup(groupId)).headSeq
      let start: number
      let end: number
      if (input.before !== undefined) { end = Math.min(input.before - 1, head); start = Math.max(0, end - limit) } else if (input.after !== undefined) { start = Math.min(input.after, head); end = Math.min(head, start + limit) } else { end = head; start = Math.max(0, head - limit) }
      const events = end > start ? await this.#collect(backend, botId, groupId, start, end) : []
      return { events, headSeq: head, hasEarlier: (events[0]?.seq ?? start + 1) > 1 }
    })
  }

  // ---------------------------------------------------------------- live subscriptions

  /** Starts (or restarts) the live subscription of one group for `sink`. `after`: the page's newest seq; absent, the newest events are replayed. */
  async openGroup(botId: string, groupId: string, sink: GroupSink, after?: number): Promise<void> {
    if (this.#stopped) return
    // The capability is checked (and the group must exist) before anything is started.
    const start = await this.#call(botId, async (backend) => { const head = (await backend.getGroup(groupId)).headSeq; return Math.min(after ?? Math.max(0, head - GROUP_LIMITS.tail), head) })
    const key = keyOf(botId, groupId)
    const previous = this.#entries.get(key)
    previous?.abort.abort()
    const entry: Entry = { botId, groupId, sinks: new Set(previous?.sinks ?? []), abort: new AbortController(), cursor: start, generation: this.#generationOf(botId), ended: false, state: null }
    entry.sinks.add(sink)
    this.#entries.set(key, entry)
    if (entry.generation === null) { this.#state(entry, "reconnecting", { message: "The engine is not running." }); return }
    void this.#run(entry, entry.abort)
  }

  /** The window stops watching this group. */
  closeGroup(botId: string, groupId: string, sink: GroupSink): void {
    const entry = this.#entries.get(keyOf(botId, groupId))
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

  /** A bot was removed or its engine will not come back: tell the windows, stop its streams. */
  stopBot(botId: string): void { for (const entry of [...this.#entries.values()]) if (entry.botId === botId) this.#end(entry, "gone") }

  /** Brings the subscriptions in line with the engines: pause one whose engine went, start again after a new key, end one whose bot was removed. */
  reconcile(): void {
    if (this.#stopped) return
    for (const entry of [...this.#entries.values()]) {
      if (!this.#o.registry.has(entry.botId)) { this.#end(entry, "gone"); continue }
      const generation = this.#generationOf(entry.botId)
      if (generation === entry.generation) continue
      entry.abort.abort()
      entry.generation = generation
      if (generation === null) { this.#state(entry, "reconnecting", { message: "The engine is not running." }); continue }
      entry.abort = new AbortController()
      void this.#run(entry, entry.abort)
    }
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

  #detail(botId: string, view: GroupView): GroupDetailView {
    const detail = toGroupDetailView(view, this.#o.ownAccount(botId))
    if (detail === null) throw new AgentApiError("internal_error", "The engine answered with a group this app cannot read.", 0)
    return detail
  }

  /** Only the owner's own Agents can be added; an imported Agent is refused here in the app's words, and by the engine regardless. */
  #ownedBySelf(botId: string, agents: readonly AgentTarget[]): void {
    const own = this.#o.ownAccount(botId)
    if (own !== null && agents.some((agent) => agent.ownerAccountId !== own)) throw new AgentApiError("not_granted", `${NOT_OWNER_TEXT}: ask its owner to add it from their own account.`, 0)
  }

  /** The logged events with `start < seq <= end`, read from the engine's stream and projected. */
  async #collect(backend: GroupsBackend, botId: string, groupId: string, start: number, end: number): Promise<GroupEventView[]> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), this.#o.historyTimeoutMs ?? 15_000)
    const events: GroupEventView[] = []
    const own = this.#o.ownAccount(botId)
    try {
      for await (const frame of backend.groupEvents(groupId, { after: start, signal: abort.signal })) {
        if (!isLogged(frame)) continue
        const view = toGroupEventView(frame, own)
        if (view !== null && frame.seq > start && frame.seq <= end) events.push(view)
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
      const bot = this.#o.registry.get(entry.botId)
      if (bot === undefined) { this.#end(entry, "gone"); return }
      try {
        const backend = await bot.backend()
        if (signal.aborted) return
        if (backend.groupEvents === undefined) { this.#end(entry, "failed", NO_GROUPS); return }
        for await (const frame of backend.groupEvents(entry.groupId, { after: entry.cursor, signal })) {
          if (signal.aborted) return
          failures = 0
          this.#frame(entry, frame)
          if (entry.ended) return
        }
        if (entry.ended) return
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof AgentApiError && error.code === "unauthorized") await bot.refreshCredential().catch(() => false)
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

  #frame(entry: Entry, frame: GroupStreamMessage): void {
    const own = this.#o.ownAccount(entry.botId)
    if (frame.type === "ready") { this.#state(entry, "live"); return }
    if (isLogged(frame)) {
      if (frame.seq <= entry.cursor) return
      entry.cursor = frame.seq
      const event = toGroupEventView(frame, own)
      if (event !== null) this.#send(entry, { type: "event", botId: entry.botId, groupId: entry.groupId, event })
      if (frame.type === "group.deleted") this.#end(entry, "deleted")
      return
    }
    const live = toGroupLiveView(frame, own)
    if (live !== null) this.#send(entry, { type: "live", botId: entry.botId, groupId: entry.groupId, frame: live })
  }

  #send(entry: Entry, message: GroupStreamView): void {
    for (const sink of [...entry.sinks]) if (!sink.send(EVENT_GROUP, message)) entry.sinks.delete(sink)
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
    if (this.#entries.get(keyOf(entry.botId, entry.groupId)) === entry) this.#entries.delete(keyOf(entry.botId, entry.groupId))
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

/** A logged event (it has an id and a seq); a live frame has neither. */
function isLogged(frame: GroupStreamMessage): frame is GroupEvent {
  return typeof (frame as { eventId?: unknown }).eventId === "string" && typeof (frame as { seq?: unknown }).seq === "number"
}
