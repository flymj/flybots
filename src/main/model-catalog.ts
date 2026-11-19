// Which models a new Agent can be given, in the main process. The page gets ids and labels (never a provider endpoint, an
// upstream model name or a key) and sends back one id; that id is checked against a fresh list here before `create_agent` sees it.
// The list is VoxLoom's `GET /models` (Agent API capability `models`, SDK `listModels()`); an older server answers `unsupported` with
// the reason, and a new Agent then gets the default model.
import { AgentApiError, supportsModels, type ChangeInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { AgentModelOutcome, DefaultModelOutcome, ModelChoiceView, ModelListOutcome } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"

export const NEEDS_NEWER_MODEL_LIST = "This VoxLoom cannot list its models yet, so a new Agent uses your default model. Choosing a model needs a newer VoxLoom (voxloom update)."
export const MODEL_GONE = "That model is no longer available in VoxLoom. Choose another one and press Create again."
export const MODEL_LIST_MAX = 200
const ID_MAX = 200
const LABEL_MAX = 120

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
      if (backend.listModels === undefined || !supportsModels(await backend.meta())) return { status: "unsupported", reason: NEEDS_NEWER_MODEL_LIST }
      return { status: "listed", models: toModelChoices(await backend.listModels()) }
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

// ---------------------------------------------------------------- changing an Agent's model

/** What VoxLoom stores for an Agent that follows the default model. Named here, in the main process only; the page sends null. */
export const FOLLOW_DEFAULT = "platform:default"
const UPDATE_TOOL = "update_agent"
export const NEEDS_NEWER_MODEL_CHANGE = "Changing an Agent's model from Flybots needs a newer VoxLoom (voxloom update). You can change it in the VoxLoom Console."
export const MODEL_PROPOSAL_CHANGED = "VoxLoom proposed something other than the model you picked, so nothing was approved. Pick the model again."

/**
 * Whether a pending `update_agent` Change sets exactly the Agent's model to `target` and nothing else: one item, field `modelId`, the
 * `after` the user picked, no owner fields. Anything else is not what the user's pick confirms, and is never approved.
 */
export function modelProposalMatches(change: ChangeInfo, target: string): boolean {
  if (change.tool !== UPDATE_TOOL || change.state !== "pending" || (Array.isArray(change.fields) && change.fields.length > 0)) return false
  if (change.items.length !== 1) return false
  const item = change.items[0]!
  return item.field === "modelId" && item.after === target
}

/**
 * Sets an Agent's model: one the server lists, or `null` to follow the default again. Like attaching skills (agent-creation.ts), the
 * change is a confirm-tier Change; the user's pick in the conversation header is the confirmation, so it is approved here, and only
 * when it sets exactly that model. The Agent's revision is read fresh, so a stale page cannot overwrite a newer definition.
 */
export async function setAgentModel(registry: BackendRegistry, catalog: ModelCatalog, input: { botId: string; ref: string; model: string | null }): Promise<AgentModelOutcome> {
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes || !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_MODEL_CHANGE, 0)
  if (input.model !== null) await catalog.check(input.botId, input.model)
  const target = input.model ?? FOLLOW_DEFAULT
  return await registry.call(input.botId, async (backend): Promise<AgentModelOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MODEL_CHANGE, 0)
    const current = (await backend.agents()).find((agent) => agent.ref === input.ref)
    // Only an Agent the server lists for this owner: a ref the page made up is not followed.
    if (current === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more.", 404)
    const now = typeof current.modelId === "string" ? current.modelId : current.modelSource === "platform_default" ? FOLLOW_DEFAULT : null
    if (now === target) return { status: "unchanged" }
    const { change } = await backend.createChange({ tool: UPDATE_TOOL, args: { ref: input.ref, expectedRevision: current.revision, model: target } })
    if (change.state === "applied" && change.tool === UPDATE_TOOL) return { status: "done" }
    if (!modelProposalMatches(change, target)) {
      // Not what the user picked: never approved, and withdrawn so it does not wait in the inbox.
      if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", MODEL_PROPOSAL_CHANGED, 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state === "applied") return { status: "done" }
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not change the model (state: ${decided.state}).${why}`, 0)
  })
}

const SET_DEFAULT_MODEL_TOOL = "set_default_model"
export const NEEDS_NEWER_DEFAULT_MODEL = "Changing the default model from Flybots needs a newer VoxLoom (voxloom update). You can change it in the VoxLoom Console."

/**
 * Sets VoxLoom's platform default model to `modelId` (`<providerId>/<model>` as listed by `models.list`).
 * Confirms the pending `set_default_model` Change only when it sets that exact default model.
 */
export async function setDefaultModel(registry: BackendRegistry, catalog: ModelCatalog, input: { botId: string; modelId: string }): Promise<DefaultModelOutcome> {
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes || !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_DEFAULT_MODEL, 0)
  const listed = await catalog.list(input.botId)
  if (listed.status === "unsupported") throw new AgentApiError("unsupported", NEEDS_NEWER_DEFAULT_MODEL, 0)
  const choice = listed.models.find((m) => m.id === input.modelId)
  if (choice === undefined) throw new AgentApiError("model_unavailable", MODEL_GONE, 0)
  if (choice.isDefault) return { status: "unchanged" }
  const slash = input.modelId.indexOf("/")
  if (slash <= 0 || slash === input.modelId.length - 1) {
    throw new AgentApiError("invalid_request", "This model id cannot be split into a provider and model.", 0)
  }
  const providerId = input.modelId.slice(0, slash)
  const model = input.modelId.slice(slash + 1)
  return await registry.call(input.botId, async (backend): Promise<DefaultModelOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_DEFAULT_MODEL, 0)
    const { change } = await backend.createChange({ tool: SET_DEFAULT_MODEL_TOOL, args: { providerId, model } })
    if (change.state === "applied" && change.tool === SET_DEFAULT_MODEL_TOOL) return { status: "done" }
    const matches = change.tool === SET_DEFAULT_MODEL_TOOL && change.state === "pending"
      && (!Array.isArray(change.fields) || change.fields.length === 0)
      && change.items.length === 1 && change.items[0]?.key === "defaultModel" && change.items[0]?.after === input.modelId
    if (!matches) {
      if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", MODEL_PROPOSAL_CHANGED, 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state === "applied") return { status: "done" }
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not change the default model (state: ${decided.state}).${why}`, 0)
  })
}
