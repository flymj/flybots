// The members panel as pure functions: who is in the group and why, which of your Agents can still be added, and the delete confirmation.
import { NOT_OWNER_TEXT, QCA_LINE, QCA_REASONS, sameAgent, type GroupDetailView, type GroupMemberView, type QcaGroupTargetView } from "../../shared/groups.ts"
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

/**
 * The Qoder Cloud Agents of this Flybots that are not in the group yet: addable when this group lives on this computer's VoxLoom and the
 * Agent is registered with it; otherwise listed with the precise reason. `local`: the group's engine is this computer's own VoxLoom.
 */
export function qcaAddableRows(qca: readonly QcaGroupTargetView[], detail: GroupDetailView, local: boolean): QcaAddableRow[] {
  const members = detail.members.flatMap((member) => (member.kind === "agent" ? [member.agent] : []))
  const rows = qca.flatMap((item): QcaAddableRow[] => {
    if (item.agent !== null && members.some((member) => sameAgent(member, item.agent!))) return []
    const ready = item.state === "ready" && item.agent !== null
    const disabled = !local ? QCA_REASONS.not_local : ready ? null : QCA_REASONS[item.state === "ready" ? "not_registered" : item.state]
    return [{ botId: item.botId, name: item.name, target: item.agent ?? { ownerAccountId: "", agentId: item.botId }, line: QCA_LINE, disabled }]
  })
  return [...rows.filter((row) => row.disabled === null), ...rows.filter((row) => row.disabled !== null)]
}

/** The engine's limit on members: the panel says so instead of offering an Add that will be refused. */
export const MEMBERS_MAX = 32
export const atMemberLimit = (detail: GroupDetailView): boolean => detail.memberCount >= MEMBERS_MAX

export const deleteWarning = (name: string): string =>
  `Delete “${name}”? It disappears from your list and nobody can post in it. Its messages stay on VoxLoom but are not shown again here.`
