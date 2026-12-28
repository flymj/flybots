// Registry of agent backends ("bots"). F1 has exactly one, the local VoxLoom; the shape (id, kind, name, describe()
// with capabilities) is what an A2A bot will implement in F2, so callers (IPC handlers, runs) never learn which kind
// they talk to. Credentials stay inside a Bot: callers only get an AgentBackend.
import { AgentApiError, checkCompatible, createAgentClient, supportsA2aImport, supportsA2aInboundPolicy, supportsA2aInbox, supportsA2aInvites, supportsAccountEvents, supportsActivity, supportsAgentSkills, supportsModels, supportsPlacement, supportsBundles, supportsChangeFields, supportsChanges, supportsContactChat, supportsContactGrants, supportsContactGroups, supportsContactRequests, supportsContacts, supportsConversations, supportsDingTalkRobots, supportsDingTalkDuties, supportsP2pRelay, supportsTwinDrafts, supportsGroupFiles, supportsGroupInvitations, supportsGroupMemory, supportsGroupA2aMembers, supportsGroupOpenRouting, supportsPersonalMemory, supportsGroups, supportsImagegen, supportsProviderKeyReuse, supportsRunImages, supportsRunUploads, supportsHostApprovals, supportsLibrarySkills, supportsManagement, supportsMcpManagement, supportsMcpOAuth, supportsProviders, supportsSchedules, supportsSkillInspect, supportsSkillSourceHosts, supportsTeamRemoteBots, supportsFriendLink, supportsFriends, supportsTeams, supportsWatches, type AgentBackend, type EventsOptions, type LoggedRunEvent, type Meta } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { BotView, HostEnvironmentToolView, HostEnvironmentView, PlacementView } from "../shared/model.ts"
import type { SidecarManager } from "./sidecar.ts"
import type { KeyHolder } from "./voxloom-key.ts"

export interface Bot {
  readonly id: string
  readonly kind: "voxloom" | "a2a" | "acp"
  readonly name: string
  /** Not shown in any list of bots. */
  readonly hidden?: boolean
  /** A usable backend, or an AgentApiError that says why not (not installed, not logged in, not running). */
  backend(): Promise<AgentBackend>
  /** After `unauthorized`: fetch a fresh credential. True when one was obtained and the call is worth retrying. */
  refreshCredential(): Promise<boolean>
  describe(cachedOnly?: boolean): Promise<BotView>
}

