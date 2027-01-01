import type { VoiceEvent } from "../protocol"

export interface VoiceLine { id: string; who: "user" | "agent"; text: string }
export interface VoiceCall {
  /** `ended` retains the captions for review. */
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

export const newCall = (label: string): VoiceCall => ({
  phase: "connecting",
  label,
  startedAt: null,
  endedAt: null,
  lines: [],
  asks: [],
  notice: null,
  muted: false,
})

export type VoiceAction =
  | { type: "event"; event: VoiceEvent; now: number }
  | { type: "answered"; askId: string }
  | { type: "muted"; muted: boolean }
  | { type: "failed"; message: string }

function withLine(lines: readonly VoiceLine[], id: string, who: VoiceLine["who"], change: (text: string) => string): VoiceLine[] {
  const known = lines.some((line) => line.id === id && line.who === who)
  return known
    ? lines.map((line) => (line.id === id && line.who === who ? { ...line, text: change(line.text) } : line))
    : [...lines, { id, who, text: change("") }]
}

export function voiceReducer(call: VoiceCall, action: VoiceAction): VoiceCall {
  switch (action.type) {
    case "muted": return { ...call, muted: action.muted }
    case "answered": return { ...call, asks: call.asks.filter((ask) => ask.id !== action.askId) }
    case "failed": return { ...call, phase: "ended", asks: [], notice: action.message, lines: spokenLines(call) }
    case "event": {
      const { event } = action
      switch (event.type) {
        case "live": return { ...call, phase: "live", startedAt: call.startedAt ?? action.now }
        // Something that turned out not to be words leaves no line behind.
        case "heard":
          return {
            ...call,
            lines: event.final && event.text === ""
              ? call.lines.filter((line) => line.who !== "user" || line.id !== event.id)
              : withLine(call.lines, event.id, "user", () => event.text),
          }
        case "spoken": return { ...call, lines: withLine(call.lines, event.id, "agent", (text) => text + event.delta) }
        case "ask": return call.asks.some(ask => ask.id === event.askId) ? call : { ...call, asks: [...call.asks, { id: event.askId, text: event.text }] }
        case "notice": return { ...call, notice: event.message }
        case "ended": return { ...call, phase: "ended", endedAt: action.now, asks: [], notice: event.reason, lines: spokenLines(call) }
        default: return call
      }
    }
  }
}

export const spokenLines = (call: Pick<VoiceCall, "lines">): VoiceLine[] =>
  call.lines.filter((line) => line.text.trim() !== "")

export function callLength(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export type CallAction = VoiceAction
  | { type: "open"; label: string }
  | { type: "close" }
  | { type: "hangUp"; now: number }

/** Retain captions on hang-up. Dismissal or changing the target clears the transcript. */
export function callReducer(call: VoiceCall | null, action: CallAction): VoiceCall | null {
  if (action.type === "open") return newCall(action.label)
  if (action.type === "close" || !call) return null
  if (action.type === "hangUp") {
    if (call.phase === "connecting" || spokenLines(call).length === 0) return null
    return voiceReducer(call, { type: "event", event: { type: "ended", callId: "", reason: null }, now: action.now })
  }
  return voiceReducer(call, action)
}

/** Only include turns the host has explicitly selected for the voice model. */
export function voiceRecap(
  lines: readonly Pick<VoiceLine, "who" | "text">[], agentName: string, userName = "用户",
): string {
  const parts: string[] = []
  let room = 7_800
  for (const { who, text } of lines.slice(-16).reverse()) {
    const body = text.trim()
    if (!body) continue
    const max = who === "user" ? 800 : 1_200
    const line = (who === "user" ? userName : agentName) + "：" + (body.length > max ? body.slice(0, max) + "……" : body)
    if (line.length > room) break
    room -= line.length + 1
    parts.unshift(line)
  }
  return parts.join("\n")
}
