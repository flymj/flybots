// What an Agent keeps from groups, in the main process (design 2026-11-25-group-chat.md section 4, phase G3). Electron-free and injectable.
//
// Routing (the same engine routing as the group calls, main/groups.ts): the group's own record (its memory policy) goes to the group's HOME;
// everything that belongs to an Agent (its per-group settings, its Dream report, forgetting what it learnt, sharing one of its memories with
// groups) goes to the engine the AGENT lives on, which is its owner's. Only the owner's own Agents are ever asked: the engine's owner door
// refuses anything else, and this service says so first, in words.
//
// The page names `{ agent, groupId }`; ids the engine minted (report, candidate, entry) are only sent back. An answer is a projection
// (project-memory.ts): no account id of another person, no run id, bounded text.
import { AgentApiError, type AgentBackend, type GroupView } from "../../vendor/voxloom-agent-client/src/index.ts"
import {
  FORGET_NOT_CONFIRMED, NO_GROUP_MEMORY, NOT_VOXLOOM_MEMORY, decisionErrorText,
  type DreamDecisionInput, type DreamDecisionView, type DreamReportView, type ForgetView, type GroupMemoryOverview, type GroupMemoryPolicy, type OnLeaveSetting, type PromoteSetting,
} from "../shared/group-memory.ts"
import { GROUP_ID, NOT_MEMBER_TEXT, sameAgent } from "../shared/groups.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import type { GroupsService } from "./groups.ts"
import { authorNamesOf, noAuthorNames, toDreamReportView, toMemorySettingsView, type AuthorNames } from "./project-memory.ts"

export interface GroupMemoryOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "features">
  routes: Pick<GroupsService, "routeHome" | "routeOwner" | "isMine" | "groupRaw">
  /** The native confirmation before the entries of an Agent's memory that came from a group are removed (the page cannot give it). */
  confirmForget?(input: { agent: string; group: string }): Promise<boolean>
}

export const NOT_YOUR_AGENT = "Only the owner of an Agent decides what it keeps. This Agent is not yours."

export class GroupMemoryService {
  readonly #o: GroupMemoryOptions
  constructor(options: GroupMemoryOptions) { this.#o = options }

  /** A call on the engine `botId` that has group memory: not an A2A bot, and an engine that says so (else the app's own words, not a 404). */
  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    if (this.#o.registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", NOT_VOXLOOM_MEMORY, 0)
    if (!(await this.#o.registry.features(botId, { fresh: true })).groupMemory) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
    return await this.#o.registry.call(botId, fn)
  }

  /** The engine of one of YOUR Agents. */
  #agentBot(agent: AgentTarget, hint: string): string {
    if (!this.#o.routes.isMine(agent)) throw new AgentApiError("not_granted", NOT_YOUR_AGENT, 403)
    return this.#o.routes.routeOwner(agent, hint)
  }

  // ---------------------------------------------------------------- the group's policy and your Agents' settings

  /** The group's memory policy and, for each of YOUR Agents that is a member, what its owner chose for this group. */
  async overview(botId: string, groupId: string): Promise<GroupMemoryOverview> {
    const raw = await this.#o.routes.groupRaw(botId, groupId)
    const policy = raw.settings?.memory === "stays_here" ? "stays_here" : "may_be_learnt"
    const supported = Array.isArray(raw.pins) || Array.isArray(raw.pinProposals)
    if (!supported) return { policy, supported: false, agents: [] }
    const mine = (Array.isArray(raw.members) ? raw.members : []).flatMap((member) => {
      const ref = member?.ref
      if (ref?.kind !== "agent" || typeof ref.ownerAccountId !== "string" || typeof ref.agentId !== "string") return []
      const agent = { ownerAccountId: ref.ownerAccountId, agentId: ref.agentId }
      return this.#o.routes.isMine(agent) ? [{ agent, name: String((member as { displayName?: unknown }).displayName ?? "Agent").replace(/[\u0000-\u001f]/gu, " ").trim().slice(0, 120) || "Agent" }] : []
    })
    const agents = await Promise.all(mine.map(async ({ agent, name }) => {
      try {
        const settings = await this.#call(this.#o.routes.routeOwner(agent, botId), (backend) => {
          if (backend.groupMemorySettings === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
          return backend.groupMemorySettings(agent, groupId)
        })
        return { agent, name, supported: true, ...toMemorySettingsView(settings) }
      } catch (error) {
        const unsupported = error instanceof AgentApiError && error.code === "unsupported"
        return { agent, name, supported: !unsupported, promote: "ask" as const, onLeave: "archive_30d" as const, error: error instanceof AgentApiError ? error.message : "This Agent's engine could not be asked." }
      }
    }))
    return { policy, supported: true, agents }
  }

  /** The group's own setting (`settings.memory`): to the home, like any change of the group. */
  async setPolicy(botId: string, groupId: string, policy: GroupMemoryPolicy): Promise<GroupMemoryOverview> {
    const home = await this.#o.routes.routeHome(groupId, botId)
    await this.#call(home, (backend) => {
      if (backend.updateGroup === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return backend.updateGroup(groupId, { settings: { memory: policy } })
    })
    return await this.overview(botId, groupId)
  }

  /** What the owner of one Agent chose for one group (`promote`, `onLeave`): to the engine the Agent runs on. */
  async setAgent(botId: string, groupId: string, agent: AgentTarget, patch: { promote?: PromoteSetting; onLeave?: OnLeaveSetting }): Promise<GroupMemoryOverview> {
    const bot = this.#agentBot(agent, botId)
    await this.#memberCheck(botId, groupId, agent)
    await this.#call(bot, (backend) => {
      if (backend.setGroupMemorySettings === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return backend.setGroupMemorySettings(agent, groupId, patch)
    })
    return await this.overview(botId, groupId)
  }

