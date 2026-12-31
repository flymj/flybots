// Realtime voice calls (docs/voice.md). The main process holds the providers' keys (the system keyring, entered in the secure-input
// window) and the one connection of a call; the chat window captures and plays sound and gets events without a key or an origin.
import { randomBytes } from "node:crypto"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { ProviderView } from "../shared/model.ts"
import { servicesOf } from "../shared/provider-services.ts"
import { checkVoiceUrl, VOICE_LIMITS, voiceModelProblem, type VoiceDefault, type VoiceEvent, type VoiceProtocol, type VoiceProviderInput, type VoiceProviderView, type VoiceRefreshResult, type VoiceSaveOutcome, type VoiceSettingsView, type VoiceStarted } from "../shared/voice.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SettingsStore, VoiceProviderRecord } from "./settings.ts"
import { extractRealtimeModels, geminiAudio, geminiToolResponse, inputRateOf, modelsListRequest, readServerEvents, sessionUpdate, VOICE_OUTPUT_RATE, voiceInstructions } from "./voice-protocol.ts"

export interface VoiceSocketHandlers { open(): void; message(text: string): void; closed(code: number, reason: string): void }
export interface VoiceSocket { send(text: string): void; close(): void }

export interface VoiceTransport {
  connect(url: string, headers: Record<string, string>, on: VoiceSocketHandlers): VoiceSocket
  /** The HTTP status the address answers with, to say why a connection was refused; null when it cannot be reached. */
  status(url: string, headers: Record<string, string>): Promise<number | null>
  /** Asks the system for the microphone (macOS); false when the person refused it. */
  microphone(): Promise<boolean>
}

export interface VoiceSink { send(event: VoiceEvent): unknown }

/** The engine that keeps a chat provider's key: what the provider is, and where the engine opens a realtime session with it. */
export interface VoiceKeyHolder {
  provider(source: { botId: string; providerId: string }): Promise<{ label: string; baseUrl: string; apiFormat: ProviderView["apiFormat"]; apiKeyConfigured: boolean }>
  realtime(source: { botId: string; providerId: string }, options: { model: string; protocol: VoiceProtocol }): Promise<{ url: string; headers: Record<string, string> }>
}
/** The engine closes with this plus the HTTP status when the provider refused, with this alone when it could not be reached. */
const RELAY_REFUSED = 4_000

export interface VoiceDeps {
  holder?: VoiceKeyHolder
  store: SettingsStore
  keys: BotKeyStore
  secure: SecureInput
  transport?: VoiceTransport
  fetchImpl?: typeof fetch
  connectMs?: number
  /** How long after the person stops speaking the model may take to answer by itself before a waiting result is offered. */
  settleMs?: number
}

const slot = (id: string): string => `voice:${id}`
const invalid = (message: string): AgentApiError => new AgentApiError("invalid_request", message, 0)

function redactSecret(message: string, secret: string): string {
  let out = message
  if (secret !== "") {
    out = out.split(secret).join("[密钥]")
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) out = out.split(encoded).join("[密钥]")
  }
  return out.replace(/\s+/gu, " ").trim().slice(0, 300)
}

interface Call {
  id: string
  owner: unknown
  sink: VoiceSink
  record: VoiceProviderRecord
  model: string
  key: string
  socket: VoiceSocket | null
  opened: boolean
  live: boolean
  transcribe: boolean
  instructions: string
  /** The answer being produced, and the ones the person talked over: nothing more of those is played or shown. */
  response: string | null
  dropped: Set<string>
  speaking: boolean
  /** Questions to the Agent that have no answer yet. */
  asks: Set<string>
  /** A result was handed over and the model has not spoken since. */
  owes: boolean
  geminiTurnSeq: number
  geminiUserSeq: number
  geminiUserText: string
  timers: Set<ReturnType<typeof setTimeout>>
}

