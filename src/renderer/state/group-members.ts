// The members panel as pure functions: who is in the group and why, which of your Agents can still be added, and the delete confirmation.
import { A2A_NO_CARD, LOCAL_ENGINE_ID, LEGACY_GROUP_TEXT, a2aEngineTooOld, NO_HOST_ADDRESS, NOT_OWNER_TEXT, OTHER_COMPUTER, QCA_LINE, QCA_REASONS, THIS_COMPUTER, notConnectedText, sameAgent, type GroupDetailView, type GroupMachineView, type GroupMemberView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, BotView } from "../../shared/model.ts"
import { agentNamer } from "./groups.ts"

/** Why the owner is in the group, in words: "我（带着 Builder）", or "我（群主）" when they are there in their own right. */
export function youExplanation(detail: GroupDetailView): string {
  const you = detail.members.find((member): member is Extract<GroupMemberView, { kind: "you" }> => member.kind === "you")
  if (you === undefined) return "我"
  const nameOf = agentNamer(detail)
  if (you.via.length === 0) return "我（群主）"
  const names = you.via.map(nameOf)
  return `我（${you.own ? "群主，" : ""}带着 ${names.join("、")}）`
}

/** A machine's VoxLoom as far as A2A members go: its name for the person, and whether it takes an Agent imported over A2A (SDK 1.4.26, `groupA2aMembers`). */
export interface A2aEnd { name: string; supported: boolean }

/** The machine a bot is, in the person's words ("This computer" for the local engine, else the server's name). */
export const machineNameOf = (bot: BotView): string => (bot.server === undefined ? THIS_COMPUTER : bot.name)

/** The ends of one pick: the machine that holds the Agent and the machine the group lives on. */
export interface JoinEnds { owner: A2aEnd; home: A2aEnd }

/**
 * Why one of your Agents cannot be put in a group, in words; null when it can. Someone else's Agent is refused whatever its kind. An Agent you
 * imported over A2A may join (SDK 1.4.26) when the VoxLoom that holds it and the one the group lives on both take it: else the words say which
 * machine to update. Without `ends` an imported Agent is not offered (nothing is known about the engines).
 */
export function joinProblem(agent: AgentView, ends?: JoinEnds): string | null {
  if (!agent.owned) return NOT_OWNER_TEXT
  if (!agent.enabled) return "Disabled"
  if (agent.kind !== "a2a") return !agent.callable ? (agent.callableReason ?? "Not available") : null
  if (!agent.callable) return agent.callableReason === undefined || agent.callableReason === "agent_disabled" ? A2A_NO_CARD : agent.callableReason
  if (ends === undefined || !ends.owner.supported) return a2aEngineTooOld(ends?.owner.name ?? "the machine that holds it", "owner")
  return ends.home.supported ? null : a2aEngineTooOld(ends.home.name, "home")
}

export interface AddableRow { agent: AgentView; target: AgentTarget; disabled: string | null }

/**
 * Your Agents that are not in the group yet: addable ones first; someone else's Agent, or an imported A2A one that an engine cannot take yet, is
 * listed disabled with the reason. `owner` is the machine that holds these Agents (the group's home when omitted).
 */
export function addableRows(agents: readonly AgentView[], detail: GroupDetailView, owner?: A2aEnd): AddableRow[] {
  const home: A2aEnd = { name: detail.place.homeName ?? "the machine this group lives on", supported: detail.a2aMembers }
  // Without a named owner the Agents come from the engine this group is read through: `a2aMembers` already covers it (and the home).
  const ends: JoinEnds = { owner: owner ?? { name: home.name, supported: true }, home }
  const members = detail.members.flatMap((member) => (member.kind === "agent" ? [member.agent] : []))
  const rows = agents
    .filter((agent) => !members.some((member) => sameAgent(member, agent)))
    .map((agent): AddableRow => ({ agent, target: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, disabled: joinProblem(agent, ends) }))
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
  `删除「${name}」？它会从列表里消失，谁都不能再发消息，以前的消息也不会再显示。`

// ---------------------------------------------------------------- machines (phase G2)

/** Management (rename, routing, members, delete, move) goes to the group's home: when the home is not connected the panel says so, with the machine's name. */
export const managementProblem = (detail: GroupDetailView): string | null => (detail.place.viaHome ? null : notConnectedText(detail.place.homeName ?? OTHER_COMPUTER))

/** The group lives on a computer of somebody else, which this app does not run: its settings are theirs, and your Agents join through your own engine. */
export const livesWithOthers = (detail: GroupDetailView): boolean => !detail.place.viaHome && detail.place.homeBotId === null && detail.people?.multiPerson === true
/** An ordinary member of a group with other people: its name and settings are not theirs to change, so they are not shown. */
export const plainMember = (detail: GroupDetailView): boolean => detail.people?.multiPerson === true && detail.people.myRole !== "admin"

export interface MachineAddRow extends AddableRow { machine: string; botId: string }

/**
 * YOUR Agents on every machine that are not in the group yet, each with its machine. Agents of the home's machine are added directly; Agents of
 * another machine need the group links: the row says why one cannot be added (a group made before groups spanned machines, a host that cannot
 * be reached by others, a machine that is not linked, two servers that do not reach each other).
 */
export function addableAcross(agentsOf: (botId: string) => readonly AgentView[] | undefined, machines: readonly GroupMachineView[], detail: GroupDetailView, bots: readonly BotView[] = []): MachineAddRow[] {
  const rows: MachineAddRow[] = []
  const elsewhere = livesWithOthers(detail)
  for (const machine of machines) {
    // Only the engine that holds the copy can bring its Agents into it.
    if (elsewhere && machine.botId !== detail.botId) continue
    const why = elsewhere ? null : placementProblem(machine.botId, detail.place.homeBotId, machines, detail.place.legacy)
    const owner: A2aEnd = { name: machine.name, supported: bots.find((bot) => bot.id === machine.botId)?.capabilities?.groupA2aMembers === true }
    for (const row of addableRows(agentsOf(machine.botId) ?? [], detail, owner)) rows.push({ ...row, machine: machine.name, botId: machine.botId, disabled: row.disabled ?? why })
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
