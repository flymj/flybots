// The microphone side of a voice call: mono samples as 16-bit PCM, in pieces of about 50 ms. It runs on the audio thread, in a file
// of its own because the page's policy allows scripts from beside it only.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.piece = new Int16Array(Math.round(sampleRate / 20))
    this.filled = 0
  }
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel === undefined) return true
    for (const sample of channel) {
      this.piece[this.filled] = Math.max(-1, Math.min(1, sample)) * 32767
      this.filled += 1
      if (this.filled === this.piece.length) {
        this.port.postMessage(this.piece.buffer.slice(0))
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor("voice-capture", VoiceCapture)