/** The Agent API revision 4 capabilities the app's gates follow (design D11). */
export interface Features {
  management: boolean; changes: boolean; hostApprovals: boolean; librarySkills: boolean; changeFields: boolean; activity: boolean; groups: boolean
  /** `groupMemory`: pins, the Dream report's group sections, per-group memory settings, forget. */
  groupMemory: boolean
  /** `personalMemory`: owner-door personal memory inspection and editing. */
  personalMemory: boolean
  /** `groupFiles`: files and pictures in groups. `runImages`: pictures in an ordinary run. */
  groupFiles: boolean
  /** `groupInvitations` (SDK 1.4.22): groups with other people: invitations, people, presence, the owner's controls and drafts. */
  groupInvitations: boolean
  /** `groupOpenRouting` (SDK 1.4.25): free conversation (routing `open`, with `unbounded`), `@all` and Stop. */
  groupOpenRouting: boolean
  /** `groupA2aMembers` (SDK 1.4.26): an Agent its owner imported over A2A can be a group member. */
  groupA2aMembers: boolean
  runImages: boolean
  runUploads: boolean
  /** `contacts` (SDK 1.5.1): contacts with people on other computers: cards, requests, accept, decline, remove. Optional: absent reads as false. */
  contacts?: boolean
  contactChat?: boolean
  contactGrants?: boolean
  contactGroups?: boolean
  /** People of an account server are asked by username and address (SDK 1.5.12). */
  contactRequests?: boolean
  /** `teams` (SDK 1.5.8): people with an account on this VoxLoom form teams and open their bots to them. */
  teams?: boolean
  /** `friends` (SDK 1.5.10): people with an account on this VoxLoom find each other by username. */
  friends?: boolean
  /** This VoxLoom, the person's own, can take the relay of a server they are signed in to. */
  friendLink?: boolean
  /** Agents on members' own computers can be opened to teams. */
  teamRemoteBots?: boolean
  p2pRelay?: boolean
  /** `agentPlacement`: a pending new-Agent Change may name a machine, and a decision may say `placement: "here"`. */
  placement: boolean
  /** Only on what `features()` returns, and only where `placement` is true and the registry knows the machines: how a Change's `placement` string reads on this bot. */
  placementOf?: (raw: unknown) => PlacementView | undefined
}
export const NO_FEATURES: Features = { management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, groups: false, groupMemory: false, personalMemory: false, groupFiles: false, groupInvitations: false, groupOpenRouting: false, groupA2aMembers: false, runImages: false, runUploads: false, placement: false }
export const featuresOf = (meta: Meta): Features => ({ management: supportsManagement(meta), changes: supportsChanges(meta), hostApprovals: supportsHostApprovals(meta), librarySkills: supportsLibrarySkills(meta), changeFields: supportsChangeFields(meta), activity: supportsActivity(meta), groups: supportsGroups(meta), groupMemory: supportsGroupMemory(meta), personalMemory: supportsPersonalMemory(meta), groupFiles: supportsGroupFiles(meta), groupInvitations: supportsGroupInvitations(meta), groupOpenRouting: supportsGroupOpenRouting(meta), groupA2aMembers: supportsGroupA2aMembers(meta), runImages: supportsRunImages(meta), runUploads: supportsRunUploads(meta), placement: supportsPlacement(meta), contacts: supportsContacts(meta), contactChat: supportsContactChat(meta), contactGrants: supportsContactGrants(meta), contactGroups: supportsContactGroups(meta), contactRequests: supportsContactRequests(meta), teams: supportsTeams(meta), friends: supportsFriends(meta), friendLink: supportsFriendLink(meta), teamRemoteBots: supportsTeamRemoteBots(meta), p2pRelay: supportsP2pRelay(meta) })
const FEATURE_TTL_MS = 30_000

export class BackendRegistry {
  readonly #bots = new Map<string, Bot>()
  readonly #features = new Map<string, { at: number; features: Features }>()
  /** Set by the core once it knows the machines Flybots runs bots on: how a `placement` name resolves for a Change living on a bot. */
  placements: ((onBotId: string, raw: unknown) => PlacementView | undefined) | null = null

