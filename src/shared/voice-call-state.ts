// Pure state and helpers for a realtime voice call. Shared by the desktop
// renderer and the cross-platform QCA/A2A/PM workspace (no DOM, Electron or
// Capacitor APIs).
import type { VoiceEvent } from "./voice.ts"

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
        case "live": return { ...call, phase: "live", startedAt: action.now }
        // Something that turned out not to be words leaves no line behind.
        case "heard":
          return {
            ...call,
            lines: event.final && event.text === ""
              ? call.lines.filter((line) => line.id !== event.id)
              : withLine(call.lines, event.id, "user", () => event.text),
          }
        case "spoken": return { ...call, lines: withLine(call.lines, event.id, "agent", (text) => text + event.delta) }
        case "ask": return { ...call, asks: [...call.asks, { id: event.askId, text: event.text }] }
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

/** What was said, as one message to the Agent. The newest part is kept when it is very long. */
export function transcriptMessage(lines: readonly VoiceLine[]): string {
  const text = lines.map((line) => `${line.who === "user" ? "我" : "你"}：${line.text.trim()}`).join("\n")
  return `这是我们刚才语音通话的文字记录，记住就好，不用再做一遍里面的事：\n\n${text.length > 20_000 ? `……\n${text.slice(-20_000)}` : text}`
}
