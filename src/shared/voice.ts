// Realtime voice: what the main process and the pages both know about it. A realtime model hears and speaks; the Agent of the
// conversation does the work (`ask_agent` in src/main/voice-protocol.ts). No key is ever part of these shapes.

/** `openai`: the Realtime API and servers that speak it. `qwen`: Alibaba Cloud Model Studio (百炼), Qwen-Omni / Qwen-Audio Realtime. `gemini`: Google Gemini Live (`BidiGenerateContent`). */
export type VoiceProtocol = "openai" | "qwen" | "gemini"
export const VOICE_PROTOCOLS: readonly VoiceProtocol[] = ["qwen", "openai", "gemini"]

export type VoicePresetId = "qwen-token-plan" | "qwen" | "openai" | "gemini"
export const VOICE_PRESET_IDS: readonly VoicePresetId[] = ["qwen-token-plan", "qwen", "openai", "gemini"]

export interface VoiceKeySource { botId: string; providerId: string; /** Its name when it was chosen. */ label: string }
export interface VoiceProviderView {
  id: string
  label: string
  protocol: VoiceProtocol
  url: string
  models: string[]
  voice: string
  /** The chat provider whose key it uses: the engine that keeps the key opens the connection. Absent when it has a key of its own here. */
  from?: VoiceKeySource
  hasKey: boolean
}
export interface VoiceDefault { id: string; model: string }
export interface VoiceSettingsView { providers: VoiceProviderView[]; current: VoiceDefault | null }
export interface VoiceRefreshResult { settings: VoiceSettingsView; discovered: string[] }

export interface VoiceProviderInput { /** Absent: a new one. */ id?: string; label: string; protocol: VoiceProtocol; url: string; models: string[]; voice: string; /** Use this chat provider's key; the address is then the provider's own. */ from?: { botId: string; providerId: string } }
/** `awaiting_key`: nothing is saved until the key is typed in the secure-input window; it ends with `changeId`. */
export type VoiceSaveOutcome = { status: "saved"; settings: VoiceSettingsView } | { status: "awaiting_key"; changeId: string } | { status: "busy"; message: string }

export interface VoiceStarted { callId: string; model: string; provider: string; /** What the model takes: 16-bit mono PCM at this rate. */ inputRate: number; outputRate: number }

/** Main to the chat window, for the one call it has open. */
export type VoiceEvent = { callId: string } & (
  | { type: "live" }
  /** The person's words. Sent empty when they begin to speak, so that what they say keeps its place, and again once it is written down. */
  | { type: "heard"; id: string; text: string; final: boolean }
  | { type: "spoken"; id: string; delta: string }
  | { type: "audio"; id: string; pcm: string }
  /** The person began to speak: stop playing. */
  | { type: "interrupt" }
  | { type: "ask"; askId: string; text: string }
  | { type: "notice"; message: string }
  | { type: "ended"; reason: string | null })

export const VOICE_LIMITS = { providers: 8, models: 32, label: 80, model: 200, voice: 80, url: 2_000, recap: 8_000, answer: 12_000, /** About four seconds of 24 kHz audio in one message. */ pcm: 262_144 } as const
export const VOICE_ID = /^[A-Za-z0-9_-]{1,128}$/u
/** Ids a provider gives to items and calls: only ever sent back to that provider. */
export const VOICE_ITEM_ID = /^[\w.:-]{1,200}$/u
export const VOICE_PCM = /^[A-Za-z0-9+/]+={0,2}$/u

export interface VoicePreset { protocol: VoiceProtocol; name: string; label: string; url: string; models: readonly string[]; voice: string; voices: readonly string[]; urlHint: string }
export interface VoicePresetEntry extends VoicePreset { id: VoicePresetId }

