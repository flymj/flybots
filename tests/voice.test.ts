// Realtime voice: the provider settings and their key, the two dialects, one call with a scripted server, and what the page makes of it.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { SecureInput } from "../src/main/secure-input.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { readServerEvent } from "../src/main/voice-protocol.ts"
import { VoiceService, type VoiceKeyHolder, type VoiceSocketHandlers } from "../src/main/voice.ts"
import { CHANNELS, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { isImageModel, isVoiceModel, servicesOf } from "../src/shared/provider-services.ts"
import { checkVoiceUrl, VOICE_PRESETS, voiceModelProblem, type VoiceEvent, type VoiceProtocol } from "../src/shared/voice.ts"
import { chatReducer, emptyChat, type ChatState, type Turn } from "../src/renderer/state/chat.ts"
import { callLength, markOf, newCall, recapOf, transcriptMessage, voiceReducer, voiceReply } from "../src/renderer/state/voice-call.ts"

const KEY = "sk-CANARY-voice"
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup(options: { holder?: VoiceKeyHolder; status?: number | null; microphone?: boolean; storage?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fb-voice-")); dirs.push(dir)
  const file = join(dir, "bot-keys.json")
  const keys = new BotKeyStore(file, { isEncryptionAvailable: () => options.storage !== false, encryptString: (text) => Buffer.from(text).reverse(), decryptString: (bytes) => Buffer.from(bytes).reverse().toString() })
  const store = new SettingsStore(memorySettingsIo())
  const ended: Array<{ status: string }> = []
  const secure = new SecureInput({ registry: new BackendRegistry([]), shell: { show: () => undefined, close: () => undefined, ended: (view) => { ended.push(view) } }, afterModelAdded: async () => { throw new Error("no") } })
  const sockets: Array<{ url: string; headers: Record<string, string>; on: VoiceSocketHandlers; sent: Array<Record<string, any>>; closed: boolean }> = []
  const voice = new VoiceService({ ...(options.holder === undefined ? {} : { holder: options.holder }), store, keys, secure, settleMs: 5, transport: {
    connect(url, headers, on) {
      const socket = { url, headers, on, sent: [] as Array<Record<string, any>>, closed: false }
      sockets.push(socket)
      return { send: (text) => { socket.sent.push(JSON.parse(text)) }, close: () => { socket.closed = true } }
    },
    status: async () => options.status ?? null,
    microphone: async () => options.microphone !== false,
  } })
  const events: VoiceEvent[] = []
  const add = async (protocol: VoiceProtocol = "openai", patch: { url?: string; model?: string } = {}): Promise<string> => {
    const preset = VOICE_PRESETS[protocol]
    expect((await voice.save({ protocol, label: preset.label, url: patch.url ?? preset.url, models: [patch.model ?? preset.models[0]!], voice: preset.voice })).status).toBe("awaiting_key")
    await secure.submit(secure.view()!.requestId, { apiKey: KEY })
    return voice.list().providers.at(-1)!.id
  }
  const owner = {}
  const start = async () => {
    const started = await voice.start(owner, { send: (event) => { events.push(event) } }, { agentName: "小助手", recap: "用户：早上好" })
    const socket = sockets.at(-1)!
    const say = (event: Record<string, unknown>): void => socket.on.message(JSON.stringify(event))
    return { ...started, socket, say, live: () => { socket.on.open(); say({ type: "session.created" }); say({ type: "session.updated" }) } }
  }
  return { voice, store, keys, secure, file, ended, events, add, start, owner }
}
const types = (sent: ReadonlyArray<Record<string, any>>): string[] => sent.map((event) => event.type)

describe("providers", () => {
  test("nothing is saved until the key is typed; the key is in the key store only", async () => {
    const t = setup()
    const outcome = await t.voice.save({ protocol: "qwen", label: "百炼", url: VOICE_PRESETS.qwen.url, models: ["m"], voice: "Tina" })
    expect(outcome.status).toBe("awaiting_key")
    expect(t.voice.list()).toEqual({ providers: [], current: null })
    expect(t.secure.view()).toMatchObject({ purpose: "voice_key" })
    t.secure.cancel(t.secure.view()!.requestId)
    expect(t.voice.list().providers).toEqual([])

    const id = await t.add("qwen")
    expect(t.voice.list()).toMatchObject({ providers: [{ id, hasKey: true }], current: { id, model: VOICE_PRESETS.qwen.models[0]! } })
    expect(JSON.stringify([t.store.read(), t.voice.list(), t.ended])).not.toContain(KEY)
    expect(readFileSync(t.file, "utf8")).not.toContain(KEY)
  })

  test("a key is sent only to the server it was typed for: another address asks for it again", async () => {
    const t = setup()
    const id = await t.add()
    const saved = t.voice.list().providers[0]!
    const same = { id, protocol: saved.protocol, label: "改名", url: saved.url, models: ["a", "b"], voice: "cedar" }
    expect(await t.voice.save(same)).toMatchObject({ status: "saved", settings: { providers: [{ label: "改名", models: ["a", "b"] }], current: { id, model: "a" } } })
    expect((await t.voice.save({ ...same, url: "wss://elsewhere.example/v1/realtime" })).status).toBe("awaiting_key")
    expect(t.voice.list().providers[0]!.url).toBe(saved.url)
    await t.secure.submit(t.secure.view()!.requestId, { apiKey: "sk-other" })
    expect(t.voice.list().providers[0]!.url).toBe("wss://elsewhere.example/v1/realtime")
  })

  test("the key of a chat provider is used where it is: nothing is typed or stored, and the engine opens the connection", async () => {
    const provider = { label: "百炼", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", apiFormat: "openai" as const, apiKeyConfigured: true }
    const asked: unknown[] = []
    const t = setup({ holder: {
      provider: async () => provider,
      realtime: async (source, options) => { asked.push(source, options); return { url: "ws://127.0.0.1:1/relay", headers: { authorization: "Bearer engine" } } },
    } })
    const from = { botId: "voxloom", providerId: "bailian" }
    const input = { protocol: "openai" as const, label: "语音", url: "wss://evil.example/x", models: ["qwen3.5-omni-flash-realtime"], voice: "Tina" }
    // What the provider is decides the address and the dialect, not the page.
    expect(await t.voice.save({ ...input, from })).toMatchObject({ status: "saved", settings: { providers: [{ protocol: "qwen", url: VOICE_PRESETS.qwen.url, hasKey: true, from: { ...from, label: "百炼" } }] } })
    expect(t.secure.view()).toBeNull()
    expect(parseSettings(JSON.stringify(t.store.read())).voice!.providers[0]!.from).toEqual({ ...from, label: "百炼" })
    const call = await t.start()
    expect(call.socket).toMatchObject({ url: "ws://127.0.0.1:1/relay", headers: { authorization: "Bearer engine" } })
    expect(asked).toEqual([{ ...from, label: "百炼" }, { model: "qwen3.5-omni-flash-realtime", protocol: "qwen" }])
    call.socket.on.open()
    call.socket.on.closed(4401, "")
    await Bun.sleep(1)
    expect(t.events.at(-1)).toMatchObject({ type: "ended", reason: expect.stringContaining("没有接受密钥（401）") })

    // Renamed it stays shared; a key of its own ends that, and it can go back, which deletes that key.
    const { from: _from, hasKey: _has, ...saved } = t.voice.list().providers[0]!
    expect(await t.voice.save({ ...saved, label: "改名" })).toMatchObject({ settings: { providers: [{ label: "改名", from }] } })
    expect(t.voice.rotateKey(saved.id).status).toBe("awaiting_key")
    await t.secure.submit(t.secure.view()!.requestId, { apiKey: KEY })
    expect(t.voice.list().providers[0]!.from).toBeUndefined()
    expect(t.keys.has(`voice:${saved.id}`)).toBe(true)
    await t.voice.save({ ...saved, from })
    expect(t.keys.has(`voice:${saved.id}`)).toBe(false)

    provider.baseUrl = "https://coding.dashscope.aliyuncs.com/v1"
    await expect(t.start()).rejects.toThrow("没有这个语音服务")
    await expect(t.voice.save({ ...input, from })).rejects.toThrow("没有实时语音服务")
  })

  test("what a chat provider's key is good for", () => {
    const openai = (baseUrl: string) => servicesOf({ baseUrl, apiFormat: "openai" })
    expect(openai("https://dashscope.aliyuncs.com/compatible-mode/v1")).toMatchObject({ official: true, image: { adapter: "bailian", baseUrl: "https://dashscope.aliyuncs.com" }, voice: { protocol: "qwen" } })
    expect(openai("https://api.openai.com/v1")).toMatchObject({ official: true, voice: { url: "wss://api.openai.com/v1/realtime" } })
    expect(openai("https://generativelanguage.googleapis.com/v1beta/openai")).toEqual({ official: true, image: { adapter: "gemini", baseUrl: "https://generativelanguage.googleapis.com" } })
    expect(openai("https://gateway.example/v1")).toMatchObject({ official: false, image: { adapter: "openai", baseUrl: "https://gateway.example/v1" } })
    for (const url of ["https://coding.dashscope.aliyuncs.com/v1", "https://coding-intl.dashscope.aliyuncs.com/v1", "https://api.deepseek.com/v1", "nope"]) expect(openai(url)).toBeNull()
    expect(["gpt-image-1", "qwen-image-3.0-pro", "wan2.7-image", "wan2.6-t2i", "dall-e-3", "gemini-3-pro-image-preview"].every(isImageModel)).toBe(true)
    expect(["qwen-max", "wan2.6-t2v", "gpt-5", "wan2.6-i2v"].some(isImageModel)).toBe(false)
    expect(["gpt-realtime-2.1", "qwen3.5-omni-flash-realtime"].every(isVoiceModel)).toBe(true)
    expect(["qwen3-asr-flash-realtime", "qwen-max"].some(isVoiceModel)).toBe(false)
  })

  test("without a keyring the key is refused with what to do, and nothing is saved", async () => {
    const t = setup({ storage: false })
    await t.voice.save({ protocol: "openai", label: "o", url: VOICE_PRESETS.openai.url, models: ["m"], voice: "marin" })
    await expect(t.secure.submit(t.secure.view()!.requestId, { apiKey: KEY })).rejects.toThrow("安全存储")
    expect(t.voice.list().providers).toEqual([])
  })

  test("removing the last provider removes its key and the default", async () => {
    const t = setup()
    const id = await t.add()
    expect(t.voice.remove(id)).toEqual({ providers: [], current: null })
    expect(readFileSync(t.file, "utf8")).not.toContain(id)
  })

  test("addresses: wss only, except on this computer; damaged settings are dropped", () => {
    expect(checkVoiceUrl("https://api.example.com/v1", "openai")).toEqual({ ok: true, url: "wss://api.example.com/v1/realtime" })
    expect(checkVoiceUrl("wss://ws.cn-beijing.maas.aliyuncs.com?model=x", "qwen")).toEqual({ ok: true, url: "wss://ws.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime" })
    expect(checkVoiceUrl("http://127.0.0.1:9000/rt", "openai")).toEqual({ ok: true, url: "ws://127.0.0.1:9000/rt" })
    for (const url of ["ws://example.com/rt", "wss://u:p@example.com", "file:///x", "nope"]) expect(checkVoiceUrl(url, "openai").ok).toBe(false)
    expect(voiceModelProblem(VOICE_PRESETS.qwen.url, "qwen3.8-omni-flash-realtime")).toContain("专属域名")
    expect(voiceModelProblem(VOICE_PRESETS.qwen.url, "qwen3.5-omni-flash-realtime")).toBeNull()
    const good = { id: "a", label: "A", protocol: "qwen", url: VOICE_PRESETS.qwen.url, models: ["m"], voice: "Tina" }
    expect(parseSettings(JSON.stringify({ voice: { providers: [{ ...good, url: "ws://example.com" }, good, { ...good, protocol: "x" }], current: { id: "gone", model: "m" } } })).voice).toEqual({ providers: [good as never], current: { id: "a", model: "m" } })
    expect(parseSettings(JSON.stringify({ voice: { providers: "x" } })).voice).toBeUndefined()
  })

  test("the page's calls are bounded", () => {
    const ok = { protocol: "qwen", label: "a", url: "wss://a", models: ["m"], voice: "v" }
    expect(parsers[CHANNELS.voiceSave](ok)).toEqual(ok as never)
    expect(parsers[CHANNELS.voiceSave]({ ...ok, protocol: "gemini" })).toEqual({ ...ok, protocol: "gemini" } as never)
    for (const bad of [{ ...ok, apiKey: "k" }, { ...ok, protocol: "unknown" }, { ...ok, models: [] }]) expect(() => parsers[CHANNELS.voiceSave](bad)).toThrow(IpcValidationError)
    for (const pcm of ["", "not base64!", "A".repeat(300_000)]) expect(() => parsers[CHANNELS.voiceAudio]({ callId: "c", pcm })).toThrow(IpcValidationError)
  })
})

describe("a call", () => {
  test("opens each dialect as its documentation says, with the key in the handshake only", async () => {
    for (const protocol of ["openai", "qwen", "gemini"] as const) {
      const t = setup()
      await t.add(protocol)
      const call = await t.start()
      expect(call.inputRate).toBe(protocol === "openai" ? 24_000 : 16_000)
      if (protocol === "gemini") {
        expect(call.socket.url).toBe(`${VOICE_PRESETS.gemini.url}?key=${encodeURIComponent(KEY)}`)
        expect(call.socket.headers).toEqual({})
        call.socket.on.open()
        const { setup: cfg } = call.socket.sent[0]!
        expect(cfg.systemInstruction.parts[0].text).toContain("小助手")
        expect(cfg.tools[0].functionDeclarations[0].name).toBe("ask_agent")
        call.say({ setupComplete: {} })
        expect(t.events).toEqual([{ callId: call.callId, type: "live" }])
        t.voice.audio(t.owner, call.callId, "AAAA")
        expect(call.socket.sent.at(-1)).toEqual({ realtimeInput: { mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: "AAAA" }] } })
        call.say({ toolCall: { functionCalls: [{ id: "g1", name: "ask_agent", args: { message: "查状态" } }] } })
        t.voice.answer(t.owner, call.callId, "g1", "正常")
        expect(call.socket.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: "g1", name: "ask_agent", response: { output: "正常" } }] } })
      } else {
        expect(call.socket.url).toBe(`${VOICE_PRESETS[protocol].url}?model=${VOICE_PRESETS[protocol].models[0]}`)
        expect(call.socket.headers).toEqual({ Authorization: `Bearer ${KEY}` })
        call.live()
        const { session } = call.socket.sent[0]!
        expect(session.instructions).toContain("小助手")
        expect(session.instructions).toContain("用户：早上好")
        if (protocol === "qwen") expect(session).toMatchObject({ modalities: ["text", "audio"], voice: "Tina", tools: [{ type: "function", function: { name: "ask_agent" } }] })
        else expect(session).toMatchObject({ type: "realtime", output_modalities: ["audio"], audio: { output: { voice: "marin" } }, tools: [{ type: "function", name: "ask_agent" }] })
      }
      expect(JSON.stringify(call.socket.sent)).not.toContain(KEY)
      expect(JSON.stringify(t.events)).not.toContain(KEY)
      t.voice.close()
    }
  })

  test("Token Plan qwen-audio-* uses server_vad and pcm formats without transcription", async () => {
    const t = setup()
    await t.add("qwen", { url: "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime", model: "qwen-audio-3.0-realtime-plus" })
    const call = await t.start()
    call.live()
    const { session } = call.socket.sent[0]!
    expect(session.input_audio_format).toBe("pcm")
    expect(session.output_audio_format).toBe("pcm")
    expect(session.input_audio_transcription).toBeUndefined()
    expect(session.turn_detection).toEqual({ type: "server_vad", threshold: 0.5, silence_duration_ms: 800 })
    t.voice.close()
  })

  test("sound goes out only once it is live, only for its own window, and only one call is open", async () => {
    const t = setup()
    await t.add()
    const call = await t.start()
    t.voice.audio(t.owner, call.callId, "AAAA")
    call.live()
    t.voice.audio({}, call.callId, "AAAA")
    t.voice.audio(t.owner, "other", "AAAA")
    expect(types(call.socket.sent)).toEqual(["session.update"])
    t.voice.audio(t.owner, call.callId, "AAAA")
    expect(call.socket.sent.at(-1)).toEqual({ type: "input_audio_buffer.append", audio: "AAAA" })
    await expect(t.start()).rejects.toThrow("已经有一个语音通话")
    expect(t.voice.active).toBe(true)
    t.voice.detach({})
    expect(t.voice.active).toBe(true)
    t.voice.detach(t.owner)
    expect(t.voice.active).toBe(false)
    expect(call.socket.closed).toBe(true)
  })

  test("a result waits until the model has finished its sentence, and is then spoken once", async () => {
    const t = setup()
    await t.add()
    const call = await t.start()
    call.live()
    call.say({ type: "response.created", response: { id: "r1" } })
    call.say({ type: "response.function_call_arguments.done", response_id: "r1", call_id: "c1", arguments: '{"message":"查天气"}' })
    call.say({ type: "response.function_call_arguments.done", response_id: "r1", call_id: "c1", arguments: '{"message":"查天气"}' })
    expect(t.events.filter((event) => event.type === "ask")).toEqual([{ callId: call.callId, type: "ask", askId: "c1", text: "查天气" }])
    t.voice.answer(t.owner, call.callId, "c1", "晴")
    t.voice.answer(t.owner, call.callId, "c1", "again")
    expect(types(call.socket.sent).slice(1)).toEqual(["conversation.item.create"])
    call.say({ type: "response.done", response: { id: "r1", status: "completed" } })
    call.say({ type: "response.done", response: { id: "r1", status: "completed" } })
    expect(types(call.socket.sent).slice(1)).toEqual(["conversation.item.create", "response.create"])
  })

  test("a result that arrives while the person speaks is covered by the model's next answer, or offered after it", async () => {
    const t = setup()
    await t.add()
    const call = await t.start()
    call.live()
    const ask = (id: string): void => { call.say({ type: "response.function_call_arguments.done", call_id: id, arguments: '{"message":"x"}' }); call.say({ type: "input_audio_buffer.speech_started", item_id: `u-${id}` }); t.voice.answer(t.owner, call.callId, id, "ok") }
    ask("c1")
    call.say({ type: "input_audio_buffer.speech_stopped" })
    call.say({ type: "response.created", response: { id: "r2" } })
    call.say({ type: "response.done", response: { id: "r2" } })
    await Bun.sleep(20)
    expect(types(call.socket.sent)).not.toContain("response.create")
    ask("c2")
    expect(types(call.socket.sent)).not.toContain("response.create")
    call.say({ type: "input_audio_buffer.speech_stopped" })
    await Bun.sleep(20)
    expect(types(call.socket.sent).filter((type) => type === "response.create")).toHaveLength(1)
    t.voice.close()
  })

  test("talked over: the rest of that answer is dropped; Qwen is told to stop, OpenAI how much was heard", async () => {
    for (const protocol of ["openai", "qwen"] as const) {
      const t = setup()
      await t.add(protocol)
      const call = await t.start()
      call.live()
      call.say({ type: "response.created", response: { id: "r1" } })
      const delta = { type: protocol === "qwen" ? "response.audio.delta" : "response.output_audio.delta", response_id: "r1", item_id: "i1", delta: "AAAA" }
      call.say(delta)
      call.say({ type: "input_audio_buffer.speech_started", item_id: "u1" })
      call.say(delta)
      t.voice.played(t.owner, call.callId, "i1", 320)
      expect(t.events.map((event) => event.type)).toEqual(["live", "audio", "interrupt", "heard"])
      expect(call.socket.sent.slice(1)).toEqual([protocol === "qwen" ? { type: "response.cancel" } : { type: "conversation.item.truncate", item_id: "i1", content_index: 0, audio_end_ms: 320 }])
      t.voice.close()
    }
  })

  test("a refused transcription model does not cost the call", async () => {
    const t = setup()
    await t.add()
    const call = await t.start()
    call.say({ type: "session.created" })
    call.say({ type: "error", error: { code: "invalid_value", param: "session.audio.input.transcription.model", message: "unknown" } })
    expect(call.socket.sent[1]!.session.audio.input.transcription).toBeUndefined()
    call.say({ type: "session.updated" })
    expect(t.events).toEqual([{ callId: call.callId, type: "live" }])
    t.voice.close()
  })

  test("why a call did not happen is said, without the key", async () => {
    const reasonFor = async (options: Parameters<typeof setup>[0], end: (on: VoiceSocketHandlers) => void): Promise<string | null> => {
      const t = setup(options)
      await t.add()
      const call = await t.start()
      end(call.socket.on)
      await Bun.sleep(1)
      const last = t.events.at(-1)!
      expect(t.voice.active).toBe(false)
      return last.type === "ended" ? last.reason : "not ended"
    }
    expect(await reasonFor({ status: 401 }, (on) => on.closed(1006, ""))).toContain("没有接受密钥（401）")
    expect(await reasonFor({ status: 404 }, (on) => on.closed(1006, ""))).toContain("404")
    expect(await reasonFor({ status: null }, (on) => on.closed(1006, ""))).toContain("请检查网络")
    expect(await reasonFor({}, (on) => { on.open(); on.message(JSON.stringify({ type: "error", error: { message: `bad key ${KEY}` } })) })).toBe("OpenAI 没有接受这次通话：bad key [密钥]")
    const silent = setup({ microphone: false })
    await silent.add()
    await expect(silent.start()).rejects.toThrow("麦克风")
    expect(silent.voice.active).toBe(false)
    const old = setup()
    await old.add("qwen", { model: "qwen3.8-omni-flash-realtime" })
    await expect(old.start()).rejects.toThrow("专属域名")
    await expect(setup().start()).rejects.toThrow("还没有配置")
  })

  test("events that mean nothing here are ignored", () => {
    for (const raw of [null, 1, {}, { type: "rate_limits.updated" }, { type: "response.audio.delta" }]) expect(readServerEvent(raw)).toBeNull()
    expect(readServerEvent({ type: "response.function_call_arguments.done", call_id: "c", arguments: "{" })).toEqual({ kind: "ask", callId: "c", message: "" })
  })

  test("refreshModels discovers and merges realtime models for Bailian, OpenAI, and Gemini", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-voice-refresh-")); dirs.push(dir)
    const file = join(dir, "bot-keys.json")
    const keys = new BotKeyStore(file, { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(text).reverse(), decryptString: (bytes) => Buffer.from(bytes).reverse().toString() })
    const store = new SettingsStore(memorySettingsIo())
    const secure = new SecureInput({ registry: new BackendRegistry([]), shell: { show: () => undefined, close: () => undefined, ended: () => undefined }, afterModelAdded: async () => { throw new Error("no") } })
    const voice = new VoiceService({
      store, keys, secure,
      fetchImpl: (async (url: string | URL | Request) => {
        const s = String(url)
        if (s.includes("token-plan.")) return new Response(JSON.stringify({ data: [{ id: "qwen-audio-3.1-realtime-plus" }, { id: "qwen-max" }] }), { status: 200 })
        if (s.includes("openai.com")) return new Response(JSON.stringify({ data: [{ id: "gpt-realtime-2.1" }, { id: "gpt-5" }] }), { status: 200 })
        return new Response(JSON.stringify({ models: [{ name: "models/gemini-4-live", supportedGenerationMethods: ["bidiGenerateContent"] }] }), { status: 200 })
      }) as typeof fetch,
    })

    for (const [protocol, url, model] of [
      ["qwen", "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime", "qwen-audio-3.0-realtime-plus"],
      ["openai", VOICE_PRESETS.openai.url, "gpt-realtime-2"],
      ["gemini", VOICE_PRESETS.gemini.url, "gemini-live-1"],
    ] as const) {
      voice.save({ protocol, label: protocol, url, models: [model], voice: "v" })
      await secure.submit(secure.view()!.requestId, { apiKey: KEY })
      const id = voice.list().providers.at(-1)!.id
      const res = await voice.refreshModels(id)
      expect(res.discovered.length).toBe(1)
      expect(res.settings.providers.find((p) => p.id === id)!.models).toContain(res.discovered[0]!)
    }
  })
})

