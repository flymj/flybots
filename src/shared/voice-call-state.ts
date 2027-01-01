// A common call transcript for the native and Web Audio clients.
export {
  callLength, newCall, spokenLines, voiceReducer, callReducer, voiceRecap,
  type VoiceLine, type VoiceAction, type VoiceCall,
} from "../../vendor/flyvoice/typescript/ui/state.ts"
export {
  VOICE_WAIT_MESSAGE, VOICE_WAIT_MS, VoiceTurns, VoiceCallController,
} from "../../vendor/flyvoice/typescript/ui/call.ts"
