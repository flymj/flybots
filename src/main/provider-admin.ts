// Main-process provider administration via Agent API v1 and Changes tools.
// Works uniformly for both local and remote SSH VoxLoom instances without ever reading local auth files or passing
// plaintext API keys through the renderer on provider edits.
import { AgentApiError, supportsChangeFields, supportsChanges, supportsProviders, type ProviderListResult, type ProviderSummary } from "../../vendor/voxloom-agent-client/src/index.ts"
import { CONTEXT_WINDOW_MAX_TOKENS, CONTEXT_WINDOW_MIN_TOKENS, type DeclaredModelCapabilities, type ProviderDiscoveryOutcome, type ProviderRotateKeyOutcome, type ProvidersListOutcome, type ProviderView } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ModelSetup } from "./model-setup.ts"
import type { SecureInput } from "./secure-input.ts"

export const UPDATE_MODEL_PROVIDER_TOOL = "update_model_provider"
export const ROTATE_PROVIDER_KEY_TOOL = "rotate_model_provider_key"
export const REMOVE_MODEL_PROVIDER_TOOL = "remove_model_provider"

const NEEDS_NEWER_PROVIDERS = "Model provider management needs a newer VoxLoom (voxloom update)."
const NOT_VOXLOOM_PROVIDERS = "Model provider management is only available for VoxLoom bots."
const UPDATE_ALLOWED_ITEM_KEYS: ReadonlySet<string> = new Set(["provider", "label", "baseUrl", "apiFormat", "models", "sharedModels", "modelCapabilities"])
const REMOVE_ALLOWED_ITEM_KEYS: ReadonlySet<string> = new Set(["provider", "models", "defaultModel"])

function isValidContextWindow(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= CONTEXT_WINDOW_MIN_TOKENS && value <= CONTEXT_WINDOW_MAX_TOKENS
}

function sanitizeCapabilities(raw: unknown): DeclaredModelCapabilities | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const out: DeclaredModelCapabilities = {}
  for (const [model, value] of Object.entries(raw as Record<string, unknown>).slice(0, 128)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue
    const row = value as Record<string, unknown>
    const item: { imageInput?: boolean; pdfInput?: boolean; contextWindow?: number } = {}
    if (typeof row.imageInput === "boolean") item.imageInput = row.imageInput
    if (typeof row.pdfInput === "boolean") item.pdfInput = row.pdfInput
    if (isValidContextWindow(row.contextWindow)) item.contextWindow = row.contextWindow
    if (Object.keys(item).length > 0) out[model] = item
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeContextWindows(raw: unknown): Record<string, number> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const out: Record<string, number> = {}
  for (const [model, value] of Object.entries(raw as Record<string, unknown>).slice(0, 256)) {
    if (typeof model === "string" && model.trim() !== "" && isValidContextWindow(value)) out[model] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function toProviderView(row: ProviderSummary): ProviderView {
  const apiFormat = row.apiFormat === "openai" || row.apiFormat === "openai-responses" || row.apiFormat === "anthropic" ? row.apiFormat : "openai"
  const modelCapabilities = sanitizeCapabilities(row.modelCapabilities)
  return {
    providerId: String(row.providerId),
    label: String(row.label),
    baseUrl: String(row.baseUrl),
    apiFormat,
    apiKeyConfigured: row.apiKeyConfigured === true,
    models: Array.isArray(row.models) ? row.models.filter((m): m is string => typeof m === "string") : [],
    sharedModels: Array.isArray(row.sharedModels) ? row.sharedModels.filter((m): m is string => typeof m === "string") : [],
    ...(modelCapabilities === undefined ? {} : { modelCapabilities }),
  }
}

function projectProviderList(result: ProviderListResult): ProvidersListOutcome {
  return {
    status: "ok",
    revision: typeof result.revision === "number" && Number.isSafeInteger(result.revision) ? result.revision : 0,
    providers: (Array.isArray(result.providers) ? result.providers : []).map(toProviderView),
  }
}

function isUnsupportedProviderAccess(error: unknown): error is AgentApiError {
  return error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)
}

export async function listProviders(registry: BackendRegistry, botId: string): Promise<ProvidersListOutcome> {
  if (registry.get(botId)?.kind === "a2a") return { status: "unsupported", reason: NOT_VOXLOOM_PROVIDERS }
  try {
    return await registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsProviders(meta) || backend.providers === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER_PROVIDERS }
      }
      return projectProviderList(await backend.providers())
    })
  } catch (error) {
    if (isUnsupportedProviderAccess(error)) return { status: "unsupported", reason: error.message }
    throw error
  }
}

export async function discoverStoredProvider(registry: BackendRegistry, botId: string, providerId: string): Promise<ProviderDiscoveryOutcome> {
  if (registry.get(botId)?.kind === "a2a") throw new AgentApiError("unsupported", NOT_VOXLOOM_PROVIDERS, 0)
  return await registry.call(botId, async (backend) => {
    const meta = await backend.meta()
    if (!supportsProviders(meta) || backend.discoverProvider === undefined) {
      throw new AgentApiError("unsupported", NEEDS_NEWER_PROVIDERS, 0)
    }
    const result = await backend.discoverProvider(providerId)
    if (result.status === "listed") {
      const contextWindows = sanitizeContextWindows(result.contextWindows)
      return {
        status: "listed",
        models: Array.isArray(result.models) ? result.models.filter((m): m is string => typeof m === "string") : [],
        ...(contextWindows === undefined ? {} : { contextWindows }),
      }
    }
    if (result.status === "auth_required") return { status: "auth_required", message: String(result.message) }
    return { status: "unreachable", message: String(result.message) }
  })
}