export const VOICE_PRESET_LIST: readonly VoicePresetEntry[] = [
  {
    id: "qwen-token-plan",
    protocol: "qwen",
    name: "百炼 Token Plan",
    label: "百炼 Token Plan",
    url: "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime",
    models: ["qwen-audio-3.0-realtime-plus"],
    voice: "longanqian",
    voices: ["longanqian", "longanlingxin", "longanlingxi", "longanxiaoxin", "longanlufeng"],
    urlHint: "使用百炼 Token Plan 专属 API Key（sk-sp-...），默认模型 qwen-audio-3.0-realtime-plus。",
  },
  {
    id: "qwen",
    protocol: "qwen",
    name: "百炼按量付费",
    label: "阿里云百炼",
    url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    models: [
      "qwen3.5-omni-flash-realtime",
      "qwen3.5-omni-plus-realtime",
      "qwen3.8-omni-flash-realtime",
      "qwen-audio-3.1-realtime-plus",
      "qwen-audio-3.1-realtime-flash",
      "qwen-audio-3.0-realtime-plus",
    ],
    voice: "Tina",
    voices: ["Tina", "Ethan", "longanlingxin", "Cherry", "Serena", "Chelsie", "longanqian", "longanqian_v3.1"],
    urlHint: "用 qwen3.8-omni-flash-realtime 时，要换成业务空间的专属域名：wss://<业务空间 ID>.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime",
  },
  {
    id: "openai",
    protocol: "openai",
    name: "OpenAI",
    label: "OpenAI",
    url: "wss://api.openai.com/v1/realtime",
    models: ["gpt-realtime-2.1", "gpt-realtime-2", "gpt-realtime"],
    voice: "marin",
    voices: ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"],
    urlHint: "兼容 OpenAI Realtime 接口的服务，也可以填它的地址。",
  },
  {
    id: "gemini",
    protocol: "gemini",
    name: "Google Gemini",
    label: "Google Gemini",
    url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    models: ["gemini-live-1", "gemini-4-live", "gemini-2.5-flash-native-audio-preview-09-2025"],
    voice: "Fola",
    voices: ["Fola", "Puck", "Charon", "Kore", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"],
    urlHint: "使用 Google AI Studio Gemini API Key（AIza...），通过 Gemini Live BidiGenerateContent 实时语音协议连接。",
  },
]

export const VOICE_PRESETS: Readonly<Record<VoiceProtocol, VoicePreset>> = {
  qwen: VOICE_PRESET_LIST[1]!,
  openai: VOICE_PRESET_LIST[2]!,
  gemini: VOICE_PRESET_LIST[3]!,
}

const loopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]"

function defaultPath(protocol: VoiceProtocol): string {
  switch (protocol) {
    case "qwen": return "/api-ws/v1/realtime"
    case "openai": return "/v1/realtime"
    case "gemini": return "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
  }
}

/** The address as it is stored: `wss`, no credentials, query or fragment. Plain `ws` only to this computer, because the key travels with it. */
export function checkVoiceUrl(raw: string, protocol: VoiceProtocol): { ok: true; url: string } | { ok: false; message: string } {
  let url: URL
  try { url = new URL(raw.trim()) } catch { return { ok: false, message: "接口地址不对，应该像 wss://api.example.com/v1/realtime。" } }
  const scheme = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol
  if (scheme !== "wss:" && scheme !== "ws:") return { ok: false, message: "接口地址要以 wss:// 开头。" }
  if (scheme === "ws:" && !loopback(url.hostname)) return { ok: false, message: "只有这台电脑上的服务可以用 ws://，其他地址要用 wss://，否则密钥会明文传输。" }
  if (url.username !== "" || url.password !== "") return { ok: false, message: "接口地址里不要带用户名或密码。" }
  let path = url.pathname.replace(/\/+$/u, "")
  if (path === "") path = defaultPath(protocol)
  else if (path === "/v1" && protocol === "openai") path = "/v1/realtime"
  return { ok: true, url: `${scheme}//${url.host}${path}` }
}

/** A known mismatch of model and address, said before a call instead of as a refused connection. */
export function voiceModelProblem(url: string, model: string): string | null {
  return /^qwen3\.8-/u.test(model) && /^dashscope(?:-intl)?\.aliyuncs\.com$/u.test(new URL(url).hostname)
    ? `${model} 只能通过业务空间的专属域名使用。请在 设置 → 模型 里把接口地址改成 wss://<业务空间 ID>.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime。`
    : null
}
