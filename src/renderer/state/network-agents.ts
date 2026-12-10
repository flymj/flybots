import type { A2aInviteView, AgentView } from "../../shared/model.ts"

export type InviteStatus = "active" | "expired" | "revoked"

export interface NetworkAgentEntry {
  agentRef: string
  name: string
  icon?: string | undefined
  agent?: AgentView | undefined
  invites: A2aInviteView[]
  activeCount: number
  wakeCount: number
  latestUsedAt: number
}

export type NetworkSelection =
  | { kind: "agent"; agentRef: string }
  | { kind: "contacts" }
  | { kind: "servers" }
  | { kind: "external" }

export function inviteStatus(invite: A2aInviteView, now = Date.now()): InviteStatus {
  if (invite.revokedAt !== null) return "revoked"
  if (invite.expiresAt <= now) return "expired"
  return "active"
}

const STATUS_RANK: Record<InviteStatus, number> = {
  active: 0,
  expired: 1,
  revoked: 2,
}

/** Active invites first (most recently used at the top), then expired, then revoked. */
export function sortA2aInvites(invites: readonly A2aInviteView[], now = Date.now()): A2aInviteView[] {
  return [...invites].sort((a, b) => {
    const rankDiff = STATUS_RANK[inviteStatus(a, now)] - STATUS_RANK[inviteStatus(b, now)]
    if (rankDiff !== 0) return rankDiff
    const usedDiff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)
    if (usedDiff !== 0) return usedDiff
    const createdDiff = b.createdAt - a.createdAt
    if (createdDiff !== 0) return createdDiff
    return a.tokenId.localeCompare(b.tokenId)
  })
}

/**
 * Merges owned local VoxLoom Agents with all A2A invites into a compact left-rail list.
 * Agents with active or recently used invites appear first so the busiest Agents are immediately reachable.
 */
export function buildNetworkAgents(
  localAgents: readonly AgentView[],
  invites: readonly A2aInviteView[],
  now = Date.now(),
): NetworkAgentEntry[] {
  const byRef = new Map<string, { agent?: AgentView; name: string; icon?: string; invites: A2aInviteView[] }>()

  for (const agent of localAgents) {
    if (!agent.owned || agent.kind === "a2a") continue
    byRef.set(agent.ref, {
      agent,
      name: agent.name,
      ...(agent.icon === undefined ? {} : { icon: agent.icon }),
      invites: [],
    })
  }

  for (const invite of invites) {
    const existing = byRef.get(invite.agentRef)
    if (existing !== undefined) {
      existing.invites.push(invite)
    } else {
      byRef.set(invite.agentRef, {
        name: invite.agentName ?? invite.agentRef,
        invites: [invite],
      })
    }
  }

  const entries: NetworkAgentEntry[] = []
  for (const [agentRef, group] of byRef) {
    const sorted = sortA2aInvites(group.invites, now)
    let activeCount = 0
    let wakeCount = 0
    let latestUsedAt = 0
    for (const inv of sorted) {
      if (inviteStatus(inv, now) === "active") {
        activeCount += 1
        if (inv.wakeOnInbound) wakeCount += 1
        if (inv.lastUsedAt !== null && inv.lastUsedAt > latestUsedAt) latestUsedAt = inv.lastUsedAt
      }
    }
    entries.push({
      agentRef,
      name: group.name,
      icon: group.icon,
      agent: group.agent,
      invites: sorted,
      activeCount,
      wakeCount,
      latestUsedAt,
    })
  }

  return entries.sort((a, b) => {
    const aHas = a.activeCount > 0 ? 0 : 1
    const bHas = b.activeCount > 0 ? 0 : 1
    if (aHas !== bHas) return aHas - bHas
    if (b.latestUsedAt !== a.latestUsedAt) return b.latestUsedAt - a.latestUsedAt
    if (b.activeCount !== a.activeCount) return b.activeCount - a.activeCount
    return a.name.localeCompare(b.name)
  })
}

export function defaultNetworkSelection(entries: readonly NetworkAgentEntry[]): NetworkSelection {
  if (entries.length > 0) return { kind: "agent", agentRef: entries[0]!.agentRef }
  return { kind: "contacts" }
}
