// Add a model (design D4), the main-process side. The page sends the non-secret arguments through one typed call; this module
// asks the server what the tool takes (`GET /changes/tools`, nothing about the arguments is hard-coded here), creates the app-origin
// Change, and opens the secure-input window for the key. The page never names a tool. After the Change applied it says what
// happened to VoxLoom's executor (refresh, restart or what the user must do).
import { AgentApiError, type AgentBackend, type ChangeInfo, type ChangeTool } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { LocalModelChoice, ModelAddedView, ModelAddOutcome, ModelAddValues, ModelFieldSpec, ModelSpecOutcome } from "../shared/model.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry } from "./backends.ts"
import { discoverModelsAt } from "./local-models.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SidecarManager } from "./sidecar.ts"

/** The catalog tool behind Add a model. Named here, in the main process only; it never crosses to the page. */
export const ADD_MODEL_TOOL = "add_model_provider"
export const CONNECT_T_ONE_TOOL = "connect_t_one"
const USE_LOCAL_MODEL_TOOL = "use_discovered_local_model"
export const NEEDS_NEWER_MODELS = "Adding a model from Flybots needs a newer VoxLoom (Agent API 1.4.3). Update it with: voxloom update"
export const NOT_OPERATOR = "This VoxLoom login cannot add model providers (it needs the owner's operator login). Sign in as the owner (voxloom login), or add one in the VoxLoom Console."