describe("the page", () => {
  const now = 1_000_000
  const sent = (input: string, key = "k1", chat: ChatState = emptyChat): ChatState => chatReducer(chat, { type: "sending", key, input })
  const last = (chat: ChatState, patch: Partial<Turn>): ChatState => ({ ...chat, turns: [...chat.turns.slice(0, -1), { ...chat.turns.at(-1)!, ...patch }] })
  const answered = (chat: ChatState, text: string): ChatState => last(chat, { status: "completed", answer: { blocks: [{ outputId: "o", text, progress: false }], pending: [], commits: [{ outputId: "o", text, progress: false }] } })

  test("the Agent's answer is the reply, never an earlier one", () => {
    const before = answered(sent("旧的"), "旧答复")
    const mark = markOf(before, "新的", now)
    expect(voiceReply(before, mark, now + 1_000)).toBeNull()
    expect(voiceReply(before, mark, now + 20_000)).toContain("没有接下")
    const chat = sent("新的", "k2", before)
    expect(voiceReply(chat, mark, now)).toBeNull()
    expect(voiceReply(answered(chat, "新答复"), mark, now)).toBe("新答复")
    expect(voiceReply(last(chat, { status: "failed" }), mark, now)).toContain("没有办成")
    expect(voiceReply(last(chat, { status: "waiting_approval" }), mark, now)).toContain("屏幕上确认")
  })

  test("a question goes to the person; the one just answered is not asked again", () => {
    const asking = last(sent("订票"), { status: "waiting_input", question: { text: "几点的？", choices: [] } })
    expect(voiceReply(asking, markOf(emptyChat, "订票", now), now)).toContain("几点的？")
    const mark = markOf(asking, "三点", now)
    expect(voiceReply(asking, mark, now + 500)).toBeNull()
    expect(voiceReply(last(asking, { question: { text: "哪一天？", choices: [] } }), mark, now + 500)).toContain("哪一天？")
  })

  test("a queued message is waited for; one that got stuck is said", () => {
    const chat: ChatState = { ...sent("a"), queued: [{ id: "q", input: "b", at: now }] }
    expect(voiceReply(chat, markOf(chat, "b", now), now + 60_000)).toBeNull()
    expect(voiceReply({ ...chat, queued: [{ id: "q", input: "b", at: now, status: "failed" }] }, markOf(chat, "b", now), now)).toContain("发送队列")
  })

  test("words keep the order in which they were begun; noise leaves no line", () => {
    const events: VoiceEvent[] = [
      { callId: "c", type: "live" }, { callId: "c", type: "heard", id: "u1", text: "", final: false }, { callId: "c", type: "spoken", id: "a1", delta: "你" }, { callId: "c", type: "spoken", id: "a1", delta: "好" },
      { callId: "c", type: "heard", id: "u1", text: "喂", final: true }, { callId: "c", type: "heard", id: "u2", text: "", final: false }, { callId: "c", type: "heard", id: "u2", text: "", final: true },
    ]
    const call = events.reduce((state, event) => voiceReducer(state, { type: "event", event, now }), newCall("x"))
    expect(call.lines).toEqual([{ id: "u1", who: "user", text: "喂" }, { id: "a1", who: "agent", text: "你好" }])
    expect(transcriptMessage(call.lines)).toEndWith("我：喂\n你：你好")
    expect(callLength(65_400)).toBe("1:05")
  })

  test("the recap is the end of the conversation, within what the call takes", () => {
    let chat = emptyChat
    for (let i = 0; i < 12; i += 1) chat = answered(sent(`问${i} ${"长".repeat(2_000)}`, `k${i}`, chat), `答${i} ${"长".repeat(3_000)}`)
    const recap = recapOf(chat, "小助手")
    expect(recap.length).toBeLessThanOrEqual(8_000)
    expect(recap).toContain("小助手：答11")
    expect(recap).not.toContain("答3 ")
  })
})
