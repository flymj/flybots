import { Capacitor, registerPlugin } from "@capacitor/core"

interface MobileDictationPlugin {
  /** Resolves with the transcript when dictation ends, or empty text on cancellation. */
  start(): Promise<{ text: string }>
  stop(): Promise<void>
  cancel(): Promise<void>
}

export const mobileDictation = Capacitor.getPlatform() === "ios"
  ? registerPlugin<MobileDictationPlugin>("FlybotsDictation")
  : undefined
