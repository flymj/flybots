// Which models a new Agent can be given, in the main process. The page gets ids and labels (never a provider endpoint, an
// upstream model name or a key) and sends back one id; that id is checked against a fresh list here before `create_agent` sees it.
//
// The list comes from VoxLoom's Agent API (capability `models`, `GET /models`, SDK `listModels()`). That endpoint is not in the
// vendored SDK yet: until it is, the backend is read structurally and every server answers `unsupported` with the reason, and a new
// Agent gets VoxLoom's default model exactly as before. Once the SDK is synced, `ModelLister` is the SDK's own method.
import { AgentApiError, type AgentBackend, type Meta } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { ModelChoiceView, ModelListOutcome } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"

export const NEEDS_NEWER_MODEL_LIST = "This VoxLoom cannot list its models yet, so a new Agent uses your default model. Choosing a model needs a newer VoxLoom (voxloom update)."
export const MODEL_GONE = "That model is no longer available in VoxLoom. Choose another one and press Create again."
export const MODEL_LIST_MAX = 200
const ID_MAX = 200
const LABEL_MAX = 120

/** What the app needs from a server that lists models. Structural until the SDK carries it. */
interface ModelLister { listModels(): Promise<unknown> }
const listerOf = (backend: AgentBackend): ModelLister | null => {
  const candidate = (backend as unknown as Partial<ModelLister>).listModels
  return typeof candidate === "function" ? { listModels: () => candidate.call(backend) } : null
}
/** The server says it lists models (the `models` capability). */
export const supportsModelList = (meta: Meta): boolean => (meta as { capabilities?: Record<string, unknown> } | undefined)?.capabilities?.models === true

const oneLine = (value: string, max: number): string => value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max)

/**
 * The server's answer as the page may hold it: `{models: [...]}` or a bare array; each row needs a string `modelId` (or `id`).
 * A row without one is dropped, a missing label shows the id, and only rows the server marks `default: true` are the default
 * (the first such one; a list without one has none). Ids are deduplicated. Nothing else crosses.
 */
export function toModelChoices(raw: unknown): ModelChoiceView[] {
  const rows: unknown[] = Array.isArray(raw) ? raw : Array.isArray((raw as { models?: unknown } | null)?.models) ? (raw as { models: unknown[] }).models : []
  const seen = new Set<string>()
  let defaultTaken = false
  const out: ModelChoiceView[] = []
  for (const row of rows.slice(0, MODEL_LIST_MAX)) {
    if (typeof row !== "object" || row === null) continue
    const r = row as Record<string, unknown>
    const rawId = typeof r.modelId === "string" ? r.modelId : typeof r.id === "string" ? r.id : ""
    // An id is sent back exactly as the server wrote it: one that would need cleaning is not offered.
    if (rawId === "" || rawId.length > ID_MAX || oneLine(rawId, ID_MAX) !== rawId || seen.has(rawId)) continue
    seen.add(rawId)
    const label = typeof r.label === "string" && oneLine(r.label, LABEL_MAX) !== "" ? oneLine(r.label, LABEL_MAX) : rawId
    const isDefault = !defaultTaken && (r.default === true || r.isDefault === true)
    if (isDefault) defaultTaken = true
    out.push({ id: rawId, label, isDefault })
  }
  return out
}

export class ModelCatalog {
  readonly #registry: BackendRegistry
  constructor(registry: BackendRegistry) { this.#registry = registry }

  async list(botId: string): Promise<ModelListOutcome> {
    return await this.#registry.call(botId, async (backend): Promise<ModelListOutcome> => {
      const lister = listerOf(backend)
      if (lister === null || !supportsModelList(await backend.meta())) return { status: "unsupported", reason: NEEDS_NEWER_MODEL_LIST }
      return { status: "listed", models: toModelChoices(await lister.listModels()) }
    })
  }

  /** The id the page chose, if the server still lists it; otherwise an error the dialog shows (nothing is created). */
  async check(botId: string, model: string): Promise<string> {
    const listed = await this.list(botId)
    if (listed.status === "unsupported") throw new AgentApiError("unsupported", NEEDS_NEWER_MODEL_LIST, 0)
    if (!listed.models.some((choice) => choice.id === model)) throw new AgentApiError("model_unavailable", MODEL_GONE, 0)
    return model
  }
}
