import { extractRealtimeModels, modelsListRequest, redactSecret, type VoiceProtocol } from "./protocol.ts"

export class VoiceModelsError extends Error {
  readonly status: number | null
  constructor(message: string, status: number | null = null) {
    super(message)
    this.name = "VoiceModelsError"
    this.status = status
  }
}

/** Ask the same origin as the call for supported models. Hosts decide which models to store and display. */
export async function discoverVoiceModels(options: {
  protocol: VoiceProtocol
  url: string
  apiKey: string
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}): Promise<string[]> {
  const { protocol, url, apiKey, fetchImpl = fetch } = options
  const request = modelsListRequest(protocol, url, apiKey)
  let response: Response
  try {
    response = await fetchImpl(request.url, {
      headers: request.headers, signal: AbortSignal.timeout(10_000), redirect: "error", credentials: "omit",
    })
  } catch (error) {
    const detail = error instanceof Error ? redactSecret(error.message, apiKey) : "网络请求失败"
    throw new VoiceModelsError(`刷新模型列表失败：${detail}`)
  }
  if (!response.ok) {
    const status = response.status
    if (status === 401 || status === 403) {
      void response.body?.cancel().catch(() => {})
      throw new VoiceModelsError(`API Key 无效或无权限获取模型列表（HTTP ${status}）。`, status)
    }
    const snippet = redactSecret(await response.text().catch(() => ""), apiKey)
    throw new VoiceModelsError(`获取模型列表失败（HTTP ${status}）${snippet ? `：${snippet}` : "。"}`, status)
  }
  let json: unknown
  try { json = await response.json() }
  catch { throw new VoiceModelsError("模型列表响应不是有效的 JSON。") }
  return extractRealtimeModels(protocol, json)
}
