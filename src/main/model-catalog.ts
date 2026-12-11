// Which models a new Agent can be given, in the main process. The page gets ids and labels (never a provider endpoint, an
// upstream model name or a key) and sends back one id; that id is checked against a fresh list here before `create_agent` sees it.
// The list is VoxLoom's `GET /models` (Agent API capability `models`, SDK `listModels()`); an older server answers `unsupported` with
// the reason, and a new Agent then gets the default model.
import { createHash } from "node:crypto"
import { AgentApiError, supportsModelExecutorState, supportsModels, supportsProviders, type ChangeInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { CONTEXT_WINDOW_MAX_TOKENS, CONTEXT_WINDOW_MIN_TOKENS, THINKING_EFFORT_LEVELS, type AgentEffortOutcome, type AgentModelOutcome, type DefaultModelOutcome, type ModelCapabilitiesView, type ModelChoiceView, type ModelContextWindowSource, type ModelListOutcome, type ModelReasoningView } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"

export const NEEDS_NEWER_MODEL_LIST = "This VoxLoom cannot list its models yet, so a new Agent uses your default model. Choosing a model needs a newer VoxLoom (voxloom update)."
export const MODEL_GONE = "That model is no longer available in VoxLoom. Choose another one and press Create again."
export const MODEL_LIST_MAX = 200
const ID_MAX = 200
const LABEL_MAX = 120

const oneLine = (value: string, max: number): string => value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max)

/**
 * The reasoning control a model row carries, as the page may hold it: only known effort levels (deduplicated, bounded), a default
 * that is one of them, and `none` when the server explicitly allows turning thinking off. A row without usable levels offers
 * no control at all.
 */
export function toReasoning(raw: unknown): ModelReasoningView | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const levels: string[] = []
  if (Array.isArray(r.levels)) {
    for (const level of r.levels.slice(0, 16)) {
      if (typeof level === "string" && (THINKING_EFFORT_LEVELS as readonly string[]).includes(level) && !levels.includes(level)) levels.push(level)
    }
  }
  if (r.offAllowed === true && !levels.includes("none")) levels.unshift("none")
  if (levels.length === 0) return undefined
  return {
    levels,
    ...(typeof r.default === "string" && levels.includes(r.default) ? { default: r.default } : {}),
    ...(r.offAllowed === false ? { offAllowed: false } : {}),
  }
}

export function toCapabilities(raw: unknown): ModelCapabilitiesView | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.imageInput !== "boolean" || typeof r.pdfInput !== "boolean") return undefined
  const source = r.source === "user" || r.source === "probed" || r.source === "inferred" ? r.source : "probed"
  return { imageInput: r.imageInput, pdfInput: r.pdfInput, source }
}

const CONTEXT_WINDOW_SOURCES: ReadonlySet<string> = new Set(["explicit", "provider", "default", "family_default", "fallback"])

export function toContextWindow(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw)) return undefined
  if (raw < CONTEXT_WINDOW_MIN_TOKENS || raw > CONTEXT_WINDOW_MAX_TOKENS) return undefined
  return raw
}

export function toContextWindowSource(raw: unknown): ModelContextWindowSource | undefined {
  return typeof raw === "string" && CONTEXT_WINDOW_SOURCES.has(raw) ? (raw as ModelContextWindowSource) : undefined
}

