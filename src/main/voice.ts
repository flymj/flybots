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
import {
  VoiceSession, VoiceModelsError, discoverVoiceModels, redactSecret,
  type VoiceSocket, type VoiceSocketHandlers,
} from "../../vendor/flyvoice/typescript/index.ts"

export type { VoiceSocket, VoiceSocketHandlers }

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

function relayFailure(label: string, model: string, status: number): string {
  if (status === 401 || status === 403) return `${label} 没有接受密钥（${status}）。请检查密钥，以及它能不能用 ${model}。`
  if (status === 404) return `${label} 的这个地址没有实时语音接口（404）。请检查接口地址和模型名称。`
  if (status === 429) return `${label} 说请求太多或额度用完了（429）。`
  return `连不上 ${label}。请检查网络、代理和接口地址。`
}

export interface VoiceDeps {
  holder?: VoiceKeyHolder
  store: SettingsStore
  keys: BotKeyStore
  secure: SecureInput
  transport?: VoiceTransport
  fetchImpl?: typeof fetch
  connectMs?: number
  /** Briefly let a new VAD response settle before offering queued audio. */
  settleMs?: number
}

const slot = (id: string): string => `voice:${id}`
const invalid = (message: string): AgentApiError => new AgentApiError("invalid_request", message, 0)

interface Call {
  owner: unknown
  providerId: string
  session: VoiceSession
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
    let discovered: string[]
    try {
      discovered = await discoverVoiceModels({
        protocol: record.protocol, url: record.url, apiKey: key, fetchImpl: this.#deps.fetchImpl ?? fetch,
      })
    } catch (error) {
      if (!(error instanceof VoiceModelsError)) throw error
      if (error.status === 401 || error.status === 403) throw invalid(error.message)
      throw new AgentApiError("unavailable", error.message, 0)
    }
    const merged = [...new Set([...discovered, ...record.models])].slice(0, VOICE_LIMITS.models)
    const settings = this.#put({ ...record, models: merged })
    return { settings, discovered }
  }

  remove(id: string): VoiceSettingsView {
    this.#find(id)
    if (this.#call?.providerId === id) this.#call.session.close("这个语音服务商已删除。")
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
    const callId = randomBytes(12).toString("hex")
    // With a shared key FlyVoice sees only a per-call handle. The engine
    // supplies the entire handshake and never gives us the provider key.
    const key = record.from === undefined ? this.#deps.keys.get(slot(record.id)) : callId
    if (key === undefined) throw invalid(`${record.label} 还没有密钥。请在 设置 → 模型 里填写。`)
    let relay: Awaited<ReturnType<VoiceKeyHolder["realtime"]>> | undefined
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
        relay = await holder.realtime(from, { model: current.model, protocol })
        if (!relay?.url) throw invalid("提供语音密钥的引擎没有返回可用的连接地址。")
      }
      if (!await transport.microphone()) throw new AgentApiError("not_granted", "Flybots 不能使用麦克风。请在系统设置的“隐私与安全性 → 麦克风”里打开 Flybots，再试一次。", 0)
    } finally { this.#starting = false }
    const target = relay
    const token = (target?.headers.authorization ?? target?.headers.Authorization ?? "").replace(/^Bearer /iu, "")
    const session: VoiceSession = new VoiceSession({
      callId,
      protocol: record.protocol, label: record.label, url: record.url, model: current.model, voice: record.voice,
      agentName: input.agentName, recap: input.recap, apiKey: key,
      connect: (url, headers, handlers) => {
        if (!target) return transport.connect(url, headers, handlers)
        return transport.connect(target.url, target.headers, {
          ...handlers,
          closed(code, reason) {
            if (!session.live && !reason && code >= RELAY_REFUSED && code < RELAY_REFUSED + 600) {
              session.close(relayFailure(record.label, current.model, code - RELAY_REFUSED))
            } else handlers.closed(code, reason)
          },
        })
      },
      status: (url, headers) => target
        ? transport.status(target.url.replace(/^ws/u, "http"), target.headers)
        : transport.status(url, headers),
      ...(this.#deps.connectMs === undefined ? {} : { connectMs: this.#deps.connectMs }),
      ...(this.#deps.settleMs === undefined ? {} : { settleMs: this.#deps.settleMs }),
      emit: event => {
        if (this.#call?.session !== session) return
        if (event.type === "ended") this.#call = null
        if (token && event.type === "ended" && event.reason) sink.send({ ...event, reason: redactSecret(event.reason, token) })
        else if (token && event.type === "notice") sink.send({ ...event, message: redactSecret(event.message, token) })
        else sink.send(event)
      },
    })
    this.#call = { owner, providerId: record.id, session }
    try {
      return { ...session.start(), model: current.model, provider: record.label }
    } catch {
      if (this.#call?.session === session) this.#call = null
      throw new AgentApiError("unavailable", `连不上 ${record.label}。请检查接口地址。`, 0)
    }
  }

  audio(owner: unknown, callId: string, pcm: string): void {
    this.#mine(owner, callId)?.audio(pcm)
  }

  played(owner: unknown, callId: string, itemId: string, ms: number): void {
    this.#mine(owner, callId)?.played(itemId, ms)
  }

  answer(owner: unknown, callId: string, askId: string, text: string): void {
    this.#mine(owner, callId)?.answer(askId, text)
  }

  stop(owner: unknown, callId: string): void { this.#mine(owner, callId)?.close() }

  /** The window closed or loaded another page. */
  detach(owner: unknown): void { if (this.#call && this.#call.owner === owner) this.#call.session.close() }
  close(): void { this.#call?.session.close() }

  #mine(owner: unknown, callId: string): VoiceSession | null {
    const call = this.#call
    return call && call.session.callId === callId && call.owner === owner ? call.session : null
  }
}
