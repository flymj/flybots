// Pure bridges that turn QCA / A2A / PM conversation state into background
// recaps and spoken replies for the realtime voice model. No DOM or platform APIs.
import { VOICE_LIMITS } from "../shared/voice.ts"
import type { QcaConversation } from "./model.ts"
import type { PmChatSnapshot, PmThread } from "./pm-chat-model.ts"
import type { ConversationEntry } from "./useQcaWorkspace.ts"

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}……` : text

const APPEARS_MS = 15_000
const SETTLE_GRACE_MS = 1_000

const TERMINAL_PM_STATES = new Set(["COMPLETED", "FAILED", "CANCELED", "REJECTED"])

/** Summarizes the tail of a QCA or A2A conversation for the voice model's context. */
export function qcaRecapOf(conversation: QcaConversation | undefined, agentName: string): string {
  const messages = conversation?.messages ?? []
  if (messages.length === 0) return ""
  const parts: string[] = []
  let room = VOICE_LIMITS.recap - 200
  for (const message of messages.slice(-16).reverse()) {
    const body = message.text.trim()
    if (body === "") continue
    const who = message.role === "user" ? "用户" : agentName
    const part = `${who}：${cut(body, message.role === "user" ? 800 : 1_200)}`
    if (part.length > room) break
    room -= part.length + 1
    parts.unshift(part)
  }
  return parts.join("\n")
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
 * Inspects live QCA/A2A entry state after an `ask_agent` send and returns a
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
  const newAgentText = newMessages
    .filter(message => message.role === "agent" && !message.streaming && message.text.trim() !== "")
    .map(message => message.text.trim())
    .join("\n\n")

  if (entry.sending !== undefined || entry.load === "loading" || conversation?.outcome === "running" || newMessages.length > 0) {
    mark.sawActivity = true
  }

  const question = entry.a2a?.question ?? null
  if (question !== null && question !== mark.question && question.trim() !== "") {
    return cut(`Agent 问用户：${question.trim()}`, VOICE_LIMITS.answer)
  }

  const newAsk = (entry.a2a?.asks ?? []).find(ask => !mark.askIds.has(ask.id))
  const pendingToolId = conversation?.pendingTool?.toolUseId ?? null
  if (newAsk !== undefined || (pendingToolId !== null && pendingToolId !== mark.pendingToolId && conversation?.outcome === "waiting")) {
    return "这个操作需要用户在屏幕上确认，请提醒用户看一下屏幕。用户说已经确认时，再用 ask_agent 问结果。"
  }

  if (conversation?.outcome === "waiting" && newAsk === undefined && (question === null || question === mark.question)) {
    if (mark.sawActivity && now - mark.at > SETTLE_GRACE_MS) {
      return "这个操作需要用户在屏幕上确认，请提醒用户看一下屏幕。"
    }
    return null
  }

  if (entry.sending !== undefined || conversation?.outcome === "running") {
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

  if (conversation?.outcome === "complete" && mark.sawActivity && newMessages.some(message => message.role === "user")) {
    return "已经办好了，没有文字答复。"
  }

  if (!mark.sawActivity && now - mark.at > APPEARS_MS) {
    return "Agent 没有接下这个要求。请用户看一下屏幕上的提示。"
  }

  return null
}

/** Summarizes recent PM-hub messages for the voice model's context. */
export function pmRecapOf(snapshot: PmChatSnapshot | undefined, agentName: string): string {
  const threads = snapshot?.conversation?.threads ?? []
  if (threads.length === 0) return ""
  const flat = [...threads].reverse().flatMap(thread => thread.messages)
  const parts: string[] = []
  let room = VOICE_LIMITS.recap - 200
  for (const message of flat.slice(-16).reverse()) {
    const body = message.text.trim()
    if (body === "") continue
    const who = message.role === "ROLE_USER" ? "用户" : agentName
    const part = `${who}：${cut(body, message.role === "ROLE_USER" ? 800 : 1_200)}`
    if (part.length > room) break
    room -= part.length + 1
    parts.unshift(part)
  }
  return parts.join("\n")
}

export interface PmAskMark {
  at: number
  threadStates: ReadonlyMap<string, string>
  messageIds: ReadonlySet<string>
}

export function pmMarkOf(snapshot: PmChatSnapshot | undefined, now: number): PmAskMark {
  const threads = snapshot?.conversation?.threads ?? []
  const threadStates = new Map<string, string>()
  const messageIds = new Set<string>()
  for (const thread of threads) {
    threadStates.set(thread.id, thread.state)
    for (const message of thread.messages) messageIds.add(message.id)
    if (thread.pending) messageIds.add(thread.pending.id)
  }
  return { at: now, threadStates, messageIds }
}

function latestNewAgentText(thread: PmThread, mark: PmAskMark): string {
  const texts = thread.messages
    .filter(message => message.role === "ROLE_AGENT" && !mark.messageIds.has(message.id) && message.text.trim() !== "")
    .map(message => message.text.trim())
  return texts.join("\n\n")
}

/**
 * Inspects a PM-hub snapshot after sending a voice-triggered task and returns
 * the reply to pass back to the realtime model, or `null` while still working.
 */
export function pmVoiceReply(snapshot: PmChatSnapshot | undefined, mark: PmAskMark): string | null {
  const threads = snapshot?.conversation?.threads ?? []
  const target = threads.find(thread => {
    if (!mark.threadStates.has(thread.id)) return true
    if (mark.threadStates.get(thread.id) !== thread.state) return true
    return thread.messages.some(message => message.role === "ROLE_AGENT" && !mark.messageIds.has(message.id))
  })
  if (!target) return null

  if (target.ownerApproval === "pending" || target.state === "SUBMITTED") {
    return "这个任务正在等待 Mac 端审批，请提醒用户确认。"
  }
  if (target.state === "INPUT_REQUIRED") {
    const reply = latestNewAgentText(target, mark)
    return cut(reply !== "" ? `PM 问用户：${reply}` : "PM 需要用户回答一个问题，请提醒用户看一下屏幕。", VOICE_LIMITS.answer)
  }
  if (target.state === "COMPLETED") {
    const reply = latestNewAgentText(target, mark)
    return cut(reply !== "" ? reply : "已完成，没有文字回复。", VOICE_LIMITS.answer - 10)
  }
  if (target.state === "FAILED") {
    const reply = latestNewAgentText(target, mark)
    return cut(reply !== "" ? `任务失败：${reply}` : "这个任务执行失败了。", VOICE_LIMITS.answer)
  }
  if (target.state === "CANCELED") return "这个任务已取消。"
  if (target.state === "REJECTED") return "这个请求被拒绝了。"
  if (!TERMINAL_PM_STATES.has(target.state)) return null
  return null
}
