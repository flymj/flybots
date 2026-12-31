// Platform-neutral realtime voice client used by the shared QCA/A2A/PM workspace.
// On iOS this wraps the native FlybotsVoice Capacitor plugin (Keychain + AVAudioEngine
// + URLSessionWebSocketTask); on Desktop it adapts the existing Electron voice IPC.
import type { VoiceEvent, VoiceProtocol } from "../shared/voice.ts"

export interface VoiceStatus {
  configured: boolean
  label: string
  protocol?: VoiceProtocol
  model?: string
  voice?: string
}

export interface VoiceClient {
  status(): Promise<VoiceStatus>
  configure(): Promise<VoiceStatus>
  start(input: { agentName: string; recap: string }): Promise<{ callId: string; label: string }>
  answer(callId: string, askId: string, text: string): Promise<void>
  setMuted(callId: string, muted: boolean): Promise<void>
  stop(callId: string): Promise<void>
  onEvent(listener: (event: VoiceEvent) => void): () => void
}
