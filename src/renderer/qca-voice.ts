// Desktop Electron adapter implementing VoiceClient over the existing preload
// IPC (`window.flybots.*Voice`) and Web Audio (`VoiceAudio`).
import type { FlybotsApi } from "../shared/ipc.ts"
import type { VoiceEvent } from "../shared/voice.ts"
import { microphoneProblem, VoiceAudio } from "./hooks/voice-audio.ts"
import type { VoiceClient, VoiceStatus } from "../qca-ui/voice-client.ts"

async function readVoiceStatus(api: FlybotsApi): Promise<VoiceStatus> {
  const result = await api.voiceSettings()
  if (!result.ok) return { configured: false, label: "实时语音" }
  const current = result.value.current
  const provider = current === null ? undefined : result.value.providers.find(item => item.id === current.id)
  if (!current || !provider || !provider.hasKey) {
    return { configured: false, label: provider?.label ?? "阿里云百炼" }
  }
  return {
    configured: true,
    label: `${provider.label} · ${current.model}`,
    protocol: provider.protocol,
    model: current.model,
    voice: provider.voice,
  }
}

export function createDesktopVoiceClient(api: FlybotsApi): VoiceClient {
  let audio: VoiceAudio | null = null
  let activeCallId: string | null = null
  const listeners = new Set<(event: VoiceEvent) => void>()

  const closeAudio = () => {
    const current = audio
    audio = null
    activeCallId = null
    current?.close()
  }

  return {
    status: () => readVoiceStatus(api),
    configure: async () => {
      await api.appPage("local")
      return readVoiceStatus(api)
    },
    start: async input => {
      const started = await api.startVoice({ agentName: input.agentName, recap: input.recap })
      if (!started.ok) throw new Error(started.error.message)
      const { callId, provider, model, inputRate, outputRate } = started.value
      const nextAudio = new VoiceAudio(inputRate, outputRate)
      activeCallId = callId
      audio = nextAudio
      try {
        await nextAudio.open(pcm => { void api.voiceAudio(callId, pcm) })
      } catch (error) {
        closeAudio()
        void api.stopVoice(callId)
        throw new Error(microphoneProblem(error))
      }
      return { callId, label: `${provider} · ${model}` }
    },
    answer: async (callId, askId, text) => {
      await api.voiceAnswer(callId, askId, text)
    },
    setMuted: async (callId, muted) => {
      if (activeCallId === callId) audio?.mute(muted)
    },
    stop: async callId => {
      if (activeCallId === callId) closeAudio()
      await api.stopVoice(callId)
    },
    onEvent(listener) {
      listeners.add(listener)
      const off = api.onVoice(event => {
        if (event.type === "audio") {
          if (activeCallId === event.callId) audio?.play(event.id, event.pcm)
          return
        }
        if (event.type === "interrupt") {
          if (activeCallId === event.callId) {
            const cut = audio?.interrupt() ?? null
            if (cut !== null) void api.voicePlayed(event.callId, cut.id, cut.ms)
          }
          return
        }
        if (event.type === "ended" && activeCallId === event.callId) {
          closeAudio()
        }
        listener(event)
      })
      return () => {
        listeners.delete(listener)
        off()
      }
    },
  }
}