  async #memberCheck(botId: string, groupId: string, agent: AgentTarget): Promise<GroupView> {
    const raw = await this.#o.routes.groupRaw(botId, groupId)
    const member = (Array.isArray(raw.members) ? raw.members : []).some((item) => item?.ref?.kind === "agent" && sameAgent(item.ref as AgentTarget, agent))
    if (!member) throw new AgentApiError("invalid_request", NOT_MEMBER_TEXT, 0)
    return raw
  }

  /**
   * "Forget what <Agent> learnt in this group": the Agent's notebook for the group and what it proposed from it, and with `alsoPromoted` the
   * entries of its memory whose origin is this group. Irreversible. The page asks first in its own words; when the memory entries go too the
   * MAIN process asks once more with a native dialog (a page cannot click it): without the hook nothing is removed.
   */
  async forget(botId: string, groupId: string, agent: AgentTarget, alsoPromoted: boolean): Promise<ForgetView> {
    const bot = this.#agentBot(agent, botId)
    if (!GROUP_ID.test(groupId)) throw new AgentApiError("invalid_request", "No such group.", 0)
    if (alsoPromoted) {
      const raw = await this.#o.routes.groupRaw(botId, groupId).catch(() => null)
      const member = (raw?.members ?? []).find((item) => item?.ref?.kind === "agent" && sameAgent(item.ref as AgentTarget, agent))
      const agentName = String((member as { displayName?: unknown } | undefined)?.displayName ?? "this Agent").slice(0, 120)
      const group = raw?.name ?? "this group"
      const confirmed = this.#o.confirmForget === undefined ? false : await this.#o.confirmForget({ agent: agentName, group })
      if (!confirmed) throw new AgentApiError("not_granted", FORGET_NOT_CONFIRMED, 0)
    }
    const forgotten = await this.#call(bot, (backend) => {
      if (backend.forgetGroupMemory === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return backend.forgetGroupMemory(agent, groupId, alsoPromoted)
    })
    const count = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0)
    return { notebook: forgotten?.notebook === true, candidates: count(forgotten?.candidates), promoted: count(forgotten?.promoted) }
  }

  // ---------------------------------------------------------------- the Dream report

  /** The group sections of the Agent's Dream report, or null when no night looked at a group. */
  async dreamReport(botId: string, agent: AgentTarget): Promise<DreamReportView | null> {
    const bot = this.#agentBot(agent, botId)
    return await this.#call(bot, async (backend) => {
      if (backend.dreamReport === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      const report = await backend.dreamReport(agent)
      // Authors are named by the member list of each group the report speaks of (read once per section on the Agent's own engine); a group that cannot be read leaves them "Someone".
      const ids = [...new Set((report?.groups?.sections ?? []).flatMap((section) => (typeof section?.groupId === "string" && GROUP_ID.test(section.groupId) ? [section.groupId] : [])))].slice(0, 10)
      const names = new Map<string, AuthorNames>()
      await Promise.all(ids.map(async (id) => { names.set(id, authorNamesOf(backend.getGroup === undefined ? null : await backend.getGroup(id).catch(() => null))) }))
      return toDreamReportView(report, agent, (groupId) => names.get(groupId) ?? noAuthorNames)
    })
  }

  /**
   * The owner's decisions on candidates (approve, reject), and "not from this group again". The engine checks each against today's policy and says
   * why one was refused; the answer carries those reasons in words and the report as it is now (a first approval puts an entry on probation, a second
   * confirms it).
   */
  async dreamDecide(botId: string, agent: AgentTarget, input: DreamDecisionInput): Promise<DreamDecisionView> {
    const bot = this.#agentBot(agent, botId)
    const answer = await this.#call(bot, (backend) => {
      if (backend.decideDream === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return backend.decideDream(agent, { reportId: input.reportId, decisions: input.decisions, ...(input.groupPolicy === undefined ? {} : { groupPolicy: input.groupPolicy, groupId: input.groupId! }) })
    })
    const results = (Array.isArray(answer?.results) ? answer.results : []).slice(0, input.decisions.length + 1).flatMap((item) => {
      if (typeof item?.candidateId !== "string" || (item.decision !== "approve" && item.decision !== "reject")) return []
      const state = item.state === "proposed" || item.state === "probation" || item.state === "confirmed" || item.state === "rejected" ? item.state : undefined
      return [{ candidateId: item.candidateId, decision: item.decision, ok: item.ok === true, ...(state === undefined ? {} : { state }), ...(item.ok === true ? {} : { error: decisionErrorText(typeof item.error === "string" ? item.error : undefined) }) }]
    })
    const report = await this.dreamReport(botId, agent).catch(() => null)
    return { results, report }
  }

  // ---------------------------------------------------------------- sharing one memory with groups

  /** Which groups' runs may read one memory entry of the Agent: nobody (null), every group of the owner ("groups") or one ("group:<id>"). */
  async setShareable(botId: string, agent: AgentTarget, entryId: string, shareable: string | null): Promise<{ entryId: string; shareable: string | null }> {
    const bot = this.#agentBot(agent, botId)
    const answer = await this.#call(bot, (backend) => {
      if (backend.setMemoryShareable === undefined) throw new AgentApiError("unsupported", NO_GROUP_MEMORY, 0)
      return backend.setMemoryShareable(agent, entryId, shareable)
    })
    const value = typeof answer?.shareable === "string" && (answer.shareable === "groups" || /^group:[A-Za-z0-9_-]{26}$/u.test(answer.shareable)) ? answer.shareable : null
    return { entryId, shareable: value }
  }
}
