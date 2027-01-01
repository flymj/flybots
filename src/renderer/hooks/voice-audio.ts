import { VoiceAudio as BrowserAudio } from "../../../vendor/flyvoice/typescript/ui/audio.ts"

/** Why the microphone could not be opened, as something the person can act on. */
export function microphoneProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ""
  if (name === "NotFoundError") return "没有找到麦克风。接上麦克风后再试。"
  if (name === "NotAllowedError") return "Flybots 不能使用麦克风。请在系统的隐私设置里允许后再试。"
  if (name === "NotReadableError") return "麦克风打不开，可能被别的应用占用了。"
  return "麦克风打不开。请检查系统的声音设置。"
}

export class VoiceAudio extends BrowserAudio {
  constructor(inputRate: number, outputRate: number) {
    super(inputRate, outputRate, "voice-capture.js")
  }
}
