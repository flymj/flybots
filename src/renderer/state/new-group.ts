// The New group dialog as pure state: which Agents can be picked (and why one cannot), the routing choice, and what Create sends.
import { A2A_BOT_HINT, A2A_LINE, GROUP_LIMITS, LOCAL_ENGINE_ID, QCA_LINE, THIS_COMPUTER, type GroupLinksView, type GroupMachineView, type GroupRoutingView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, BotView } from "../../shared/model.ts"

import { joinProblem, machineNameOf, placementProblem, qcaMemberProblem, type A2aEnd, type JoinEnds } from "./group-members.ts"

export const NAME_MAX = GROUP_LIMITS.name

export interface AgentChoice {
  /** `botId`-free key: the Agent's ref, or `bot:<id>` for an A2A bot that is not an Agent of this engine. */
  key: string
  name: string
  icon?: string
  target: AgentTarget | null
  /** Why it cannot be picked, in words; null when it can. */
  disabled: string | null
  /** A Qoder Cloud Agent: the row carries the "Qoder" chip and the line "Runs in Qoder's cloud on your Qoder account". */
  qca?: { line: string }
  /** An Agent you imported over A2A: the row carries the "A2A" chip and the line that says its provider answers and sees the group's recent messages. */
  a2a?: { line: string }
  /** The machine the Agent runs on, shown as a chip (phase G2: your Agents on every connected machine can be picked). */
  machine?: string
}

/** The machines a group can live on: from the machine list the main process gave (it knows which can host), else the bots that have group chat. */
export function machinesFrom(bots: readonly BotView[], links: GroupLinksView | null): GroupMachineView[] {
  if (links !== null && links.machines.length > 0) return links.machines.filter((machine) => machine.state === "ready")
  return bots.filter((bot) => bot.kind === "voxloom" && bot.capabilities?.groups === true)
    .map((bot): GroupMachineView => ({ botId: bot.id, name: bot.server === undefined ? THIS_COMPUTER : bot.name, local: bot.server === undefined, state: "ready", link: "pending", canHost: true }))
}

/** What the choices know of the engines: which take imported A2A Agents, and the machine the group lives on. */
function joinEnds(bots: readonly BotView[], ownerBotId: string, ownerName: string | undefined, homeBotId: string, homeName: string | undefined): JoinEnds {
  const end = (id: string, name: string | undefined): A2aEnd => {
    const bot = bots.find((item) => item.id === id)
    return { name: name ?? (bot === undefined ? "that machine" : machineNameOf(bot)), supported: bot?.capabilities?.groupA2aMembers === true }
  }
  return { owner: end(ownerBotId, ownerName), home: end(homeBotId, homeName) }
}

/** One A2A choice row carries the chip and the disclosure. */
const a2aMark = (agent: AgentView): Pick<AgentChoice, "a2a"> => (agent.kind === "a2a" ? { a2a: { line: A2A_LINE } } : {})

/**
 * YOUR Agents on the machines other than the one the group lives on: each can be picked when that machine is linked to the host and the host can
 * be reached; otherwise the row says why. Two servers do not reach one another (each is connected to this computer only).
 */
export function remoteAgentChoices(agentsOf: (botId: string) => readonly AgentView[] | undefined, machines: readonly GroupMachineView[], hostId: string, bots: readonly BotView[] = []): AgentChoice[] {
  const rows: AgentChoice[] = []
  for (const machine of machines) {
    if (machine.botId === hostId) continue
    const why = placementProblem(machine.botId, hostId, machines)
    const ends = joinEnds(bots, machine.botId, machine.name, hostId, machines.find((item) => item.botId === hostId)?.name)
    for (const agent of agentsOf(machine.botId) ?? []) {
      rows.push({
        key: agent.ref, name: agent.name, ...(agent.icon === undefined ? {} : { icon: agent.icon }), machine: machine.name,
        target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, ...a2aMark(agent),
        disabled: joinProblem(agent, ends) ?? why,
      })
    }
  }
  return rows
}

