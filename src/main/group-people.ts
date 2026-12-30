// Groups with other people (phase G5) in the main process: invitations, joining, people and roles, the owner's controls for their own Agents,
// and the drafts a held reply leaves. Electron-free and injectable.
//
// What never leaves this process: an invitation code (the home's public origin, certificate pin, key and a one-time secret: a capability,
// kept here and copied to the clipboard here, exactly like the A2A share string), engine ids, pins, tokens, the account ids of other
// people (the page gets an opaque per-group handle, mapped back here) and the run behind a draft.
import { createHash, randomBytes } from "node:crypto"
import { AgentApiError, type AgentBackend, type AgentInfo, type GroupAgentControls, type GroupInvitationCard, type GroupView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { DRAFT_TEXT_MAX, fingerprintOf, INVITATION_CODE, INVITATION_REFUSALS, INVITE_DAYS, INVITE_HANDLE, NO_PEOPLE_ENGINE, NO_PUBLIC_ORIGIN, PEOPLE_NEED_HOME, REMOVAL_NOTE, type AgentControlsState, type AgentControlsView, type GroupDraftView, type GroupPersonView, type InvitationsView, type InvitationView, type InviteOutcome, type JoinEngineChoice, type JoinPreviewOutcome, type JoinPreviewView, type JoinResult, type PersonPresenceState, type PersonRole } from "../shared/group-people.ts"
import { sameAgent } from "../shared/groups.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ClipboardLike } from "./desktop.ts"
import type { GroupLinks } from "./group-links.ts"
import type { GroupsService } from "./groups.ts"
import { body, isYou, line, seqOf } from "./project.ts"
import { a2aRefused } from "./a2a-members.ts"
import { looksLikeSshReplica } from "./ssh-replicas.ts"
import { systemClock, type Clock } from "./sidecar.ts"

const HANDLE_TTL_MS = 10 * 60_000
const MAX_PENDING = 8
const GONE = "That invitation is no longer held here. Make a new one, or paste the code again."

export interface PeopleConfirm {
  /** Native, never the page. */
  removePerson?(input: { person: string; group: string; note: string }): Promise<boolean>
  leaveGroup?(input: { group: string }): Promise<boolean>
}

export interface GroupPeopleOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "has" | "features">
  groups: Pick<GroupsService, "routeHome" | "routeRead" | "routeOwner" | "memberSources" | "groupRaw" | "list">
  links: Pick<GroupLinks, "machines" | "ready" | "nameOf" | "ownAccounts" | "isLocal">
  clipboard: ClipboardLike & { writeText?(text: string): Promise<void> | void }
  confirm?: PeopleConfirm
  clock?: Clock
  newHandle?: () => string
  /** The bot whose engine holds the copy by default (this computer's). */
  localBotId: string
  /** The SSH replicas an engine holds (ref -> machine of the real Agent): never offered as A2A members. */
  sshReplicas?(botId: string): ReadonlyMap<string, string>
}

interface HeldCode { code: string; botId: string; groupId: string | null; expiresAt: number; timer: unknown; engines: JoinEngineChoice[]; allowPrivate: boolean; kind: "invite" | "preview" }

/** An engine's refusal in the app's words; anything else keeps its own message. */
export function peopleError(error: unknown): unknown {
  if (!(error instanceof AgentApiError)) return error
  const code = error.toolCode
  if (code === "no_public_origin") return new AgentApiError("unavailable", NO_PUBLIC_ORIGIN, 0, code)
  if (code !== undefined && INVITATION_REFUSALS[code] !== undefined) return new AgentApiError(error.code, INVITATION_REFUSALS[code]!, error.status, code)
  const table: Record<string, string> = {
    placement_elsewhere: "This computer holds only a member copy of the group. A promoted administrator cannot yet act as administrator from a member computer: do it on the group's home, or ask its first administrator.",
    not_home: PEOPLE_NEED_HOME,
    not_admin: "Only an administrator of the group can do that.",
    last_admin: "The group needs at least one administrator. Make someone else an administrator first.",
    invitation_limit: "There are already 20 open invitations. Revoke one, or wait until one expires.",
    invitation_not_open: "That invitation is no longer open.",
    not_member: "You are not a member of this group any more.",
    token_refused: "This computer was taken out of the group (you left or were removed). It stays readable, and no new messages arrive.",
    rate_limited: "Too many messages from this computer in a minute. Wait a moment and try again.",
    draft_decided: "That draft was already decided.",
    draft_not_found: "That draft is not waiting any more (it may have timed out).",
    invalid_controls: "That setting is not allowed.",
  }
  return code !== undefined && table[code] !== undefined ? new AgentApiError(error.code, table[code]!, error.status, code) : error
}

