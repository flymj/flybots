// The sound of a voice call: the microphone in, the model's voice out. No state of the page is here.

const toBase64 = (buffer: ArrayBuffer): string => {
  let text = ""
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte)
  return btoa(text)
}

function samplesOf(base64: string): Float32Array<ArrayBuffer> {
  const text = atob(base64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i)
  const view = new DataView(bytes.buffer)
  const out = new Float32Array(Math.floor(bytes.length / 2))
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

/** Why the microphone could not be opened, as something the person can act on. */
export function microphoneProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ""
  if (name === "NotFoundError") return "没有找到麦克风。接上麦克风后再试。"
  if (name === "NotAllowedError") return "Flybots 不能使用麦克风。请在系统的隐私设置里允许后再试。"
  if (name === "NotReadableError") return "麦克风打不开，可能被别的应用占用了。"
  return "麦克风打不开。请检查系统的声音设置。"
}

export class VoiceAudio {
  readonly #input: AudioContext
  readonly #output: AudioContext
  readonly #rate: number
  #stream: MediaStream | null = null
  #closed = false
  /** What is scheduled to play, and when it ends. */
  #playing = new Set<AudioBufferSourceNode>()
  #next = 0
  /** The answer being played: when it began and how much of it there is. */
  #item: { id: string; from: number; ms: number } | null = null

  constructor(inputRate: number, outputRate: number) {
    // The page hears the microphone at the rate the model takes; Chromium converts.
    this.#input = new AudioContext({ sampleRate: inputRate })
    this.#output = new AudioContext({ sampleRate: outputRate })
    this.#rate = outputRate
  }

  async open(send: (pcm: string) => void): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false })
    if (this.#closed) { for (const track of stream.getTracks()) track.stop(); return }
    this.#stream = stream
    await this.#input.audioWorklet.addModule("voice-capture.js")
    if (this.#closed) return
    const capture = new AudioWorkletNode(this.#input, "voice-capture", { numberOfInputs: 1, numberOfOutputs: 0 })
    capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => { if (!this.#closed) send(toBase64(event.data)) }
    this.#input.createMediaStreamSource(stream).connect(capture)
    await Promise.all([this.#input.resume(), this.#output.resume()])
  }

  /** Muted, the model hears silence: its turn-taking goes on. */
  mute(muted: boolean): void { for (const track of this.#stream?.getAudioTracks() ?? []) track.enabled = !muted }

  play(id: string, pcm: string): void {
    if (this.#closed) return
    const samples = samplesOf(pcm)
    if (samples.length === 0) return
    const buffer = this.#output.createBuffer(1, samples.length, this.#rate)
    buffer.copyToChannel(samples, 0)
    const source = this.#output.createBufferSource()
    source.buffer = buffer
    source.connect(this.#output.destination)
    const at = Math.max(this.#output.currentTime + 0.04, this.#next)
    if (this.#item?.id !== id) this.#item = { id, from: at, ms: 0 }
    this.#item.ms += buffer.duration * 1000
    this.#next = at + buffer.duration
    this.#playing.add(source)
    source.onended = () => { this.#playing.delete(source) }
    source.start(at)
  }

  /** Stops playing. Says which answer was cut and how much of it was heard; null when nothing was playing. */
  interrupt(): { id: string; ms: number } | null {
    const item = this.#item, cut = this.#playing.size > 0
    for (const source of this.#playing) source.stop()
    this.#playing.clear()
    this.#next = 0
    this.#item = null
    return item === null || !cut ? null : { id: item.id, ms: Math.round(Math.min(item.ms, Math.max(0, (this.#output.currentTime - item.from) * 1000))) }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.interrupt()
    for (const track of this.#stream?.getTracks() ?? []) track.stop()
    void this.#input.close()
    void this.#output.close()
  }
}
