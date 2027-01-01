// Platform-neutral realtime voice client used by the shared QCA/A2A workspace.
// On iOS this wraps the native FlybotsVoice Capacitor plugin (Keychain + AVAudioEngine
// + URLSessionWebSocketTask); on Desktop it adapts the existing Electron voice IPC.
import type { VoiceProtocol } from "../shared/voice.ts"
import type { VoiceTransport } from "../../vendor/flyvoice/typescript/ui/call.ts"

export interface VoiceStatus {
  configured: boolean
  label: string
  protocol?: VoiceProtocol
  model?: string
  voice?: string
}

export interface VoiceClient extends VoiceTransport {
  status(): Promise<VoiceStatus>
  configure(): Promise<VoiceStatus>
}
