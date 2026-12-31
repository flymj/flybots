// A voice call as the page shows it, and what the Agent's side of the conversation says back to it. Pure functions.
import { VOICE_LIMITS } from "../../shared/voice.ts"
import { displayBlocks } from "./answer-stream.ts"
import { isTerminalTurn, type ChatState, type Turn } from "./chat.ts"

export {
  callLength,
  newCall,
  spokenLines,
  transcriptMessage,
  voiceReducer,
  type VoiceAction,
  type VoiceCall,
  type VoiceLine,
} from "../../shared/voice-call-state.ts"

const answerOf = (turn: Turn): string => displayBlocks(turn.answer).filter((block) => block.kind === "answer").map((block) => block.text).join("\n\n").trim()
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}……` : text)

/** The end of the conversation, for the voice model to know what it is about. */
export function recapOf(chat: ChatState, agentName: string): string {
  const parts: string[] = []
  let room = VOICE_LIMITS.recap - 200
  for (const turn of chat.turns.slice(-8).reverse()) {
    const part = [turn.input.trim() === "" ? "" : `用户：${cut(turn.input.trim(), 800)}`, answerOf(turn) === "" ? "" : `${agentName}：${cut(answerOf(turn), 1_200)}`].filter(Boolean).join("\n")
    if (part.length > room) break
    room -= part.length + 1
    if (part !== "") parts.unshift(part)
  }
  return parts.join("\n")
}

/** What the chat looked like when a question from the call was handed to it. */
export interface AskMark { text: string; at: number; settled: ReadonlySet<string>; question: string | null }
export const markOf = (chat: ChatState, text: string, now: number): AskMark => ({
  text, at: now, settled: new Set(chat.turns.filter((turn) => isTerminalTurn(turn.status) || turn.superseded === true).map((turn) => turn.key)),
  question: chat.turns.at(-1)?.question?.text ?? null,
})

/** How long a message may take to appear in the chat after it was accepted. */
const APPEARS_MS = 15_000

/** What to tell the voice model about the question of `mark`, or null while the Agent is still at it. */
export function voiceReply(chat: ChatState, mark: AskMark, now: number): string | null {
  const held = chat.queued?.find((item) => item.input === mark.text)
  if (held !== undefined) return held.status === "failed" ? "这个要求没有送到 Agent，它停在屏幕上的发送队列里。请用户在屏幕上重试。" : null
  const turn = chat.turns.findLast((item) => item.superseded !== true)
  if (turn === undefined || mark.settled.has(turn.key)) return now - mark.at > APPEARS_MS ? "Agent 没有接下这个要求。请用户看一下屏幕上的提示。" : null
  switch (turn.status) {
    case "starting": case "running": return null
    case "waiting_input": {
      const question = turn.question?.text ?? ""
      // The answer to an earlier question is on its way: that question is not a new one.
      if (question === mark.question && now - mark.at < APPEARS_MS) return null
      return cut(`Agent 要先问用户：${question === "" ? "（问题在屏幕上）" : question}`, VOICE_LIMITS.answer)
    }
    case "waiting_approval": return "这一步要用户在屏幕上确认，确认之后 Agent 才会继续。请告诉用户看一下屏幕。用户说已经确认时，再用 ask_agent 问结果。"
    case "cancelled": return "用户在屏幕上停止了这件事。"
    case "failed": return "没有办成，原因显示在屏幕上。"
    case "completed": return cut(answerOf(turn), VOICE_LIMITS.answer - 10) || "已经办好了，没有文字答复。"
  }
}