/** Choices supplied by the home engine, plus cloud Agents registered with this desktop. */
export function agentChoices(agents: readonly AgentView[], bots: readonly BotView[], engineBotId: string, qca: readonly QcaGroupTargetView[] = [], machines: readonly GroupMachineView[] = []): AgentChoice[] {
  const machine = machines.find(item => item.botId === engineBotId)?.name
  const ends = joinEnds(bots, engineBotId, machine, engineBotId, machine)
  const rows: AgentChoice[] = agents.map((agent) => ({
    key: agent.ref, name: agent.name, ...(machine === undefined ? {} : { machine }), ...(agent.icon === undefined ? {} : { icon: agent.icon }), target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, ...a2aMark(agent),
    disabled: joinProblem(agent, ends),
  }))
  for (const bot of bots) {
    if (bot.kind !== "a2a" || bot.id === engineBotId) continue
    const known = qca.find((target) => target.botId === bot.id)
    if (known === undefined) {
      // A standalone A2A bot that exists only in Flybots: the engine does not hold it, so it cannot join until it is imported there.
      rows.push({ key: `bot:${bot.id}`, name: bot.name, target: null, disabled: A2A_BOT_HINT })
      continue
    }
    const disabled = qcaMemberProblem(known, engineBotId, machines)
    rows.push({
      key: `qca:${bot.id}`, name: bot.name, target: disabled === null ? known.agent : null, machine: THIS_COMPUTER, qca: { line: QCA_LINE },
      disabled,
    })
  }
  return rows
}

export type PickableRouting = "mention_only" | "facilitator" | "open"

export interface NewGroupDialog {
  botId: string
  name: string
  picked: string[]
  /** Contacts that are invited as soon as the group exists. */
  friends: string[]
  routing: PickableRouting
  /** "No limits" (with free conversation): the caps on runs per conversation do not apply. */
  noLimits: boolean
  /** The picked Agent that answers unaddressed messages (facilitator routing); null: the first picked. */
  facilitator: string | null
  phase: "form" | "creating"
  problem: string | null
}

/** `picked`: Agent keys chosen before the dialog opens (starting a group from an Agent's own chat); they are checked against the choices once those are read. */
export const newGroupDialog = (botId: string, picked: readonly string[] = []): NewGroupDialog => ({ botId, name: "", picked: [...picked], friends: [], routing: "mention_only", noLimits: false, facilitator: null, phase: "form", problem: null })

export type NewGroupAction =
  | { type: "name"; value: string }
  | { type: "toggle"; key: string; on: boolean }
  | { type: "toggle_friend"; contactId: string; on: boolean }
  | { type: "routing"; value: PickableRouting }
  | { type: "no_limits"; on: boolean }
  | { type: "facilitator"; key: string }
  | { type: "creating" }
  | { type: "failed"; message: string }

export function newGroupReducer(state: NewGroupDialog, action: NewGroupAction): NewGroupDialog {
  switch (action.type) {
    case "name": return { ...state, name: action.value, problem: null }
    case "toggle": {
      const picked = action.on ? (state.picked.includes(action.key) || state.picked.length >= GROUP_LIMITS.agentsPerRequest ? state.picked : [...state.picked, action.key]) : state.picked.filter((key) => key !== action.key)
      return { ...state, picked, facilitator: state.facilitator !== null && picked.includes(state.facilitator) ? state.facilitator : null, problem: null }
    }
    case "toggle_friend": {
      const others = state.friends.filter((id) => id !== action.contactId)
      return { ...state, friends: action.on ? [...others, action.contactId] : others, problem: null }
    }
    case "routing": return { ...state, routing: action.value, problem: null }
    case "no_limits": return { ...state, noLimits: action.on, problem: null }
    case "facilitator": return { ...state, facilitator: action.key, problem: null }
    case "creating": return { ...state, phase: "creating", problem: null }
    case "failed": return { ...state, phase: "form", problem: action.message }
  }
}

/** "Lives on" changed: the Agents belong to the other machine's list and friends to the person's own engine, so nothing stays picked (not even one picked before the dialog opened). */
export const withHost = (state: NewGroupDialog, botId: string): NewGroupDialog => ({ ...state, botId, picked: [], friends: [], facilitator: null, problem: null })

export const nameProblem = (name: string): string | null => {
  const trimmed = name.trim()
  if (trimmed === "") return null
  return trimmed.length > NAME_MAX ? `A group's name has at most ${NAME_MAX} characters.` : null
}

export const canCreate = (state: NewGroupDialog): boolean => state.phase === "form" && state.name.trim() !== "" && nameProblem(state.name) === null && state.picked.length + state.friends.length >= 1

/** The facilitator the dialog will send: the chosen one while it is still picked, else the first picked Agent. */
export const facilitatorOf = (state: NewGroupDialog): string | null => (state.facilitator !== null && state.picked.includes(state.facilitator) ? state.facilitator : state.picked[0] ?? null)