const humanise = (name: string): string => {
  const words = name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The form the server's JSON schema describes: one entry per property, in the schema's order. */
export function specFields(tool: ChangeTool): ModelFieldSpec[] {
  const required = new Set(tool.inputSchema.required ?? [])
  return Object.entries(tool.inputSchema.properties).flatMap(([name, raw]): ModelFieldSpec[] => {
    const schema = (typeof raw === "object" && raw !== null ? raw : {}) as { type?: unknown; enum?: unknown; description?: unknown; maxLength?: unknown; maxItems?: unknown; items?: unknown }
    const description = typeof schema.description === "string" ? schema.description.slice(0, 500) : ""
    const base = { name, label: humanise(name), required: required.has(name), description }
    if (Array.isArray(schema.enum) && schema.enum.every((choice) => typeof choice === "string")) return [{ ...base, kind: "choice", choices: schema.enum as string[] }]
    if (schema.type === "array") return [{ ...base, kind: "list", ...(typeof schema.maxItems === "number" ? { maxItems: schema.maxItems } : {}) }]
    if (schema.type === "string") return [{ ...base, kind: "text", ...(typeof schema.maxLength === "number" ? { maxLength: schema.maxLength } : {}) }]
    return [] // a shape this dialog cannot draw: left out, the server's own validation still applies
  })
}

export class ModelSetup {
  readonly #registry: BackendRegistry
  readonly #secure: SecureInput
  readonly #sidecar: SidecarManager

  readonly #sidecarOf: (botId: string) => SidecarManager | undefined

  /** `sidecarOf`: the engine of a bot that runs on a server; every other bot is the local sidecar's. */
  constructor(deps: { registry: BackendRegistry; secure: SecureInput; sidecar: SidecarManager; sidecarOf?: (botId: string) => SidecarManager | undefined }) { this.#registry = deps.registry; this.#secure = deps.secure; this.#sidecar = deps.sidecar; this.#sidecarOf = deps.sidecarOf ?? (() => undefined) }

  async #checkLocalSetup(): Promise<void> {
    const view = this.#sidecar.view
    if (view.state !== "running" || view.bundled === undefined || view.ready?.model !== "missing") {
      throw new AgentApiError("unsupported", "Local model setup is available when the bundled VoxLoom needs its first default model.", 0)
    }
    const supported = await this.#registry.call(LOCAL_VOXLOOM_ID, async backend =>
      (await backend.listChangeTools?.())?.some(tool => tool.name === USE_LOCAL_MODEL_TOOL && tool.scope === "operator" && tool.tier === "confirm" && tool.fields.length === 0))
    if (!supported) throw new AgentApiError("unsupported", "This VoxLoom login cannot set up a discovered model. Sign in as its operator or connect a provider manually.", 0)
  }

  async discoverLocal(): Promise<LocalModelChoice[]> {
    await this.#checkLocalSetup()
    return (await Promise.all([discoverModelsAt("ollama"), discoverModelsAt("lm-studio")])).flat()
  }

  async useLocal(choice: LocalModelChoice): Promise<ModelAddedView> {
    await this.#checkLocalSetup()
    if (!(await discoverModelsAt(choice.service)).some(candidate => candidate.model === choice.model)) {
      throw new AgentApiError("not_found", "That model is no longer listed by its local service. Check that the service is running and scan again.", 0)
    }
    await this.#registry.call(LOCAL_VOXLOOM_ID, async backend => {
      if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MODELS, 0)
      const { change } = await backend.createChange({ tool: USE_LOCAL_MODEL_TOOL, args: { ...choice } })
      const expected = change.tool === USE_LOCAL_MODEL_TOOL && change.state === "pending" && change.fields?.length === 0
        && change.items.length === 2 && change.items.some(item => item.key === "service" && item.after === choice.service)
        && change.items.some(item => item.key === "model" && item.after === choice.model)
      if (!expected) {
        if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
        throw new AgentApiError("proposal_changed", "VoxLoom's proposed change did not match the selected local model. Choose it again.", 0)
      }
      const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
      if (decided.state !== "applied") throw new AgentApiError(decided.failure?.code ?? "not_applied", decided.outcome ?? "VoxLoom could not use this model. Scan again or connect a provider manually.", 0)
    })
    return this.afterApplied()
  }

  async #tool(botId: string): Promise<{ status: "ready"; tool: ChangeTool } | { status: "unsupported"; reason: string }> {
    const features = await this.#registry.features(botId, { fresh: true })
    if (!features.changes || !features.changeFields) return { status: "unsupported", reason: NEEDS_NEWER_MODELS }
    const tools = await this.#registry.call(botId, async (backend) => {
      if (backend.listChangeTools === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MODELS, 0)
      return await backend.listChangeTools()
    })
    const tool = tools.find((candidate) => candidate.name === ADD_MODEL_TOOL)
    if (tool === undefined || tool.fields.length === 0) return { status: "unsupported", reason: NOT_OPERATOR }
    return { status: "ready", tool }
  }

  async spec(botId: string): Promise<ModelSpecOutcome> {
    const found = await this.#tool(botId)
    if (found.status === "unsupported") return found
    const fields = specFields(found.tool)
    return { status: "ready", fields, secretLabel: found.tool.fields[0]?.label ?? "API key" }
  }

  async add(botId: string, values: ModelAddValues): Promise<ModelAddOutcome> {
    const found = await this.#tool(botId)
    if (found.status === "unsupported") throw new AgentApiError("unsupported", found.reason, 0)
    const allowed = new Set(Object.keys(found.tool.inputSchema.properties))
    // An argument the schema does not have (a made-up one, or a field the owner types in the secure window) is never sent.
    const stray = Object.keys(values).find((name) => !allowed.has(name))
    if (stray !== undefined) throw new AgentApiError("invalid_request", `${stray.slice(0, 40)} is not something this form asks for.`, 0)
    const args: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(values)) {
      if (Array.isArray(value)) { args[name] = value.map((entry) => entry.trim()).filter((entry) => entry !== ""); continue }
      const trimmed = value.trim()
      if (trimmed !== "" || (found.tool.inputSchema.required ?? []).includes(name)) args[name] = trimmed
    }
    let created
    try {
      created = await this.#registry.call(botId, async (backend: AgentBackend) => {
        if (backend.createChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MODELS, 0)
        return await backend.createChange({ tool: ADD_MODEL_TOOL, args })
      })
    } catch (error) {
      // The server's own validation, in its own sentence, for the dialog to show next to the form.
      if (error instanceof AgentApiError && error.code === "invalid_request" && error.toolCode === "invalid_arguments") return { status: "invalid", message: error.message }
      throw error
    }
    return this.#openKey(botId, created.change)
  }

  async connectTOne(botId: string): Promise<ModelAddOutcome> {
    const change = await this.#registry.call(botId, async backend => {
      const tool = (await backend.listChangeTools?.())?.find(item => item.name === CONNECT_T_ONE_TOOL)
      if (tool?.scope !== "operator" || tool.tier !== "confirm" || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", "T-One setup needs an operator login and a VoxLoom that supports the preset. Update VoxLoom or connect the provider manually.", 0)
      }
      return (await backend.createChange({ tool: CONNECT_T_ONE_TOOL, args: {} })).change
    })
    if (change.tool !== CONNECT_T_ONE_TOOL || change.fields?.length !== 1 || change.fields[0]?.name !== "apiKey" || change.fields[0].secret !== true) {
      throw new AgentApiError("proposal_changed", "VoxLoom did not ask for the T-One API key. Start setup again.", 0)
    }
    return this.#openKey(botId, change)
  }

  #openKey(botId: string, change: ChangeInfo): ModelAddOutcome {
    if (change.state !== "pending" || !Array.isArray(change.fields) || change.fields.length === 0) {
      throw new AgentApiError("internal_error", `VoxLoom did not hold this change for your key (state: ${change.state}). Look at Changes in the sidebar, or use the VoxLoom Console.`, 0)
    }
    const opened = this.#secure.open(botId, change, "add_model", { legacyLabels: false })
    return opened.status === "opened" ? { status: "awaiting_key", changeId: change.changeId } : { status: "busy", changeId: change.changeId, message: opened.message }
  }

  /**
   * After the model was applied. The server answers an approval with the Change only, not with the tool's result, so whether VoxLoom needs a
   * restart is read from what the sidecar reported: `voxloom up` with its own supervised executor swaps the executor within seconds
   * (no restart); an executor it did not supervise (`external`) reads models only when it starts. A sidecar this app started is restarted
   * in that case; one it only attached to is never touched, and the user is told what to do.
   */
  async afterApplied(botId?: string): Promise<ModelAddedView> {
    const sidecar = (botId === undefined ? undefined : this.#sidecarOf(botId)) ?? this.#sidecar
    sidecar.noteModelAdded()
    const view = sidecar.view
    if (view.state === "attached" || !sidecar.hasChild) {
      return { restart: "manual", message: "The model was added. This VoxLoom was started outside Flybots, so Flybots will not restart it. A VoxLoom started with `voxloom up` picks the model up within a few seconds; if an Agent still says it has no model, restart VoxLoom (and its executor)." }
    }
    if (view.ready?.executor === "external") {
      await sidecar.restart()
      return { restart: "restarted", message: "The model was added and Flybots restarted the VoxLoom it started. Its executor runs separately: if an Agent still says it has no model, restart that executor too." }
    }
    return { restart: "not_needed", message: "The model was added. VoxLoom picks it up within a few seconds; no restart is needed." }
  }
}
