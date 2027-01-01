// Pure bridges that turn QCA and A2A conversation state into background
// recaps and spoken replies for the realtime voice model. No DOM or platform APIs.
import { voiceRecap } from "../shared/voice-call-state.ts"
import { VOICE_LIMITS } from "../shared/voice.ts"
import type { QcaConversation } from "./model.ts"
import type { ConversationEntry } from "./useQcaWorkspace.ts"

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}……` : text

const APPEARS_MS = 15_000
const SETTLE_GRACE_MS = 1_000

/** Summarizes the tail of a QCA or A2A conversation for the voice model's context. */
export function qcaRecapOf(conversation: QcaConversation | undefined, agentName: string): string {
  return voiceRecap((conversation?.messages ?? []).slice(-16)
    .map(message => ({ who: message.role === "user" ? "user" : "agent", text: message.text })), agentName)
}

export interface QcaAskMark {
  text: string
  at: number
  messageIds: ReadonlySet<string>
  askIds: ReadonlySet<string>
  question: string | null
  pendingToolId: string | null
  sawActivity: boolean
}

export function qcaMarkOf(entry: ConversationEntry | undefined, text: string, now: number): QcaAskMark {
  const conversation = entry?.projection?.conversation
  return {
    text,
    at: now,
    messageIds: new Set((conversation?.messages ?? []).map(message => message.id)),
    askIds: new Set((entry?.a2a?.asks ?? []).map(ask => ask.id)),
    question: entry?.a2a?.question ?? null,
    pendingToolId: conversation?.pendingTool?.toolUseId ?? null,
    sawActivity: false,
  }
}

/**
 * Inspects live QCA/A2A entry state after a spoken message and returns a
 * concise text reply for the realtime model, or `null` while the agent works.
 * Mutates `mark.sawActivity` once the send/turn is observed in flight.
 */
export function qcaVoiceReply(entry: ConversationEntry | undefined, mark: QcaAskMark, now: number): string | null {
  if (!entry) return now - mark.at > APPEARS_MS ? "Agent 没有接下这个要求。请用户看一下屏幕上的提示。" : null
  if (entry.actionError !== undefined && entry.actionError.trim() !== "") {
    return cut(`没有办成：${entry.actionError.trim()}`, VOICE_LIMITS.answer)
  }

  const conversation = entry.projection?.conversation
  const newMessages = (conversation?.messages ?? []).filter(message => !mark.messageIds.has(message.id))
  const anchor = newMessages.findIndex(message => message.role === "user" && message.text.trim() === mark.text.trim())
  const after = anchor < 0 ? [] : newMessages.slice(anchor + 1)
  if (after.some(message => message.role === "user")) return "对话中有了新消息，上一条语音的结果请看屏幕。"
  const newAgentText = after
    .filter(message => message.role === "agent" && !message.streaming && message.text.trim() !== "")
    .map(message => message.text.trim())
    .join("\n\n")

  if (entry.sending !== undefined || entry.load === "loading" || conversation?.outcome === "running" || newMessages.length > 0) {
    mark.sawActivity = true
  }
  if (entry.sending !== undefined || entry.load === "loading" || entry.stale) return null

  const question = entry.a2a?.question ?? null
  if (question !== null && question !== mark.question && question.trim() !== "") {
    return cut(`Agent 问用户：${question.trim()}`, VOICE_LIMITS.answer)
  }

  const newAsk = (entry.a2a?.asks ?? []).find(ask => !mark.askIds.has(ask.id))
  const pendingToolId = conversation?.pendingTool?.toolUseId ?? null
  if (newAsk !== undefined || (pendingToolId !== null && pendingToolId !== mark.pendingToolId && conversation?.outcome === "waiting")) {
    return "这个操作需要用户在屏幕上确认，请提醒用户看一下屏幕。"
  }

  if (conversation?.outcome === "waiting" && newAsk === undefined && (question === null || question === mark.question)) {
    if (mark.sawActivity && now - mark.at > SETTLE_GRACE_MS) {
      return "这个操作需要用户在屏幕上确认，请提醒用户看一下屏幕。"
    }
    return null
  }

  if (conversation?.outcome === "running") {
    return null
  }

  if (conversation?.outcome === "failed" && mark.sawActivity) {
    const reason = conversation.error?.trim()
    return cut(reason ? `没有办成：${reason}` : "这个任务执行失败了，原因显示在屏幕上。", VOICE_LIMITS.answer)
  }

  if (conversation?.outcome === "cancelled" && mark.sawActivity) {
    return "用户在屏幕上停止了这件事。"
  }

  if (newAgentText !== "" && (conversation?.outcome === "complete" || (entry.sending === undefined && now - mark.at >= SETTLE_GRACE_MS))) {
    return cut(newAgentText, VOICE_LIMITS.answer - 10)
  }

  if (conversation?.outcome === "complete" && mark.sawActivity && anchor >= 0 && now - mark.at >= SETTLE_GRACE_MS) {
    return "已经办好了，没有文字答复。"
  }

  if (!mark.sawActivity && now - mark.at > APPEARS_MS) {
    return "Agent 没有接下这个要求。请用户看一下屏幕上的提示。"
  }

  return null
}
