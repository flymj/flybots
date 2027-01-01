// Shared QCA/A2A call controls for native audio and Electron Web Audio.
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react"
import { callReducer, VoiceCallController, type VoiceCall, VOICE_WAIT_MS } from "../shared/voice-call-state.ts"
import type { VoiceClient, VoiceStatus } from "./voice-client.ts"

export interface QcaVoiceTarget {
  /** Conversation key; switching conversations ends the active call. */
  key: string | null
  agentName: string
  recap(): string
  /** Sends the user request to the underlying bot and waits for its reply. */
  ask(text: string, isActive: () => boolean): Promise<string | null>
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
  dismiss(): void
}

const errorText = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "实时语音连接失败，请重试。"

export function useQcaVoice(client: VoiceClient | undefined, target: QcaVoiceTarget): QcaVoiceUi {
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [call, dispatch] = useReducer(callReducer, null)
  const [busy, setBusy] = useState(false)
  const targetRef = useRef(target)
  targetRef.current = target
  const clientRef = useRef(client)
  clientRef.current = client
  const activeRef = useRef<VoiceCallController | null>(null)
  const generation = useRef(0)

  useEffect(() => {
    if (!client) { setStatus(null); return }
    let mounted = true
    void client.status().then(
      next => { if (mounted) setStatus(next) },
      () => { if (mounted) setStatus({ configured: false, label: "实时语音" }) },
    )
    return () => { mounted = false }
  }, [client])

  useLayoutEffect(() => () => {
    generation.current++
    activeRef.current?.close()
    dispatch({ type: "close" })
    setBusy(false)
  }, [client, target.key])

  const beginCall = useCallback(async (label: string) => {
    const origin = targetRef.current
    if (!client || activeRef.current !== null || origin.key === null) return
    const mine: VoiceCallController = new VoiceCallController(client, {
      dispatch,
      serial: true,
      // The gateway has separate bounded admission and reply windows.
      waitMs: 2 * VOICE_WAIT_MS + 1_000,
      isCurrent: () => activeRef.current === mine && clientRef.current === client && origin.key === targetRef.current.key,
      onEnd: () => {
        if (activeRef.current === mine) {
          activeRef.current = null
          setBusy(false)
        }
      },
      ask: (text, active) => targetRef.current.ask(text, active),
    })
    activeRef.current = mine
    setBusy(true)
    await mine.start({ label, agentName: origin.agentName, recap: origin.recap() })
    if (activeRef.current === mine) setBusy(false)
  }, [client])

  const configure = useCallback(async (): Promise<VoiceStatus | null> => {
    if (!client || busy) return null
    const origin = generation.current
    setBusy(true)
    try {
      const next = await client.configure()
      if (origin !== generation.current) return null
      setStatus(next)
      return next
    } catch (error) {
      if (origin !== generation.current) return null
      dispatch({ type: "open", label: status?.label || "实时语音" })
      dispatch({ type: "failed", message: errorText(error) })
      return null
    } finally {
      if (origin === generation.current) setBusy(false)
    }
  }, [client, busy, status?.label])

  const startOrConfigure = useCallback(() => {
    if (activeRef.current) { activeRef.current.hangUp(); return }
    if (!client || busy) return
    const origin = generation.current
    void (async () => {
      let current = status
      if (current === null) {
        current = await client.status().catch(() => ({ configured: false, label: "实时语音" }))
        if (origin !== generation.current) return
        setStatus(current)
      }
      if (!current.configured) {
        const updated = await configure()
        if (!updated?.configured) return
        current = updated
      }
      if (origin !== generation.current) return
      await beginCall(current.label || "阿里云百炼")
    })()
  }, [client, busy, status, configure, beginCall])

  return {
    available: client !== undefined,
    status, call, busy, startOrConfigure,
    configure: () => { void configure() },
    hangUp: () => activeRef.current?.hangUp(),
    mute: muted => activeRef.current?.mute(muted),
    dismiss: () => dispatch({ type: "close" }),
  }
}
