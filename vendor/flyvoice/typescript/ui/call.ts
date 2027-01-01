import type { VoiceEvent } from "../protocol"
import type { CallAction } from "./state"

export const VOICE_WAIT_MS = 120_000
export const VOICE_WAIT_MESSAGE = "等待答复已超过两分钟，请在对话中查看进度。任务没有被取消。"

export interface VoiceAudioDevice {
  open(send: (pcm: string) => void, onFailure?: (error: unknown) => void): Promise<void>
  mute(muted: boolean): void
  play(id: string, pcm: string): void
  interrupt(): { id: string; ms: number } | null
  close(): void
}

export interface VoiceStart {
  callId: string
  label?: string
  inputRate?: number
  outputRate?: number
}

/** Native clients own their microphone. Browser hosts provide an audio device and PCM transport. */
export interface VoiceTransport {
  start(input: { agentName: string; recap: string }): Promise<VoiceStart>
  onEvent(listener: (event: VoiceEvent) => void): () => void
  answer(callId: string, askId: string, text: string): Promise<unknown>
  stop(callId: string): Promise<unknown>
  setMuted?(callId: string, muted: boolean): Promise<unknown>
  audio?: {
    create(inputRate: number, outputRate: number): VoiceAudioDevice
    send(callId: string, pcm: string): Promise<unknown>
    played(callId: string, itemId: string, ms: number): Promise<unknown>
    problem(error: unknown): string
  }
}

export interface VoiceCallOptions {
  /** Only the host knows how to submit, which replies are public and what requires approval. */
  ask(text: string, isActive: () => boolean, claimed: Set<string>): Promise<string | null>
  dispatch(action: CallAction): void
  isCurrent?(): boolean
  onEnd?(): void
  /** Use serial only for agents that cannot accept overlapping turns. */
  serial?: boolean
  waitMs?: number
  waitMessage?: string
}

/** A queue belongs to exactly one call. A failed turn must not block its successors. */
export class VoiceTurns {
  readonly #seen = new Set<string>()
  readonly #serial: boolean
  #tail = Promise.resolve()
  #pending = 0

