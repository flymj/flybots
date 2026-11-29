import type { AgentBackend, AgentInfo, A2aInvite } from "../../vendor/voxloom-agent-client/src/types.ts"
import { createHash, randomUUID } from "node:crypto"
import { MCP_SERVER_ID } from "../shared/ipc.ts"
import { A2A_PIN } from "./a2a-connection.ts"

export interface SshAgentCard {
  ref: string
  tokenId: string
  expiresAt: number
  origin: string
  profileDigest?: string
  revision: number
  /** The name the replica was imported under (the Agent's name and its machine); absent on cards from before names carried the machine. */
  name?: string
}

/** A replica's name on the other machine: the Agent's own name and where it lives, so a model reading its directory can tell machines apart. */
export function replicaName(name: string, machine: string | undefined): string {
  const label = machine?.replace(/[\u0000-\u001f\u007f]/gu, " ").trim() ?? ""
  if (label === "") return name.slice(0, 80)
  const suffix = ` @${label.slice(0, 30)}`
  return `${name.slice(0, 80 - suffix.length)}${suffix}`
}

/** The engine carries the supplied description in owned Agent service profiles. */
export interface SshPeerReceipt { owner: string; port: number; marker: string; description?: string; onChangeId?(id: string): void }
export function sshPeerDescription(marker: string, description?: string): string {
  const receipt = `Flybots private SSH Agent Card (${marker})`
  const normalized = description?.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, " ").trim().replace(/[\uD800-\uDFFF]/gu, "\ufffd") ?? ""
  const limit = 600 - receipt.length - 1
  let intro = ""
  for (const char of normalized) {
    if (intro.length + char.length > limit) break
    // VoxLoom also copies the first 100 UTF-16 code units into a plain-text tagline.
    if (intro.length === 99 && char.length === 2) intro += " "
    intro += char
  }
  intro = intro.trimEnd()
  return intro === "" ? receipt : `${intro} ${receipt}`
}

/** Identify only our exact import, even when an older SDK Change omits the affected Agent. */
export function peerReceiptMatches(row: AgentInfo, receipt: SshPeerReceipt): boolean {
  const profile: unknown = row.serviceProfile
  return row.kind === "a2a" && row.ownerAccountId === receipt.owner
    && row.a2aSummary?.host === `127.0.0.1:${receipt.port}`
    && row.a2aSummary.pinned && row.a2aSummary.auth === "bearer" && !row.a2aSummary.allowPrivate
    && typeof profile === "object" && profile !== null && "intro" in profile && typeof profile.intro === "string"
    && (profile.intro === sshPeerDescription(receipt.marker) || profile.intro.endsWith(` ${sshPeerDescription(receipt.marker)}`)
      || profile.intro.endsWith(`\n${sshPeerDescription(receipt.marker)}`))
}

export async function syncSshAgentCards(input: {
  source: Pick<AgentBackend, "agents" | "createA2aInvite" | "revokeA2aInvite">
  target: Pick<AgentBackend, "agents">
  origin: string
  cards: Record<string, SshAgentCard>
  sourceOwner?: string
  targetOwner?: string
  save(ref: string, card: SshAgentCard | undefined): void
  importCard(name: string, invite: A2aInvite, receipt?: SshPeerReceipt): Promise<string>
  removeCard(ref: string): Promise<void>
  /** The machine the source Agents live on, as the user named it: it becomes part of each replica's name. */
  machine?: string
  clear?: boolean
}): Promise<void> {
  const { source, target, origin, cards, save, importCard, removeCard } = input
  const createInvite = source.createA2aInvite?.bind(source)
  if (createInvite === undefined) throw new Error("Upgrade both VoxLoom engines to enable SSH Agent collaboration.")
  const [sourceRows, targetRows] = await Promise.all([input.clear ? [] : source.agents(), target.agents()])
  const eligible = sourceRows.filter(row => row.kind === "local" && row.enabled && (input.sourceOwner === undefined ? row.access === "owner" : row.ownerAccountId === input.sourceOwner))
  const targetRefs = new Set(targetRows.filter(row => row.kind === "a2a" && (input.targetOwner === undefined ? row.access === "owner" : row.ownerAccountId === input.targetOwner)).map(row => row.ref))
  const failures: unknown[] = []
  async function retire(ref: string, card: SshAgentCard) {
    if (targetRefs.has(card.ref)) await removeCard(card.ref)
    await source.revokeA2aInvite?.(card.tokenId)
    save(ref, undefined)
  }
  for (const [ref, card] of Object.entries(cards)) {
    if (eligible.some(row => row.ref === ref)) continue
    try { await retire(ref, card) } catch (error) { failures.push(error) }
  }
  const publish = async (row: AgentInfo) => {
    const previous = cards[row.ref]
    const exists = previous !== undefined && targetRefs.has(previous.ref)
    const name = replicaName(row.name, input.machine)
    const services = (row.mcpServers ?? []).filter(id => MCP_SERVER_ID.test(id))
    const description = [services.length ? `MCP: ${services.join(", ")}.` : "", row.publicProfile?.description].filter(Boolean).join(" ")
    const profileDigest = createHash("sha256").update(description).digest("hex")
    if (previous?.profileDigest === profileDigest && exists && previous.origin === origin && previous.revision === row.revision && previous.name === name && previous.expiresAt > Date.now() + 3_600_000) return
    const invite = await createInvite({ ownerAccountId: row.ownerAccountId, agentId: row.agentId }, row.revision, { ssh: true })
    let ref: string
    try {
      const expected = `${origin}/a2a/agents/${encodeURIComponent(row.agentId)}`
      if (invite.address !== expected || !A2A_PIN.test(invite.certPin ?? "") || !invite.tokenId) throw new Error("VoxLoom returned an unexpected SSH Agent Card address or identity.")
      ref = await importCard(name, invite, input.targetOwner === undefined ? undefined : { owner: input.targetOwner, port: Number(new URL(origin).port), marker: randomUUID(), description })
    } catch (error) {
      if (invite.tokenId) await source.revokeA2aInvite?.(invite.tokenId).catch(() => undefined)
      throw error
    }
    save(row.ref, { ref, tokenId: invite.tokenId!, expiresAt: invite.expiresAt, origin, revision: row.revision, name, profileDigest })
    if (exists && previous.ref !== ref) await removeCard(previous.ref)
    if (previous !== undefined) await source.revokeA2aInvite?.(previous.tokenId)
  }
  for (const row of eligible) {
    try { await publish(row) } catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, "Some SSH Agent Cards could not sync.")
}
