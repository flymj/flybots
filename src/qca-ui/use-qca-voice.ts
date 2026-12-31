// Shared React hook wiring a platform VoiceClient (iOS Bailian plugin or Desktop
// Electron bridge) to any conversation in QcaWorkspace (QCA, A2A, or PM-hub).
import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import {
  newCall,
  spokenLines,
  transcriptMessage,
  voiceReducer,
  type VoiceAction,
  type VoiceCall,
} from "../shared/voice-call-state.ts"
import type { VoiceEvent } from "../shared/voice.ts"
import type { VoiceClient, VoiceStatus } from "./voice-client.ts"

export interface QcaVoiceTarget {
  /** Conversation key; switching conversations ends the active call. */
  key: string | null
  agentName: string
  recap(): string
  /** Sends the user request to the underlying bot and waits for its reply. */
  ask(text: string, isActive: () => boolean): Promise<string | null>
  /** Sends the post-call transcript into the conversation. */
  sendTranscript(text: string): Promise<boolean> | boolean
}

export interface QcaVoiceUi {
  available: boolean
  status: VoiceStatus | null
  call: VoiceCall | null
  busy: boolean
  startOrConfigure(): void
  configure(): void
  hangUp(): void
  mute(muted: boolean): void
  keep(): void
  dismiss(): void
}

const reduce = (
  call: VoiceCall | null,
  action: VoiceAction | { type: "open"; label: string } | { type: "close" },
): VoiceCall | null =>
  action.type === "open" ? newCall(action.label)
    : action.type === "close" ? null
    : call === null ? null
    : voiceReducer(call, action)

const errorText = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "实时语音连接失败，请重试。"

export function useQcaVoice(client: VoiceClient | undefined, target: QcaVoiceTarget): QcaVoiceUi {
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [call, dispatch] = useReducer(reduce, null)
  const [busy, setBusy] = useState(false)
  const targetRef = useRef(target)
  targetRef.current = target
  const clientRef = useRef(client)
  clientRef.current = client
  const activeRef = useRef<{ id: string | null; key: string | null } | null>(null)
  const callRef = useRef<VoiceCall | null>(null)
  callRef.current = call

  useEffect(() => {
    if (!client) { setStatus(null); return }
    let mounted = true
    void client.status().then(
      next => { if (mounted) setStatus(next) },
      () => { if (mounted) setStatus({ configured: false, label: "实时语音" }) },
    )
    return () => { mounted = false }
  }, [client])

  const release = useCallback(() => {
    const active = activeRef.current
    activeRef.current = null
    if (active?.id !== null && active?.id !== undefined) {
      void clientRef.current?.stop(active.id).catch(() => {})
    }
  }, [])

  const runAsk = useCallback(async (callId: string, askId: string, text: string) => {
    const originKey = targetRef.current.key
    const isActive = () => activeRef.current?.id === callId && targetRef.current.key === originKey
    const reply = await targetRef.current.ask(text, isActive).catch((error: unknown) => errorText(error))
    if (reply === null || !isActive()) return
    dispatch({ type: "answered", askId })
    await clientRef.current?.answer(callId, askId, reply).catch(() => {})
  }, [])

  useEffect(() => {
    if (!client) return
    return client.onEvent((event: VoiceEvent) => {
      const active = activeRef.current
      if (active === null || (active.id !== null && active.id !== event.callId)) return
      dispatch({ type: "event", event, now: Date.now() })
      if (event.type === "ask" && active.id !== null) {
        void runAsk(event.callId, event.askId, event.text)
      }
      if (event.type === "ended") {
        activeRef.current = null
      }
    })
  }, [client, runAsk])

  useEffect(() => () => {
    release()
    dispatch({ type: "close" })
  }, [target.key, release])

  const beginCall = useCallback(async (label: string) => {
    if (!client || activeRef.current !== null || targetRef.current.key === null) return
    const mine = { id: null as string | null, key: targetRef.current.key }
    activeRef.current = mine
    setBusy(true)
    dispatch({ type: "open", label })
    try {
      const started = await client.start({
        agentName: targetRef.current.agentName.slice(0, 200),
        recap: targetRef.current.recap(),
      })
      if (activeRef.current !== mine) {
        void client.stop(started.callId).catch(() => {})
        return
      }
      mine.id = started.callId
    } catch (error) {
      if (activeRef.current === mine) {
        activeRef.current = null
        dispatch({ type: "failed", message: errorText(error) })
      }
    } finally {
      setBusy(false)
    }
  }, [client])

  const configure = useCallback(async (): Promise<VoiceStatus | null> => {
    if (!client || busy) return null
    setBusy(true)
    try {
      const next = await client.configure()
      setStatus(next)
      return next
    } catch (error) {
      dispatch({ type: "open", label: status?.label || "实时语音" })
      dispatch({ type: "failed", message: errorText(error) })
      return null
    } finally {
      setBusy(false)
    }
  }, [client, busy, status?.label])

  const startOrConfigure = useCallback(() => {
    if (!client || busy) return
    if (activeRef.current !== null) {
      release()
      const current = callRef.current
      if (current === null || current.phase === "connecting" || spokenLines(current).length === 0) {
        dispatch({ type: "close" })
      } else {
        dispatch({ type: "event", event: { callId: "", type: "ended", reason: null }, now: Date.now() })
      }
      return
    }
    void (async () => {
      let current = status
      if (current === null) {
        current = await client.status().catch(() => ({ configured: false, label: "实时语音" }))
        setStatus(current)
      }
      if (!current.configured) {
        const updated = await configure()
        if (!updated?.configured) return
        current = updated
      }
      await beginCall(current.label || "阿里云百炼")
    })()
  }, [client, busy, status, release, configure, beginCall])

  return {
    available: client !== undefined,
    status,
    call,
    busy,
    startOrConfigure,
    configure: () => { void configure() },
    hangUp: () => {
      release()
      const current = callRef.current
      if (current === null || current.phase === "connecting" || spokenLines(current).length === 0) {
        dispatch({ type: "close" })
      } else {
        dispatch({ type: "event", event: { callId: "", type: "ended", reason: null }, now: Date.now() })
      }
    },
    mute: (muted: boolean) => {
      const active = activeRef.current
      if (active?.id) void client?.setMuted(active.id, muted).catch(() => {})
      dispatch({ type: "muted", muted })
    },
    keep: () => {
      const current = callRef.current
      if (current === null) return
      const lines = spokenLines(current)
      if (lines.length === 0) { dispatch({ type: "close" }); return }
      void Promise.resolve(targetRef.current.sendTranscript(transcriptMessage(lines))).then(sent => {
        if (sent) dispatch({ type: "close" })
      })
    },
    dismiss: () => dispatch({ type: "close" }),
  }
}
