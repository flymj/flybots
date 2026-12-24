// One person, several engines (design 2026-11-25-group-chat.md, phase G2). Electron-free and injectable.
//
// What this does, in the order of VoxLoom's docs/group-links-client-wiring.md:
//  - the PERSON LINK: one statement `{ personId, accounts }` that the accounts on this computer's engine and on every connected server's
//    engine are one person. Each engine signs it for its own account, then each stores it. `personId` is generated once and kept in
//    settings.json (a name, not a secret); signatures and keys are never kept here. Idempotent, and a failing engine is that engine's
//    stated state (`machines()`), never an error of the app;
//  - an engine's IDENTITY (`meta.engine`): which engine id belongs to which bot, and where it can be reached (`link`). Engine ids, keys and
//    certificate pins stay in this file's memory: the page gets names and booleans (shared/groups.ts);
//  - the GROUP LINK flows: adding an Agent that lives on another engine (attest, add on the home, put the link on the member engine, with
//    the partial failures handled), moving the home (graceful, or forced after a native confirmation), and healing a link that was left
//    behind (an engine that was away when the home moved, a token that was minted and never delivered).
//
// The token a home mints passes through this process's memory only: it is never logged, never returned, never stored.
import { AgentApiError, supportsGroupLinks, type AgentAttestation, type AgentBackend, type GroupLinkGrant, type GroupView, type Meta, type PersonLink, type SignedPersonLink } from "../../vendor/voxloom-agent-client/src/index.ts"
import { ACCOUNT_APART, NO_HOST_ADDRESS, NO_LINK_SUPPORT, THIS_COMPUTER, type GroupLinksView, type GroupMachineView } from "../shared/groups.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { EngineProbe } from "./account-events.ts"
import type { BackendRegistry } from "./backends.ts"
import { a2aRefused } from "./a2a-members.ts"
import { PERSON_ID } from "./settings.ts"

export interface RemoteMember {
  bot: string
  agent: AgentTarget
  /** The owner must attest the same kind of Agent as its directory or desktop group registration. */
  expectedKind: "qca" | "local" | "a2a"
}

/** `account`: the server this person is signed in to with an account. Its groups are theirs, but its engine may have other people's accounts too, and
 *  this computer's engine is not made one person with it: Agents of the two do not share a group. */
export interface MachineInfo { botId: string; name: string; local: boolean; account?: true }

/** What an engine says about itself (`meta.engine`) and the account the app is signed in as there. */
export interface EngineFacts {
  botId: string
  engineId: string
  publicKey: string
  accountId: string
  link?: { origin: string; certPin?: string }
}

export interface GroupLinksOptions {
  registry: Pick<BackendRegistry, "call" | "has" | "features">
  /** Every bot that is an engine of this person: this computer's first, then the servers. */
  machines(): readonly MachineInfo[]
  /** The engines as the app sees them: `generation: null` is an engine that is not connected. */
  engines(): readonly EngineProbe[]
  ownAccount(botId: string): string | null
  /** The person id kept in settings.json. */
  personId: { get(): string | null; set(id: string): void }
  newPersonId?(): string
  log?: (message: string, error: unknown) => void
  /** The native confirmation before a forced takeover (the page cannot give it). */
  confirmTakeover?(input: { group: string; machine: string; cost: string }): Promise<boolean>
  /** Wait between the attempts to put a link on a member engine. Injectable for tests. */
  sleep?(ms: number): Promise<void>
  /** Attempts at `putGroupLink` before the token is minted again (and again before the member is taken out). */
  attempts?: number
  now?(): number
}

type LinkState = GroupMachineView["link"]
interface MachineState { link: LinkState; reason?: string }

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const reasonOf = (error: unknown): string => (error instanceof AgentApiError || error instanceof Error ? error.message : "The call failed.")
const codeOf = (error: unknown): string | null => (error instanceof AgentApiError ? error.code : null)

