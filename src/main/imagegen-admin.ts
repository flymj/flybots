// Main-process image generation provider administration via Agent API v1 and Changes tools.
// API keys never pass through the renderer: add and rotate open the sandboxed secure-input window.
import {
  AgentApiError,
  supportsChangeFields,
  supportsChanges,
  supportsImagegen,
  supportsProviderKeyReuse,
  type ImagegenAdapterKind,
  type ImagegenProviderListResult,
  type ImagegenProviderSummary,
  type ImagegenQuality,
} from "../../vendor/voxloom-agent-client/src/index.ts"
import type { ImagegenKeyOutcome, ImagegenProvidersListOutcome, ImagegenProviderView } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import type { SecureInput } from "./secure-input.ts"

export const ADD_IMAGEGEN_PROVIDER_TOOL = "add_imagegen_provider"
export const UPDATE_IMAGEGEN_PROVIDER_TOOL = "update_imagegen_provider"
export const ROTATE_IMAGEGEN_KEY_TOOL = "rotate_imagegen_provider_key"
export const REMOVE_IMAGEGEN_PROVIDER_TOOL = "remove_imagegen_provider"
export const SET_DEFAULT_IMAGEGEN_TOOL = "set_default_imagegen"

const NEEDS_NEWER = "Image generation management needs a newer VoxLoom (voxloom update)."
const NOT_VOXLOOM = "Image generation management is only available for VoxLoom bots."
const UPDATE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "provider", "label", "adapter", "baseUrl", "models", "defaultModel", "size", "quality", "defaultImagegen",
])
const REMOVE_ALLOWED_KEYS: ReadonlySet<string> = new Set(["provider", "models"])
const DEFAULT_ALLOWED_KEYS: ReadonlySet<string> = new Set(["defaultImagegen"])

function toAdapter(raw: unknown): ImagegenAdapterKind {
  if (raw === "openai" || raw === "bailian" || raw === "gemini" || raw === "qwen-image-chat") return raw
  return "openai"
}

function toQuality(raw: unknown): ImagegenQuality {
  if (raw === "auto" || raw === "fast" || raw === "standard" || raw === "high") return raw
  return "standard"
}

function toProviderView(row: ImagegenProviderSummary): ImagegenProviderView {
  return {
    providerId: String(row.providerId),
    label: String(row.label),
    adapter: toAdapter(row.adapter),
    ...(typeof row.baseUrl === "string" && row.baseUrl !== "" ? { baseUrl: row.baseUrl } : {}),
    apiKeyConfigured: row.apiKeyConfigured === true,
    ...(typeof row.keyProviderId === "string" && row.keyProviderId !== "" ? { keyProviderId: row.keyProviderId } : {}),
    models: Array.isArray(row.models) ? row.models.filter((m): m is string => typeof m === "string") : [],
    defaultModel: String(row.defaultModel ?? ""),
    defaults: {
      size: typeof row.defaults?.size === "string" && row.defaults.size !== "" ? row.defaults.size : "1024x1024",
      quality: toQuality(row.defaults?.quality),
      ...(typeof row.defaults?.watermark === "boolean" ? { watermark: row.defaults.watermark } : {}),
    },
  }
}

function projectList(result: ImagegenProviderListResult): ImagegenProvidersListOutcome {
  return {
    status: "ok",
    revision: typeof result.revision === "number" && Number.isSafeInteger(result.revision) ? result.revision : 0,
    defaultImagegen: result.defaultImagegen === null || result.defaultImagegen === undefined
      ? null
      : { providerId: String(result.defaultImagegen.providerId), model: String(result.defaultImagegen.model) },
    providers: (Array.isArray(result.providers) ? result.providers : []).map(toProviderView),
    canManage: result.canManage !== false,
  }
}

function isUnsupportedAccess(error: unknown): error is AgentApiError {
  return error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403 || error.status === 404)
}

