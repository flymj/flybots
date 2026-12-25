import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import type { VoiceEvent, VoiceSettingsView } from "../../shared/voice.ts"
import type { ChatState } from "../state/chat.ts"
import { markOf, newCall, recapOf, transcriptMessage, voiceReducer, voiceReply, type VoiceAction, type VoiceCall } from "../state/voice-call.ts"
import { microphoneProblem, VoiceAudio } from "./voice-audio.ts"

export interface VoiceTarget {
  /** The conversation the call belongs to; leaving it hangs up. */
  key: string | null
  agentName: string
  chat(): ChatState
  send(text: string): Promise<boolean>
}

export interface VoiceUi {
  /** A realtime model is set up and has a key. */
  ready: boolean
  call: VoiceCall | null
  start(): void
  hangUp(): void
  mute(muted: boolean): void
  /** Gives what was said to the Agent, and closes the call. */
  keep(): void
  dismiss(): void
}

const reduce = (call: VoiceCall | null, action: VoiceAction | { type: "open"; label: string } | { type: "close" }): VoiceCall | null =>
  action.type === "open" ? newCall(action.label) : action.type === "close" ? null : call === null ? null : voiceReducer(call, action)

/** One voice call in the conversation of `target`. The realtime model hears and speaks; what it asks for goes to the Agent as an ordinary message. */
export function useVoiceCall(target: VoiceTarget, settings: VoiceSettingsView | null): VoiceUi {
  const [call, dispatch] = useReducer(reduce, null)
  const now = useRef(target)
  now.current = target
  /** The call that is open: its id once the main process gave one. */
  const open = useRef<{ id: string | null; audio: VoiceAudio | null } | null>(null)
  const [opening, setOpening] = useState(false)

  const current = settings?.current ?? null
  const provider = current === null ? undefined : settings?.providers.find((item) => item.id === current.id)
  const ready = provider?.hasKey === true

  /** Ends the sound and the connection; what is shown stays. */
  const release = useCallback(() => {
    const active = open.current
    open.current = null
    active?.audio?.close()
    if (active !== null && active.id !== null) void window.flybots.stopVoice(active.id)
  }, [])

  const ask = useCallback(async (callId: string, askId: string, text: string) => {
    const here = now.current.key
    const mark = markOf(now.current.chat(), text, Date.now())
    const during = (): boolean => open.current?.id === callId && now.current.key === here
    let reply: string | null = await now.current.send(text).catch(() => false) ? null : "这个要求没有送到 Agent。请用户看一下屏幕上的提示。"
    while (reply === null && during()) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      reply = voiceReply(now.current.chat(), mark, Date.now())
    }
    if (reply === null || !during()) return
    dispatch({ type: "answered", askId })
    await window.flybots.voiceAnswer(callId, askId, reply)
  }, [])

  useEffect(() => window.flybots.onVoice((event: VoiceEvent) => {
    const active = open.current
    if (active === null || (active.id !== null && active.id !== event.callId)) return
    if (event.type === "audio") { active.audio?.play(event.id, event.pcm); return }
    if (event.type === "interrupt") {
      const cut = active.audio?.interrupt() ?? null
      if (cut !== null) void window.flybots.voicePlayed(event.callId, cut.id, cut.ms)
      return
    }
    dispatch({ type: "event", event, now: Date.now() })
    if (event.type === "ask") void ask(event.callId, event.askId, event.text)
    if (event.type === "ended") { active.id = null; release() }
  }), [ask, release])

  // A call belongs to its conversation, and ends with the page.
  useEffect(() => () => { release(); dispatch({ type: "close" }) }, [target.key, release])

  const start = async (): Promise<void> => {
    if (opening || open.current !== null || provider === undefined || current === null) return
    const mine: { id: string | null; audio: VoiceAudio | null } = { id: null, audio: null }
    open.current = mine
    setOpening(true)
    dispatch({ type: "open", label: `${provider.label} · ${current.model}` })
    const fail = (message: string): void => { if (open.current === mine) release(); dispatch({ type: "failed", message }) }
    try {
      const r = await window.flybots.startVoice({ agentName: target.agentName.slice(0, 200), recap: recapOf(target.chat(), target.agentName) })
      if (!r.ok) { if (open.current === mine) fail(r.error.message); return }
      const { callId, inputRate, outputRate } = r.value
      // Hung up, or left, while it was being set up.
      if (open.current !== mine) { void window.flybots.stopVoice(callId); return }
      mine.id = callId
      const audio = new VoiceAudio(inputRate, outputRate)
      mine.audio = audio
      try { await audio.open((pcm) => { void window.flybots.voiceAudio(callId, pcm) }) } catch (error) { if (open.current === mine) fail(microphoneProblem(error)) }
    } finally { setOpening(false) }
  }

  return {
    ready, call,
    start: () => { void start() },
    hangUp: () => {
      release()
      if (call === null || call.phase === "connecting" || call.lines.length === 0) dispatch({ type: "close" })
      else dispatch({ type: "event", event: { callId: "", type: "ended", reason: null }, now: Date.now() })
    },
    mute: (muted) => { open.current?.audio?.mute(muted); dispatch({ type: "muted", muted }) },
    keep: () => { if (call !== null) void target.send(transcriptMessage(call.lines)).then((sent) => { if (sent) dispatch({ type: "close" }) }) },
    dismiss: () => dispatch({ type: "close" }),
  }
}
