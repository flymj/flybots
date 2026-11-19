// Main-process provider administration for the local VoxLoom instance. Uses the local loopback Console origin and
// `console-token` (never exposed to the renderer) so the Models page can list, test/refresh, edit, and delete providers.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { ProviderDiscoveryOutcome, ProvidersListOutcome, ProviderView } from "../shared/model.ts"
import { LOCAL_VOXLOOM_ID } from "./backends.ts"
import type { SidecarManager } from "./sidecar.ts"

interface ProvisionsResponse {
  revision?: unknown
  providers?: unknown
  code?: unknown
  message?: unknown
}

function localConsoleCredentials(sidecar: SidecarManager, botId: string): { origin: string; token: string } | { unsupported: string } {
  if (botId !== LOCAL_VOXLOOM_ID || sidecar.remoteHost !== null) {
    return { unsupported: "Provider management is only available for the local VoxLoom instance." }
  }
  const origin = sidecar.origin
  if (origin === null) {
    return { unsupported: "VoxLoom is not running." }
  }
  const dir = sidecar.dataDir ?? join(homedir(), ".voxloom")
  try {
    const token = readFileSync(join(dir, "console-token"), "utf8").trim()
    if (!/^[a-f0-9]{32,}$/u.test(token)) return { unsupported: "Local VoxLoom console token is not available." }
    return { origin, token }
  } catch {
    return { unsupported: "Local VoxLoom console token is not available." }
  }
}

function projectProviders(payload: ProvisionsResponse): ProvidersListOutcome {
  if (!Number.isSafeInteger(payload.revision) || !Array.isArray(payload.providers)) {
    throw new AgentApiError("internal_error", "VoxLoom returned an unexpected provisions payload.", 0)
  }
  const providers: ProviderView[] = payload.providers.flatMap((row) => {
    if (row === null || typeof row !== "object") return []
    const r = row as Record<string, unknown>
    if (typeof r.providerId !== "string" || typeof r.label !== "string" || typeof r.baseUrl !== "string") return []
    const apiFormat = r.apiFormat === "openai" || r.apiFormat === "openai-responses" || r.apiFormat === "anthropic" ? r.apiFormat : "openai"
    const models = Array.isArray(r.models) ? r.models.filter((m): m is string => typeof m === "string") : []
    const sharedModels = Array.isArray(r.sharedModels) ? r.sharedModels.filter((m): m is string => typeof m === "string") : models
    return [{
      providerId: r.providerId,
      label: r.label,
      baseUrl: r.baseUrl,
      apiFormat,
      apiKeyConfigured: r.apiKeyConfigured === true,
      models,
      sharedModels,
    }]
  })
  return { status: "ok", revision: payload.revision as number, providers }
}

async function callProvisions(creds: { origin: string; token: string }, path: string, init: { method: string; body?: unknown }): Promise<ProvisionsResponse> {
  const response = await fetch(`${creds.origin}${path}`, {
    method: init.method,
    headers: {
      authorization: `Bearer ${creds.token}`,
      origin: creds.origin,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(8_000),
  })
  const payload = (await response.json().catch(() => ({}))) as ProvisionsResponse
  if (!response.ok) {
    const msg = typeof payload.message === "string" ? payload.message : `VoxLoom returned HTTP ${response.status}.`
    throw new AgentApiError(response.status === 404 ? "not_found" : response.status === 409 ? "conflict" : "invalid_request", msg, response.status)
  }
  return payload
}

export async function listProviders(sidecar: SidecarManager, botId: string): Promise<ProvidersListOutcome> {
  const creds = localConsoleCredentials(sidecar, botId)
  if ("unsupported" in creds) return { status: "unsupported", reason: creds.unsupported }
  return projectProviders(await callProvisions(creds, "/api/admin/v1/provisions", { method: "GET" }))
}

export async function discoverStoredProvider(sidecar: SidecarManager, botId: string, providerId: string): Promise<ProviderDiscoveryOutcome> {
  const creds = localConsoleCredentials(sidecar, botId)
  if ("unsupported" in creds) throw new AgentApiError("unsupported", creds.unsupported, 0)
  const res = await fetch(`${creds.origin}/api/admin/v1/provisions/providers/${encodeURIComponent(providerId)}/discover`, {
    method: "POST",
    headers: { authorization: `Bearer ${creds.token}`, origin: creds.origin, "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(8_000),
  })
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    throw new AgentApiError(res.status === 404 ? "not_found" : "unavailable", typeof payload.message === "string" ? payload.message : `VoxLoom returned HTTP ${res.status}.`, res.status)
  }
  if (payload.status === "listed" && Array.isArray(payload.models)) {
    return { status: "listed", models: payload.models.filter((m): m is string => typeof m === "string") }
  }
  if (payload.status === "auth_required" && typeof payload.message === "string") {
    return { status: "auth_required", message: payload.message }
  }
  return { status: "unreachable", message: typeof payload.message === "string" ? payload.message : "Could not discover models." }
}

export async function updateProvider(
  sidecar: SidecarManager,
  botId: string,
  input: { providerId: string; label: string; baseUrl: string; apiFormat: "openai" | "openai-responses" | "anthropic"; models: string[]; sharedModels?: string[]; apiKey?: string; revision?: number },
): Promise<ProvidersListOutcome> {
  const creds = localConsoleCredentials(sidecar, botId)
  if ("unsupported" in creds) return { status: "unsupported", reason: creds.unsupported }
  return projectProviders(await callProvisions(creds, "/api/admin/v1/provisions/providers", {
    method: "POST",
    body: {
      providerId: input.providerId,
      label: input.label,
      baseUrl: input.baseUrl,
      apiFormat: input.apiFormat,
      models: input.models,
      ...(input.sharedModels === undefined ? {} : { sharedModels: input.sharedModels }),
      ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
      ...(input.revision === undefined ? {} : { revision: input.revision }),
    },
  }))
}

export async function removeProvider(sidecar: SidecarManager, botId: string, providerId: string): Promise<ProvidersListOutcome> {
  const creds = localConsoleCredentials(sidecar, botId)
  if ("unsupported" in creds) return { status: "unsupported", reason: creds.unsupported }
  return projectProviders(await callProvisions(creds, `/api/admin/v1/provisions/providers/${encodeURIComponent(providerId)}`, { method: "DELETE" }))
}