/**
 * The server's answer as the page may hold it: `{models: [...]}` or a bare array; each row needs a string `modelId` (or `id`).
 * A row without one is dropped, a missing label shows the id, and only rows the server marks `default: true` are the default
 * (the first such one; a list without one has none). Ids are deduplicated. Only the reasoning control, capability flags, and context window may also cross; nothing else.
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
    const reasoning = toReasoning(r.reasoning)
    const capabilities = toCapabilities(r.capabilities)
    const contextWindow = toContextWindow(r.contextWindow)
    const contextWindowSource = contextWindow === undefined ? undefined : toContextWindowSource(r.contextWindowSource)
    out.push({
      id: rawId, label, isDefault,
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(capabilities === undefined ? {} : { capabilities }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(contextWindowSource === undefined ? {} : { contextWindowSource }),
    })
  }
  return out
}

export class ModelCatalog {
  readonly #registry: BackendRegistry
  constructor(registry: BackendRegistry) { this.#registry = registry }

  async list(botId: string): Promise<ModelListOutcome> {
    return await this.#registry.call(botId, async (backend): Promise<ModelListOutcome> => {
      const meta = backend.listModels === undefined ? null : await backend.meta()
      if (backend.listModels === undefined || meta === null || !supportsModels(meta)) return { status: "unsupported", reason: NEEDS_NEWER_MODEL_LIST }
      // Where the engine says whether its executor has read the current model configuration, one read gives the list and that fact together.
      if (backend.modelsState !== undefined && supportsModelExecutorState(meta)) {
        const state = await backend.modelsState()
        return { status: "listed", models: toModelChoices(state.models), ...(typeof state.executorCurrent === "boolean" ? { executorCurrent: state.executorCurrent } : {}) }
      }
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

  /** The effort the page chose for a new Agent, if the chosen model (or the default one) offers it; otherwise an error the dialog shows. */
  async checkEffort(botId: string, model: string | undefined, effort: string | null): Promise<string | null> {
    if (effort === null || effort === "auto") return effort
    const listed = await this.list(botId)
    const choice = listed.status === "listed"
      ? (model === undefined ? listed.models.find((row) => row.isDefault) : listed.models.find((row) => row.id === model))
      : undefined
    const reasoning = choice?.reasoning
    if (reasoning === undefined || !reasoning.levels.includes(effort) || (effort === "none" && reasoning.offAllowed === false)) {
      throw new AgentApiError("effort_unsupported", EFFORT_NOT_OFFERED, 0)
    }
    return effort
  }
}

// ---------------------------------------------------------------- changing an Agent's model

/** What VoxLoom stores for an Agent that follows the default model. Named here, in the main process only; the page sends null. */
export const FOLLOW_DEFAULT = "platform:default"
const UPDATE_TOOL = "update_agent"
export const NEEDS_NEWER_MODEL_CHANGE = "Changing an Agent's model from Flybots needs a newer VoxLoom (voxloom update)."
export const MODEL_PROPOSAL_CHANGED = "VoxLoom proposed something other than the model you picked, so nothing was approved. Pick the model again."

/**
 * Whether a pending `update_agent` Change sets the Agent's model to `target` (plus at most an automatic
 * `thinkingEffort: "auto"` fallback when the new model does not offer the Agent's previous effort), and nothing else.
 * Anything else is not what the user's pick confirms, and is never approved.
 */
export function modelProposalMatches(change: ChangeInfo, target: string): boolean {
  if (change.tool !== UPDATE_TOOL || change.state !== "pending" || (Array.isArray(change.fields) && change.fields.length > 0)) return false
  if (change.items.length !== 1 && change.items.length !== 2) return false
  let hasModel = false
  let hasAutoEffort = false
  for (const item of change.items) {
    if (item.field === "modelId" && item.after === target && !hasModel) hasModel = true
    else if (item.field === "thinkingEffort" && item.after === "auto" && !hasAutoEffort) hasAutoEffort = true
    else return false
  }
  return hasModel
}

