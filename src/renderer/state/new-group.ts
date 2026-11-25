// The New group dialog as pure state: which Agents can be picked (and why one cannot), the routing choice, and what Create sends.
import { GROUP_LIMITS, LEGACY_GROUP_TEXT, NO_HOST_ADDRESS, NOT_OWNER_TEXT, QCA_LINE, QCA_REASONS, THIS_COMPUTER, type GroupLinksView, type GroupMachineView, type GroupRoutingView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, BotView } from "../../shared/model.ts"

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
  /** The machine the Agent runs on, shown as a chip (phase G2: your Agents on every connected machine can be picked). */
  machine?: string
  /** The bot of that machine (a hint; absent for a Qoder Agent, which is registered with this computer's engine). */
  botId?: string
}

/** The machines a group can live on: from the machine list the main process gave (it knows which can host), else the bots that have group chat. */
export function machinesFrom(bots: readonly BotView[], links: GroupLinksView | null): GroupMachineView[] {
  if (links !== null && links.machines.length > 0) return links.machines.filter((machine) => machine.state === "ready")
  return bots.filter((bot) => bot.kind === "voxloom" && bot.capabilities?.groups === true)
    .map((bot): GroupMachineView => ({ botId: bot.id, name: bot.server === undefined ? THIS_COMPUTER : bot.name, local: bot.server === undefined, state: "ready", link: "pending", canHost: true }))
}

/**
 * YOUR Agents on the machines other than the one the group lives on: each can be picked when that machine is linked to the host and the host can
 * be reached; otherwise the row says why. Two servers do not reach one another (each is connected to this computer only).
 */
export function remoteAgentChoices(agentsOf: (botId: string) => readonly AgentView[] | undefined, machines: readonly GroupMachineView[], hostId: string): AgentChoice[] {
  const host = machines.find((machine) => machine.botId === hostId)
  const rows: AgentChoice[] = []
  for (const machine of machines) {
    if (machine.botId === hostId) continue
    const why = host === undefined ? "Choose where the group lives first."
      : !host.canHost ? (host.hostReason ?? NO_HOST_ADDRESS)
      : !machine.local && !host.local ? `${machine.name} cannot reach a group that lives on ${host.name}: each server is connected to ${THIS_COMPUTER.toLowerCase()} only. Let the group live on ${THIS_COMPUTER.toLowerCase()}, or pick Agents from ${host.name}.`
      : machine.link !== "linked" ? `${machine.name} is not linked to your other machines${machine.reason === undefined ? " yet" : `: ${machine.reason}`}.` : null
    for (const agent of agentsOf(machine.botId) ?? []) {
      rows.push({
        key: agent.ref, name: agent.name, ...(agent.icon === undefined ? {} : { icon: agent.icon }), machine: machine.name, botId: machine.botId,
        target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId },
        disabled: agent.kind === "a2a" || !agent.owned ? NOT_OWNER_TEXT : !agent.enabled ? "Disabled" : !agent.callable ? (agent.callableReason ?? "Not available") : why,
      })
    }
  }
  return rows
}

/** A group that lives on a machine needs at least one of that machine's Agents (the Agent that makes it the creator's group there); null when it has one. */
export function hostAgentProblem(picked: readonly string[], choices: readonly AgentChoice[], hostId: string, hostName: string): string | null {
  if (picked.length === 0) return null
  const onHost = picked.some((key) => { const choice = choices.find((item) => item.key === key); return choice !== undefined && (choice.botId === undefined || choice.botId === hostId) })
  return onHost ? null : `A group that lives on ${hostName} needs at least one of ${hostName}'s Agents. Pick one, or choose another machine to live on.`
}

export { LEGACY_GROUP_TEXT }

/**
 * The rows of the picker. Your own local Agents on this engine can be picked. A Qoder Cloud Agent this Flybots manages is listed as addable
 * when the group lives on this computer's VoxLoom, that VoxLoom offers `qcaOutbound` and the Agent is registered with it (`qca`: what main
 * knows, with the precise reason when not); an imported A2A Agent or one someone else owns is shown disabled ("Only its owner can add this Agent").
 * `local`: the group's engine is this computer's own VoxLoom (the Qoder connection is registered there only).
 */
