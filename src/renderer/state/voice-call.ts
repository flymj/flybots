// A voice call as the page shows it, and what the Agent's side of the conversation says back to it. Pure functions.
import { voiceRecap } from "../../shared/voice-call-state.ts"
import { VOICE_LIMITS } from "../../shared/voice.ts"
import { displayBlocks, visibleCommits } from "./answer-stream.ts"
import { afterSteer, type ChatState, type Turn } from "./chat.ts"

export {
  callLength,
  newCall,
  spokenLines,
  voiceReducer,
  type VoiceAction,
  type VoiceCall,
  type VoiceLine,
} from "../../shared/voice-call-state.ts"

const answerOf = (turn: Turn): string => displayBlocks(turn.answer).filter((block) => block.kind === "answer").map((block) => block.text).join("\n\n").trim()
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}……` : text)

/** The end of the conversation, for the voice model to know what it is about. */
export function recapOf(chat: ChatState, agentName: string): string {
  return voiceRecap(chat.turns.slice(-8).flatMap(turn => [
    { who: "user" as const, text: turn.input },
    { who: "agent" as const, text: answerOf(turn) },
  ]), agentName)
}

/** What the chat looked like when a question from the call was handed to it. */
export interface AskMark {
  text: string
  at: number
  known: ReadonlySet<string>
  claimed: Set<string>
  question: string | null
  questionKey: string | null
  match?: { key: string; steerId?: string }
}

export function markOf(chat: ChatState, text: string, now: number, claimed = new Set<string>()): AskMark {
  const last = chat.turns.at(-1)
  return {
    text, at: now, claimed,
    known: new Set(chat.turns.flatMap(turn => [turn.key, ...(turn.steers ?? []).map(steer => steer.id)])),
    question: last?.question?.text ?? null,
    questionKey: last?.status === "waiting_input" ? last.key : null,
  }
}

// Several utterances can be in flight, including identical words. Bind an
// observer to one accepted input, not whichever run happens to be last.
function findTurn(chat: ChatState, mark: AskMark): Turn | undefined {
  if (mark.match) return chat.turns.find(turn => turn.key === mark.match?.key && !turn.superseded)
  for (const turn of chat.turns) {
    if (turn.superseded) continue
    const question = turn.key === mark.questionKey
    const id = question ? JSON.stringify([turn.key, mark.question]) : turn.key
    if (!mark.claimed.has(id) && (question || (!mark.known.has(turn.key) && turn.origin !== "routine" && turn.input.trim() === mark.text.trim()))) {
      mark.claimed.add(id)
      const last = question && turn.steers?.findLast(steer => mark.known.has(steer.id))
      mark.match = last ? { key: turn.key, steerId: last.id } : { key: turn.key }
      return turn
    }
    const steer = turn.steers?.find(item => !mark.known.has(item.id) && !mark.claimed.has(item.id) && item.input.trim() === mark.text.trim())
    if (steer) {
      mark.claimed.add(steer.id)
      mark.match = { key: turn.key, steerId: steer.id }
      return turn
    }
  }
  return undefined
}

/** How long a message may take to appear in the chat after it was accepted. */
const APPEARS_MS = 15_000

/** What to tell the voice model about the question of `mark`, or null while the Agent is still at it. */
export function voiceReply(chat: ChatState, mark: AskMark, now: number): string | null {
  const turn = findTurn(chat, mark)
  if (!turn) {
    const held = chat.queued?.find((item) => item.input === mark.text)
    if (held !== undefined) return held.status === "failed" ? "这个要求没有送到 Agent，它停在屏幕上的发送队列里。请用户在屏幕上重试。" : null
    return now - mark.at > APPEARS_MS ? "Agent 没有接下这个要求。请用户看一下屏幕上的提示。" : null
  }
  const steers = turn.steers ?? []
  const index = steers.findIndex(steer => steer.id === mark.match?.steerId)
  if (mark.match?.steerId && index < 0) return null
  const from = steers[index]
  const next = steers[index + 1]
  const answer = () => !from && !next ? answerOf(turn) : visibleCommits(turn.answer.commits.filter(block =>
    !block.progress && (!from || afterSteer(block, from)) && (!next || !afterSteer(block, next)),
  )).map(block => block.text).join("\n\n").trim()
  // For a combined answer only the last accepted steer speaks. Earlier
  // independent replies end at their own stream boundary.
  if (next) return cut(answer(), VOICE_LIMITS.answer - 10)
  switch (turn.status) {
    case "starting": case "running": return null
    case "waiting_input": {
      const question = turn.question?.text ?? ""
      // The answer to an earlier question is on its way: that question is not a new one.
      if (question === mark.question && now - mark.at < APPEARS_MS) return null
      return cut(`Agent 要先问用户：${question === "" ? "（问题在屏幕上）" : question}`, VOICE_LIMITS.answer)
    }
    case "waiting_approval": return "这一步要用户在屏幕上确认，确认之后 Agent 才会继续。请告诉用户看一下屏幕。"
    case "cancelled": return "用户在屏幕上停止了这件事。"
    case "failed": return "没有办成，原因显示在屏幕上。"
    case "completed": return cut(answer(), VOICE_LIMITS.answer - 10) || "已经办好了，没有文字答复。"
  }
}