type LinkBackend = AgentBackend & Required<Pick<AgentBackend, "signPersonLink" | "putPersonLink" | "personLinks" | "deletePersonLink" | "attestGroupAgent" | "addRemoteGroupAgents" | "mintGroupLinkToken" | "putGroupLink" | "groupLinks" | "removeGroupLink" | "handoffGroupHome" | "takeoverGroupHome" | "getGroup" | "listGroups" | "removeGroupAgent" | "withdrawGroupPost">>
const LINK_METHODS = ["signPersonLink", "putPersonLink", "personLinks", "deletePersonLink", "attestGroupAgent", "addRemoteGroupAgents", "mintGroupLinkToken", "putGroupLink", "groupLinks", "removeGroupLink", "handoffGroupHome", "takeoverGroupHome", "getGroup", "listGroups", "removeGroupAgent", "withdrawGroupPost"] as const

export class GroupLinks {
  readonly #o: GroupLinksOptions
  /** The newest answer of `meta.engine` of each bot, with the engine generation it was read for. */
  readonly #facts = new Map<string, { generation: string; facts: EngineFacts | "unsupported" }>()
  readonly #states = new Map<string, MachineState>()
  #running: Promise<void> | null = null
  #again = false
  #healedAt = new Map<string, number>()

  constructor(options: GroupLinksOptions) { this.#o = options }

  // ---------------------------------------------------------------- who is who

  machines(): readonly MachineInfo[] { return this.#o.machines() }
  nameOf(botId: string): string { const m = this.#o.machines().find((item) => item.botId === botId); return m === undefined ? "another computer" : m.local ? THIS_COMPUTER : m.name }
  isLocal(botId: string): boolean { return this.#o.machines().find((item) => item.botId === botId)?.local === true }
  ready(botId: string): boolean { return this.#o.machines().some((machine) => machine.botId === botId) && this.#o.engines().find((engine) => engine.botId === botId)?.generation != null }
  /** The machines that become one person by the person link. */
  #linked(): MachineInfo[] { return this.#o.machines().filter((m) => m.account !== true) }
  /** The ready ones of them, in the order of `machines()`. */
  readyBots(): string[] { return this.#linked().filter((m) => this.ready(m.botId)).map((m) => m.botId) }

  /** The bot whose engine signed in as `accountId` (the owner of an Agent); undefined for an account of an engine this app does not run. */
  botOfAccount(accountId: string): string | undefined {
    return this.#o.machines().find((m) => this.#o.ownAccount(m.botId) === accountId)?.botId
  }
  /** The bot of an engine id, from what was learned of `meta.engine` (the engine must have been probed while connected). */
  botOfEngine(engineId: string): string | undefined {
    for (const [botId, entry] of this.#facts) if (entry.facts !== "unsupported" && entry.facts.engineId === engineId && this.#o.machines().some((m) => m.botId === botId)) return botId
    return undefined
  }
  engineIdOf(botId: string): string | undefined { const entry = this.#facts.get(botId); return entry === undefined || entry.facts === "unsupported" ? undefined : entry.facts.engineId }
  /** Every account that is this person on an engine the app runs (the page's "you"). */
  ownAccounts(): string[] { return this.#o.machines().flatMap((m) => { const a = this.#o.ownAccount(m.botId); return a === null ? [] : [a] }) }

  /** `meta.engine` of a connected bot, or why there is none. Cached for the engine generation. */
  async facts(botId: string): Promise<EngineFacts | "unsupported" | "not_connected"> {
    const probe = this.#o.engines().find((engine) => engine.botId === botId)
    if (probe === undefined || probe.generation === null) return "not_connected"
    const cached = this.#facts.get(botId)
    if (cached !== undefined && cached.generation === probe.generation) return cached.facts
    const meta = await this.#o.registry.call(botId, (backend) => backend.meta())
    const account = this.#o.ownAccount(botId)
    const facts = this.#factsOf(botId, meta, account)
    this.#facts.set(botId, { generation: probe.generation, facts })
    return facts
  }

  #factsOf(botId: string, meta: Meta, account: string | null): EngineFacts | "unsupported" {
    if (!supportsGroupLinks(meta) || meta.engine === undefined) return "unsupported"
    const link = meta.engine.link
    return { botId, engineId: meta.engine.id, publicKey: meta.engine.publicKey, accountId: account ?? "",
      ...(link === undefined || typeof link.origin !== "string" ? {} : { link: { origin: link.origin, ...(typeof link.certPin === "string" ? { certPin: link.certPin } : {}) } }) }
  }

  // ---------------------------------------------------------------- the person link

  /** The id of the person link: generated once and kept in settings.json. */
  personId(): string {
    const known = this.#o.personId.get()
    if (known !== null && PERSON_ID.test(known)) return known
    const id = this.#o.newPersonId?.() ?? `fb-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
    this.#o.personId.set(id)
    return id
  }

  /**
   * Brings the person link in line with the engines that are connected: one statement over all of them, signed by each for its own account,
   * stored on each. Nothing is done when every engine already holds a statement that names them all. Calls overlap safely: a call while one
   * runs asks for another pass after it.
   */
  sync(options: { force?: boolean } = {}): Promise<void> {
    if (this.#running !== null) { this.#again = true; return this.#running }
    const run = (async () => {
      let force = options.force === true
      do { this.#again = false; await this.#pass(force); force = false } while (this.#again)
    })().finally(() => { this.#running = null })
    this.#running = run
    return run
  }

  async #pass(force: boolean): Promise<void> {
    const machines = this.#linked()
    this.#states.clear()
    const linkable: EngineFacts[] = []
    await Promise.all(machines.map(async (machine) => {
      try {
        const facts = await this.facts(machine.botId)
        if (facts === "not_connected") return
        if (facts === "unsupported") { this.#states.set(machine.botId, { link: "unsupported", reason: NO_LINK_SUPPORT }); return }
        if (facts.accountId === "") { this.#states.set(machine.botId, { link: "failed", reason: "Not signed in to VoxLoom there yet." }); return }
        this.#states.set(machine.botId, { link: "pending" })
        linkable.push(facts)
      } catch (error) { this.#states.set(machine.botId, { link: "failed", reason: reasonOf(error) }); this.#o.log?.("group links: engine probe failed", error) }
    }))
    linkable.sort((a, b) => machines.findIndex((m) => m.botId === a.botId) - machines.findIndex((m) => m.botId === b.botId))
    if (linkable.length === 0) return
    const personId = this.personId()
    if (linkable.length === 1) {
      this.#states.set(linkable[0]!.botId, { link: "alone" })
      // The only engine left (a server was removed): a statement over one engine means nothing, and one over a removed account is stale.
      if (force) await this.#withBackend(linkable[0]!.botId, async (backend) => { if ((await backend.personLinks()).some((signed) => signed.link.personId === personId)) await backend.deletePersonLink(personId) }).catch((error) => this.#o.log?.("group links: could not delete the person link", error))
      return
    }
    // What each engine holds now.
    const current = new Map<string, SignedPersonLink | null>()
    let members = linkable
    for (const facts of linkable) {
      try { current.set(facts.botId, (await this.#withBackend(facts.botId, (backend) => backend.personLinks())).find((signed) => signed.link.personId === personId) ?? null) } catch (error) {
        this.#states.set(facts.botId, { link: "failed", reason: reasonOf(error) })
        this.#o.log?.("group links: could not read the person link", error)
        members = members.filter((m) => m.botId !== facts.botId)
      }
    }
    if (members.length < 2) { for (const facts of members) this.#states.set(facts.botId, { link: "alone" }); return }
    const named = (signed: SignedPersonLink | null, facts: EngineFacts[]): boolean =>
      signed !== null && facts.every((f) => signed.link.accounts.some((account) => account.engineId === f.engineId && account.accountId === f.accountId))
    if (!force && members.every((f) => named(current.get(f.botId) ?? null, members))) { for (const f of members) this.#states.set(f.botId, { link: "linked" }); return }

    // Sign on each; an engine that cannot sign drops out and the statement is made again without it.
    let signing = members
    let signed: SignedPersonLink | null = null
    for (let round = 0; round < 3 && signing.length >= 2 && signed === null; round++) {
      const link: PersonLink = { personId, accounts: signing.map((f) => ({ engineId: f.engineId, accountId: f.accountId })).sort((a, b) => a.engineId.localeCompare(b.engineId)) }
      const results = await Promise.allSettled(signing.map((f) => this.#withBackend(f.botId, (backend) => backend.signPersonLink(link))))
      const failed = signing.filter((_, index) => results[index]!.status === "rejected")
      for (const f of failed) {
        const rejected = results[signing.indexOf(f)] as PromiseRejectedResult
        this.#states.set(f.botId, { link: "failed", reason: `This machine could not sign the link: ${reasonOf(rejected.reason)}` })
        this.#o.log?.("group links: signing failed", rejected.reason)
      }
      if (failed.length === 0) signed = { link, signatures: results.map((r) => (r as PromiseFulfilledResult<SignedPersonLink["signatures"][number]>).value) }
      else signing = signing.filter((f) => !failed.includes(f))
    }
    if (signed === null) { for (const f of signing) this.#states.set(f.botId, { link: "alone" }); return }
    const statement = signed
    await Promise.all(signing.map(async (f) => {
      try { await this.#withBackend(f.botId, (backend) => backend.putPersonLink(statement)); this.#states.set(f.botId, { link: "linked" }) } catch (error) {
        this.#states.set(f.botId, { link: "failed", reason: `This machine did not accept the link: ${reasonOf(error)}` })
        this.#o.log?.("group links: putting the person link failed", error)
      }
    }))
  }

  /** The state of every machine for the page: names, booleans and sentences. */
  async view(): Promise<GroupLinksView> {
    const machines: GroupMachineView[] = []
    for (const machine of this.#o.machines()) {
      const base = { botId: machine.botId, name: machine.local ? THIS_COMPUTER : machine.name, local: machine.local }
      if (!this.ready(machine.botId)) { machines.push({ ...base, state: "not_connected", link: "pending", canHost: false, hostReason: `${base.name} is not connected.` }); continue }
      let groups = false
      try { groups = (await this.#o.registry.features(machine.botId)).groups } catch { /* stated below */ }
      let facts: EngineFacts | "unsupported" | "not_connected" = "not_connected"
      try { facts = await this.facts(machine.botId) } catch { /* the state below says it */ }
      const state = machine.account === true ? { link: "unsupported" as const, reason: ACCOUNT_APART } : this.#states.get(machine.botId)
      const hosts = typeof facts === "object" && facts.link !== undefined
      machines.push({
        ...base, state: groups ? "ready" : "no_groups",
        link: facts === "unsupported" ? "unsupported" : state?.link ?? "pending",
        ...(facts === "unsupported" ? { reason: NO_LINK_SUPPORT } : state?.reason === undefined ? {} : { reason: state.reason }),
        canHost: groups && hosts && machine.account !== true,
        ...(!groups ? { hostReason: "This engine has no group chat yet. Update VoxLoom (voxloom update)." } : machine.account === true ? { hostReason: ACCOUNT_APART } : hosts ? {} : { hostReason: facts === "unsupported" ? NO_LINK_SUPPORT : NO_HOST_ADDRESS }),
      })
    }
    return { machines }
  }

  /** Whether every connected machine is linked (or alone): nothing more to do until something changes. */
  settled(): boolean { return [...this.#states.values()].every((state) => state.link === "linked" || state.link === "alone" || state.link === "unsupported") }

  // ---------------------------------------------------------------- engines are reached through the registry

  async #withBackend<T>(botId: string, fn: (backend: LinkBackend) => Promise<T>): Promise<T> {
    return await this.#o.registry.call(botId, async (backend) => {
      if (LINK_METHODS.some((name) => backend[name] === undefined)) throw new AgentApiError("unsupported", NO_LINK_SUPPORT, 0)
      return await fn(backend as LinkBackend)
    })
  }

  /** Two engines can reach each other when one of them is this computer's: a server's forwards go to this computer, not to another server. */
  reachable(a: string, b: string): boolean { return a === b || this.isLocal(a) || this.isLocal(b) }

  // ---------------------------------------------------------------- adding an Agent of another engine

  /**
   * Adds Agents that live on other engines of this person to a group homed on `home`: each engine attests its own Agent, the home adds them and
   * returns (once) the token of each member engine that had none, and that engine is given the link. A link that cannot be put is tried again,
   * then re-minted; if it still cannot be completed the member is taken out again and the failure says so.
   */
  async prepareMembers(home: string, members: readonly RemoteMember[]): Promise<(groupId: string) => Promise<GroupView>> {
    const homeFacts = await this.#need(home)
    if (homeFacts.link === undefined) throw new AgentApiError("unavailable", `${this.nameOf(home)} cannot host a group that other machines join. ${NO_HOST_ADDRESS}`, 0)
    const bots = [...new Set(members.map((member) => member.bot))]
    const sources = new Map<string, EngineFacts>()
    for (const bot of bots) {
      if (!this.reachable(home, bot)) throw new AgentApiError("unavailable", `Agents on ${this.nameOf(bot)} cannot join a group that lives on ${this.nameOf(home)}: your servers are each connected to ${THIS_COMPUTER.toLowerCase()}, not to one another. Move the group to ${THIS_COMPUTER.toLowerCase()}, or pick Agents from ${this.nameOf(home)} or ${THIS_COMPUTER.toLowerCase()}.`, 0)
      sources.set(bot, await this.#need(bot))
    }
    if (this.#anyUnlinked(bots, home)) await this.sync()
    for (const bot of [home, ...bots]) {
      const state = this.#states.get(bot)
      if (state?.link !== "linked") throw new AgentApiError("unavailable", `${this.nameOf(bot)} is not linked to your other machines yet${state?.reason === undefined ? "" : `: ${state.reason}`}`, 0)
    }
    // 1. each member engine vouches for its Agent.
    const attestations: AgentAttestation[] = []
    for (const member of members) {
      const source = sources.get(member.bot)!
      let proof: AgentAttestation
      try { proof = await this.#withBackend(member.bot, (backend) => backend.attestGroupAgent(member.agent)) } catch (error) {
        throw new AgentApiError(codeOf(error) ?? "unavailable", `${this.nameOf(member.bot)} would not vouch for the Agent: ${reasonOf(a2aRefused(error, member.expectedKind === "a2a"))}`, 0)
      }
      if (proof.body.engineId !== source.engineId || proof.publicKey !== source.publicKey ||
          proof.body.ownerAccountId !== source.accountId || proof.body.ownerAccountId !== member.agent.ownerAccountId ||
          proof.body.agentId !== member.agent.agentId || proof.body.kind !== member.expectedKind) {
        throw new AgentApiError("not_granted", `${this.nameOf(member.bot)} returned a proof for a different Agent or owner. Refresh the Agent list and try again.`, 0)
      }
      attestations.push(proof)
    }
    return (groupId) => this.#addMembers(home, groupId, members, attestations)
  }

  async #addMembers(home: string, groupId: string, members: readonly RemoteMember[], attestations: AgentAttestation[]): Promise<GroupView> {
    // 2. the home adds them (the member joins at once; each engine without a token gets one, returned once).
    let added: { group: GroupView; links?: GroupLinkGrant[] }
    try { added = await this.#withBackend(home, (backend) => backend.addRemoteGroupAgents(groupId, attestations)) } catch (error) {
      throw new AgentApiError(codeOf(error) ?? "unavailable", reasonOf(a2aRefused(error, members.some((member) => member.expectedKind === "a2a"))), error instanceof AgentApiError ? error.status : 0)
    }
    // 3. each member engine is given its link.
    const problems: string[] = []
    for (const grant of added.links ?? []) {
      const bot = this.botOfEngine(grant.engineId)
      const mine = members.filter((member) => bot !== undefined && member.bot === bot)
      if (bot === undefined || mine.length === 0) { problems.push("The home returned a link for a machine outside this request. Check the group in Members."); continue }
      const problem = await this.#deliver(home, bot, groupId, grant)
      if (problem === null) continue
      // The member can never connect: take it out again rather than leave it there.
      const rolled = await Promise.allSettled(mine.map((member) => this.#withBackend(home, (backend) => backend.removeGroupAgent(groupId, member.agent))))
      const left = rolled.filter((result) => result.status === "rejected").length
      problems.push(left === 0
        ? `${this.nameOf(bot)} could not be connected to the group (${problem}), so its ${mine.length === 1 ? "Agent was" : "Agents were"} taken out again.`
        : `${this.nameOf(bot)} could not be connected to the group (${problem}), and ${left === 1 ? "an Agent" : `${left} Agents`} could not be taken out again: it is in the group but cannot connect or answer. Remove it in Members.`)
    }
    if (problems.length > 0) throw new AgentApiError("unavailable", problems.join(" "), 0)
    return await this.#withBackend(home, (backend) => backend.getGroup(groupId))
  }

  #anyUnlinked(bots: readonly string[], home: string): boolean { return [home, ...bots].some((bot) => this.#states.get(bot)?.link !== "linked") }

  async #need(botId: string): Promise<EngineFacts> {
    const facts = await this.facts(botId)
    if (facts === "not_connected") throw new AgentApiError("unavailable", `${this.nameOf(botId)} is not connected.`, 0)
    if (facts === "unsupported") throw new AgentApiError("unsupported", `${this.nameOf(botId)}: ${NO_LINK_SUPPORT}`, 0)
    return facts
  }

  /**
   * Puts the link on a member engine: a few attempts with the token the home returned, then a fresh token (the old one stops working) and the
   * same again. Null when it worked, else the reason of the last failure. The token is never logged.
   */
  async #deliver(home: string, member: string, groupId: string, first: GroupLinkGrant): Promise<string | null> {
    const attempts = this.#o.attempts ?? 3
    const sleep = this.#o.sleep ?? defaultSleep
    let grant = first
    let reason = ""
    for (let round = 0; round < 2; round++) {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try { await this.#withBackend(member, (backend) => backend.putGroupLink(groupId, { home: grant.home, token: grant.token })); return null } catch (error) {
          reason = reasonOf(error)
          this.#o.log?.("group links: putting the group link failed", error)
          if (attempt < attempts) await sleep(250 * attempt)
        }
      }
      if (round === 1) break
      try { grant = await this.#withBackend(home, (backend) => backend.mintGroupLinkToken(groupId, grant.engineId)) } catch (error) { return `${reason}; and a new link could not be made: ${reasonOf(error)}` }
    }
    return reason
  }

  // ---------------------------------------------------------------- moving the home

  /**
   * Moves the home from `from` to `to` while the old home answers: it hands the group over, then every other engine of the group is pointed at
   * the new home (a token from the new home, put on that engine). An engine that cannot be pointed now is healed later; the failure is said.
   */
  async move(groupId: string, from: string, to: string): Promise<GroupView> {
    const target = await this.#need(to)
    if (target.link === undefined) throw new AgentApiError("unavailable", `${this.nameOf(to)} cannot host a group that other machines join. ${NO_HOST_ADDRESS}`, 0)
    const view = await this.#withBackend(from, (backend) => backend.getGroup(groupId))
    const others = await this.#memberBots(view)
    for (const bot of others) if (bot !== to && !this.reachable(to, bot)) throw new AgentApiError("unavailable", `${this.nameOf(bot)} could not reach a group that lives on ${this.nameOf(to)}: your servers are each connected to ${THIS_COMPUTER.toLowerCase()}, not to one another. Move it to ${THIS_COMPUTER.toLowerCase()} instead.`, 0)
    try { await this.#withBackend(from, (backend) => backend.handoffGroupHome(groupId, target.engineId)) } catch (error) {
      throw new AgentApiError(codeOf(error) ?? "unavailable", `The group was not moved: ${reasonOf(error)}`, error instanceof AgentApiError ? error.status : 0)
    }
    await this.#untilHome(to, groupId)
    const failures = await this.#repoint(groupId, to, [...new Set([from, ...others])].filter((bot) => bot !== to))
    if (failures.length > 0) throw new AgentApiError("unavailable", `The group now lives on ${this.nameOf(to)}, but ${failures.join("; ")}. Flybots tries again by itself when they are connected.`, 0)
    return await this.#withBackend(to, (backend) => backend.getGroup(groupId))
  }

  /**
   * The home cannot be reached: `to`, which holds a copy, takes the group over. The first answer (without force) says what that costs; the
   * native confirmation shows it, and only then is the takeover forced. Posts the old home logged and `to` never received are lost from the log.
   */
  async takeover(groupId: string, to: string, groupName: string): Promise<GroupView> {
    const target = await this.#need(to)
    if (target.link === undefined) throw new AgentApiError("unavailable", `${this.nameOf(to)} cannot host a group that other machines join. ${NO_HOST_ADDRESS}`, 0)
    let cost: string
    try {
      await this.#withBackend(to, (backend) => backend.takeoverGroupHome(groupId, { force: false }))
      return await this.#withBackend(to, (backend) => backend.getGroup(groupId)) // it took over without force: nothing to confirm
    } catch (error) {
      if (codeOf(error) === "home_reachable") throw new AgentApiError("invalid_request", "The group's home can be reached, so it is not taken over: use Move this group instead.", 0)
      if (codeOf(error) !== "home_unreachable") throw new AgentApiError(codeOf(error) ?? "unavailable", reasonOf(error), error instanceof AgentApiError ? error.status : 0)
      cost = reasonOf(error)
    }
    const confirmed = this.#o.confirmTakeover === undefined ? false : await this.#o.confirmTakeover({ group: groupName, machine: this.nameOf(to), cost })
    if (!confirmed) throw new AgentApiError("not_granted", "The group was not taken over: it was not confirmed.", 0)
    let moved: GroupView
    try { moved = await this.#withBackend(to, (backend) => backend.takeoverGroupHome(groupId, { force: true })) } catch (error) {
      throw new AgentApiError(codeOf(error) ?? "unavailable", `The group was not taken over: ${reasonOf(error)}`, error instanceof AgentApiError ? error.status : 0)
    }
    // Every engine that is connected now follows the new home; the old one is pointed at it when it returns (heal).
    const view = await this.#withBackend(to, (backend) => backend.getGroup(groupId)).catch(() => moved)
    const others = (await this.#memberBots(view)).filter((bot) => bot !== to)
    await this.#repoint(groupId, to, others)
    return view
  }

  /** The bots (of this app) whose engines hold the group, by what the home's presence list names. */
  async #memberBots(view: GroupView): Promise<string[]> {
    const out = new Set<string>()
    for (const engine of view.presence?.engines ?? []) { const bot = this.botOfEngine(engine.engineId); if (bot !== undefined) out.add(bot) }
    return [...out]
  }

  async #untilHome(botId: string, groupId: string): Promise<void> {
    const sleep = this.#o.sleep ?? defaultSleep
    for (let i = 0; i < 50; i++) {
      const view = await this.#withBackend(botId, (backend) => backend.getGroup(groupId)).catch(() => null)
      if (view?.isHome === true) return
      await sleep(200)
    }
    throw new AgentApiError("unavailable", `The hand-over was accepted, but ${this.nameOf(botId)} has not taken the group yet. Check again in a moment.`, 0)
  }

  /** Points each engine in `bots` at `home` (a token from the home, put on that engine). Returns what failed, in words. */
  async #repoint(groupId: string, home: string, bots: readonly string[]): Promise<string[]> {
    const failures: string[] = []
    await this.#need(home)
    for (const bot of bots) {
      if (!this.ready(bot)) { failures.push(`${this.nameOf(bot)} is not connected`); continue }
      try {
        const engineId = this.engineIdOf(bot) ?? (await this.#need(bot)).engineId
        const grant = await this.#withBackend(home, (backend) => backend.mintGroupLinkToken(groupId, engineId))
        const problem = await this.#deliver(home, bot, groupId, grant)
        if (problem !== null) failures.push(`${this.nameOf(bot)} could not be pointed at it (${problem})`)
      } catch (error) { failures.push(`${this.nameOf(bot)} could not be pointed at it (${reasonOf(error)})`) }
    }
    return failures
  }

  // ---------------------------------------------------------------- healing and clean-up

  /**
   * A pass over the groups homed on a connected engine: a member engine that holds no link (a token was minted and never delivered) or one
   * that follows an old home (it was away when the home moved) is pointed at the home; a link on an engine that has no Agent in the group
   * any more is removed. Rate-limited per group and engine; every failure is silent here (the next pass tries again).
   */
  async heal(): Promise<void> {
    const now = (this.#o.now ?? Date.now)()
    const bots = this.readyBots()
    const homes = new Map<string, { bot: string; view: GroupView }>()
    for (const bot of bots) {
      try {
        const facts = await this.facts(bot)
        if (facts === "not_connected" || facts === "unsupported") continue
        for (const row of await this.#withBackend(bot, (backend) => backend.listGroups())) {
          if (row.isHome !== true) continue
          const view = await this.#withBackend(bot, (backend) => backend.getGroup(row.groupId))
          if (view.settings?.home === null || view.settings?.home === undefined) continue
          homes.set(row.groupId, { bot, view })
        }
      } catch (error) { this.#o.log?.("group links: heal could not read the groups", error) }
    }
    for (const member of bots) {
      let links: Awaited<ReturnType<LinkBackend["groupLinks"]>> = []
      try { links = await this.#withBackend(member, (backend) => backend.groupLinks()) } catch { continue }
      const account = this.#o.ownAccount(member)
      const engineId = this.engineIdOf(member)
      for (const link of links) {
        const home = homes.get(link.groupId)
        if (home === undefined || home.bot === member) continue
        const hasAgents = home.view.members.some((m) => m.ref.kind === "agent" && m.ref.ownerAccountId === account)
        if (!hasAgents) { await this.#withBackend(member, (backend) => backend.removeGroupLink(link.groupId)).catch(() => undefined); continue }
        const stale = link.home.state === "not_linked" || (link.home.state === "refused" && link.home.reason === "home_moved") || (link.home.engineId !== null && link.home.engineId !== this.engineIdOf(home.bot))
        if (stale) await this.#healOne(home.bot, member, link.groupId, now)
      }
      // A member engine that was given no link at all: its Agents are in the group, the engine holds nothing.
      for (const [groupId, home] of homes) {
        if (home.bot === member || engineId === undefined || links.some((link) => link.groupId === groupId)) continue
        if (home.view.members.some((m) => m.ref.kind === "agent" && m.ref.ownerAccountId === account)) await this.#healOne(home.bot, member, groupId, now)
      }
    }
  }

  async #healOne(home: string, member: string, groupId: string, now: number): Promise<void> {
    const key = `${groupId}\0${member}`
    if (now - (this.#healedAt.get(key) ?? -Infinity) < 30_000) return
    this.#healedAt.set(key, now)
    if (!this.reachable(home, member)) return
    await this.#repoint(groupId, home, [member]).catch(() => undefined)
  }

  // ---------------------------------------------------------------- removing a machine

  /**
   * Before a server is removed (its engine still answers if it is up): its Agents leave the groups homed elsewhere, which makes the home revoke
   * its token, and its own group links are removed. Best effort: what cannot be done (the server is offline) is returned in words, and an Agent of
   * a machine this app no longer runs can be removed from Members.
   */
  async removing(botId: string): Promise<string[]> {
    const notes: string[] = []
    const account = this.#o.ownAccount(botId)
    const engine = this.engineIdOf(botId)
    const name = this.nameOf(botId)
    if (account === null || engine === undefined) { notes.push(`${name} was not connected, so its Agents stay in the groups they joined until you remove them in Members.`); return notes }
    for (const home of this.readyBots().filter((bot) => bot !== botId)) {
      try {
        for (const row of await this.#withBackend(home, (backend) => backend.listGroups())) {
          if (row.isHome !== true) continue
          const view = await this.#withBackend(home, (backend) => backend.getGroup(row.groupId))
          for (const member of view.members) {
            if (member.ref.kind !== "agent" || member.ref.ownerAccountId !== account) continue
            await this.#withBackend(home, (backend) => backend.removeGroupAgent(row.groupId, member.ref as AgentTarget))
              .catch((error) => { notes.push(`${member.displayName} could not be removed from ${view.name}: ${reasonOf(error)}`) })
          }
        }
      } catch (error) { notes.push(`${this.nameOf(home)}: ${reasonOf(error)}`) }
    }
    if (!this.ready(botId)) notes.push(`${name} was not connected, so the group links on it were left there; they are removed when it is added again.`)
    else {
      try { for (const link of await this.#withBackend(botId, (backend) => backend.groupLinks())) await this.#withBackend(botId, (backend) => backend.removeGroupLink(link.groupId)).catch(() => undefined) } catch (error) { this.#o.log?.("group links: could not remove the group links", error) }
    }
    this.#facts.delete(botId)
    this.#states.delete(botId)
    return notes
  }
}
