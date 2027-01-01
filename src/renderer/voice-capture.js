// Serve this file from the page's own origin and pass its URL to VoiceAudio.
// Runs on the real-time audio thread. Do not import UI or provider code here.
class FlyVoiceCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { targetRate = sampleRate, frameMs = 50 } = options?.processorOptions ?? {}
    if (!Number.isInteger(targetRate) || targetRate < 8000 || targetRate > 96000 ||
        !Number.isFinite(frameMs) || frameMs < 10 || frameMs > 250) throw new RangeError("Invalid PCM capture format")
    this.ratio = sampleRate / targetRate
    this.position = 0
    this.previous = 0
    this.frame = new DataView(new ArrayBuffer(2 * Math.round(targetRate * frameMs / 1000)))
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel?.length) return true
    // Most engines already resample in AudioContext. If they use a device
    // rate instead, keep interpolation phase across render quanta.
    while (this.position <= channel.length - 1) {
      const i = Math.floor(this.position)
      const fraction = this.position - i
      const left = i < 0 ? this.previous : channel[i]
      const value = fraction ? left + fraction * (channel[i + 1] - left) : left
      const clamped = Math.max(-1, Math.min(1, value))
      this.frame.setInt16(this.offset, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
      this.offset += 2
      if (this.offset === this.frame.byteLength) {
        const buffer = this.frame.buffer.slice(0)
        this.port.postMessage(buffer, [buffer])
        this.offset = 0
      }
      this.position += this.ratio
    }
    this.position -= channel.length
    this.previous = channel[channel.length - 1]
    return true
  }
}
registerProcessor("flyvoice-capture", FlyVoiceCapture)
