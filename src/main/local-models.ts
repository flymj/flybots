import type { LocalModelChoice, LocalModelService } from "../shared/model.ts"

const providers = {
  ollama: "http://127.0.0.1:11434/v1/models",
  "lm-studio": "http://127.0.0.1:1234/v1/models",
} as const
const MAX_RESPONSE = 256 * 1024

export async function discoverModelsAt(service: LocalModelService, request: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<LocalModelChoice[]> {
  try {
    const response = await request(providers[service], { redirect: "error", signal: AbortSignal.timeout(1800) })
    if (!response.ok || response.body === null) {
      await response.body?.cancel()
      return []
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let body = ""
    let size = 0
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > MAX_RESPONSE) { await reader.cancel(); return [] }
      body += decoder.decode(chunk.value, { stream: true })
    }
    const payload = JSON.parse(body + decoder.decode()) as { data?: unknown } | null
    if (!Array.isArray(payload?.data)) return []
    const ids = new Set<string>()
    for (const item of payload.data) {
      const id = item?.id
      if (typeof id === "string" && id.length > 0 && id.length <= 200 && id.trim() === id && !/[\u0000-\u001f\u007f]/u.test(id)) ids.add(id)
      if (ids.size === 64) break
    }
    return [...ids].sort((a, b) => a.localeCompare(b)).map(model => ({ service, model }))
  } catch {
    return [] // An absent, stopped, locked-down, or slow local service need not interrupt onboarding.
  }
}