export class VoiceService {
  readonly #deps: VoiceDeps
  #call: Call | null = null
  #starting = false
  constructor(deps: VoiceDeps) { this.#deps = deps }

  // ---------------------------------------------------------------- settings

  #records(): VoiceProviderRecord[] { return this.#deps.store.read().voice?.providers ?? [] }

  list(): VoiceSettingsView {
    const saved = this.#deps.store.read().voice
    const providers = (saved?.providers ?? []).map((record): VoiceProviderView => ({ ...record, models: [...record.models], hasKey: record.from !== undefined || this.#deps.keys.has(slot(record.id)) }))
    return { providers, current: saved?.current ?? null }
  }

  #write(providers: readonly VoiceProviderRecord[], current: VoiceDefault | null): VoiceSettingsView {
    const kept = current !== null && providers.some((item) => item.id === current.id && item.models.includes(current.model)) ? current : null
    const first = providers[0]
    const next = kept ?? (first === undefined ? null : { id: first.id, model: first.models[0]! })
    this.#deps.store.update((raw) => {
      if (providers.length === 0) delete raw.voice
      else raw.voice = { providers, current: next }
    })
    return this.list()
  }

  #put(record: VoiceProviderRecord): VoiceSettingsView {
    const records = this.#records()
    const known = records.some((item) => item.id === record.id)
    if (!known && records.length >= VOICE_LIMITS.providers) throw invalid(`最多添加 ${VOICE_LIMITS.providers} 个语音服务商。`)
    return this.#write(known ? records.map((item) => (item.id === record.id ? record : item)) : [...records, record], this.#deps.store.read().voice?.current ?? null)
  }

  async save(input: VoiceProviderInput): Promise<VoiceSaveOutcome> {
    if (input.from !== undefined) return await this.#saveShared(input, input.from)
    const checked = checkVoiceUrl(input.url, input.protocol)
    if (!checked.ok) throw invalid(checked.message)
    const before = input.id === undefined ? undefined : this.#find(input.id)
    const record: VoiceProviderRecord = {
      id: before?.id ?? `v${randomBytes(8).toString("hex")}`, label: input.label.trim(), protocol: input.protocol, url: checked.url,
      models: [...new Set(input.models.map((model) => model.trim()))], voice: input.voice.trim(),
    }
    // A key is only ever sent to the address it was typed for: a provider that moves needs it again.
    // One that uses a chat provider's key has no address of its own: with another one it stops using that key.
    if (before?.from !== undefined && before.url === record.url && before.protocol === record.protocol) return { status: "saved", settings: this.#put({ ...record, from: before.from }) }
    if (before !== undefined && before.from === undefined && new URL(before.url).origin === new URL(record.url).origin) return { status: "saved", settings: this.#put(record) }
    if (before === undefined && this.#records().length >= VOICE_LIMITS.providers) throw invalid(`最多添加 ${VOICE_LIMITS.providers} 个语音服务商。`)
    return this.#askKey(record)
  }

  async #saveShared(input: VoiceProviderInput, source: { botId: string; providerId: string }): Promise<VoiceSaveOutcome> {
    const { holder } = this.#deps
    if (holder === undefined) throw new AgentApiError("unavailable", "语音通话需要桌面应用。", 0)
    const provider = await holder.provider(source)
    const service = servicesOf(provider)?.voice
    if (service === undefined) throw invalid(`「${provider.label}」没有实时语音服务。`)
    if (!provider.apiKeyConfigured) throw invalid(`「${provider.label}」还没有密钥。`)
    const checked = checkVoiceUrl(service.url, service.protocol)
    if (!checked.ok) throw invalid(checked.message)
    const before = input.id === undefined ? undefined : this.#find(input.id)
    this.#put({
      id: before?.id ?? `v${randomBytes(8).toString("hex")}`, label: input.label.trim(), protocol: service.protocol, url: checked.url,
      models: [...new Set(input.models.map((model) => model.trim()))], voice: input.voice.trim(), from: { ...source, label: provider.label },
    })
    if (before !== undefined && before.from === undefined) this.#deps.keys.remove(slot(before.id))
    return { status: "saved", settings: this.list() }
  }

