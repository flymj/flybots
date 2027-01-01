// Desktop Electron adapter implementing VoiceClient over the existing preload
// IPC (`window.flybots.*Voice`) and Web Audio (`VoiceAudio`).
import type { FlybotsApi } from "../shared/ipc.ts"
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
  return {
    status: () => readVoiceStatus(api),
    configure: async () => {
      await api.appPage("local")
      return readVoiceStatus(api)
    },
    onEvent: listener => api.onVoice(listener),
    start: async input => {
      const started = await api.startVoice(input)
      if (!started.ok) throw new Error(started.error.message)
      return started.value
    },
    answer: async (callId, askId, text) => {
      const result = await api.voiceAnswer(callId, askId, text)
      if (!result.ok) throw new Error(result.error.message)
    },
    stop: callId => api.stopVoice(callId),
    audio: {
      create: (input, output) => new VoiceAudio(input, output),
      problem: microphoneProblem,
      send: async (callId, pcm) => {
        const result = await api.voiceAudio(callId, pcm)
        if (!result.ok) throw new Error(result.error.message)
      },
      played: (callId, itemId, ms) => api.voicePlayed(callId, itemId, ms),
    },
  }
}
