// A voice call as the page shows it, and what the Agent's side of the conversation says back to it. Pure functions.
import type { VoiceEvent } from "../../shared/voice.ts"
import { VOICE_LIMITS } from "../../shared/voice.ts"
import { displayBlocks } from "./answer-stream.ts"
import { isTerminalTurn, type ChatState, type Turn } from "./chat.ts"

export interface VoiceLine { id: string; who: "user" | "agent"; text: string }
export interface VoiceCall {
  /** `ended`: over, and what was said can still be given to the Agent. */
  phase: "connecting" | "live" | "ended"
  label: string
  startedAt: number | null
  endedAt: number | null
  lines: readonly VoiceLine[]
  /** What the Agent is doing for the call, by question. */
  asks: readonly { id: string; text: string }[]
  notice: string | null
  muted: boolean
}

export const newCall = (label: string): VoiceCall => ({ phase: "connecting", label, startedAt: null, endedAt: null, lines: [], asks: [], notice: null, muted: false })

export type VoiceAction =
  | { type: "event"; event: VoiceEvent; now: number }
  | { type: "answered"; askId: string }
  | { type: "muted"; muted: boolean }
  | { type: "failed"; message: string }

function withLine(lines: readonly VoiceLine[], id: string, who: VoiceLine["who"], change: (text: string) => string): VoiceLine[] {
  const known = lines.some((line) => line.id === id && line.who === who)
  return known ? lines.map((line) => (line.id === id && line.who === who ? { ...line, text: change(line.text) } : line)) : [...lines, { id, who, text: change("") }]
}

export function voiceReducer(call: VoiceCall, action: VoiceAction): VoiceCall {
  switch (action.type) {
    case "muted": return { ...call, muted: action.muted }
    case "answered": return { ...call, asks: call.asks.filter((ask) => ask.id !== action.askId) }
    case "failed": return { ...call, phase: "ended", asks: [], notice: action.message, lines: spokenLines(call) }
    case "event": {
      const { event } = action
      switch (event.type) {
        case "live": return { ...call, phase: "live", startedAt: action.now }
        // Something that turned out not to be words leaves no line behind.
        case "heard": return { ...call, lines: event.final && event.text === "" ? call.lines.filter((line) => line.id !== event.id) : withLine(call.lines, event.id, "user", () => event.text) }
        case "spoken": return { ...call, lines: withLine(call.lines, event.id, "agent", (text) => text + event.delta) }
        case "ask": return { ...call, asks: [...call.asks, { id: event.askId, text: event.text }] }
        case "notice": return { ...call, notice: event.message }
        case "ended": return { ...call, phase: "ended", endedAt: action.now, asks: [], notice: event.reason, lines: spokenLines(call) }
        default: return call
      }
    }
  }
}

export const spokenLines = (call: Pick<VoiceCall, "lines">): VoiceLine[] => call.lines.filter((line) => line.text.trim() !== "")

export function callLength(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** What was said, as one message to the Agent. The newest part is kept when it is very long. */
export function transcriptMessage(lines: readonly VoiceLine[]): string {
  const text = lines.map((line) => `${line.who === "user" ? "我" : "你"}：${line.text.trim()}`).join("\n")
  return `这是我们刚才语音通话的文字记录，记住就好，不用再做一遍里面的事：\n\n${text.length > 20_000 ? `……\n${text.slice(-20_000)}` : text}`
}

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
