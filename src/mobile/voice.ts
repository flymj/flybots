// Capacitor adapter for the native iOS FlybotsVoice plugin (Bailian Qwen-Omni-Realtime
// / OpenAI Realtime). API keys stay inside the iOS Keychain; raw PCM stays in native
// AVAudioEngine and never crosses the WebView bridge.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core"
import type { VoiceEvent } from "../shared/voice.ts"
import type { VoiceClient, VoiceStatus } from "../qca-ui/voice-client.ts"

interface NativeFlybotsVoicePlugin {
  status(): Promise<VoiceStatus>
  configure(): Promise<VoiceStatus>
  start(options: { agentName: string; recap: string }): Promise<{ callId: string; label: string }>
  answer(options: { callId: string; askId: string; text: string }): Promise<void>
  setMuted(options: { callId: string; muted: boolean }): Promise<void>
  stop(options: { callId: string }): Promise<void>
  addListener(eventName: "voiceEvent", listenerFunc: (event: VoiceEvent) => void): Promise<PluginListenerHandle>
}

function createMobileVoiceClient(): VoiceClient {
  const plugin = () => registerPlugin<NativeFlybotsVoicePlugin>("FlybotsVoice")
  return {
    status: () => plugin().status(),
    configure: () => plugin().configure(),
    start: input => plugin().start({ agentName: input.agentName, recap: input.recap }),
    answer: (callId, askId, text) => plugin().answer({ callId, askId, text }),
    setMuted: (callId, muted) => plugin().setMuted({ callId, muted }),
    stop: callId => plugin().stop({ callId }),
    onEvent(listener) {
      let disposed = false
      let handle: PluginListenerHandle | undefined
      void plugin().addListener("voiceEvent", event => {
        if (!disposed) {
          listener(event.type === "ended" ? { ...event, reason: event.reason ?? null } : event)
        }
      }).then(
        next => {
          if (disposed) void next.remove()
          else handle = next
        },
        () => {},
      )
      return () => {
        disposed = true
        void handle?.remove()
      }
    },
  }
}

export const mobileVoice: VoiceClient | undefined =
  Capacitor.getPlatform() === "ios" ? createMobileVoiceClient() : undefined