  constructor(serial = true) { this.#serial = serial }

  get waiting(): number { return this.#serial ? Math.max(0, this.#pending - 1) : 0 }

  enqueue(id: string, isActive: () => boolean, run: () => Promise<void>, onError?: (error: unknown) => void): boolean {
    if (this.#seen.has(id) || !isActive()) return false
    this.#seen.add(id)
    this.#pending++
    const start = async () => {
      try { if (isActive()) await run() }
      catch (error) { onError?.(error) }
      finally { this.#pending-- }
    }
    if (this.#serial) this.#tail = this.#tail.then(start, start)
    else void start()
    return true
  }
}

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "实时语音连接失败，请重试。"

/** One call, one subscription and one set of reply observers, independent of any UI framework. */
export class VoiceCallController {
  readonly #transport: VoiceTransport
  readonly #options: VoiceCallOptions
  readonly #turns: VoiceTurns
  readonly #claimed = new Set<string>()
  readonly #cancel = new Set<() => void>()
  readonly #early: VoiceEvent[] = []
  #unsubscribe: (() => void) | null = null
  #audio: VoiceAudioDevice | null = null
  #id: string | null = null
  #closed = false
  #started = false
  #muted = false

  constructor(transport: VoiceTransport, options: VoiceCallOptions) {
    this.#transport = transport
    this.#options = options
    this.#turns = new VoiceTurns(options.serial ?? false)
  }

  readonly #current = () => !this.#closed && (this.#options.isCurrent?.() ?? true)

  /** Bound the observation only. Underlying host submissions are never cancelled. */
  async #observe<T>(run: (isActive: () => boolean) => Promise<T>, ms: number, timeout: () => T): Promise<T | null> {
    let observing = true
    let timer: ReturnType<typeof setTimeout>
    let cancel!: () => void
    const deadline = new Promise<T | null>((resolve, reject) => {
      cancel = () => resolve(null)
      this.#cancel.add(cancel)
      timer = setTimeout(() => {
        try { resolve(timeout()) } catch (error) { reject(error) }
      }, ms)
    })
    try {
      return await Promise.race([run(() => observing && this.#current()), deadline])
    } finally {
      observing = false
      clearTimeout(timer!)
      this.#cancel.delete(cancel)
    }
  }

  async start(input: { label: string; agentName: string; recap: string }): Promise<void> {
    if (this.#started || !this.#current()) return
    this.#started = true
    this.#options.dispatch({ type: "open", label: input.label })
    try {
      this.#unsubscribe = this.#transport.onEvent(this.#receive)
      await this.#observe(async () => {
        const started = await this.#transport.start({ agentName: input.agentName.slice(0, 200), recap: input.recap.slice(0, 8000) })
        if (!this.#current()) {
          void this.#transport.stop(started.callId).catch(() => {})
          return
        }
        this.#id = started.callId
        const web = this.#transport.audio
        try {
          if (web) {
            if (!started.inputRate || !started.outputRate) throw new Error("Missing audio sample rates")
            this.#audio = web.create(started.inputRate, started.outputRate)
          }
          if (this.#muted) this.mute(true)
          for (const event of this.#early.splice(0)) this.#receive(event)
          if (!this.#current() || !web) return
          await this.#audio!.open(pcm => {
            if (this.#current()) void web.send(started.callId, pcm).catch(() => this.#fail("语音上传失败，请重新连接。"))
          }, error => this.#fail(web.problem(error)))
        } catch (error) {
          this.#fail(web ? web.problem(error) : errorText(error))
        }
      }, 30_000, () => { throw new Error("语音连接超过 30 秒，请检查麦克风权限和网络后重试。") })
    } catch (error) {
      this.#fail(errorText(error))
    }
  }

  #fail(message: string): void {
    if (this.#current()) this.#options.dispatch({ type: "failed", message })
    this.close()
  }

  #notice(message: string): void {
    if (this.#current() && this.#id) this.#options.dispatch({
      type: "event", event: { type: "notice", message, callId: this.#id }, now: Date.now(),
    })
  }

  readonly #receive = (event: VoiceEvent): void => {
    if (!this.#current() || !event || typeof event.callId !== "string") return
    if (!this.#id) {
      // A fast socket can publish before start returns the host's call ID.
      if (this.#early.length >= 256) this.#fail("语音启动时收到过多消息，请重新连接。")
      else this.#early.push(event)
      return
    }
    if (event.callId !== this.#id) return
    if (event.type === "audio") {
      try { this.#audio?.play(event.id, event.pcm) }
      catch { this.#notice("语音播放失败，请查看对话。") }
      return
    }
    if (event.type === "interrupt") {
      const cut = this.#audio?.interrupt()
      if (cut) void this.#transport.audio?.played(this.#id, cut.id, cut.ms).catch(() => {})
      return
    }
    if (event.type === "ask") {
      const accepted = this.#turns.enqueue(event.askId, this.#current,
        () => this.#answer(event.callId, event.askId, event.text),
        () => this.#notice("无法朗读答复，请查看对话。"))
      if (!accepted) return
    }
    this.#options.dispatch({ type: "event", event, now: Date.now() })
    if (event.type === "ended") this.#finish(false)
  }

  async #answer(callId: string, askId: string, text: string): Promise<void> {
    const reply = await this.#observe(
      async isActive => this.#options.ask(text, isActive, this.#claimed),
      this.#options.waitMs ?? VOICE_WAIT_MS,
      () => this.#options.waitMessage ?? VOICE_WAIT_MESSAGE,
    ).catch(errorText)
    if (!this.#current()) return
    this.#options.dispatch({ type: "answered", askId })
    if (reply?.trim()) {
      await this.#observe(() => this.#transport.answer(callId, askId, reply.slice(0, 12_000)), 10_000,
        () => { throw new Error("Voice answer timed out") })
    }
  }

  mute(muted: boolean): void {
    if (!this.#current()) return
    this.#muted = muted
    this.#audio?.mute(muted)
    if (!this.#audio && this.#id) {
      void this.#transport.setMuted?.(this.#id, muted).catch(() => {
        if (!this.#current() || this.#muted !== muted) return
        this.#muted = !muted
        this.#options.dispatch({ type: "muted", muted: !muted })
        this.#notice("无法切换麦克风状态，请重试。")
      })
    }
    this.#options.dispatch({ type: "muted", muted })
  }

  /** Local hang-up retains readable captions. Use close() to dispose on navigation. */
  hangUp(): void {
    if (this.#current()) this.#options.dispatch({ type: "hangUp", now: Date.now() })
    this.close()
  }

  close(): void { this.#finish(true) }

  #finish(stop: boolean): void {
    if (this.#closed) return
    this.#closed = true
    for (const cancel of this.#cancel) cancel()
    this.#cancel.clear()
    this.#early.length = 0
    this.#unsubscribe?.()
    this.#audio?.close()
    if (stop && this.#id) void this.#transport.stop(this.#id).catch(() => {})
    this.#options.onEnd?.()
  }
}
