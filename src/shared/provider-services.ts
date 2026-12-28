// What else the key of a chat provider is good for: which services make pictures and hold a voice call on the provider's own server, so that
// they can be set up without typing the key again. The key itself stays in the engine; it is only ever used for the origin it was given for.
import type { ImagegenAdapterKind, ProviderView } from "./model.ts"
import { VOICE_PRESETS, type VoiceProtocol } from "./voice.ts"

export interface ProviderServices {
  image?: { adapter: Exclude<ImagegenAdapterKind, "qwen-image-chat">; baseUrl: string }
  voice?: { protocol: VoiceProtocol; url: string }
  /** The provider's own service, whose models are known; otherwise a server that speaks the same API, whose models have to be read. */
  official: boolean
}

type Source = Pick<ProviderView, "baseUrl" | "apiFormat">

/** Plans whose keys work for coding models alone, and services that have neither pictures nor voice. */
const CODING_PLAN = /^(?:coding|token-plan)[\w-]*\..*aliyuncs\.com$/u
const CHAT_ONLY = /(?:^|\.)(?:anthropic\.com|deepseek\.com|moonshot\.(?:cn|ai)|opencode\.ai)$/u

const parse = (raw: string): URL | null => { try { return new URL(raw) } catch { return null } }

export const isCodingPlan = (p: Pick<ProviderView, "baseUrl">): boolean => CODING_PLAN.test(parse(p.baseUrl)?.hostname ?? "")

/** Null when the provider's key is of no use for pictures or voice. */
export function servicesOf(p: Source): ProviderServices | null {
  const url = parse(p.baseUrl)
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:") || CODING_PLAN.test(url.hostname) || CHAT_ONLY.test(url.hostname)) return null
  const socket = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`
  if (/^dashscope(?:-[a-z]+)?\.aliyuncs\.com$/u.test(url.hostname) || url.hostname.endsWith(".maas.aliyuncs.com")) {
    return { official: true, image: { adapter: "bailian", baseUrl: url.origin }, voice: { protocol: "qwen", url: `${socket}${new URL(VOICE_PRESETS.qwen.url).pathname}` } }
  }
  if (url.hostname === "generativelanguage.googleapis.com") return { official: true, image: { adapter: "gemini", baseUrl: url.origin } }
  if (p.apiFormat === "anthropic") return null
  const path = url.pathname.replace(/\/+$/u, "")
  return {
    official: url.hostname === "api.openai.com",
    image: { adapter: "openai", baseUrl: `${url.origin}${path}` },
    voice: { protocol: "openai", url: `${socket}${path}${/\/v\d+$/u.test(path) ? "" : "/v1"}/realtime` },
  }
}

const IMAGE = /(?:^|[-_/.])(?:image|images|imagen|dall-e|wanx?\d?|z-image|seedream|flux|kolors|cogview|midjourney|sdxl|stable-diffusion|t2i)(?=$|[-_/.\d])/iu
/** By name, because a model list does not say what a model is for. */
export const isImageModel = (id: string): boolean => IMAGE.test(id) && !/(?:^|[-_/.])(?:t2v|i2v|video)(?=$|[-_/.\d])/iu.test(id)
export const isVoiceModel = (id: string): boolean => /(?:^|[-_/.])realtime(?=$|[-_/.\d])/iu.test(id) && !/(?:^|[-_/.])(?:asr|tts|transcribe|whisper|translate|livetranslate)(?=$|[-_/.\d])/iu.test(id)

export const sameOrigin = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((raw) => parse(raw.replace(/^ws/u, "http"))?.origin)
  return x !== undefined && x === y
}

/** The configured providers whose key can serve `kind`; `at` keeps only those on the same server. */
export function keySources(providers: readonly ProviderView[], kind: "image" | "voice", at?: string): ProviderView[] {
  return providers.filter((p) => p.apiKeyConfigured && servicesOf(p)?.[kind] !== undefined && (at === undefined || sameOrigin(p.baseUrl, at)))
}