/** What Create sends: one Agent needs no routing (the engine answers every message with it); two or more send the chosen policy. */
export function createPayload(state: NewGroupDialog, choices: readonly AgentChoice[]): { name: string; agents: AgentTarget[]; routing?: GroupRoutingView } | null {
  const byKey = new Map(choices.map((choice) => [choice.key, choice]))
  const agents = state.picked.flatMap((key) => { const row = byKey.get(key); return row?.disabled === null && row.target !== null ? [row.target] : [] })
  if (agents.length + state.friends.length === 0 || agents.length !== state.picked.length) return null
  const name = state.name.trim()
  if (agents.length === 0) return { name, agents }
  // Free conversation is chosen on purpose, with one Agent too; otherwise one Agent needs no routing (the engine answers every message with it).
  if (state.routing === "open") return { name, agents, routing: state.noLimits ? { policy: "open", unbounded: true } : { policy: "open" } }
  if (agents.length === 1) return { name, agents }
  if (state.routing === "mention_only") return { name, agents, routing: { policy: "mention_only" } }
  const facilitator = byKey.get(facilitatorOf(state) ?? "")?.target
  return facilitator === null || facilitator === undefined ? null : { name, agents, routing: { policy: "facilitator", facilitator } }
}

/** "You — added because you own Builder and Reviewer": the owner's row, as the dialog shows it before Create. */
export function ownerRowText(state: NewGroupDialog, choices: readonly AgentChoice[]): string {
  const names = state.picked.flatMap((key) => choices.find((choice) => choice.key === key)?.name ?? [])
  if (names.length === 0) return "You — you are in every group you create."
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`
  return `You — added because you own ${list}`
}

/** What the "+" of the rail offers for an engine: usable, or why not (shown as its title and a note). */
export type GroupsAvailability = { kind: "enabled" } | { kind: "disabled"; reason: string }
export function groupsAvailability(bot: BotView | null): GroupsAvailability {
  if (bot === null) return { kind: "disabled", reason: "Waiting for VoxLoom…" }
  if (bot.kind !== "voxloom") return { kind: "disabled", reason: "Group chat is only available with a VoxLoom engine." }
  if (bot.capabilities === null) return { kind: "disabled", reason: bot.problem ?? "This engine is not ready yet." }
  if (bot.capabilities.groups !== true) return { kind: "disabled", reason: "This engine has no group chat yet. Update VoxLoom (voxloom update), then reopen this page." }
  return { kind: "enabled" }
}

/** The "+" of the rail: usable when any engine of the person has group chat; else the reason (the local engine's first). */
export function groupsAvailable(bots: readonly BotView[]): GroupsAvailability {
  const voxlooms = bots.filter((bot) => bot.kind === "voxloom")
  if (voxlooms.some((bot) => bot.capabilities?.groups === true)) return { kind: "enabled" }
  return groupsAvailability(voxlooms[0] ?? null)
}

/** The engine a new group lives on by default: the one of the person's account (`account`), where their friends are too; else this computer when it can host groups, else the first that can; undefined when none can. */
export function defaultGroupHost(bots: readonly BotView[], account?: string): BotView | undefined {
  const capable = bots.filter((bot) => bot.kind === "voxloom" && bot.capabilities?.groups === true)
  return capable.find((bot) => bot.id === account) ?? capable.find((bot) => bot.id === LOCAL_ENGINE_ID) ?? capable[0]
}

/** Why an Agent cannot be put in a group, in words (the rule of `agentChoices`); null when it can. */
export const agentJoinProblem = (agent: AgentView, ends?: JoinEnds): string | null => joinProblem(agent, ends)

/** The A2A Agents among the picked choices: New group says once more what their provider sees. */
export const pickedA2a = (state: NewGroupDialog, choices: readonly AgentChoice[]): boolean => state.picked.some((key) => choices.find((choice) => choice.key === key)?.a2a !== undefined)

/**
 * "New group…" from an Agent's own chat or its actions menu. `null` for anything that is not a VoxLoom Agent (no button). Otherwise the button is
 * always there: `availability` says whether it works or why not (its title), and `host` is where the group lives: the Agent's own engine when it
 * can host groups, else the default host (the same the rail's + uses).
 */
export function startFromAgent(bots: readonly BotView[], bot: BotView | null | undefined, agent: AgentView | null | undefined): { host: BotView | null; availability: GroupsAvailability } | null {
  if (bot === null || bot === undefined || agent === null || agent === undefined || bot.kind !== "voxloom") return null
  const host = bot.capabilities?.groups === true ? bot : defaultGroupHost(bots) ?? null
  const groups = groupsAvailable(bots)
  if (groups.kind === "disabled") return { host, availability: groups }
  const problem = host === null ? agentJoinProblem(agent) : agentJoinProblem(agent, joinEnds(bots, bot.id, undefined, host.id, undefined))
  return { host, availability: problem !== null || host === null ? { kind: "disabled", reason: problem ?? "No engine can host groups." } : { kind: "enabled" } }
}