export async function listImagegenProviders(registry: BackendRegistry, botId: string): Promise<ImagegenProvidersListOutcome> {
  if (registry.get(botId)?.kind === "a2a") return { status: "unsupported", reason: NOT_VOXLOOM }
  try {
    return await registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsImagegen(meta) || backend.imagegenProviders === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      return projectList(await backend.imagegenProviders())
    })
  } catch (error) {
    if (isUnsupportedAccess(error)) return { status: "unsupported", reason: error.message }
    throw error
  }
}

export async function addImagegenProvider(
  registry: BackendRegistry,
  secure: SecureInput,
  input: {
    botId: string
    providerId: string
    label: string
    adapter: ImagegenAdapterKind
    baseUrl: string
    models: string[]
    defaultModel?: string
    size?: string
    quality?: ImagegenQuality
    watermark?: boolean
    setDefault?: boolean
  },
): Promise<ImagegenKeyOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") throw new AgentApiError("unsupported", NOT_VOXLOOM, 0)
  const change = await registry.call(input.botId, async (backend) => {
    const meta = await backend.meta()
    if (!supportsImagegen(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
      throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
    }
    const args: Record<string, unknown> = {
      providerId: input.providerId,
      label: input.label,
      adapter: input.adapter,
      baseUrl: input.baseUrl,
      models: input.models,
      ...(input.defaultModel === undefined ? {} : { defaultModel: input.defaultModel }),
      ...(input.size === undefined ? {} : { size: input.size }),
      ...(input.quality === undefined ? {} : { quality: input.quality }),
      ...(input.watermark === undefined ? {} : { watermark: input.watermark }),
      ...(input.setDefault === undefined ? {} : { setDefault: input.setDefault }),
    }
    return (await backend.createChange({ tool: ADD_IMAGEGEN_PROVIDER_TOOL, args })).change
  })
  if (
    change.tool !== ADD_IMAGEGEN_PROVIDER_TOOL ||
    change.state !== "pending" ||
    !Array.isArray(change.fields) ||
    change.fields.length !== 1 ||
    change.fields[0]?.name !== "apiKey" ||
    change.fields[0].secret !== true
  ) {
    throw new AgentApiError("proposal_changed", "VoxLoom did not ask for the image provider API key securely. Try again.", 0)
  }
  const opened = secure.open(input.botId, change, "other", { legacyLabels: false })
  return opened.status === "opened"
    ? { status: "awaiting_key", changeId: change.changeId }
    : { status: "busy", changeId: change.changeId, message: opened.message }
}

async function applyConfirmedChange(
  registry: BackendRegistry,
  botId: string,
  tool: string,
  args: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  verb: string,
): Promise<ImagegenProvidersListOutcome> {
  if (registry.get(botId)?.kind === "a2a") return { status: "unsupported", reason: NOT_VOXLOOM }
  return await registry.call(botId, async (backend): Promise<ImagegenProvidersListOutcome> => {
    const meta = await backend.meta()
    if (!supportsImagegen(meta) || !supportsChanges(meta) || backend.imagegenProviders === undefined || backend.createChange === undefined || backend.decideChange === undefined) {
      return { status: "unsupported", reason: NEEDS_NEWER }
    }
    if (args.keyProviderId !== undefined && !supportsProviderKeyReuse(meta)) return { status: "unsupported", reason: "这个 VoxLoom 版本还不能共用密钥，请先更新。" }
    const { change } = await backend.createChange({ tool, args })
    if (change.state === "pending") {
      const noFields = !Array.isArray(change.fields) || change.fields.length === 0
      const itemsOk = change.items.length > 0 && change.items.every((item) => allowedKeys.has(item.key))
      if (change.tool !== tool || !noFields || !itemsOk) {
        await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
        throw new AgentApiError("proposal_changed", `VoxLoom proposed something other than ${verb}, so nothing was applied.`, 0)
      }
      const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
      if (decided.state !== "applied") {
        const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
        throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not apply ${verb} (state: ${decided.state}).${why}`, 0)
      }
    } else if (change.state !== "applied" || change.tool !== tool) {
      throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not apply ${verb} (state: ${change.state}).`, 0)
    }
    return projectList(await backend.imagegenProviders())
  })
}