export async function updateProvider(
  registry: BackendRegistry,
  models: ModelSetup,
  input: {
    botId: string
    providerId: string
    label: string
    baseUrl: string
    apiFormat: "openai" | "openai-responses" | "anthropic"
    models: string[]
    sharedModels?: string[]
    modelCapabilities?: DeclaredModelCapabilities
    revision?: number
  },
): Promise<ProvidersListOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") return { status: "unsupported", reason: NOT_VOXLOOM_PROVIDERS }
  const outcome = await registry.call(input.botId, async (backend): Promise<ProvidersListOutcome> => {
    const meta = await backend.meta()
    if (!supportsProviders(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.providers === undefined || backend.createChange === undefined || backend.decideChange === undefined) {
      return { status: "unsupported", reason: NEEDS_NEWER_PROVIDERS }
    }
    const args: Record<string, unknown> = {
      providerId: input.providerId,
      label: input.label,
      baseUrl: input.baseUrl,
      apiFormat: input.apiFormat,
      models: input.models,
      ...(input.sharedModels === undefined ? {} : { sharedModels: input.sharedModels }),
      ...(input.modelCapabilities === undefined ? {} : { modelCapabilities: input.modelCapabilities }),
      ...(input.revision === undefined ? {} : { revision: input.revision }),
    }
    const { change } = await backend.createChange({ tool: UPDATE_MODEL_PROVIDER_TOOL, args })
    if (change.state === "pending") {
      const noFields = !Array.isArray(change.fields) || change.fields.length === 0
      const itemsOk = change.items.length > 0 && change.items.every((item) => UPDATE_ALLOWED_ITEM_KEYS.has(item.key))
      if (change.tool !== UPDATE_MODEL_PROVIDER_TOOL || !noFields || !itemsOk) {
        await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
        throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than the provider update you asked for, so nothing was applied.", 0)
      }
      const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
      if (decided.state !== "applied") {
        const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
        throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not apply the provider update (state: ${decided.state}).${why}`, 0)
      }
    } else if (change.state !== "applied" || change.tool !== UPDATE_MODEL_PROVIDER_TOOL) {
      throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not apply the provider update (state: ${change.state}).`, 0)
    }
    return projectProviderList(await backend.providers())
  })
  if (outcome.status === "ok") await models.afterApplied(input.botId).catch(() => undefined)
  return outcome
}

export async function rotateProviderKey(
  registry: BackendRegistry,
  secure: SecureInput,
  botId: string,
  providerId: string,
  revision?: number,
): Promise<ProviderRotateKeyOutcome> {
  if (registry.get(botId)?.kind === "a2a") throw new AgentApiError("unsupported", NOT_VOXLOOM_PROVIDERS, 0)
  const change = await registry.call(botId, async (backend) => {
    const meta = await backend.meta()
    if (!supportsProviders(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
      throw new AgentApiError("unsupported", NEEDS_NEWER_PROVIDERS, 0)
    }
    return (await backend.createChange({
      tool: ROTATE_PROVIDER_KEY_TOOL,
      args: { providerId, ...(revision === undefined ? {} : { revision }) },
    })).change
  })
  if (
    change.tool !== ROTATE_PROVIDER_KEY_TOOL ||
    change.state !== "pending" ||
    !Array.isArray(change.fields) ||
    change.fields.length !== 1 ||
    change.fields[0]?.name !== "apiKey" ||
    change.fields[0].secret !== true
  ) {
    throw new AgentApiError("proposal_changed", "VoxLoom did not ask for the provider's API key securely. Try again.", 0)
  }
  const opened = secure.open(botId, change, "add_model", { legacyLabels: false })
  return opened.status === "opened"
    ? { status: "awaiting_key", changeId: change.changeId }
    : { status: "busy", changeId: change.changeId, message: opened.message }
}

export async function removeProvider(
  registry: BackendRegistry,
  models: ModelSetup,
  botId: string,
  providerId: string,
  revision?: number,
): Promise<ProvidersListOutcome> {
  if (registry.get(botId)?.kind === "a2a") return { status: "unsupported", reason: NOT_VOXLOOM_PROVIDERS }
  const outcome = await registry.call(botId, async (backend): Promise<ProvidersListOutcome> => {
    const meta = await backend.meta()
    if (!supportsProviders(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.providers === undefined || backend.createChange === undefined || backend.decideChange === undefined) {
      return { status: "unsupported", reason: NEEDS_NEWER_PROVIDERS }
    }
    const { change } = await backend.createChange({
      tool: REMOVE_MODEL_PROVIDER_TOOL,
      args: { providerId, ...(revision === undefined ? {} : { revision }) },
    })
    if (change.state === "pending") {
      const noFields = !Array.isArray(change.fields) || change.fields.length === 0
      const itemsOk = change.items.length > 0 && change.items.every((item) => REMOVE_ALLOWED_ITEM_KEYS.has(item.key))
      if (change.tool !== REMOVE_MODEL_PROVIDER_TOOL || !noFields || !itemsOk) {
        await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
        throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than removing this provider, so nothing was deleted.", 0)
      }
      const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
      if (decided.state !== "applied") {
        const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
        throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not delete the provider (state: ${decided.state}).${why}`, 0)
      }
    } else if (change.state !== "applied" || change.tool !== REMOVE_MODEL_PROVIDER_TOOL) {
      throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not delete the provider (state: ${change.state}).`, 0)
    }
    return projectProviderList(await backend.providers())
  })
  if (outcome.status === "ok") await models.afterApplied(botId).catch(() => undefined)
  return outcome
}
