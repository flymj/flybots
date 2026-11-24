import type { AgentBackend, A2aInvite } from "../../vendor/voxloom-agent-client/src/types.ts"
import { A2A_PIN } from "./a2a-connection.ts"

export interface SshAgentCard {
  ref: string
  tokenId: string
  expiresAt: number
  origin: string
  revision: number
}

export async function syncSshAgentCards(input: {
  source: Pick<AgentBackend, "agents" | "createA2aInvite" | "revokeA2aInvite">
  target: Pick<AgentBackend, "agents">
  origin: string
  cards: Record<string, SshAgentCard>
  sourceOwner?: string
  targetOwner?: string
  save(ref: string, card: SshAgentCard | undefined): void
  importCard(name: string, invite: A2aInvite): Promise<string>
  removeCard(ref: string): Promise<void>
  clear?: boolean
}): Promise<void> {
  const { source, target, origin, cards, save, importCard, removeCard } = input
  if (source.createA2aInvite === undefined) throw new Error("Upgrade both VoxLoom engines to enable SSH Agent collaboration.")
  const [sourceRows, targetRows] = await Promise.all([input.clear ? [] : source.agents(), target.agents()])
  const eligible = sourceRows.filter(row => row.kind === "local" && row.enabled && (input.sourceOwner === undefined ? row.access === "owner" : row.ownerAccountId === input.sourceOwner))
  const targetRefs = new Set(targetRows.filter(row => row.kind === "a2a" && (input.targetOwner === undefined ? row.access === "owner" : row.ownerAccountId === input.targetOwner)).map(row => row.ref))
  for (const [ref, card] of Object.entries(cards)) {
    if (eligible.some(row => row.ref === ref)) continue
    if (targetRefs.has(card.ref)) await removeCard(card.ref)
    await source.revokeA2aInvite?.(card.tokenId)
    save(ref, undefined)
  }
  for (const row of eligible) {
    const previous = cards[row.ref]
    const exists = previous !== undefined && targetRefs.has(previous.ref)
    if (exists && previous.origin === origin && previous.revision === row.revision && previous.expiresAt > Date.now() + 3_600_000) continue
    const invite = await source.createA2aInvite({ ownerAccountId: row.ownerAccountId, agentId: row.agentId }, row.revision, { ssh: true })
    let ref: string
    try {
      const expected = `${origin}/a2a/agents/${encodeURIComponent(row.agentId)}`
      if (invite.address !== expected || !A2A_PIN.test(invite.certPin ?? "") || !invite.tokenId) throw new Error("VoxLoom returned an unexpected SSH Agent Card address or identity.")
      ref = await importCard(row.name, invite)
    } catch (error) {
      if (invite.tokenId) await source.revokeA2aInvite?.(invite.tokenId).catch(() => undefined)
      throw error
    }
    save(row.ref, { ref, tokenId: invite.tokenId!, expiresAt: invite.expiresAt, origin, revision: row.revision })
    if (exists && previous.ref !== ref) await removeCard(previous.ref)
    if (previous !== undefined) await source.revokeA2aInvite?.(previous.tokenId)
  }
}
