// A small world of engines that can be linked as one person (VoxLoom SDK 1.4.19, `groupLinks`), scripted by a test: person links, attestations,
// replicas, tokens, the outbox, presence, the home moving. Not the engine (no signatures, no turns); it keeps the CALL SEQUENCE and the
// answers of docs/group-links-client-wiring.md honest, and every method can be made to fail (`failures`) so each partial failure is exercised.
import { AgentApiError, type AgentAttestation, type AgentRef, type GroupEvent, type GroupEventsOptions, type GroupHomeInfo, type GroupLinkGrant, type GroupMember, type GroupStreamMessage, type GroupSummary, type GroupView, type Meta, type PersonLink, type PersonLinkSignature, type PostGroupMessageInput, type SignedPersonLink, type CreateGroupInput, type UpdateGroupInput, type AgentInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupLinks } from "../src/main/group-links.ts"
import type { QcaGroupTargetView } from "../src/shared/groups.ts"
import { GroupsService } from "../src/main/groups.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

interface WorldGroup { id: string; name: string; home: string; legacy: boolean; events: GroupEvent[]; members: GroupMember[]; routing: GroupSummary["routing"] }

export class LinkWorld {
  readonly engines = new Map<string, LinkEngine>()
  readonly groups = new Map<string, WorldGroup>()
  /** engine id -> is the engine's link listener reachable from the others (false: its replicas freeze, a home that is away). */
  readonly away = new Set<string>()
  /** `${groupId}|${engineId}` -> the current token of the member engine. */
  readonly tokens = new Map<string, string>()
  n = 0
  wakers = new Set<() => void>()
  wake(): void { for (const wake of [...this.wakers]) wake() }
  engine(botId: string): LinkEngine { return this.engines.get(botId)! }
}

const ID = (n: number): string => `G${String(n).padStart(25, "0")}`

export class LinkEngine extends FakeBackend {
  readonly engineId: string
  readonly accountId: string
  /** The origin this engine advertises (`meta.engine.link`); absent: it cannot host. */
  link: { origin: string; certPin?: string } | undefined
  readonly signed = new Map<string, SignedPersonLink>()
  /** The group links this engine holds as a member: groupId -> home engine id. */
  readonly holds = new Map<string, { homeEngineId: string; token: string }>()
  /** Posts this engine accepted for a home that was away: groupId -> posts. */
  readonly outbox = new Map<string, Array<{ eventId: string; text: string; at: number }>>()
  readonly qca = new Set<string>()
  readonly agentNames = new Map<string, string>()
  /** The last replicated head per group while the home was away. */
  readonly frozen = new Map<string, number>()
  /** Calls with their arguments, in order (never the token). */
  readonly log: string[] = []
  groupsCapability = true
  linksCapability = true
  /** `capabilities.groupOpenRouting` (SDK 1.4.25). */
  openRoutingCapability = true
  /** `capabilities.groupA2aMembers` (SDK 1.4.26). */
  a2aMembersCapability = true
  /** Agents (by id) that are imports over A2A, not local Agents: `agents()` lists them as `kind: "a2a"`. */
  readonly a2a = new Set<string>()
  /** What `stopGroup` was asked on this engine. */
  stops: string[] = []

  constructor(readonly world: LinkWorld, readonly botId: string, accountId: string, link?: { origin: string; certPin?: string }) {
    super()
    this.engineId = `eng-${botId}`.padEnd(12, "0")
    this.accountId = accountId
    this.link = link
    world.engines.set(botId, this)
  }

