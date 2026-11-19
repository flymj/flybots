import type { LocalModelChoice, LocalModelService, ProviderDiscoveryOutcome } from "../shared/model.ts"

const providers = {
  ollama: "http://127.0.0.1:11434/v1/models",
  "lm-studio": "http://127.0.0.1:1234/v1/models",
} as const
const MAX_RESPONSE = 256 * 1024

async function readBoundedJson(response: Response): Promise<unknown> {
  if (response.body === null) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ""
  let size = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    size += chunk.value.length
    if (size > MAX_RESPONSE) { await reader.cancel(); return null }
    body += decoder.decode(chunk.value, { stream: true })
  }
  return JSON.parse(body + decoder.decode()) as unknown
}

function extractModelIds(payload: unknown): string[] {
  const obj = payload as { data?: unknown; models?: unknown } | null
  const rows = Array.isArray(obj?.data) ? obj.data : Array.isArray(obj?.models) ? obj.models : null
  if (rows === null) return []
  const ids = new Set<string>()
  for (const item of rows) {
    const id = (item as { id?: unknown; model?: unknown } | null)?.id ?? (item as { model?: unknown } | null)?.model
    if (typeof id === "string" && id.length > 0 && id.length <= 200 && id.trim() === id && !/[\u0000-\u001f\u007f]/u.test(id)) ids.add(id)
    if (ids.size === 64) break
  }
  return [...ids].sort((a, b) => a.localeCompare(b))
}

export async function discoverModelsAt(service: LocalModelService, request: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<LocalModelChoice[]> {
  try {
    const response = await request(providers[service], { redirect: "error", signal: AbortSignal.timeout(1800) })
    if (!response.ok) { await response.body?.cancel(); return [] }
    return extractModelIds(await readBoundedJson(response)).map((model) => ({ service, model }))
  } catch {
    return [] // An absent, stopped, locked-down, or slow local service need not interrupt onboarding.
  }
}

/** Probes a provider's `/models` endpoint (optionally using a transient API key) to test reachability and discover available model IDs. */
export async function discoverProviderModels(
  baseUrl: string,
  apiFormat?: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
  apiKey?: string,
): Promise<ProviderDiscoveryOutcome> {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "")
  const candidates = trimmed.endsWith("/v1") ? [`${trimmed}/models`] : [`${trimmed}/models`, `${trimmed}/v1/models`]
  const key = apiKey?.trim()
  const headers: Record<string, string> | undefined = key === undefined || key === ""
    ? undefined
    : { authorization: `Bearer ${key}`, ...(apiFormat === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : {}) }
  let lastStatus: number | null = null
  for (const endpoint of candidates) {
    try {
      const response = await request(endpoint, { redirect: "error", signal: AbortSignal.timeout(4000), ...(headers === undefined ? {} : { headers }) })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        return {
          status: "auth_required",
          message: headers === undefined
            ? "Endpoint is reachable, but listing models requires an API key. Enter an API key above to list models, or enter model IDs manually below."
            : "The endpoint rejected this API key (HTTP 401/403). Check the key, or enter model IDs manually below.",
        }
      }
      if (!response.ok) {
        lastStatus = response.status
        await response.body?.cancel()
        continue
      }
      const models = extractModelIds(await readBoundedJson(response))
      if (models.length === 0) {
        return { status: "unreachable", message: "Endpoint responded, but returned no model IDs. Enter model IDs manually below." }
      }
      return { status: "listed", models }
    } catch (error) {
      return { status: "unreachable", message: `Could not reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  return { status: "unreachable", message: lastStatus === null ? "Could not list models from this endpoint." : `Endpoint returned HTTP ${lastStatus}. Enter model IDs manually below.` }
}