export async function updateImagegenProvider(
  registry: BackendRegistry,
  input: {
    botId: string
    providerId: string
    /** Use the key of this chat provider. With the other fields it also adds a provider, without asking for a key. */
    keyProviderId?: string
    label?: string
    adapter?: ImagegenAdapterKind
    baseUrl?: string
    models?: string[]
    defaultModel?: string
    size?: string
    quality?: ImagegenQuality
    watermark?: boolean
    setDefault?: boolean
    revision?: number
  },
): Promise<ImagegenProvidersListOutcome> {
  const args: Record<string, unknown> = {
    providerId: input.providerId,
    ...(input.keyProviderId === undefined ? {} : { keyProviderId: input.keyProviderId }),
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.adapter === undefined ? {} : { adapter: input.adapter }),
    ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
    ...(input.models === undefined ? {} : { models: input.models }),
    ...(input.defaultModel === undefined ? {} : { defaultModel: input.defaultModel }),
    ...(input.size === undefined ? {} : { size: input.size }),
    ...(input.quality === undefined ? {} : { quality: input.quality }),
    ...(input.watermark === undefined ? {} : { watermark: input.watermark }),
    ...(input.setDefault === undefined ? {} : { setDefault: input.setDefault }),
    ...(input.revision === undefined ? {} : { revision: input.revision }),
  }
  return await applyConfirmedChange(registry, input.botId, UPDATE_IMAGEGEN_PROVIDER_TOOL, args, input.keyProviderId === undefined ? UPDATE_ALLOWED_KEYS : new Set([...UPDATE_ALLOWED_KEYS, "apiKey"]), "the image provider update")
}

export async function rotateImagegenProviderKey(
  registry: BackendRegistry,
  secure: SecureInput,
  botId: string,
  providerId: string,
  revision?: number,
): Promise<ImagegenKeyOutcome> {
  if (registry.get(botId)?.kind === "a2a") throw new AgentApiError("unsupported", NOT_VOXLOOM, 0)
  const change = await registry.call(botId, async (backend) => {
    const meta = await backend.meta()
    if (!supportsImagegen(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
      throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
    }
    return (await backend.createChange({
      tool: ROTATE_IMAGEGEN_KEY_TOOL,
      args: { providerId, ...(revision === undefined ? {} : { revision }) },
    })).change
  })
  if (
    change.tool !== ROTATE_IMAGEGEN_KEY_TOOL ||
    change.state !== "pending" ||
    !Array.isArray(change.fields) ||
    change.fields.length !== 1 ||
    change.fields[0]?.name !== "apiKey" ||
    change.fields[0].secret !== true
  ) {
    throw new AgentApiError("proposal_changed", "VoxLoom did not ask for the image provider API key securely. Try again.", 0)
  }
  const opened = secure.open(botId, change, "other", { legacyLabels: false })
  return opened.status === "opened"
    ? { status: "awaiting_key", changeId: change.changeId }
    : { status: "busy", changeId: change.changeId, message: opened.message }
}

export async function removeImagegenProvider(
  registry: BackendRegistry,
  botId: string,
  providerId: string,
  revision?: number,
): Promise<ImagegenProvidersListOutcome> {
  return await applyConfirmedChange(
    registry,
    botId,
    REMOVE_IMAGEGEN_PROVIDER_TOOL,
    { providerId, ...(revision === undefined ? {} : { revision }) },
    REMOVE_ALLOWED_KEYS,
    "removing this image provider",
  )
}

export async function setDefaultImagegen(
  registry: BackendRegistry,
  botId: string,
  providerId?: string,
  model?: string,
): Promise<ImagegenProvidersListOutcome> {
  const args: Record<string, unknown> = {
    ...(providerId === undefined ? {} : { providerId }),
    ...(model === undefined ? {} : { model }),
  }
  return await applyConfirmedChange(registry, botId, SET_DEFAULT_IMAGEGEN_TOOL, args, DEFAULT_ALLOWED_KEYS, "the default image generation setting")
}