const toView = (controls: GroupAgentControls): AgentControlsView => ({
  reply: controls.reply === "ask_me" ? "ask_me" : "automatic", muted: controls.muted === true,
  dailyRuns: controls.dailyRuns === null || controls.dailyRuns === undefined ? null : seqOf(controls.dailyRuns),
  dailyRunsFromOthers: controls.dailyRunsFromOthers === null || controls.dailyRunsFromOthers === undefined ? null : seqOf(controls.dailyRunsFromOthers),
  files: controls.files === "none" || controls.files === "images_only" ? controls.files : "all",
})

type Needed = "createGroupInvitation" | "groupInvitations" | "revokeGroupInvitation"

export class GroupPeople {
  readonly #o: GroupPeopleOptions
  readonly #clock: Clock
  readonly #held = new Map<string, HeldCode>()
  readonly #salt = randomBytes(16).toString("hex")
  /** `groupId` → person handle → account id. Rebuilt whenever a people view is made. */
  readonly #persons = new Map<string, Map<string, string>>()
  readonly #newHandle: () => string

  constructor(options: GroupPeopleOptions) {
    this.#o = options
    this.#clock = options.clock ?? systemClock
    this.#newHandle = options.newHandle ?? (() => randomBytes(12).toString("base64url"))
  }