  rotateKey(id: string): VoiceSaveOutcome {
    const { from: _shared, ...record } = this.#find(id)
    return this.#askKey(record)
  }

  async refreshModels(id: string): Promise<VoiceRefreshResult> {
    const record = this.#find(id)
    const key = this.#deps.keys.get(slot(record.id))
    if (key === undefined) throw invalid(`${record.label} 还没有密钥。请在 设置 → 模型 里填写。`)
    const req = modelsListRequest(record.protocol, record.url, key)
    const fetchImpl = this.#deps.fetchImpl ?? fetch
    let response: Response
    try {
      response = await fetchImpl(req.url, { headers: req.headers, signal: AbortSignal.timeout(10_000) })
    } catch (error) {
      const detail = error instanceof Error ? redactSecret(error.message, key) : "网络请求失败"
      throw new AgentApiError("unavailable", `刷新模型列表失败：${detail}`, 0)
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw invalid(`API Key 无效或无权限获取模型列表（HTTP ${response.status}）。`)
      const bodyText = await response.text().catch(() => "")
      const snippet = redactSecret(bodyText, key)
      throw new AgentApiError("unavailable", `获取模型列表失败（HTTP ${response.status}）${snippet === "" ? "。" : `：${snippet}`}`, 0)
    }
    let json: unknown
    try { json = await response.json() } catch { throw new AgentApiError("unavailable", "模型列表响应不是有效的 JSON。", 0) }
    const discovered = extractRealtimeModels(record.protocol, json)
    const merged = [...new Set([...discovered, ...record.models])].slice(0, VOICE_LIMITS.models)
    const settings = this.#put({ ...record, models: merged })
    return { settings, discovered }
  }

