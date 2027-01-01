import { useLayoutEffect, useReducer, useRef } from "react"
import { callReducer, VoiceCallController, type VoiceCall } from "../../shared/voice-call-state.ts"
import type { VoiceSettingsView } from "../../shared/voice.ts"
import { activeTurn, type ChatState } from "../state/chat.ts"
import { markOf, recapOf, voiceReply } from "../state/voice-call.ts"
import { createDesktopVoiceClient } from "../qca-voice.ts"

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
  dismiss(): void
}

export function useVoiceCall(target: VoiceTarget, settings: VoiceSettingsView | null): VoiceUi {
  const [call, dispatch] = useReducer(callReducer, null)
  const now = useRef(target)
  now.current = target
  const open = useRef<VoiceCallController | null>(null)
  const current = settings?.current ?? null
  const provider = current === null ? undefined : settings?.providers.find(item => item.id === current.id)

  useLayoutEffect(() => () => {
    open.current?.close()
    dispatch({ type: "close" })
  }, [target.key])

  const start = () => {
    if (target.key === null || open.current || !provider?.hasKey || !current) return
    const mine: VoiceCallController = new VoiceCallController(createDesktopVoiceClient(window.flybots), {
      dispatch,
      isCurrent: () => open.current === mine && target.key === now.current.key,
      onEnd: () => { if (open.current === mine) open.current = null },
      ask: async (text, during, claimed) => {
        const chat = now.current.chat()
        if (activeTurn(chat)?.status === "waiting_approval") return "请先在屏幕上确认待处理的操作。这句话没有发送。"
        const mark = markOf(chat, text, Date.now(), claimed)
        const sent = await now.current.send(text).catch(() => false)
        if (!sent) return "这句话没有送到 Agent。请查看屏幕上的提示。"
        while (during()) {
          await new Promise(resolve => setTimeout(resolve, 250))
          if (!during()) return null
          const reply = voiceReply(now.current.chat(), mark, Date.now())
          if (reply !== null) return reply
        }
        return null
      },
    })
    open.current = mine
    void mine.start({
      label: provider.label + " · " + current.model,
      agentName: target.agentName,
      recap: recapOf(target.chat(), target.agentName),
    })
  }

  return {
    ready: provider?.hasKey === true, call, start,
    hangUp: () => open.current?.hangUp(),
    mute: muted => open.current?.mute(muted),
    dismiss: () => dispatch({ type: "close" }),
  }
}
