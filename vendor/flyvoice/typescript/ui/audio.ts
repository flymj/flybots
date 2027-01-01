import type { VoiceAudioDevice } from "./call"
/** One browser microphone and playback timeline per call. No DOM access on import. */
function toBase64(buffer: ArrayBuffer): string {
  let text = ""
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte)
  return btoa(text)
}

export function decodePcm16(base64: string): Float32Array<ArrayBuffer> {
  const text = atob(base64)
  if (text.length % 2) throw new RangeError("Incomplete PCM16 sample")
  const out = new Float32Array(text.length / 2)
  for (let i = 0; i < out.length; i++) {
    const sample = text.charCodeAt(i * 2) | (text.charCodeAt(i * 2 + 1) << 8)
    out[i] = (sample >= 32768 ? sample - 65536 : sample) / 32768
  }
  return out
}

function contextFor(rate: number): AudioContext {
  try { return new AudioContext({ sampleRate: rate }) }
  catch { return new AudioContext() }
}

export class VoiceAudio implements VoiceAudioDevice {
  readonly #input: AudioContext
  readonly #output: AudioContext
  readonly #inputRate: number
  readonly #outputRate: number
  readonly #url: string
  readonly #frameMs: number
  #stream: MediaStream | null = null
  #source: MediaStreamAudioSourceNode | null = null
  #capture: AudioWorkletNode | null = null
  #muted = false
  #opened = false
  #closed = false
  #next = 0
  #item: { id: string; seconds: number } | null = null
  readonly #playing = new Map<AudioBufferSourceNode, { id: string; start: number; end: number; offset: number }>()

  constructor(inputRate: number, outputRate: number, workletUrl: string, frameMs = 50) {
    if (![inputRate, outputRate].every(rate => Number.isInteger(rate) && rate >= 8000 && rate <= 96000)
      || !Number.isFinite(frameMs) || frameMs < 10 || frameMs > 250) {
      throw new RangeError("Invalid voice sample rate or frame duration")
    }
    this.#inputRate = inputRate
    this.#outputRate = outputRate
    this.#url = workletUrl
    this.#frameMs = frameMs
    this.#input = contextFor(inputRate)
    try { this.#output = contextFor(outputRate) }
    catch (error) { void this.#input.close().catch(() => {}); throw error }
  }

  async open(send: (pcm: string) => void, onFailure?: (error: unknown) => void): Promise<void> {
    if (this.#closed || this.#opened) throw new Error("VoiceAudio can only open once")
    this.#opened = true
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      })
      if (this.#closed) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      this.#stream = stream
      this.mute(this.#muted)
      const failed = () => {
        if (this.#closed) return
        this.close()
        onFailure?.(new Error("Microphone disconnected"))
      }
      for (const track of stream.getAudioTracks()) track.onended = failed
      await this.#input.audioWorklet.addModule(this.#url)
      if (this.#closed) return
      const capture = new AudioWorkletNode(this.#input, "flyvoice-capture", {
        numberOfInputs: 1, numberOfOutputs: 0,
        processorOptions: { targetRate: this.#inputRate, frameMs: this.#frameMs },
      })
      this.#capture = capture
      capture.onprocessorerror = failed
      capture.port.onmessage = event => {
        if (this.#closed || !(event.data instanceof ArrayBuffer)) return
        // A frame queued just before muting can still contain speech.
        if (this.#muted) new Uint8Array(event.data).fill(0)
        send(toBase64(event.data))
      }
      this.#source = this.#input.createMediaStreamSource(stream)
      this.#source.connect(capture)
      await Promise.all([this.#input.resume(), this.#output.resume()])
    } catch (error) {
      this.close()
      throw error
    }
  }

  mute(muted: boolean): void {
    this.#muted = muted
    for (const track of this.#stream?.getAudioTracks() ?? []) track.enabled = !muted
  }

  play(id: string, pcm: string): void {
    if (this.#closed) return
    const samples = decodePcm16(pcm)
    if (!samples.length) return
    const buffer = this.#output.createBuffer(1, samples.length, this.#outputRate)
    buffer.copyToChannel(samples, 0)
    const source = this.#output.createBufferSource()
    source.buffer = buffer
    source.connect(this.#output.destination)
    const start = Math.max(this.#output.currentTime + 0.04, this.#next)
    if (this.#item?.id !== id) this.#item = { id, seconds: 0 }
    const offset = this.#item.seconds
    this.#item.seconds += buffer.duration
    this.#next = start + buffer.duration
    this.#playing.set(source, { id, start, end: this.#next, offset })
    source.onended = () => { this.#playing.delete(source) }
    source.start(start)
  }

  /** Report the audible item and its played samples, excluding any buffering gaps. */
  interrupt(): { id: string; ms: number } | null {
    const now = this.#output.currentTime
    let cut: { id: string; ms: number } | null = null
    for (const [source, part] of this.#playing) {
      if (!cut && now < part.end) {
        cut = { id: part.id, ms: Math.round((part.offset + Math.max(0, now - part.start)) * 1000) }
      }
      source.onended = null
      try { source.stop() } catch { /* already stopped */ }
    }
    this.#playing.clear()
    this.#item = null
    this.#next = 0
    return cut
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.interrupt()
    for (const track of this.#stream?.getTracks() ?? []) {
      track.onended = null
      track.stop()
    }
    this.#stream = null
    if (this.#capture) {
      this.#capture.port.onmessage = null
      this.#capture.onprocessorerror = null
      this.#capture.port.close()
      this.#capture.disconnect()
      this.#capture = null
    }
    this.#source?.disconnect()
    this.#source = null
    void this.#input.close().catch(() => {})
    void this.#output.close().catch(() => {})
  }
}