  constructor(bots: readonly Bot[]) { for (const bot of bots) this.#bots.set(bot.id, bot) }

  add(bot: Bot): void { this.#bots.set(bot.id, bot) }
  remove(id: string): boolean { this.#features.delete(id); return this.#bots.delete(id) }

  list(): Bot[] { return [...this.#bots.values()] }
  get(id: string): Bot | undefined { return this.#bots.get(id) }
  has(id: string): boolean { return this.#bots.has(id) }
  /** Every bot, described in parallel: a bot that cannot be reached shows a `problem`, it does not hold the others up. */
  describeAll(activeBotId?: string): Promise<BotView[]> {
    return Promise.all(this.list().filter(bot => bot.hidden !== true).map(bot => bot.describe(bot.kind !== "voxloom" && activeBotId !== undefined && bot.id !== activeBotId)))
  }

  /**
   * What the bot's server can do (from `meta()`), as the app's own gates. A VoxLoom answer is reused for `FEATURE_TTL_MS`
   * (a run view is projected on every poll); `fresh` asks again, for a decision that must not rest on an old answer.
   * An A2A bot, or one that cannot be asked, has none.
   */
  async features(botId: string, options: { fresh?: boolean } = {}): Promise<Features> {
    const base = await this.#features0(botId, options)
    const resolve = this.placements
    return base.placement && resolve !== null ? { ...base, placementOf: (raw) => resolve(botId, raw) } : base
  }

  async #features0(botId: string, options: { fresh?: boolean }): Promise<Features> {
    const bot = this.#require(botId)
    if (bot.kind !== "voxloom") return NO_FEATURES
    const cached = this.#features.get(botId)
    if (options.fresh !== true && cached !== undefined && Date.now() - cached.at < FEATURE_TTL_MS) return cached.features
    try {
      const meta = await this.call(botId, (backend) => backend.meta())
      const features = featuresOf(meta)
      this.#features.set(botId, { at: Date.now(), features })
      return features
    } catch (error) {
      if (options.fresh === true) throw error
      return cached?.features ?? NO_FEATURES
    }
  }

  /** Runs `fn`; on `unauthorized` refreshes the credential once and runs it again. A second `unauthorized` surfaces. */
  async call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    const bot = this.#require(botId)
    try { return await fn(await bot.backend()) } catch (error) {
      if (!isUnauthorized(error) || !(await bot.refreshCredential())) throw error
    }
    return await fn(await bot.backend())
  }

  /** The run's event stream: refreshes a rotated credential once (including mid-stream via `after`) and seamlessly continues across quiet SSE connection closes while the run remains active. */
  async *events(botId: string, runId: string, options: EventsOptions = {}): AsyncGenerator<LoggedRunEvent> {
    const bot = this.#require(botId)
    let refreshed = false
    let cursor = options.after
    let idleResumes = 0
    let terminalDrained = false
    for (;;) {
      try {
        const backend = await bot.backend()
        for await (const logged of backend.events(runId, { ...(cursor === undefined ? {} : { after: cursor }), ...(options.signal === undefined ? {} : { signal: options.signal }) })) {
          idleResumes = 0
          cursor = logged.readSeq
          yield logged
        }
        return
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (!refreshed && isUnauthorized(error) && (await bot.refreshCredential())) {
          refreshed = true
          continue
        }
        if (idleResumes < MAX_IDLE_STREAM_RESUMES && isIdleStreamClose(error)) {
          const run = await this.call(botId, (backend) => backend.getRun(runId)).catch(() => null)
          if (run !== null) {
            if (!isTerminalRunStatus(run.status)) {
              idleResumes += 1
              continue
            }
            if (!terminalDrained) {
              terminalDrained = true
              continue
            }
            return
          }
        }
        throw error
      }
    }
  }

  #require(botId: string): Bot {
    const bot = this.#bots.get(botId)
    if (bot === undefined) throw new AgentApiError("not_found", "No such bot.", 404)
    return bot
  }
}

const MAX_IDLE_STREAM_RESUMES = 24
const isUnauthorized = (error: unknown): boolean => error instanceof AgentApiError && error.code === "unauthorized"
const isIdleStreamClose = (error: unknown): boolean =>
  error instanceof AgentApiError && error.code === "unavailable" && error.message.includes("the connection closed before the run finished")
const isTerminalRunStatus = (status: string): boolean => status === "completed" || status === "failed" || status === "cancelled"

/** What the app needs of an engine and its key, whoever holds them: a sidecar manager, or the account this computer is signed in to (account.ts). */
export type EngineProcess = Pick<SidecarManager, "view" | "origin" | "hasChild" | "onChange" | "retry" | "restart" | "cliCommand" | "isThisComputer" | "noteModelAdded">
export type EngineKeys = Pick<KeyHolder, "current" | "login" | "onChange" | "clear" | "refresh">

export interface LocalVoxloomDeps {
  sidecar: Pick<EngineProcess, "view" | "origin" | "onChange">
  keys: EngineKeys
  /** A VoxLoom on a server the user added (src/main/servers.ts): its own id and name, and it can be removed. Absent: the one on this machine. */
  server?: { id: string; name: string; host: string }
  /** Left out of the list of bots: a server used only for its teams. */
  hidden?: true
  /** Injectable for tests. */
  createClient?: typeof createAgentClient
}

export const LOCAL_VOXLOOM_ID = "voxloom"

/**
 * A VoxLoom this app runs through a sidecar manager, called with that VoxLoom's local key: the one on this machine
 * (started or attached), or one on a server the user added (started over ssh; same API, same capabilities).
 */
export class LocalVoxloomBot implements Bot {
  readonly id: string
  readonly kind = "voxloom" as const
  readonly name: string
  readonly hidden: boolean
  readonly #deps: LocalVoxloomDeps
  #built: { origin: string; token: string; client: AgentBackend } | null = null

  constructor(deps: LocalVoxloomDeps) {
    this.#deps = deps
    this.id = deps.server?.id ?? LOCAL_VOXLOOM_ID
    this.name = deps.server?.name ?? "VoxLoom"
    this.hidden = deps.hidden === true
    // `voxloom up` rotates its local key on every start, so whatever was fetched before a (re)start is stale.
    deps.sidecar.onChange((view) => { if (view.state === "running" || view.state === "attached") deps.keys.clear() })
  }

  async backend(): Promise<AgentBackend> {
    const { sidecar, keys } = this.#deps
    const origin = sidecar.origin
    if (origin === null) throw new AgentApiError("unavailable", unavailableText(sidecar.view.state, sidecar.view.reason, this.#deps.server?.host), 0)
    let key = keys.current()
    if (key === null || key.origin !== origin) {
      const result = await keys.refresh()
      if (!result.ok) throw new AgentApiError(result.reason === "not_logged_in" ? "unauthorized" : "unavailable", result.message, result.reason === "not_logged_in" ? 401 : 0)
      key = result.key
    }
    if (this.#built === null || this.#built.origin !== key.origin || this.#built.token !== key.token) {
      this.#built = { origin: key.origin, token: key.token, client: (this.#deps.createClient ?? createAgentClient)({ origin: key.origin, token: key.token }) }
    }
    return this.#built.client
  }

  async refreshCredential(): Promise<boolean> {
    this.#built = null
    return (await this.#deps.keys.refresh()).ok
  }

  async describe(): Promise<BotView> {
    const server = this.#deps.server
    const base = { id: this.id, kind: this.kind, name: this.name, removable: server !== undefined, hasKey: false, ...(server === undefined ? {} : { server: server.host }) }
    try {
      const meta = await (await this.backend()).meta()
      const compatible = checkCompatible(meta)
      if (!compatible.ok) return { ...base, capabilities: null, problem: `${compatible.reason} Update VoxLoom or this app.` }
      const conversations = supportsConversations(meta)
      const hostEnvironment = projectHostEnvironment(meta.hostEnvironment)
      return {
        ...base,
        capabilities: { conversations, approvals: true, streaming: true, taskGrouping: conversations, bundles: supportsBundles(meta), management: supportsManagement(meta), changes: supportsChanges(meta), hostApprovals: supportsHostApprovals(meta), librarySkills: supportsLibrarySkills(meta), ...(supportsSkillInspect(meta) ? { skillInspect: true } : {}), ...(supportsAgentSkills(meta) ? { agentSkills: true } : {}), ...(supportsMcpManagement(meta) ? { mcpManagement: true } : {}), ...(supportsSkillSourceHosts(meta) ? { skillSourceHosts: true } : {}), changeFields: supportsChangeFields(meta), activity: supportsActivity(meta), models: supportsModels(meta), providers: supportsProviders(meta), schedules: supportsSchedules(meta), ...(supportsDingTalkDuties(meta) ? { dingTalkDuties: true } : {}), ...(supportsDingTalkRobots(meta) ? { dingTalkRobots: true } : {}), ...(supportsTwinDrafts(meta) ? { twinDrafts: true } : {}), ...(supportsWatches(meta) ? { watches: true } : {}), a2aImport: supportsA2aImport(meta), a2aInvites: supportsA2aInvites(meta), ...(supportsA2aInbox(meta) ? { a2aInbox: true } : {}), ...(supportsA2aInboundPolicy(meta) ? { a2aInboundPolicy: true } : {}), mcpOAuth: supportsMcpOAuth(meta), ...(supportsAccountEvents(meta) ? { accountEvents: true } : {}), ...(supportsGroups(meta) ? { groups: true } : {}), ...(supportsGroupMemory(meta) ? { groupMemory: true } : {}), ...(supportsPersonalMemory(meta) ? { personalMemory: true } : {}), ...(supportsGroupFiles(meta) ? { groupFiles: true } : {}), ...(supportsGroupInvitations(meta) ? { groupInvitations: true } : {}), ...(supportsGroupOpenRouting(meta) ? { groupOpenRouting: true } : {}), ...(supportsGroupA2aMembers(meta) ? { groupA2aMembers: true } : {}), ...(supportsRunImages(meta) ? { runImages: true } : {}), ...(supportsRunUploads(meta) ? { runUploads: true } : {}), ...(supportsImagegen(meta) ? { imagegen: true } : {}), ...(supportsProviderKeyReuse(meta) ? { providerKeyReuse: true } : {}), ...(supportsContacts(meta) ? { contacts: true } : {}), ...(supportsContactChat(meta) ? { contactChat: true } : {}), ...(supportsContactGrants(meta) ? { contactGrants: true } : {}), ...(supportsContactGroups(meta) ? { contactGroups: true } : {}), ...(supportsP2pRelay(meta) ? { p2pRelay: true } : {}), ...(meta.capabilities.chatTimeline === true ? { chatTimeline: true } : {}), ...(meta.capabilities.steer === true ? { steer: true } : {}) },
        ...(hostEnvironment === undefined ? {} : { hostEnvironment }),
        ...(conversations ? {} : { problem: "This VoxLoom is too old for conversations; update it (voxloom update)." }),
      }
    } catch (error) {
      return { ...base, capabilities: null, problem: error instanceof AgentApiError ? error.message : "VoxLoom could not be reached." }
    }
  }
}

/** Whitelists and bounds the optional `meta.hostEnvironment` summary before crossing IPC. */
export function projectHostEnvironment(raw: unknown): HostEnvironmentView | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.mode !== "host" && record.mode !== "isolated") return undefined
  const tools = Array.isArray(record.detectedTools) ? record.detectedTools : []
  const detectedTools: HostEnvironmentToolView[] = []
  for (const item of tools.slice(0, 64)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const tool = item as Record<string, unknown>
    if (tool.found === false) continue
    const id = typeof tool.id === "string" ? tool.id.trim().slice(0, 64) : ""
    const cli = typeof tool.cli === "string" ? tool.cli.trim().slice(0, 64) : ""
    const binary = typeof tool.binary === "string" ? tool.binary.trim().slice(0, 512) : ""
    if (id === "" || cli === "" || binary === "") continue
    detectedTools.push({ id, cli, binary })
  }
  return { mode: record.mode, detectedTools }
}

function unavailableText(state: string, reason: string | undefined, host?: string): string {
  if (host !== undefined) {
    switch (state) {
      case "not_installed": return "This Flybots has no engine to copy to the server."
      case "starting": return `Connecting to ${host}…`
      case "failed": return `${host} could not be used${reason === undefined ? "." : `: ${reason}`}`
      case "already_running_elsewhere": return `Another Flybots (or a terminal) already runs your bots on ${host}. Close it, then retry; or make ${host} your main computer to use it from several.`
      default: return `Not connected to ${host}.`
    }
  }
  switch (state) {
    case "not_installed": return "VoxLoom is not installed."
    case "starting": return "VoxLoom is starting."
    case "failed": return `VoxLoom did not start${reason === undefined ? "" : `: ${reason}`}`
    case "already_running_elsewhere": return "Another VoxLoom holds this data directory but is not reachable yet."
    default: return "VoxLoom is not running."
  }
}