export function agentChoices(agents: readonly AgentView[], bots: readonly BotView[], engineBotId: string, qca: readonly QcaGroupTargetView[] = [], local = true, machine?: string): AgentChoice[] {
  const rows: AgentChoice[] = agents.map((agent) => ({
    key: agent.ref, name: agent.name, botId: engineBotId, ...(machine === undefined ? {} : { machine }), ...(agent.icon === undefined ? {} : { icon: agent.icon }), target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId },
    disabled: agent.kind === "a2a" || !agent.owned ? NOT_OWNER_TEXT : !agent.enabled ? "Disabled" : !agent.callable ? (agent.callableReason ?? "Not available") : null,
  }))
  for (const bot of bots) {
    if (bot.kind !== "a2a" || bot.id === engineBotId) continue
    const known = qca.find((target) => target.botId === bot.id)
    if (known === undefined) {
      // An imported A2A bot: only its owner could add it, and the engine has no such Agent.
      rows.push({ key: `bot:${bot.id}`, name: bot.name, target: null, disabled: NOT_OWNER_TEXT })
      continue
    }
    const ready = known.state === "ready" && known.agent !== null
    rows.push({
      key: `qca:${bot.id}`, name: bot.name, target: ready && local ? known.agent : null, qca: { line: QCA_LINE },
      disabled: !local ? QCA_REASONS.not_local : ready ? null : QCA_REASONS[known.state === "ready" ? "not_registered" : known.state],
    })
  }
  return rows
}

export type PickableRouting = "mention_only" | "facilitator"

export interface NewGroupDialog {
  botId: string
  name: string
  picked: string[]
  routing: PickableRouting
  /** The picked Agent that answers unaddressed messages (facilitator routing); null: the first picked. */
  facilitator: string | null
  phase: "form" | "creating"
  problem: string | null
}

export const newGroupDialog = (botId: string): NewGroupDialog => ({ botId, name: "", picked: [], routing: "mention_only", facilitator: null, phase: "form", problem: null })

export type NewGroupAction =
  | { type: "name"; value: string }
  | { type: "toggle"; key: string; on: boolean }
  | { type: "routing"; value: PickableRouting }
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
    case "routing": return { ...state, routing: action.value, problem: null }
    case "facilitator": return { ...state, facilitator: action.key, problem: null }
    case "creating": return { ...state, phase: "creating", problem: null }
    case "failed": return { ...state, phase: "form", problem: action.message }
  }
}

export const nameProblem = (name: string): string | null => {
  const trimmed = name.trim()
  if (trimmed === "") return null
  return trimmed.length > NAME_MAX ? `A group's name has at most ${NAME_MAX} characters.` : null
}

export const canCreate = (state: NewGroupDialog): boolean => state.phase === "form" && state.name.trim() !== "" && nameProblem(state.name) === null && state.picked.length >= 1

/** The facilitator the dialog will send: the chosen one while it is still picked, else the first picked Agent. */
export const facilitatorOf = (state: NewGroupDialog): string | null => (state.facilitator !== null && state.picked.includes(state.facilitator) ? state.facilitator : state.picked[0] ?? null)

/** What Create sends: one Agent needs no routing (the engine answers every message with it); two or more send the chosen policy. */
export function createPayload(state: NewGroupDialog, choices: readonly AgentChoice[]): { name: string; agents: AgentTarget[]; routing?: GroupRoutingView } | null {
  const byKey = new Map(choices.map((choice) => [choice.key, choice]))
  const agents = state.picked.flatMap((key) => { const target = byKey.get(key)?.target; return target === null || target === undefined ? [] : [target] })
  if (agents.length === 0 || agents.length !== state.picked.length) return null
  const name = state.name.trim()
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
