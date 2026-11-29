// The members panel as pure functions: who is in the group and why, which of your Agents can still be added, and the delete confirmation.
import { LOCAL_ENGINE_ID, LEGACY_GROUP_TEXT, NO_HOST_ADDRESS, NOT_OWNER_TEXT, OTHER_COMPUTER, QCA_LINE, QCA_REASONS, THIS_COMPUTER, notConnectedText, sameAgent, type GroupDetailView, type GroupMachineView, type GroupMemberView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView } from "../../shared/model.ts"
import { agentNamer } from "./groups.ts"

/** Why the owner is in the group, in words: "You — added because you own Builder", or "You — group owner" when they are there in their own right. */
export function youExplanation(detail: GroupDetailView): string {
  const you = detail.members.find((member): member is Extract<GroupMemberView, { kind: "you" }> => member.kind === "you")
  if (you === undefined) return "You"
  const nameOf = agentNamer(detail)
  if (you.via.length === 0) return "You — group owner"
  const names = you.via.map(nameOf)
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`
  return you.own ? `You — group owner, and you own ${list}` : `You — added because you own ${list}`
}

export interface AddableRow { agent: AgentView; target: AgentTarget; disabled: string | null }

/** Your Agents that are not in the group yet: addable ones first; an imported or someone else's Agent is listed disabled, with the engine's reason. */
export function addableRows(agents: readonly AgentView[], detail: GroupDetailView): AddableRow[] {
  const members = detail.members.flatMap((member) => (member.kind === "agent" ? [member.agent] : []))
  const rows = agents
    .filter((agent) => !members.some((member) => sameAgent(member, agent)))
    .map((agent): AddableRow => ({ agent, target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, disabled: agent.kind === "a2a" || !agent.owned ? NOT_OWNER_TEXT : !agent.enabled ? "Disabled" : !agent.callable ? (agent.callableReason ?? "Not available") : null }))
  return [...rows.filter((row) => row.disabled === null), ...rows.filter((row) => row.disabled !== null)]
}

export interface QcaAddableRow { botId: string; name: string; target: AgentTarget; line: string; disabled: string | null }

/** Whether a member engine can join the chosen home through the desktop's group links. */
export function placementProblem(sourceId: string, homeId: string | null, machines: readonly GroupMachineView[], legacy = false): string | null {
  if (sourceId === homeId) return null
  if (legacy) return LEGACY_GROUP_TEXT
  const home = machines.find(machine => machine.botId === homeId)
  const source = machines.find(machine => machine.botId === sourceId)
  if (home === undefined || home.state !== "ready") return notConnectedText(home?.name ?? OTHER_COMPUTER)
  if (!home.canHost) return home.hostReason ?? NO_HOST_ADDRESS
  if (source === undefined || source.state !== "ready") return `The Agent’s machine (${source?.name ?? (sourceId === LOCAL_ENGINE_ID ? THIS_COMPUTER : OTHER_COMPUTER)}) is not connected. Connect it to add this Agent.`
  if (!home.local && !source.local) return `${source.name} cannot reach a group that lives on ${home.name}: each server is connected to this computer only. Let the group live on this computer to include both.`
  for (const machine of [source, home]) {
    if (machine.link !== "linked") return `${machine.name} is not linked to your other machines${machine.reason === undefined ? " yet." : `: ${machine.reason}`}`
  }
  return null
}

/** A managed Qoder target is owned by the desktop engine, including in rooms sequenced by an SSH host. */
export function qcaMemberProblem(item: QcaGroupTargetView, homeId: string | null, machines: readonly GroupMachineView[], legacy = false): string | null {
  if (item.state !== "ready" || item.agent === null) return QCA_REASONS[item.state === "ready" ? "not_registered" : item.state]
  return placementProblem(LOCAL_ENGINE_ID, homeId, machines, legacy)
}

export function qcaAddableRows(qca: readonly QcaGroupTargetView[], detail: GroupDetailView, machines: readonly GroupMachineView[]): QcaAddableRow[] {
  const members = detail.members.flatMap((member) => (member.kind === "agent" ? [member.agent] : []))
  const rows = qca.flatMap((item): QcaAddableRow[] => {
    if (item.agent !== null && members.some((member) => sameAgent(member, item.agent!))) return []
    const disabled = qcaMemberProblem(item, detail.place.homeBotId, machines, detail.place.legacy)
    return [{ botId: item.botId, name: item.name, target: item.agent ?? { ownerAccountId: "", agentId: item.botId }, line: QCA_LINE, disabled }]
  })
  return [...rows.filter((row) => row.disabled === null), ...rows.filter((row) => row.disabled !== null)]
}

/** The engine's limit on members: the panel says so instead of offering an Add that will be refused. */
export const MEMBERS_MAX = 32
export const atMemberLimit = (detail: GroupDetailView): boolean => detail.memberCount >= MEMBERS_MAX

export const deleteWarning = (name: string): string =>
  `Delete “${name}”? It disappears from your list and nobody can post in it. Its messages stay on VoxLoom but are not shown again here.`

// ---------------------------------------------------------------- machines (phase G2)

/** Management (rename, routing, members, delete, move) goes to the group's home: when the home is not connected the panel says so, with the machine's name. */
export const managementProblem = (detail: GroupDetailView): string | null => (detail.place.viaHome ? null : notConnectedText(detail.place.homeName ?? OTHER_COMPUTER))

export interface MachineAddRow extends AddableRow { machine: string; botId: string }

/**
 * YOUR Agents on every machine that are not in the group yet, each with its machine. Agents of the home's machine are added directly; Agents of
 * another machine need the group links: the row says why one cannot be added (a group made before groups spanned machines, a host that cannot
 * be reached by others, a machine that is not linked, two servers that do not reach each other).
 */
export function addableAcross(agentsOf: (botId: string) => readonly AgentView[] | undefined, machines: readonly GroupMachineView[], detail: GroupDetailView): MachineAddRow[] {
  const rows: MachineAddRow[] = []
  for (const machine of machines) {
    const why = placementProblem(machine.botId, detail.place.homeBotId, machines, detail.place.legacy)
    for (const row of addableRows(agentsOf(machine.botId) ?? [], detail)) rows.push({ ...row, machine: machine.name, botId: machine.botId, disabled: row.disabled ?? why })
  }
  return [...rows.filter((row) => row.disabled === null), ...rows.filter((row) => row.disabled !== null)]
}

/** The machines the group can move to: connected, able to host, not the one it lives on (and reachable by the machines the group's Agents are on). */
export function moveTargets(machines: readonly GroupMachineView[], detail: GroupDetailView): Array<{ machine: GroupMachineView; disabled: string | null }> {
  const agentMachines = new Set(detail.members.flatMap((member) => (member.kind === "agent" && member.machine !== undefined ? [member.machine] : [])))
  return machines.filter((machine) => machine.botId !== detail.place.homeBotId).map((machine) => ({
    machine,
    disabled: detail.place.legacy ? LEGACY_GROUP_TEXT
      : !machine.canHost ? (machine.hostReason ?? NO_HOST_ADDRESS)
      : machine.link !== "linked" ? `${machine.name} is not linked to your other machines${machine.reason === undefined ? " yet" : `: ${machine.reason}`}.`
      : !machine.local && [...agentMachines].some((name) => name !== machine.name && name !== THIS_COMPUTER && name !== OTHER_COMPUTER) ? `Agents on other servers could not reach ${machine.name}: each server is connected to ${THIS_COMPUTER.toLowerCase()} only.` : null,
  }))
}
