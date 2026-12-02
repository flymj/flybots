// Another Agent's answer shown as its own message (engine `peerReplies`). One reading of the wire shape for both the run view (main process) and the live
// `peer.reply` event (renderer), so the page holds the same bounded fields either way: no id beyond the Agent pair it already knows, no control characters.
import type { PeerReplyView } from "./model.ts"

/** The engine caps a callee's answer at 60,000 characters; the app keeps the same bound as for a message the user types. */
export const PEER_REPLY_TEXT_MAX = 64_000
export const PEER_REPLIES_MAX = 64
const OPAQUE = /^[A-Za-z0-9._:@-]{1,128}$/u
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu

/** The reply a wire object carries, or null when it is not one (wrong shape, no text, an id that is not an id). */
export function toPeerReplyView(raw: unknown): PeerReplyView | null {
  const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const agent = (typeof item.agent === "object" && item.agent !== null ? item.agent : {}) as Record<string, unknown>
  const { callId, text } = item
  const owner = agent.ownerAccountId, agentId = agent.agentId
  if (typeof callId !== "string" || !OPAQUE.test(callId) || typeof owner !== "string" || !OPAQUE.test(owner) || typeof agentId !== "string" || !OPAQUE.test(agentId)) return null
  if (typeof text !== "string" || text.trim() === "") return null
  const name = typeof agent.name === "string" ? agent.name.replace(CONTROL, " ").trim().slice(0, 128) : ""
  const at = typeof item.at === "number" && Number.isFinite(item.at) && item.at > 0 ? item.at : 0
  return { callId, agent: { ownerAccountId: owner, agentId }, name: name === "" ? agentId : name, remote: item.remote === true, text: text.slice(0, PEER_REPLY_TEXT_MAX), at }
}

/** The replies of a run view, bounded, oldest first. */
export function toPeerReplyViews(raw: unknown): PeerReplyView[] {
  return (Array.isArray(raw) ? raw : []).slice(0, PEER_REPLIES_MAX).flatMap((item) => { const reply = toPeerReplyView(item); return reply === null ? [] : [reply] })
}

/** `known` plus the replies of `incoming` it does not have yet, in publication order (a reply is never shown twice: the live event and the run view carry the same `callId`). */
export function mergePeerReplies(known: readonly PeerReplyView[] | undefined, incoming: readonly PeerReplyView[] | undefined): readonly PeerReplyView[] | undefined {
  if (incoming === undefined || incoming.length === 0) return known
  const have = new Set((known ?? []).map((reply) => reply.callId))
  const fresh = incoming.filter((reply) => !have.has(reply.callId))
  if (fresh.length === 0) return known
  return [...(known ?? []), ...fresh].sort((a, b) => a.at - b.at).slice(0, PEER_REPLIES_MAX)
}