/**
 * Sets an Agent's model: one the server lists, or `null` to follow the default again. Like attaching skills (agent-creation.ts), the
 * change is a confirm-tier Change; the user's pick in the conversation header is the confirmation, so it is approved here, and only
 * when it sets that model (plus an optional `"auto"` thinking-effort fallback when the target model does not offer the current effort).
 * The Agent's revision is read fresh, so a stale page cannot overwrite a newer definition.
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
    const currentEffort = typeof current.thinkingEffort === "string" ? current.thinkingEffort : null
    let fallbackEffort: "auto" | undefined
    if (currentEffort !== null && currentEffort !== "auto") {
      const reasoning = await effectiveReasoning(registry, catalog, input.botId, target)
      const offered = reasoning !== undefined && reasoning.levels.includes(currentEffort) && (currentEffort !== "none" || reasoning.offAllowed !== false)
      if (!offered) fallbackEffort = "auto"
    }
    const { change } = await backend.createChange({
      tool: UPDATE_TOOL,
      args: { ref: input.ref, expectedRevision: current.revision, model: target, ...(fallbackEffort === undefined ? {} : { thinkingEffort: fallbackEffort }) },
    })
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
export const NEEDS_NEWER_DEFAULT_MODEL = "Changing the default model from Flybots needs a newer VoxLoom (voxloom update)."

// Mirrors VoxLoom's `sharedModelId` (`src/executor/link-server.ts` & `src/accounts/provision-applier.ts`) so a catalog model id
// from `GET /models` maps back reliably to its `(providerId, model)` pair even when provider or model ids contain dots or slashes.
const RUNTIME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/
function sanitizeModelSegment(modelId: string): string {
  return modelId.replace(/[^a-zA-Z0-9_.:-]+/gu, "-").replace(/^[^a-zA-Z0-9]+/u, "")
}
function voxloomSharedModelId(providerId: string, modelId: string): string {
  const sanitized = sanitizeModelSegment(modelId)
  const direct = `${providerId}.${sanitized}`
  if (sanitized !== "" && direct.length <= 128 && RUNTIME_ID_RE.test(direct)) return direct
  const digest = createHash("sha256").update(modelId).digest("hex").slice(0, 32)
  const safeProvider = sanitizeModelSegment(providerId) || "provider"
  return `${safeProvider.slice(0, 95)}.${digest}`.slice(0, 128)
}

export interface ProviderModelsHint {
  providerId: string
  sharedModels: readonly string[]
  models?: readonly string[]
}

/**
 * Resolves a catalog `modelId` (from `GET /models`) back to `{ providerId, model }` for `set_default_model`.
 * Uses the provider catalog when available (exact match against VoxLoom's `sharedModelId`, `<provider>.<model>`, or `<provider>/<model>`),
 * and falls back to splitting on `/` or `.` when the server does not expose `GET /providers`.
 */
export function resolveProviderAndModel(modelId: string, providers?: readonly ProviderModelsHint[]): { providerId: string; model: string } | null {
  if (providers !== undefined) {
    for (const provider of providers) {
      const candidates = provider.sharedModels.length > 0 ? provider.sharedModels : (provider.models ?? [])
      for (const model of candidates) {
        if (
          voxloomSharedModelId(provider.providerId, model) === modelId
          || `${provider.providerId}.${model}` === modelId
          || `${provider.providerId}/${model}` === modelId
        ) {
          return { providerId: provider.providerId, model }
        }
      }
    }
  }
  const slash = modelId.indexOf("/")
  if (slash > 0 && slash < modelId.length - 1) {
    return { providerId: modelId.slice(0, slash), model: modelId.slice(slash + 1) }
  }
  const dot = modelId.indexOf(".")
  if (dot > 0 && dot < modelId.length - 1) {
    return { providerId: modelId.slice(0, dot), model: modelId.slice(dot + 1) }
  }
  return null
}