  remove(id: string): VoiceSettingsView {
    this.#find(id)
    if (this.#call?.record.id === id) this.#end(this.#call, "这个语音服务商已删除。")
    this.#deps.keys.remove(slot(id))
    return this.#write(this.#records().filter((item) => item.id !== id), this.#deps.store.read().voice?.current ?? null)
  }

  setDefault(current: VoiceDefault): VoiceSettingsView {
    if (!this.#find(current.id).models.includes(current.model)) throw invalid("这个服务商没有这个模型。")
    return this.#write(this.#records(), current)
  }

  #find(id: string): VoiceProviderRecord {
    const record = this.#records().find((item) => item.id === id)
    if (record === undefined) throw new AgentApiError("not_found", "没有这个语音服务商，可能已经删除。", 0)
    return record
  }

  #askKey(record: VoiceProviderRecord): VoiceSaveOutcome {
    const changeId = `voice-${randomBytes(8).toString("hex")}`
    const opened = this.#deps.secure.openVoiceKey({
      id: changeId, label: record.label, host: new URL(record.url).host,
      store: (value) => {
        const key = value.trim()
        if (!/^[\x21-\x7e]{1,1000}$/u.test(key)) throw invalid("密钥里有空格或看不见的字符，请重新复制。")
        this.#deps.keys.set(slot(record.id), key)
        this.#put(record)
      },
    })
    return opened.status === "opened" ? { status: "awaiting_key", changeId } : { status: "busy", message: opened.message }
  }

  // ---------------------------------------------------------------- the call

  /** Whether the chat window may open the microphone now. */
  get active(): boolean { return this.#call !== null }

  async start(owner: unknown, sink: VoiceSink, input: { agentName: string; recap: string }): Promise<VoiceStarted> {
    const transport = this.#deps.transport
    if (transport === undefined) throw new AgentApiError("unavailable", "语音通话需要桌面应用。", 0)
    if (this.#call !== null || this.#starting) throw new AgentApiError("conversation_busy", "已经有一个语音通话了，先挂断它。", 0)
    const { current } = this.list()
    if (current === null) throw invalid("还没有配置实时语音模型。请在 设置 → 模型 里添加。")
    const record = this.#find(current.id)
    const problem = record.from === undefined ? voiceModelProblem(record.url, current.model) : null
    if (problem !== null) throw invalid(problem)
    const key = record.from === undefined ? this.#deps.keys.get(slot(record.id)) : ""
    if (key === undefined) throw invalid(`${record.label} 还没有密钥。请在 设置 → 模型 里填写。`)
    let target = { url: `${record.url}?model=${encodeURIComponent(current.model)}`, headers: { Authorization: `Bearer ${key}` } as Record<string, string> }
    this.#starting = true
    try {
      if (record.from !== undefined) {
        const { from, protocol } = record, { holder } = this.#deps
        if (holder === undefined) throw new AgentApiError("unavailable", "语音通话需要桌面应用。", 0)
        const provider = await holder.provider(from)
        if (!provider.apiKeyConfigured) throw invalid(`「${provider.label}」还没有密钥。请在 设置 → 模型 里填写。`)
        // The provider may have been changed since it was chosen.
        const service = servicesOf(provider)?.voice
        if (service?.protocol !== protocol) throw invalid(`「${provider.label}」现在的地址没有这个语音服务。请在 设置 → 模型 里重新选择。`)
        const moved = voiceModelProblem(service.url, current.model)
        if (moved !== null) throw invalid(moved)
        target = await holder.realtime(from, { model: current.model, protocol })
      }
      if (!await transport.microphone()) throw new AgentApiError("not_granted", "Flybots 不能使用麦克风。请在系统设置的“隐私与安全性 → 麦克风”里打开 Flybots，再试一次。", 0)
    } finally { this.#starting = false }
    const call: Call = {
      id: randomBytes(12).toString("hex"), owner, sink, record, model: current.model, key, socket: null, opened: false, live: false, transcribe: true,
      instructions: voiceInstructions(input.agentName, input.recap), response: null, dropped: new Set(), speaking: false, asks: new Set(), owes: false,
      geminiTurnSeq: 0, geminiUserSeq: 0, geminiUserText: "", timers: new Set(),
    }
    this.#call = call
    this.#later(call, this.#deps.connectMs ?? 20_000, () => { if (!call.live) this.#end(call, `连接 ${record.label} 超时。请检查网络和接口地址。`) })
    const isGemini = record.protocol === "gemini"
    const { url, headers } = record.from !== undefined
      ? target
      : isGemini
        ? { url: `${record.url}?key=${encodeURIComponent(key)}`, headers: {} as Record<string, string> }
        : target
    try {
      call.socket = transport.connect(url, headers, {
        open: () => { call.opened = true; if (call.record.protocol === "gemini") this.#configure(call) },
        message: (text) => { if (this.#call === call) this.#receive(call, text) },
        closed: (code, reason) => { void this.#closed(call, url, headers, code, reason) },
      })
    } catch {
      this.#call = null
      this.#clear(call)
      throw new AgentApiError("unavailable", `连不上 ${record.label}。请检查接口地址。`, 0)
    }
    return { callId: call.id, model: call.model, provider: record.label, inputRate: inputRateOf(record.protocol), outputRate: VOICE_OUTPUT_RATE }
  }

  audio(owner: unknown, callId: string, pcm: string): void {
    const call = this.#mine(owner, callId)
    if (!call?.live) return
    if (call.record.protocol === "gemini") this.#send(call, geminiAudio(pcm))
    else this.#send(call, { type: "input_audio_buffer.append", audio: pcm })
  }

  /** How much of an answer was played before the person talked over it, so that the model knows what was heard. */
  played(owner: unknown, callId: string, itemId: string, ms: number): void {
    const call = this.#mine(owner, callId)
    if (call?.live && call.record.protocol === "openai") this.#send(call, { type: "conversation.item.truncate", item_id: itemId, content_index: 0, audio_end_ms: ms })
  }

  answer(owner: unknown, callId: string, askId: string, text: string): void {
    const call = this.#mine(owner, callId)
    if (call === null || !call.asks.delete(askId)) return
    if (call.record.protocol === "gemini") {
      this.#send(call, geminiToolResponse(askId, text))
      return
    }
    this.#send(call, { type: "conversation.item.create", item: { type: "function_call_output", call_id: askId, output: text } })
    call.owes = true
    this.#offer(call)
  }

  stop(owner: unknown, callId: string): void {
    const call = this.#mine(owner, callId)
    if (call !== null) this.#end(call, null)
  }

  /** The window closed or loaded another page. */
  detach(owner: unknown): void { if (this.#call !== null && this.#call.owner === owner) this.#end(this.#call, null) }
  close(): void { if (this.#call !== null) this.#end(this.#call, null) }

  #mine(owner: unknown, callId: string): Call | null { return this.#call !== null && this.#call.id === callId && this.#call.owner === owner ? this.#call : null }
  #send(call: Call, event: Record<string, unknown>): void { call.socket?.send(JSON.stringify(event)) }

  #later(call: Call, ms: number, run: () => void): void {
    const timer = setTimeout(() => { call.timers.delete(timer); if (this.#call === call) run() }, ms)
    call.timers.add(timer)
  }
  #clear(call: Call): void { for (const timer of call.timers) clearTimeout(timer); call.timers.clear() }

  #configure(call: Call): void {
    this.#send(call, sessionUpdate({ protocol: call.record.protocol, model: call.model, voice: call.record.voice, instructions: call.instructions, transcribe: call.transcribe }))
  }

  /** Has the model say a result, unless it or the person is speaking: then its next answer covers it. */
  #offer(call: Call): void {
    if (call.record.protocol === "gemini") return
    if (!call.owes || call.response !== null || call.speaking) return
    call.owes = false
    this.#send(call, { type: "response.create" })
  }

  #flushGeminiUser(call: Call, emit: (event: VoiceEvent extends infer E ? E extends VoiceEvent ? Omit<E, "callId"> : never : never) => void): void {
    if (call.geminiUserText === "") return
    emit({ type: "heard", id: `g-u-${call.geminiUserSeq}`, text: call.geminiUserText.trim(), final: true })
    call.geminiUserText = ""
  }

  #receive(call: Call, text: string): void {
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return }
    const signals = readServerEvents(raw, call.record.protocol)
    const emit = (event: VoiceEvent extends infer E ? E extends VoiceEvent ? Omit<E, "callId"> : never : never): void => { call.sink.send({ callId: call.id, ...event } as VoiceEvent) }
    for (const signal of signals) {
      if (this.#call !== call) return
      switch (signal.kind) {
        case "created": this.#configure(call); break
        case "ready": if (!call.live) { call.live = true; emit({ type: "live" }) } break
        case "speech_started":
          call.speaking = true
          if (call.response !== null) {
            call.dropped.add(call.response)
            if (call.record.protocol === "qwen") this.#send(call, { type: "response.cancel" })
          }
          emit({ type: "interrupt" })
          if (signal.itemId !== "") emit({ type: "heard", id: signal.itemId, text: "", final: false })
          break
        case "speech_stopped":
          call.speaking = false
          this.#later(call, this.#deps.settleMs ?? 3_000, () => this.#offer(call))
          break
        case "heard": emit({ type: "heard", id: signal.itemId, text: signal.text, final: true }); break
        case "response_started": call.response = signal.responseId; call.owes = false; break
        case "response_done":
          if (call.response === signal.responseId) call.response = null
          call.dropped.delete(signal.responseId)
          if (signal.error !== null) emit({ type: "notice", message: `这一句没有说完：${this.#clean(call, signal.error)}` })
          this.#offer(call)
          break
        case "gemini_interrupted":
          this.#flushGeminiUser(call, emit)
          call.geminiTurnSeq += 1
          emit({ type: "interrupt" })
          break
        case "gemini_heard_delta":
          if (call.geminiUserText === "") call.geminiUserSeq += 1
          call.geminiUserText += signal.text
          emit({ type: "heard", id: `g-u-${call.geminiUserSeq}`, text: call.geminiUserText, final: false })
          break
        case "gemini_turn_complete":
          this.#flushGeminiUser(call, emit)
          call.geminiTurnSeq += 1
          break
        case "gemini_tool_cancel":
          for (const id of signal.ids) call.asks.delete(id)
          break
        case "audio":
          if (call.record.protocol === "gemini") {
            this.#flushGeminiUser(call, emit)
            emit({ type: "audio", id: `g-a-${call.geminiTurnSeq}`, pcm: signal.pcm })
          } else if (!call.dropped.has(signal.responseId)) {
            emit({ type: "audio", id: signal.itemId, pcm: signal.pcm })
          }
          break
        case "spoken":
          if (call.record.protocol === "gemini") {
            this.#flushGeminiUser(call, emit)
            emit({ type: "spoken", id: `g-a-${call.geminiTurnSeq}`, delta: signal.delta })
          } else if (!call.dropped.has(signal.responseId)) {
            emit({ type: "spoken", id: signal.itemId, delta: signal.delta })
          }
          break
        case "ask":
          if (signal.callId === "" || call.asks.has(signal.callId)) break
          call.asks.add(signal.callId)
          if (signal.message === "") this.answer(call.owner, call.id, signal.callId, "没有收到要办的事。请再问用户一次。")
          else emit({ type: "ask", askId: signal.callId, text: signal.message })
          break
        case "error": {
          if (!call.live) {
            // A server that does not know this transcription model still makes the call; only the person's own words are not written down.
            if (call.record.protocol !== "gemini" && call.transcribe && /transcription/iu.test(`${signal.param} ${signal.message}`)) { call.transcribe = false; this.#configure(call); break }
            this.#end(call, `${call.record.label} 没有接受这次通话：${this.#clean(call, signal.message || signal.code)}`)
            return
          }
          // Both sides can end an answer at the same moment; nothing is wrong then.
          if (/cancel|truncat|active_response|active response/iu.test(`${signal.code} ${signal.message}`)) break
          emit({ type: "notice", message: this.#clean(call, signal.message || signal.code) })
        }
      }
    }
  }

  /** The provider's own sentence, short and without the key, should it quote it. */
  #clean(call: Call, message: string): string { return redactSecret(message, call.key) }

  async #closed(call: Call, url: string, headers: Record<string, string>, code: number, reason: string): Promise<void> {
    if (this.#call !== call) return
    const { label } = call.record
    if (call.live) { this.#end(call, `${label} 结束了通话${reason === "" ? `（${code}）` : `：${this.#clean(call, reason)}`}。`); return }
    if (reason !== "") { this.#end(call, `${label} 没有接受这次通话：${this.#clean(call, reason)}`); return }
    const relayed = call.record.from !== undefined && code >= RELAY_REFUSED && code < RELAY_REFUSED + 600
    if (relayed) call.opened = false
    const status = relayed ? code - RELAY_REFUSED : call.opened ? null : await this.#deps.transport!.status(url.replace(/^ws/u, "http"), headers).catch(() => null)
    if (this.#call !== call) return
    this.#end(call, status === 401 || status === 403 ? `${label} 没有接受密钥（${status}）。请检查密钥，以及它能不能用 ${call.model}。`
      : status === 404 ? `${label} 的这个地址没有实时语音接口（404）。请检查接口地址和模型名称。`
      : status === 429 ? `${label} 说请求太多或额度用完了（429）。`
      : call.opened ? `${label} 关闭了连接（${code}）。请检查模型 ${call.model} 是否可用。`
      : `连不上 ${label}。请检查网络、代理和接口地址。`)
  }

  #end(call: Call, reason: string | null): void {
    if (this.#call !== call) return
    this.#call = null
    this.#clear(call)
    try { call.socket?.close() } catch { /* already closed */ }
    call.sink.send({ callId: call.id, type: "ended", reason })
  }
}
