// One long-term conversation per Agent. The Agent, not a conversation, is what the owner talks to: every message to an Agent,
// from the chat window or quick ask, goes to the same conversation id, so the server keeps one durable session for it (one
// history, one working directory, compacted by the Runtime as it grows) next to the Agent's own memory.
//
// The id is derived from the Agent alone and fits the Agent API's conversation id (1-64 of A-Z a-z 0-9 . _ -). VoxLoom binds a
// conversation id to one Agent per account, so the same id under another Agent or bot is another conversation.

const PREFIX = "agent."
const TOPIC_PREFIX = "topic."
const ID = /^[A-Za-z0-9._-]{1,64}$/u

/** 32-bit FNV-1a, hex: a stable short name for an Agent id that does not fit as it is. Not a security boundary. */
function fnv(text: string): string {
  let hash = 0x811c9dc5
  for (const char of text) { hash ^= char.codePointAt(0)!; hash = Math.imul(hash, 0x01000193) >>> 0 }
  return hash.toString(16).padStart(8, "0")
}

/** The bot id of the VoxLoom this machine runs (main/backends.ts LOCAL_VOXLOOM_ID): its Agent ids are UUIDs, unique on their own. */
const LOCAL_VOXLOOM = "voxloom"

/**
 * How the bot id of a main computer's engine starts (main/servers.ts). Every Flybots of the person gives that engine an id of its own, so the
 * conversation must not depend on it: they all have to end up in the same one.
 */
export const HOME_BOT_PREFIX = "home-"
/** A server this computer signed in to only for its teams: never the main computer, and not a bot in any list. */
export const VISIT_BOT_PREFIX = "visit-"
export const isHomeBot = (botId: string): boolean => botId.startsWith(HOME_BOT_PREFIX)

/**
 * The Agent's long-term conversation id under one bot: `agent.<agentId>` for the local VoxLoom and for the main computer's, and a form that also names the bot
 * (or the Agent id's characters) otherwise, so two peers that both call an Agent "main" never share a conversation here.
 */
export function agentThreadId(agent: { ownerAccountId: string; agentId: string }, botId: string = LOCAL_VOXLOOM): string {
  const plain = `${PREFIX}${agent.agentId}`
  const scope = isHomeBot(botId) ? LOCAL_VOXLOOM : botId
  if (scope === LOCAL_VOXLOOM && ID.test(plain)) return plain
  const safe = agent.agentId.replace(/[^A-Za-z0-9._-]/gu, "-").slice(0, 40)
  return `${PREFIX}${safe}.${fnv(`${scope}\n${agent.ownerAccountId}/${agent.agentId}`)}`
}

/** Creates a fresh interactive topic conversation id (`topic.<hex>`), giving a clean runtime session and (for A2A) a clean remote contextId. */
export function createTopicThreadId(): string {
  const raw = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replaceAll("-", "").slice(0, 16)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${TOPIC_PREFIX}${raw}`
}

/** Whether a conversation id is an Agent's long-term conversation (as opposed to a topic or an earlier conversation). */
export const isAgentThread = (conversationId: string): boolean => conversationId.startsWith(PREFIX)

/** Whether a conversation id is a user-started fresh topic (interactive, isolated session/context). */
export const isTopicThread = (conversationId: string): boolean => conversationId.startsWith(TOPIC_PREFIX)

/** Whether a conversation id accepts new turns (the Agent's long-term thread or a user-started topic). */
export const isInteractiveThread = (conversationId: string): boolean => isAgentThread(conversationId) || isTopicThread(conversationId)