/**
 * Sets VoxLoom's platform default model to `modelId` (as listed by `models.list`).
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
  return await registry.call(input.botId, async (backend): Promise<DefaultModelOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_DEFAULT_MODEL, 0)
    let providers: readonly ProviderModelsHint[] | undefined
    try {
      const meta = await backend.meta()
      if (supportsProviders(meta) && backend.providers !== undefined) {
        providers = (await backend.providers()).providers
      }
    } catch {
      providers = undefined
    }
    const resolved = resolveProviderAndModel(input.modelId, providers)
    if (resolved === null) {
      throw new AgentApiError("invalid_request", "This model id cannot be split into a provider and model.", 0)
    }
    const { providerId, model } = resolved
    const expectedAfter = `${providerId}/${model}`
    const { change } = await backend.createChange({ tool: SET_DEFAULT_MODEL_TOOL, args: { providerId, model } })
    if (change.state === "applied" && change.tool === SET_DEFAULT_MODEL_TOOL) return { status: "done" }
    const after = change.items[0]?.after
    const matches = change.tool === SET_DEFAULT_MODEL_TOOL && change.state === "pending"
      && (!Array.isArray(change.fields) || change.fields.length === 0)
      && change.items.length === 1 && change.items[0]?.key === "defaultModel"
      && (after === expectedAfter || after === input.modelId)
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

// ---------------------------------------------------------------- changing an Agent's thinking effort

export const NEEDS_NEWER_EFFORT_CHANGE = "Changing an Agent's thinking effort from Flybots needs a newer VoxLoom (voxloom update)."
export const EFFORT_PROPOSAL_CHANGED = "VoxLoom proposed something other than the thinking effort you picked, so nothing was approved. Pick the effort again."
export const EFFORT_NOT_OFFERED = "This model does not offer that thinking effort. Pick one it lists, or choose the model default."

/**
 * Whether a pending `update_agent` Change sets exactly the Agent's thinking effort to `target` (null = the model default) and
 * nothing else. Anything else is not what the user's pick confirms, and is never approved.
 */
export function effortProposalMatches(change: ChangeInfo, target: string | null): boolean {
  if (change.tool !== UPDATE_TOOL || change.state !== "pending" || (Array.isArray(change.fields) && change.fields.length > 0)) return false
  if (change.items.length !== 1) return false
  const item = change.items[0]!
  // VoxLoom shows a null value as "（无）" in a proposal's items; a level is shown exactly as written.
  const after = target === null ? "（无）" : target
  return item.field === "thinkingEffort" && item.after === after
}

/** The effort levels the Agent's effective model offers: its pinned model, or the default one when it follows the default. */
async function effectiveReasoning(registry: BackendRegistry, catalog: ModelCatalog, botId: string, modelId: unknown): Promise<ModelReasoningView | undefined> {
  const listed = await catalog.list(botId)
  if (listed.status !== "listed") return undefined
  const choice = typeof modelId === "string" && modelId !== "" && modelId !== FOLLOW_DEFAULT
    ? listed.models.find((model) => model.id === modelId)
    : listed.models.find((model) => model.isDefault)
  return choice?.reasoning
}

/**
 * Sets an Agent's thinking effort (`none` = off, `auto` = the runtime chooses, null = the model's default), validated against the
 * effective model's reasoning profile before anything is written. Like the model pin, an increase is a confirm-tier Change and the
 * user's pick is the confirmation: approved here only when the proposal sets exactly that effort.
 */
export async function setAgentEffort(registry: BackendRegistry, catalog: ModelCatalog, input: { botId: string; ref: string; effort: string | null }): Promise<AgentEffortOutcome> {
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes || !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_EFFORT_CHANGE, 0)
  return await registry.call(input.botId, async (backend): Promise<AgentEffortOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_EFFORT_CHANGE, 0)
    const current = (await backend.agents()).find((agent) => agent.ref === input.ref)
    if (current === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more.", 404)
    if (input.effort !== null && input.effort !== "auto") {
      const reasoning = await effectiveReasoning(registry, catalog, input.botId, current.modelId)
      const offered = reasoning !== undefined && reasoning.levels.includes(input.effort) && (input.effort !== "none" || reasoning.offAllowed !== false)
      if (!offered) throw new AgentApiError("effort_unsupported", EFFORT_NOT_OFFERED, 0)
    }
    const now = typeof current.thinkingEffort === "string" ? current.thinkingEffort : null
    if (now === input.effort) return { status: "unchanged" }
    const { change } = await backend.createChange({ tool: UPDATE_TOOL, args: { ref: input.ref, expectedRevision: current.revision, thinkingEffort: input.effort } })
    if (change.state === "applied" && change.tool === UPDATE_TOOL) return { status: "done" }
    if (!effortProposalMatches(change, input.effort)) {
      if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", EFFORT_PROPOSAL_CHANGED, 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state === "applied") return { status: "done" }
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not change the thinking effort (state: ${decided.state}).${why}`, 0)
  })
}