  override async meta(): Promise<Meta> {
    this.calls.push("meta"); this.fail("meta")
    return { backend: "agent-api", product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } },
      capabilities: { conversations: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: false, groups: this.groupsCapability, accountEvents: true, ...(this.openRoutingCapability ? { groupOpenRouting: true } : {}), ...(this.a2aMembersCapability ? { groupA2aMembers: true } : {}), ...(this.linksCapability ? { groupLinks: true } : {}) },
      ...(this.linksCapability ? { engine: { id: this.engineId, publicKey: `pk-${this.botId}`, fingerprint: "ab:cd", ...(this.link === undefined ? {} : { link: this.link }) } } : {}) } as Meta
  }
  addAgent(agentId: string, name: string): AgentRef { this.agentNames.set(agentId, name); return { ownerAccountId: this.accountId, agentId } }
  override async agents(): Promise<AgentInfo[]> { return [...this.agentNames].filter(([agentId]) => !this.qca.has(agentId)).map(([agentId, name]) => ({ ref: `${this.accountId}/${agentId}`, ownerAccountId: this.accountId, agentId, revision: 1, name, access: "owner", serviceProfile: this.a2a.has(agentId) ? "a2a" : "local", kind: this.a2a.has(agentId) ? "a2a" : "local", enabled: true, callable: { submitTask: true, getTask: true, update: true }, ...(this.a2a.has(agentId) ? { a2aSummary: { host: "provider.example", auth: "bearer", pinned: true, allowPrivate: false, skills: [] } } : {}) }) as AgentInfo) }

  #g(id: string): WorldGroup { const group = this.world.groups.get(id); if (group === undefined) throw new AgentApiError("not_found", "Group not found.", 404); return group }
  #holdsGroup(group: WorldGroup): boolean { return group.home === this.engineId || this.holds.has(group.id) }
  #isHome(group: WorldGroup): boolean { return group.home === this.engineId }
  #homeAway(group: WorldGroup): boolean { return this.world.away.has(group.home) }
  /** The head this engine can show: the home's own log; a copy follows it while the home is reachable, else it is frozen. */
  #head(group: WorldGroup): number {
    if (this.#isHome(group)) return group.events.length
    if (!this.#homeAway(group)) { this.frozen.set(group.id, group.events.length); return group.events.length }
    return this.frozen.get(group.id) ?? group.events.length
  }
  #append(group: WorldGroup, author: unknown, type: string, body: unknown, eventId?: string): GroupEvent {
    const seq = group.events.length + 1
    const event = { groupId: group.id, seq, eventId: eventId ?? `ev-${seq}-${++this.world.n}`, author, at: 1_000 + seq, type, body } as unknown as GroupEvent
    group.events.push(event)
    this.world.wake()
    return event
  }
  #summary(group: WorldGroup): GroupSummary {
    const head = this.#head(group)
    const events = group.events.slice(0, head)
    const last = [...events].reverse().find((event) => event.type === "message.posted")
    return { groupId: group.id, isHome: this.#isHome(group), name: group.name, routing: group.routing, memberCount: group.members.length, agentCount: group.members.filter((m) => m.ref.kind === "agent").length, headSeq: head, createdAt: 1, lastActivityAt: events.at(-1)?.at ?? 1,
      lastMessage: last === undefined ? null : { seq: last.seq, at: last.at, author: last.author, text: (last.body as { text: string }).text }, readSeq: 0, unread: 0 }
  }
  #view(group: WorldGroup): GroupView {
    const home: GroupHomeInfo = this.#isHome(group) ? { engineId: this.engineId, isSelf: true, reachable: true, state: "self", since: null }
      : { engineId: group.home, isSelf: false, reachable: !this.#homeAway(group) && this.holds.get(group.id)?.homeEngineId === group.home, state: this.holds.get(group.id)?.homeEngineId !== group.home ? "not_linked" : this.#homeAway(group) ? "unreachable" : "linked", since: this.#homeAway(group) ? 5_000 : null, ...(this.holds.get(group.id)?.homeEngineId !== group.home && this.holds.has(group.id) ? { reason: "home_moved" } : {}) }
    const engines = [...new Set(group.members.flatMap((m) => (m.ref.kind === "agent" && (m.ref as { engineId?: string }).engineId !== undefined ? [(m.ref as { engineId: string }).engineId] : [])))].filter((id) => id !== this.engineId)
    const presence = { source: this.#isHome(group) ? "home" as const : "replica" as const, engines: engines.map((engineId) => ({ engineId, state: this.#isHome(group) ? (this.world.away.has(engineId) ? "offline" as const : "connected" as const) : home.reachable ? "connected" as const : "unknown" as const, since: null })), owners: [] }
    return { ...this.#summary(group), settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 }, waiting: { ownerTimeoutSeconds: 1800 }, home: group.legacy ? null : group.home, history: "all" }, creator: { kind: "human", accountId: this.accountId }, members: group.members, activeTurns: [], waiting: [],
      home, pending: [...(this.outbox.get(group.id) ?? [])], presence }
  }

  // ---- person links
  async personLinks(): Promise<SignedPersonLink[]> { this.calls.push("personLinks"); this.log.push("personLinks"); this.fail("personLinks"); return [...this.signed.values()] }
  async signPersonLink(link: PersonLink): Promise<PersonLinkSignature> {
    this.calls.push("signPersonLink"); this.log.push("signPersonLink"); this.fail("signPersonLink")
    if (!link.accounts.some((a) => a.engineId === this.engineId && a.accountId === this.accountId)) throw new AgentApiError("not_own_account", "not your account", 403)
    return { engineId: this.engineId, publicKey: `pk-${this.botId}`, signature: `sig-${this.botId}` }
  }
  async putPersonLink(signed: SignedPersonLink): Promise<SignedPersonLink> { this.calls.push("putPersonLink"); this.log.push("putPersonLink"); this.fail("putPersonLink"); this.signed.set(signed.link.personId, signed); return signed }
  async deletePersonLink(personId: string): Promise<boolean> { this.calls.push("deletePersonLink"); this.log.push("deletePersonLink"); this.fail("deletePersonLink"); return this.signed.delete(personId) }

  // ---- groups
  async listGroups(): Promise<GroupSummary[]> { this.calls.push("listGroups"); this.fail("listGroups"); return [...this.world.groups.values()].filter((g) => this.#holdsGroup(g)).map((g) => this.#summary(g)) }
  async getGroup(id: string): Promise<GroupView> { this.calls.push("getGroup"); this.fail("getGroup"); const g = this.#g(id); if (!this.#holdsGroup(g)) throw new AgentApiError("not_found", "Group not found.", 404); return this.#view(g) }
  async createGroup(input: CreateGroupInput): Promise<GroupView> {
    this.calls.push("createGroup"); this.log.push("createGroup"); this.fail("createGroup")
    const group: WorldGroup = { id: ID(this.world.groups.size + 1), name: input.name, home: this.engineId, legacy: false, events: [], members: [], routing: input.routing ?? { policy: input.agents.length === 1 ? "single" : "mention_only" } }
    this.world.groups.set(group.id, group)
    this.#append(group, { kind: "human", accountId: this.accountId }, "group.created", { name: group.name })
    group.members.push({ ref: { kind: "human", accountId: this.accountId }, handle: "You", displayName: "You", role: "admin", via: input.agents, own: false, joinedSeq: 2 })
    for (const agent of input.agents) this.#join(group, agent, undefined)
    return this.#view(group)
  }
  #join(group: WorldGroup, agent: AgentRef, engineId: string | undefined, kind?: "local" | "qca" | "a2a"): void {
    if (kind === undefined && engineId === undefined && this.a2a.has(agent.agentId)) kind = "a2a"
    if (kind === "a2a" && !this.a2aMembersCapability) throw new AgentApiError("not_granted", "This engine cannot take an imported A2A Agent.", 403, "a2a_unsupported")
    const name = this.world.engines.get(engineId === undefined ? this.botId : [...this.world.engines.values()].find((e) => e.engineId === engineId)!.botId)!.agentNames.get(agent.agentId) ?? agent.agentId
    const ref = { kind: "agent" as const, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, ...(engineId === undefined ? {} : { engineId }) }
    group.members.push({ ref, ...(kind === "qca" || kind === "a2a" ? { agentKind: kind } : {}), handle: name, displayName: name, role: "member", via: [], own: false, joinedSeq: group.events.length + 1 })
    this.#append(group, { kind: "system" }, "member.joined", { member: ref, role: "member", handle: name, displayName: name })
  }
  async updateGroup(id: string, patch: UpdateGroupInput): Promise<GroupView> {
    this.calls.push("updateGroup"); this.fail("updateGroup")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "This engine holds a copy of the group; the engine that sequences it takes this change.", 409, "not_home")
    if (patch.name !== undefined) group.name = patch.name
    if (patch.routing !== undefined) group.routing = patch.routing
    this.log.push(`update:${JSON.stringify(patch.routing ?? null)}`)
    this.#append(group, { kind: "human", accountId: this.accountId }, "settings.changed", { ...(patch.name === undefined ? {} : { name: patch.name }), ...(patch.routing === undefined ? {} : { routing: patch.routing }) })
    return this.#view(group)
  }
  async deleteGroup(id: string): Promise<void> { this.calls.push("deleteGroup"); const group = this.#g(id); if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home"); this.world.groups.delete(id) }
  async addGroupAgents(id: string, agents: AgentRef[]): Promise<GroupView> {
    this.calls.push("addGroupAgents"); this.log.push("addGroupAgents"); this.fail("addGroupAgents")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home")
    for (const agent of agents) this.#join(group, agent, undefined)
    return this.#view(group)
  }
  async removeGroupAgent(id: string, agent: AgentRef): Promise<GroupView> {
    this.calls.push("removeGroupAgent"); this.log.push(`removeGroupAgent:${agent.agentId}`); this.fail("removeGroupAgent")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home")
    const index = group.members.findIndex((m) => m.ref.kind === "agent" && m.ref.agentId === agent.agentId)
    if (index < 0) throw new AgentApiError("not_found", "That Agent is not in the group.", 404)
    const [gone] = group.members.splice(index, 1)
    this.#append(group, { kind: "human", accountId: this.accountId }, "member.removed", { member: gone!.ref, cascade: [] })
    return this.#view(group)
  }
  async postGroupMessage(id: string, input: PostGroupMessageInput): Promise<{ event: GroupEvent; replayed: boolean; pending?: { eventId: string; text: string; at: number } }> {
    this.calls.push("postGroupMessage"); this.log.push(`post:${input.eventId}`); this.fail("postGroupMessage")
    const group = this.#g(id)
    const known = group.events.find((event) => event.eventId === input.eventId)
    if (known !== undefined) return { event: known, replayed: true }
    if (this.#isHome(group)) return { event: this.#append(group, { kind: "human", accountId: this.accountId }, "message.posted", { text: input.text, mentions: [] }, input.eventId), replayed: false }
    // A copy: the post goes to the outbox (202); `deliver` sends it when the home is reachable.
    const pending = { eventId: input.eventId, text: input.text, at: 2_000 }
    const list = this.outbox.get(id) ?? []
    if (!list.some((post) => post.eventId === input.eventId)) this.outbox.set(id, [...list, pending])
    return { event: { groupId: id, seq: 0, eventId: input.eventId, author: { kind: "human", accountId: this.accountId }, at: pending.at, type: "message.posted", body: { text: input.text, mentions: [] } } as unknown as GroupEvent, replayed: false, pending }
  }
  /** Sends what the outbox holds to the home (once, in order) if it can be reached. */
  deliver(): void {
    for (const [id, posts] of [...this.outbox]) {
      const group = this.world.groups.get(id)
      if (group === undefined || this.#homeAway(group)) continue
      for (const post of posts) if (!group.events.some((event) => event.eventId === post.eventId)) this.#append(group, { kind: "human", accountId: this.accountId }, "message.posted", { text: post.text, mentions: [] }, post.eventId)
      this.outbox.delete(id)
    }
  }
  async withdrawGroupPost(id: string, eventId: string): Promise<void> {
    this.calls.push("withdrawGroupPost"); this.log.push(`withdraw:${eventId}`); this.fail("withdrawGroupPost")
    const group = this.#g(id)
    if (group.events.some((event) => event.eventId === eventId)) throw new AgentApiError("already_delivered", "delivered", 409)
    const posts = this.outbox.get(id) ?? []
    if (!posts.some((post) => post.eventId === eventId)) throw new AgentApiError("not_found", "no such pending post", 404)
    this.outbox.set(id, posts.filter((post) => post.eventId !== eventId))
  }
  /** Stop: the home answers for itself; a copy always hands it to the home (`pending`). */
  async stopGroup(id: string): Promise<{ stopped: boolean; seq: number | null; floor: "running" | "quiet"; pending?: true }> {
    this.calls.push("stopGroup"); this.log.push("stop"); this.fail("stopGroup"); this.stops.push(id)
    const group = this.#g(id)
    if (this.#isHome(group)) return { stopped: false, seq: null, floor: "quiet" }
    return { stopped: true, seq: null, floor: "running", pending: true }
  }
  async readGroup(id: string, seq: number): Promise<{ readSeq: number; unread: number }> { this.calls.push("readGroup"); void this.#g(id); return { readSeq: seq, unread: 0 } }

  // ---- group links
  async attestGroupAgent(agent: AgentRef): Promise<AgentAttestation> {
    this.calls.push("attestGroupAgent"); this.log.push(`attest:${agent.agentId}`); this.fail("attestGroupAgent")
    if (!this.agentNames.has(agent.agentId) || agent.ownerAccountId !== this.accountId) throw new AgentApiError("not_owner", "not yours", 403)
    return { body: { engineId: this.engineId, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, name: this.agentNames.get(agent.agentId)!, kind: this.qca.has(agent.agentId) ? "qca" : this.a2a.has(agent.agentId) ? "a2a" : "local", issuedAt: 1, expiresAt: 600_001 }, publicKey: `pk-${this.botId}`, signature: "s" }
  }
  async addRemoteGroupAgents(id: string, remote: AgentAttestation[]): Promise<{ group: GroupView; links?: GroupLinkGrant[] }> {
    this.calls.push("addRemoteGroupAgents"); this.log.push("addRemote"); this.fail("addRemoteGroupAgents")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home")
    if (this.link === undefined) throw new AgentApiError("unavailable", "This engine has no group-link listener.", 503)
    const links: GroupLinkGrant[] = []
    for (const attestation of remote) {
      const there = [...this.world.engines.values()].find((e) => e.engineId === attestation.body.engineId)
      const mine = [...this.signed.values()].find((signed) => signed.link.accounts.some((a) => a.engineId === attestation.body.engineId))
      if (there === undefined || mine === undefined) throw new AgentApiError("not_owner", "no person link ties these accounts", 403)
      this.#join(group, { ownerAccountId: attestation.body.ownerAccountId, agentId: attestation.body.agentId }, attestation.body.engineId, attestation.body.kind)
      if (!this.world.tokens.has(`${id}|${attestation.body.engineId}`) && !links.some((l) => l.engineId === attestation.body.engineId)) links.push(this.#mint(id, attestation.body.engineId))
    }
    return { group: this.#view(group), ...(links.length === 0 ? {} : { links }) }
  }
  #mint(groupId: string, engineId: string): GroupLinkGrant {
    const token = `tok-${++this.world.n}`
    this.world.tokens.set(`${groupId}|${engineId}`, token)
    return { engineId, token, expiresAt: 9e12, home: { engineId: this.engineId, publicKey: `pk-${this.botId}`, origin: this.link?.origin ?? "https://127.0.0.1:1", ...(this.link?.certPin === undefined ? {} : { certPin: this.link.certPin }) } }
  }
  async mintGroupLinkToken(id: string, engineId: string): Promise<GroupLinkGrant> {
    this.calls.push("mintGroupLinkToken"); this.log.push(`mint:${engineId}`); this.fail("mintGroupLinkToken")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home")
    return this.#mint(id, engineId)
  }
  async putGroupLink(id: string, input: { home: { engineId: string; publicKey: string; origin: string; certPin?: string }; token: string }): Promise<GroupHomeInfo> {
    this.calls.push("putGroupLink"); this.log.push(`put:${id.slice(-2)}`); this.fail("putGroupLink")
    if (this.world.tokens.get(`${id}|${this.engineId}`) !== input.token) throw new AgentApiError("token_refused", "This token is not the current one.", 403)
    this.holds.set(id, { homeEngineId: input.home.engineId, token: input.token })
    this.world.wake()
    return { engineId: input.home.engineId, isSelf: false, reachable: true, state: "linked", since: null }
  }
  async groupLinks(): Promise<Array<{ groupId: string; home: GroupHomeInfo; headSeq: number; pending: number }>> {
    this.calls.push("groupLinks"); this.fail("groupLinks")
    return [...this.holds].map(([groupId, link]) => { const group = this.world.groups.get(groupId); const view = group === undefined ? null : this.#view(group); return { groupId, home: view?.home ?? { engineId: link.homeEngineId, isSelf: false, reachable: false, state: "not_linked", since: null }, headSeq: group === undefined ? 0 : this.#head(group), pending: (this.outbox.get(groupId) ?? []).length } })
  }
  async removeGroupLink(id: string): Promise<void> { this.calls.push("removeGroupLink"); this.log.push(`removeLink:${id.slice(-2)}`); this.holds.delete(id) }

  async handoffGroupHome(id: string, to: string): Promise<GroupView> {
    this.calls.push("handoffGroupHome"); this.log.push(`handoff:${to}`); this.fail("handoffGroupHome")
    const group = this.#g(id)
    if (!this.#isHome(group)) throw new AgentApiError("placement_elsewhere", "not home", 409, "not_home")
    const target = [...this.world.engines.values()].find((e) => e.engineId === to)
    if (target === undefined || this.world.away.has(to)) throw new AgentApiError("engine_offline", "The target engine is not connected.", 409)
    this.#append(group, { kind: "system" }, "home.moved", { from: this.engineId, to, lastSeq: group.events.length + 1 })
    group.home = to
    this.holds.set(id, { homeEngineId: this.engineId, token: "" })
    target.holds.delete(id)
    return this.#view(group)
  }
  async takeoverGroupHome(id: string, input: { force: boolean }): Promise<GroupView> {
    this.calls.push("takeoverGroupHome"); this.log.push(`takeover:${input.force}`); this.fail("takeoverGroupHome")
    const group = this.#g(id)
    if (!this.holds.has(id)) throw new AgentApiError("not_member", "no copy", 403)
    if (!this.world.away.has(group.home)) throw new AgentApiError("home_reachable", "The home answers: use the graceful hand-over.", 409)
    if (!input.force) throw new AgentApiError("home_unreachable", "The home cannot be reached. Forcing makes this engine's copy the truth: posts only the old home had are lost.", 409)
    group.events.length = this.frozen.get(id) ?? group.events.length
    this.#append(group, { kind: "system" }, "home.moved", { from: group.home, to: this.engineId, forced: true })
    group.home = this.engineId
    this.holds.delete(id)
    return this.#view(group)
  }

  async *groupEvents(id: string, options: GroupEventsOptions = {}): AsyncGenerator<GroupStreamMessage> {
    this.calls.push("groupEvents"); this.log.push(`stream:${options.after ?? 0}`)
    const group = this.#g(id)
    let cursor = options.after ?? 0
    if (cursor > this.#head(group)) throw new AgentApiError("not_found", "The resume position is ahead of this group's log.", 404)
    yield { type: "ready", groupId: id, seq: cursor } as GroupStreamMessage
    for (;;) {
      const live = this.world.groups.get(id)
      if (live === undefined) return
      while (this.#head(live) > cursor) { const event = live.events[cursor]!; cursor = event.seq; yield event }
      if (options.signal?.aborted) throw new AgentApiError("unavailable", "aborted", 0)
      await new Promise<void>((resolve) => {
        const wake = (): void => { this.world.wakers.delete(wake); resolve() }
        this.world.wakers.add(wake)
        options.signal?.addEventListener("abort", wake, { once: true })
        if (this.#head(live) > cursor || options.signal?.aborted) wake()
      })
    }
  }
}

/** A group homed on `engine` before groups could span machines (its home was never recorded). */
export function legacyGroup(world: LinkWorld, engine: LinkEngine, name: string, agent: AgentRef): string {
  const id = ID(world.groups.size + 1)
  world.groups.set(id, { id, name, home: engine.engineId, legacy: true, events: [], members: [], routing: { policy: "single" } })
  const group = world.groups.get(id)!
  group.events.push({ groupId: id, seq: 1, eventId: "ev-1", author: { kind: "human", accountId: engine.accountId }, at: 1, type: "group.created", body: { name } } as unknown as GroupEvent)
  group.members.push({ ref: { kind: "human", accountId: engine.accountId }, handle: "You", displayName: "You", role: "admin", via: [agent], own: false, joinedSeq: 1 }, { ref: { kind: "agent", ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, handle: "Old", displayName: "Old", role: "member", via: [], own: false, joinedSeq: 2 })
  return id
}

export interface Setup {
  world: LinkWorld
  local: LinkEngine
  servers: LinkEngine[]
  registry: BackendRegistry
  /** Which engines the app sees as connected (a bot id absent or false: not connected). */
  up: Map<string, boolean>
  links: GroupLinks
  groups: GroupsService
  personId: { value: string | null }
  confirmations: Array<{ group: string; machine: string; cost: string }>
  confirm: { answer: boolean }
  removed: Set<string>
  /** The engine of `botId` restarted: it is probed again (its capabilities and address are read afresh). */
  restart(botId: string): void
}

/** The local engine (bot `voxloom`, advertising a link) and `servers` more (`srv-1`...), wired into a registry, GroupLinks and GroupsService. */
export function setup(options: { servers?: number; /** The bot that is the account the person signed in to. */ account?: string; serverLinks?: boolean; qcaTargets?: () => QcaGroupTargetView[]; sshReplicas?: (botId: string) => ReadonlyMap<string, string> } = {}): Setup {
  const world = new LinkWorld()
  const local = new LinkEngine(world, "voxloom", "acct-local", { origin: "https://127.0.0.1:47823", certPin: "a".repeat(64) })
  const servers = Array.from({ length: options.servers ?? 1 }, (_, i) => new LinkEngine(world, `srv-${i + 1}`, `acct-s${i + 1}`, options.serverLinks === false ? undefined : { origin: `https://127.0.0.1:${47824 + i}`, certPin: String(i + 1).repeat(64) }))
  const all = [local, ...servers]
  const bots = all.map((engine) => new FakeBot(engine.botId, engine))
  const registry = new BackendRegistry(bots)
  const up = new Map(all.map((engine) => [engine.botId, true] as const))
  const removed = new Set<string>()
  const epochs = new Map<string, number>()
  const personId = { value: null as string | null }
  const confirmations: Setup["confirmations"] = []
  const confirm = { answer: false }
  const present = (): LinkEngine[] => all.filter((engine) => !removed.has(engine.botId))
  const engines = (): Array<{ botId: string; generation: string | null }> => present().map((engine) => ({ botId: engine.botId, generation: up.get(engine.botId) === true ? `gen-${engine.botId}-${epochs.get(engine.botId) ?? 0}` : null }))
  const links = new GroupLinks({
    registry, engines, ownAccount: (botId) => world.engines.get(botId)?.accountId ?? null,
    machines: () => present().map((engine) => ({ botId: engine.botId, name: engine.botId === "voxloom" ? "VoxLoom" : `devbox-${engine.botId.slice(-1)}`, local: engine.botId === "voxloom", ...(engine.botId === options.account ? { account: true as const } : {}) })),
    personId: { get: () => personId.value, set: (id) => { personId.value = id } },
    confirmTakeover: async (input) => { confirmations.push(input); return confirm.answer },
    sleep: async () => undefined,
  })
  const groups = new GroupsService({ ...(options.qcaTargets === undefined ? {} : { qcaTargets: options.qcaTargets }), ...(options.sshReplicas === undefined ? {} : { sshReplicas: options.sshReplicas }), registry, engines, ownAccount: (botId) => world.engines.get(botId)?.accountId ?? null, links, backoffMs: () => 5, historyTimeoutMs: 2_000 })
  return { world, local, servers, registry, up, links, groups, personId, confirmations, confirm, removed, restart: (botId) => { epochs.set(botId, (epochs.get(botId) ?? 0) + 1) } }
}