  dispose(): void { for (const held of this.#held.values()) this.#clock.clearTimeout(held.timer); this.#held.clear() }

  #hold(entry: Omit<HeldCode, "timer" | "expiresAt">): string {
    if (this.#held.size >= MAX_PENDING) {
      const oldest = [...this.#held.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0]
      if (oldest !== undefined) { this.#clock.clearTimeout(oldest[1].timer); this.#held.delete(oldest[0]) }
    }
    const handle = this.#newHandle()
    const timer = this.#clock.setTimeout(() => { this.#held.delete(handle) }, HANDLE_TTL_MS)
    ;(timer as { unref?: () => void } | null)?.unref?.()
    this.#held.set(handle, { ...entry, timer, expiresAt: this.#clock.now() + HANDLE_TTL_MS })
    return handle
  }

  #take(handle: string, kind: HeldCode["kind"]): HeldCode {
    const held = INVITE_HANDLE.test(handle) ? this.#held.get(handle) : undefined
    if (held === undefined || held.kind !== kind) throw new AgentApiError("not_found", GONE, 404)
    return held
  }

  async #capable(botId: string): Promise<void> {
    if (!(await this.#o.registry.features(botId)).groupInvitations) throw new AgentApiError("unsupported", NO_PEOPLE_ENGINE, 0)
  }

  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    try { return await this.#o.registry.call(botId, async (backend) => { await this.#capable(botId); return await fn(backend) }) } catch (error) { throw peopleError(error) }
  }

  // ---------------------------------------------------------------- inviting (an administrator, on the home)

  /** Makes a reusable Team Card (or one-time invitation) on the group's home. The code stays here; the page gets a handle and a fingerprint. */
  async invite(botId: string, groupId: string, input: { note?: string; expiresInDays?: number; reusable?: boolean; rotate?: boolean }): Promise<InviteOutcome> {
    const home = await this.#o.groups.routeHome(groupId, botId)
    const reusable = input.reusable !== false
    const days = input.expiresInDays ?? (reusable ? undefined : INVITE_DAYS.default)
    try {
      const made = await this.#call(home, (backend) => {
        if (backend.createGroupInvitation === undefined) throw new AgentApiError("unsupported", NO_PEOPLE_ENGINE, 0)
        return backend.createGroupInvitation(groupId, {
          ...(input.note === undefined || input.note === "" ? {} : { note: input.note }),
          ...(days === undefined ? {} : { expiresInDays: days }),
          ...(reusable ? { reusable: true } : {}),
          ...(input.rotate === true ? { rotate: true } : {}),
        })
      })
      if (!INVITATION_CODE.test(made.code)) throw new AgentApiError("internal_error", "The engine answered with an invitation this app cannot read.", 0)
      const handle = this.#hold({ code: made.code, botId: home, groupId, engines: [], allowPrivate: false, kind: "invite" })
      return { status: "ready", handle, fingerprint: fingerprintOf(createHash("sha256").update(made.code).digest("hex")), invitationId: made.invitationId, expiresAt: seqOf(made.expiresAt) }
    } catch (error) {
      if (error instanceof AgentApiError && error.toolCode === "no_public_origin") return { status: "no_public_origin", reason: NO_PUBLIC_ORIGIN }
      throw error
    }
  }

  /** Writes the code to the clipboard (here, never through the page). */
  async copyInvite(handle: string): Promise<null> {
    const held = this.#take(handle, "invite")
    if (this.#o.clipboard.writeText === undefined) throw new AgentApiError("unavailable", "Copying needs the desktop app.", 0)
    await this.#o.clipboard.writeText(held.code)
    return null
  }

  /** The code is done with (the dialog closed): it is dropped here. */
  discard(handle: string): null {
    const held = this.#held.get(handle)
    if (held !== undefined) { this.#clock.clearTimeout(held.timer); this.#held.delete(handle) }
    return null
  }

  async invitations(botId: string, groupId: string): Promise<InvitationsView> {
    const home = await this.#o.groups.routeHome(groupId, botId).catch(() => null)
    if (home === null) return { supported: false, reason: PEOPLE_NEED_HOME, invitations: [] }
    if (!(await this.#o.registry.features(home)).groupInvitations) return { supported: false, reason: NO_PEOPLE_ENGINE, invitations: [] }
    const own = this.#o.links.ownAccounts()
    const rows = await this.#call(home, (backend) => backend.groupInvitations!(groupId))
    const now = this.#clock.now()
    const invitations: InvitationView[] = rows.slice(0, 40).map((row) => ({
      invitationId: row.invitationId, expiresAt: seqOf(row.expiresAt), note: typeof row.note === "string" ? line(row.note, 200) || null : null,
      state: row.state === "open" && (row.expired === true || seqOf(row.expiresAt) <= now) ? "expired" : row.state,
      byYou: isYou(row.invitedBy?.accountId, own),
      ...(row.reusable === true ? { reusable: true, ...(typeof row.useCount === "number" ? { useCount: row.useCount } : {}) } : {}),
    }))
    return { supported: true, reason: null, invitations }
  }

  async revoke(botId: string, groupId: string, invitationId: string): Promise<InvitationsView> {
    const home = await this.#o.groups.routeHome(groupId, botId)
    await this.#call(home, (backend) => backend.revokeGroupInvitation!(groupId, invitationId))
    return await this.invitations(botId, groupId)
  }

  // ---------------------------------------------------------------- joining (the invitee, on their own engine)

  async #myAgents(botId: string): Promise<Array<{ agent: AgentTarget; name: string; a2a?: boolean }>> {
    const account = this.#o.links.ownAccounts()
    const rows = await this.#o.registry.call(botId, (backend) => backend.agents()).catch(() => [])
    // An Agent the person imported over A2A may join too (SDK 1.4.26) when this engine takes them; a replica of an SSH server's Agent never does.
    let a2a = false
    if (rows.some((row) => row.kind === "a2a")) { try { a2a = (await this.#o.registry.features(botId)).groupA2aMembers } catch { a2a = false } }
    const replicas = this.#o.sshReplicas?.(botId)
    const local = (row: AgentInfo): boolean => row.kind === "local" && row.a2aSummary === undefined && row.access !== "imported"
    const imported = (row: AgentInfo): boolean => a2a && row.kind === "a2a" && row.callable?.submitTask === true && replicas?.has(row.ref) !== true && !looksLikeSshReplica(row)
    return rows.filter((row) => row.enabled && account.includes(row.ownerAccountId) && (local(row) || imported(row))).slice(0, 100)
      .map((row) => ({ agent: { ownerAccountId: row.ownerAccountId, agentId: row.agentId }, name: line(row.name, 80, "Agent"), ...(row.kind === "a2a" ? { a2a: true } : {}) }))
  }

  async #engineChoices(): Promise<JoinEngineChoice[]> {
    const out: JoinEngineChoice[] = []
    for (const machine of this.#o.links.machines()) {
      const ready = this.#o.links.ready(machine.botId)
      let capable = false
      if (ready) { try { capable = (await this.#o.registry.features(machine.botId)).groupInvitations } catch { capable = false } }
      if (!capable) continue
      out.push({ botId: machine.botId, name: this.#o.links.nameOf(machine.botId), local: machine.local, ready, myAgents: await this.#myAgents(machine.botId) })
    }
    return out
  }

  /** Reads the code (from the clipboard on this button press, or as typed) and asks the invitee's own engine for the card. Nothing is joined. */
  async preview(source: { mode: "clipboard" } | { mode: "text"; code: string }, options: { botId?: string; allowPrivate?: boolean } = {}): Promise<JoinPreviewOutcome> {
    const raw = source.mode === "clipboard" ? await this.#o.clipboard.readText() : source.code
    const code = raw.trim().replace(/\s+/gu, "")
    if (code === "") return { status: "empty", reason: source.mode === "clipboard" ? "The clipboard is empty. Copy the invitation code first, then press the button again." : "Paste or type the invitation code first." }
    if (code.startsWith("vxa1_")) throw new AgentApiError("invalid_request", "这是一张 Agent 名片，请到「网络 → 导入 Agent」里添加。", 0, "invalid_code")
    if (code.startsWith("vxc1_")) throw new AgentApiError("invalid_request", "这是一张好友名片，请到「联系人」里添加。", 0, "invalid_code")
    if (!INVITATION_CODE.test(code)) throw new AgentApiError("invalid_request", INVITATION_REFUSALS.invalid_code!, 0, "invalid_code")
    const engines = await this.#engineChoices()
    const chosen = options.botId !== undefined ? engines.find((engine) => engine.botId === options.botId) : engines.find((engine) => this.#o.links.machines().some((machine) => machine.botId === engine.botId && machine.account === true)) ?? engines.find((engine) => engine.local) ?? engines[0]
    if (chosen === undefined) throw new AgentApiError("unsupported", engines.length === 0 ? NO_PEOPLE_ENGINE : "That computer cannot hold a group with other people right now.", 0)
    const card = await this.#call(chosen.botId, (backend) => backend.previewGroupInvitation!(code, options.allowPrivate === true ? { allowPrivate: true } : {}))
    const handle = this.#hold({ code, botId: chosen.botId, groupId: null, engines, allowPrivate: options.allowPrivate === true, kind: "preview" })
    return { status: "ready", preview: this.#cardView(handle, chosen.botId, card, engines, options.allowPrivate === true) }
  }

  #cardView(handle: string, botId: string, card: GroupInvitationCard, engines: JoinEngineChoice[], allowPrivate: boolean): JoinPreviewView {
    return {
      handle, botId,
      group: {
        name: line(card.group?.name, 80, "Group"), routing: typeof card.group?.routing?.policy === "string" ? card.group.routing.policy : "mention_only",
        memory: card.group?.memory === "stays_here" ? "stays_here" : "may_be_learnt", history: card.group?.history === "all" ? "all" : "from_join",
        files: { maxFileBytes: seqOf(card.group?.files?.maxFileBytes), quotaBytes: seqOf(card.group?.files?.quotaBytes), retention: card.group?.files?.retention === "30d" || card.group?.files?.retention === "90d" ? card.group.files.retention : "forever" },
        peopleCount: seqOf(card.group?.peopleCount), agentCount: seqOf(card.group?.agentCount),
      },
      invitedBy: { name: line(card.invitedBy?.displayName, 80, "Someone"), handle: line(card.invitedBy?.handle, 80), fingerprint: fingerprintOf(card.invitedBy?.engineFingerprint ?? "") },
      home: { fingerprint: fingerprintOf(card.home?.engineFingerprint ?? "") },
      people: (Array.isArray(card.people) ? card.people : []).slice(0, 20).map((person) => ({
        name: line(person.displayName, 80, "Someone"), handle: line(person.handle, 80), role: person.role === "admin" ? "admin" as const : "member" as const,
        fingerprint: person.engineFingerprint === null || person.engineFingerprint === undefined ? null : fingerprintOf(person.engineFingerprint),
        agents: (Array.isArray(person.agents) ? person.agents : []).slice(0, 20).map((agent) => ({ name: line(agent.name, 80, "Agent"), handle: line(agent.handle, 80), kind: agent.kind === "qca" ? "qca" as const : agent.kind === "a2a" ? "a2a" as const : "local" as const })),
      })),
      expiresAt: seqOf(card.expiresAt), note: typeof card.note === "string" ? line(card.note, 200) || null : null,
      standing: body(card.standing, 600), alreadyMember: card.alreadyMember === true,
      privateAddress: allowPrivate, engines,
    }
  }

  /** Joins with some of the person's own Agents (those of the engine that holds the copy), or as "just me". */
  async accept(handle: string, input: { botId: string; agents: AgentTarget[]; asHumanOnly: boolean }): Promise<JoinResult> {
    const held = this.#take(handle, "preview")
    const engine = held.engines.find((item) => item.botId === input.botId)
    if (engine === undefined) throw new AgentApiError("invalid_request", "Choose one of the computers listed.", 0)
    if (input.agents.some((agent) => !engine.myAgents.some((mine) => sameAgent(mine.agent, agent)))) throw new AgentApiError("invalid_request", INVITATION_REFUSALS.not_owner!, 0, "not_owner")
    if (input.agents.length === 0 && !input.asHumanOnly) throw new AgentApiError("invalid_request", INVITATION_REFUSALS.choose_agents!, 0, "choose_agents")
    const joined = await this.#call(input.botId, (backend) => backend.acceptGroupInvitation!({ code: held.code, agents: input.agents, ...(input.agents.length === 0 ? { asHumanOnly: true } : {}), ...(held.allowPrivate ? { allowPrivate: true } : {}) })).catch((error: unknown) => { throw a2aRefused(error, input.agents.some((agent) => engine.myAgents.some((mine) => mine.a2a === true && sameAgent(mine.agent, agent)))) })
    this.discard(handle)
    return { groupId: joined.groupId, botId: input.botId, history: joined.history === "all" ? "all" : "from_join" }
  }

  async decline(handle: string): Promise<null> {
    const held = this.#take(handle, "preview")
    await this.#call(held.botId, (backend) => backend.declineGroupInvitation!(held.code, held.allowPrivate ? { allowPrivate: true } : {}))
    this.discard(handle)
    return null
  }

  // ---------------------------------------------------------------- people

  /** The group's people with their Agents, role and presence, from the view of the engine it is read through. */
  async people(botId: string, groupId: string): Promise<GroupPersonView[]> {
    const raw = await this.#o.groups.groupRaw(botId, groupId)
    return this.#peopleOf(raw)
  }

  #handleOf(groupId: string, accountId: string): string {
    const handle = `p${createHash("sha256").update(`${this.#salt}\n${groupId}\n${accountId}`).digest("base64url").slice(0, 14)}`
    let map = this.#persons.get(groupId)
    if (map === undefined) { map = new Map(); this.#persons.set(groupId, map) }
    map.set(handle, accountId)
    return handle
  }

  #peopleOf(raw: GroupView): GroupPersonView[] {
    const own = this.#o.links.ownAccounts()
    const owners = raw.presence?.owners ?? []
    const stateOf = (accountId: string): PersonPresenceState => { const hit = owners.find((owner) => owner.unit === "owner" && owner.accountId === accountId); return hit === undefined ? "unknown" : hit.state }
    const order: string[] = []
    const people = new Map<string, GroupPersonView>()
    const ensure = (accountId: string, name: string, role: PersonRole): GroupPersonView => {
      let person = people.get(accountId)
      if (person === undefined) { person = { handle: this.#handleOf(raw.groupId, accountId), name, role, you: isYou(accountId, own), presence: stateOf(accountId), agents: [] }; people.set(accountId, person); order.push(accountId) }
      return person
    }
    for (const member of raw.members ?? []) if (member.ref.kind === "human") ensure(member.ref.accountId, line(member.displayName, 80, "Someone"), member.role === "admin" ? "admin" : "member")
    for (const member of raw.members ?? []) {
      const ref = member.ref
      if (ref.kind !== "agent") continue
      const owner = ensure(ref.ownerAccountId, "Someone", "member")
      const qca = member.agentKind === "qca"
      const unit = qca ? owners.find((item) => item.unit === "qca" && item.agent.ownerAccountId === ref.ownerAccountId && item.agent.agentId === ref.agentId) : undefined
      owner.agents.push({ agent: { ownerAccountId: ref.ownerAccountId, agentId: ref.agentId }, name: line(member.displayName, 80, "Agent"), qca, ...(member.agentKind === "a2a" ? { a2a: true } : {}), ...(unit !== undefined && unit.unit === "qca" ? { presence: unit.state, ownerReachable: unit.ownerReachable } : {}) })
    }
    return order.map((id) => people.get(id)!).slice(0, 40)
  }

  #accountOf(groupId: string, handle: string): string {
    const account = this.#persons.get(groupId)?.get(handle)
    if (account === undefined) throw new AgentApiError("not_found", "That person is not in the group any more. Reopen the members list.", 404)
    return account
  }

  async setRole(botId: string, groupId: string, person: string, role: PersonRole): Promise<GroupPersonView[]> {
    const home = await this.#o.groups.routeHome(groupId, botId)
    const accountId = this.#accountOf(groupId, person)
    const raw = await this.#call(home, (backend) => backend.setGroupRole!(groupId, accountId, role))
    return this.#peopleOf(raw)
  }

  /** An administrator removes a person: native confirmation first (it says what removal cannot do); the engine's own note is returned after. */
  async removePerson(botId: string, groupId: string, person: string): Promise<{ people: GroupPersonView[]; note: string }> {
    const home = await this.#o.groups.routeHome(groupId, botId)
    const accountId = this.#accountOf(groupId, person)
    const before = await this.#o.groups.groupRaw(botId, groupId)
    const name = this.#peopleOf(before).find((item) => item.handle === person)?.name ?? "this person"
    const group = line(before.name, 80, "Group")
    if (this.#o.confirm?.removePerson === undefined || !(await this.#o.confirm.removePerson({ person: name, group, note: REMOVAL_NOTE }))) throw new AgentApiError("not_granted", "The removal was not confirmed, so nobody was removed.", 0)
    const result = await this.#call(home, (backend) => backend.removeGroupPerson!(groupId, accountId))
    return { people: this.#peopleOf(result.group), note: line(result.removed?.note, 400) || REMOVAL_NOTE }
  }

  async leave(botId: string, groupId: string): Promise<{ state: "left" | "pending" }> {
    const bot = await this.#o.groups.routeRead(groupId, botId)
    const raw = await this.#o.groups.groupRaw(botId, groupId)
    if (this.#o.confirm?.leaveGroup === undefined || !(await this.#o.confirm.leaveGroup({ group: line(raw.name, 80, "Group") }))) throw new AgentApiError("not_granted", "Leaving was not confirmed, so you are still in the group.", 0)
    const result = await this.#call(bot, (backend) => backend.leaveGroup!(groupId))
    return { state: result.state === "left" ? "left" : "pending" }
  }

  async addMyAgents(botId: string, groupId: string, agents: AgentTarget[]): Promise<{ state: "added" | "pending"; people: GroupPersonView[] }> {
    const sources = await this.#o.groups.memberSources(botId, agents, await this.#o.groups.routeHome(groupId, botId).catch(() => botId)) // a home this app does not run: the engines check it
    const bot = sources[0]?.bot
    if (bot === undefined || sources.some(source => source.bot !== bot)) {
      throw new AgentApiError("invalid_request", "Choose Agents from one owner machine at a time.", 0)
    }
    const result = await this.#call(bot, (backend) => backend.addMyGroupAgents!(groupId, agents)).catch((error: unknown) => { throw a2aRefused(error, sources.some((source) => source.expectedKind === "a2a")) })
    return { state: result.state, people: this.#peopleOf(result.group) }
  }

  async removeMyAgent(botId: string, groupId: string, agent: AgentTarget): Promise<{ state: "removed" | "pending"; people: GroupPersonView[] }> {
    const bot = this.#o.groups.routeOwner(agent, botId)
    const result = await this.#call(bot, (backend) => backend.removeMyGroupAgent!(groupId, agent))
    return { state: result.state, people: this.#peopleOf(result.group) }
  }

  // ---------------------------------------------------------------- the owner's controls and drafts (on the Agent's own engine)

  async controls(botId: string, groupId: string, agent: AgentTarget): Promise<AgentControlsState> {
    const bot = this.#o.groups.routeOwner(agent, botId)
    const view = await this.#call(bot, (backend) => backend.groupAgentControls!(agent, groupId))
    return { controls: toView(view.controls), defaults: toView(view.defaults), usedToday: { runs: seqOf(view.usedToday?.runs), runsFromOthers: seqOf(view.usedToday?.runsFromOthers) } }
  }

  /** All five controls are sent together (the engine replaces them). */
  async setControls(botId: string, groupId: string, agent: AgentTarget, controls: AgentControlsView): Promise<AgentControlsState> {
    const bot = this.#o.groups.routeOwner(agent, botId)
    await this.#call(bot, (backend) => backend.setGroupAgentControls!(agent, groupId, controls))
    return await this.controls(botId, groupId, agent)
  }

  /** The replies held for the owner (`reply: ask_me`): the text is this person's own Agent's output, bounded. */
  async drafts(botId: string, groupId: string, agent: AgentTarget): Promise<GroupDraftView[]> {
    const bot = this.#o.groups.routeOwner(agent, botId)
    const rows = await this.#call(bot, (backend) => backend.groupAgentDrafts!(agent, groupId))
    return rows.slice(0, 20).map((row) => ({ agent, grantSeq: seqOf(row.grantSeq), text: body(row.text, DRAFT_TEXT_MAX), createdAt: seqOf(row.createdAt) }))
  }

  /** Per group, how many replies of my Agents are held for me. The engine reports them on the group (`waiting`, kind `draft`, owner-scoped); nothing else is read. */
  async heldDrafts(): Promise<Record<string, number>> {
    const rows = await this.#o.groups.list().catch(() => [])
    const held: Record<string, number> = {}
    for (const row of rows.slice(0, 40)) {
      try {
        if (!(await this.#o.registry.features(row.botId)).groupInvitations) continue
        const raw = await this.#o.groups.groupRaw(row.botId, row.groupId)
        const count = (raw.waiting ?? []).filter((wait) => wait.kind === "draft").length
        if (count > 0) held[row.groupId] = Math.min(count, 99)
      } catch { /* a group that cannot be read now has no badge now */ }
    }
    return held
  }

  async decideDraft(botId: string, groupId: string, agent: AgentTarget, grantSeq: number, decision: "approve" | "reject"): Promise<{ state: "approved" | "rejected" }> {
    const bot = this.#o.groups.routeOwner(agent, botId)
    const result = await this.#call(bot, (backend) => backend.decideGroupDraft!(agent, groupId, grantSeq, decision))
    return { state: result.state === "approved" ? "approved" : "rejected" }
  }
}
