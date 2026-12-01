// Which Agents of an engine are replicas of an SSH server's Agents (`ssh-agent-cards.ts`, `server-peer-pairs.ts`): A2A cards this app issued and
// imported so the Agents of two machines can call one another. They are plumbing, not Agents the person imported: the real Agent is added to a
// group on its own machine, and adding the replica as well would put the same Agent in twice and send its turns the wrong way.
import type { AgentInfo } from "../../vendor/voxloom-agent-client/src/types.ts"
import { THIS_COMPUTER } from "../shared/groups.ts"
import { LOCAL_VOXLOOM_ID } from "./backends.ts"
import type { Settings } from "./settings.ts"

/** The refs of the replicas an engine holds, each with the machine the real Agent lives on (as the person named it). */
export function sshReplicasOn(settings: Pick<Settings, "sshAgentCards" | "servers" | "serverPeerCards">, botId: string, own: string | null): Map<string, string> {
  const replicas = new Map<string, string>()
  const nameOf = (id: string): string => (id === LOCAL_VOXLOOM_ID ? THIS_COMPUTER : settings.servers.find((row) => row.id === id)?.name ?? "its own machine")
  for (const [key, card] of Object.entries(settings.sshAgentCards)) {
    const [serverId, sourceId, , targetOwner] = key.split("|")
    if (serverId === undefined || sourceId === undefined) continue
    const targetId = sourceId === LOCAL_VOXLOOM_ID ? serverId : LOCAL_VOXLOOM_ID
    if (targetId === botId && targetOwner === own) replicas.set(card.ref, nameOf(sourceId))
  }
  const server = settings.servers.find((row) => row.id === botId)
  if (server && own) {
    for (const card of settings.serverPeerCards) {
      if (card.targetHost === server.host && card.targetOwner === own && card.targetRef !== null) {
        replicas.set(card.targetRef, settings.servers.find((row) => row.host === card.sourceHost)?.name ?? "its own machine")
      }
    }
  }
  return replicas
}

/**
 * An A2A import that has the shape of the SSH replicas (a pinned, bearer-keyed card on a loopback forward) although the stored cards do not name it
 * (after a settings reset, say). A real import of a private address must be confirmed with `allowPrivate`; a replica never is.
 */
export function looksLikeSshReplica(row: Pick<AgentInfo, "kind" | "a2aSummary">): boolean {
  const summary = row.a2aSummary
  return row.kind === "a2a" && summary !== undefined && /^127\.0\.0\.1:\d+$/u.test(summary.host) && summary.pinned && summary.auth === "bearer" && !summary.allowPrivate
}
