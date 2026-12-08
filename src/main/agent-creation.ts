// Creating an Agent from the app (design D1, D7), in the main process. The page names a bot, a name, a purpose and the skills
// the dialog showed; it never names a tool or passes arguments. Two steps:
//   1. `create_agent` with the starter persona and an idempotency key derived from the dialog's submission id, so a retry of
//      the same submission cannot create a second Agent. Nothing is created when it fails.
//   2. When skills were ticked, `attach_agent_skills`: a confirm-tier Change. It is approved here ONLY when its items name exactly
//      the skills the dialog showed (the user's Create click was made against that list); otherwise nothing is approved and the
//      page is told the list changed. A failure here leaves a real Agent without skills: said plainly, never rolled back.
import { AgentApiError, supportsLibrarySkills, type AgentBackend, type ChangeInfo, type LibrarySkill } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { LibrarySkillView, NewAgentOutcome, NewAgentRef, SkillsListOutcome } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import { AGENT_NAME_MAX, oneLine, PURPOSE_MAX, starterPersona } from "./starter-persona.ts"

export const NEEDS_NEWER_CREATE = "Creating an Agent needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"
export const NEEDS_NEWER_SKILLS = "This VoxLoom cannot list your skills yet; it needs a newer version. Update it with: voxloom update. You can still create the Agent without skills."

/** The Agent was refused for want of a model: nothing was created. What the user can do about it is the dialog's sentence (state/new-agent.ts), with F5's in-app Add a model button. */
export const NO_MODEL_MESSAGE = "VoxLoom has no model yet, so no Agent was created."
/** The error code of that refusal, as the page sees it. */
export const NO_MODEL_CODE = "default_model_unavailable"

const IDEMPOTENCY_PREFIX = "flybots-new-agent:"
const ATTACH_TOOL = "attach_agent_skills"
const UPDATE_TOOL = "update_agent"
const DELETE_TOOL = "delete_agent"
export const NEEDS_NEWER_DELETE = "Deleting an Agent needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"

function deleteProposalMatches(change: ChangeInfo): boolean {
  return change.tool === DELETE_TOOL
    && change.state === "pending"
    && change.tier === "confirm"
    && change.items.length === 1
    && change.items[0]?.key === "agent"
}

const skillView = (skill: LibrarySkill): LibrarySkillView => ({
  name: String(skill.name).slice(0, 128), description: typeof skill.description === "string" ? skill.description.slice(0, 500) : "",
  level: skill.level === "write" || skill.level === "high" ? skill.level : "read",
})

/**
 * Whether a pending attach Change lists exactly `shown`, nothing more and nothing less. Each item names its skill in the machine fields
 * the server writes (`field: "skills"`, `key: "skills+:<name>"`); the label is host wording and is not read. Every item must name one
 * shown skill and every shown skill exactly one item. Anything unreadable fails: nothing is approved on a guess.
 *
 * `legacyLabels` is true only for a server that lacks `changeFields` (VoxLoom before V4; its items carry no `key`): there the skill is the
 * suffix of the label, the longest shown name winning (so "pdf" never claims "my pdf"). A server that has `changeFields` never reaches it.
 */
export function proposalMatches(change: ChangeInfo, shown: readonly string[], reading: { legacyLabels?: boolean } = {}): boolean {
  if (change.tool !== ATTACH_TOOL || change.state !== "pending" || change.tier !== "confirm") return false
  if (Array.isArray(change.fields) && change.fields.length > 0) return false
  const names = [...new Set(shown)]
  if (names.length !== shown.length || change.items.length !== names.length) return false
  const claimed = new Map<string, number>()
  for (const item of change.items) {
    const name = reading.legacyLabels === true && typeof item.key !== "string" ? legacyName(item.label, names) : machineName(item, names)
    if (name === undefined) return false
    claimed.set(name, (claimed.get(name) ?? 0) + 1)
  }
  return names.every((name) => claimed.get(name) === 1)
}

const SKILL_KEY = "skills+:"
/** The shown skill an item names by its machine fields, or undefined. */
function machineName(item: { key?: unknown; field?: unknown }, names: readonly string[]): string | undefined {
  if (item.field !== "skills" || typeof item.key !== "string" || !item.key.startsWith(SKILL_KEY)) return undefined
  const name = item.key.slice(SKILL_KEY.length)
  return names.includes(name) ? name : undefined
}
function legacyName(label: unknown, names: readonly string[]): string | undefined {
  const text = typeof label === "string" ? label.trim() : ""
  return names.filter((name) => text === name || text.endsWith(` ${name}`) || text.endsWith(`:${name}`) || text.endsWith(`：${name}`)).sort((a, b) => b.length - a.length)[0]
}

/**
 * The server refused `create_agent` for want of a model. The tool's own code (`toolCode`) says so; only a server without `changeFields`
 * (which has no `toolCode`) is recognised by the start of its message, as F4b did.
 */
const isNoModel = (error: unknown, legacyLabels: boolean): boolean => {
  if (!(error instanceof AgentApiError)) return false
  if (error.toolCode !== undefined) return error.toolCode === NO_MODEL_CODE
  return legacyLabels && error.code === "invalid_request" && error.message.startsWith(NO_MODEL_CODE)
}
/** The library changed under the dialog: the skill is gone or differs from the one the list showed. */
const listChangedCode = (error: unknown): boolean => error instanceof AgentApiError && (error.code === "skill_changed" || error.code === "confirmation_mismatch")

/** `model`: an id the caller already checked against the server's list (model-catalog.ts); absent: VoxLoom's default model.
 * `thinkingEffort`: a level the caller already checked against that model's reasoning profile; absent or null: the model default. */
export interface CreateInput { botId: string; submission: string; name: string; purpose?: string; skills: string[]; model?: string; thinkingEffort?: string | null
  /** Full instructions to create the Agent with (a placed proposal that exposes them); absent: the starter persona. */
  instructions?: string }
export interface AttachInput { botId: string; ref: string; skills: string[] }

export class AgentCreation {
  readonly #registry: BackendRegistry
  constructor(registry: BackendRegistry) { this.#registry = registry }

  /** The owner's library skills, or the reason the server cannot say. A2A bots never get here (the handler refuses them). */
  async listSkills(botId: string): Promise<SkillsListOutcome> {
    return await this.#registry.call(botId, async (backend): Promise<SkillsListOutcome> => {
      if (backend.listLibrarySkills === undefined || !supportsLibrarySkills(await backend.meta())) return { status: "unsupported", reason: NEEDS_NEWER_SKILLS }
      return { status: "listed", skills: (await backend.listLibrarySkills()).map(skillView) }
    })
  }

  async create(input: CreateInput): Promise<NewAgentOutcome> {
    const name = oneLine(input.name)
    if (name === "" || name.length > AGENT_NAME_MAX) throw new AgentApiError("invalid_request", `The name must be 1 to ${AGENT_NAME_MAX} characters.`, 0)
    if (input.purpose !== undefined && oneLine(input.purpose).length > PURPOSE_MAX) throw new AgentApiError("invalid_request", `The purpose must be at most ${PURPOSE_MAX} characters.`, 0)
    const features = await this.#registry.features(input.botId, { fresh: true })
    if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
    const legacyLabels = !features.changeFields
    const agent = await this.#registry.call(input.botId, async (backend): Promise<NewAgentRef> => {
      if (backend.createChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
      try {
        const { result } = await backend.createChange({ tool: "create_agent", args: { name, ...(input.model === undefined ? {} : { model: input.model }), ...(input.thinkingEffort === undefined ? {} : { thinkingEffort: input.thinkingEffort }), instructions: input.instructions ?? starterPersona(name, input.purpose), idempotencyKey: `${IDEMPOTENCY_PREFIX}${input.submission}` } })
        return refOf(result, name)
      } catch (error) {
        if (isNoModel(error, legacyLabels)) throw new AgentApiError(NO_MODEL_CODE, NO_MODEL_MESSAGE, 0)
        throw error
      }
    })
    return input.skills.length === 0 ? { status: "done", agent, attached: [] } : await this.#attach(input.botId, agent, input.skills, legacyLabels)
  }

  /** Permanently deletes an owned local Agent on VoxLoom: disables it first if enabled, then confirms `delete_agent`. */
  async delete(input: { botId: string; ref: string }): Promise<void> {
    const features = await this.#registry.features(input.botId, { fresh: true })
    if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_DELETE, 0)
    await this.#registry.call(input.botId, async (backend): Promise<void> => {
      if (backend.createChange === undefined || backend.decideChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_DELETE, 0)
      }
      const current = (await backend.agents()).find((candidate) => candidate.ref === input.ref)
      if (current === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more.", 404)
      if (current.access !== "owner") throw new AgentApiError("forbidden", "Only the owner of this Agent can delete it.", 403)
      if (current.kind === "a2a") throw new AgentApiError("invalid_request", "Remove a remote A2A Agent from its Remote A2A panel.", 0)

      let revision = current.revision
      if (current.enabled !== false) {
        const disabled = await backend.createChange({
          tool: UPDATE_TOOL,
          args: { ref: current.ref, expectedRevision: current.revision, enabled: false },
        })
        if (disabled.change.state === "pending") {
          const decided = await backend.decideChange(disabled.change.changeId, { decision: "approve", digest: disabled.change.digest })
          if (decided.state !== "applied") {
            const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
            throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not disable the Agent before deleting it (state: ${decided.state}).${why}`, 0)
          }
        } else if (disabled.change.state !== "applied") {
          const why = disabled.change.outcome !== null && disabled.change.outcome !== "" ? ` VoxLoom says: ${disabled.change.outcome}` : ""
          throw new AgentApiError(disabled.change.failure?.code ?? "not_applied", `VoxLoom did not disable the Agent before deleting it (state: ${disabled.change.state}).${why}`, 0)
        }
        const refreshed = (await backend.agents()).find((candidate) => candidate.ref === input.ref)
        if (refreshed === undefined) return
        revision = refreshed.revision
      }

      const proposed = await backend.createChange({
        tool: DELETE_TOOL,
        args: { ref: current.ref, expectedRevision: revision },
      })
      if (proposed.change.state === "applied" && proposed.change.tool === DELETE_TOOL) return
      if (!deleteProposalMatches(proposed.change)) {
        if (proposed.change.state === "pending") {
          await backend.decideChange(proposed.change.changeId, { decision: "reject", digest: proposed.change.digest }).catch(() => undefined)
        }
        throw new AgentApiError("proposal_changed", "VoxLoom proposed a different change than deleting this Agent, so nothing was deleted.", 0)
      }
      const decided = await backend.decideChange(proposed.change.changeId, { decision: "approve", digest: proposed.change.digest })
      if (decided.state === "applied") return
      const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
      throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not delete the Agent (state: ${decided.state}).${why}`, 0)
    })
  }

  /** The second step again, for an Agent that exists without its skills ("Retry attaching skills", or the list was shown again). */
  async attachSkills(input: AttachInput): Promise<NewAgentOutcome> {
    const features = await this.#registry.features(input.botId, { fresh: true })
    if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
    const agents = await this.#registry.call(input.botId, (backend) => backend.agents())
    const found = agents.find((candidate) => candidate.ref === input.ref)
    // Only an Agent the owner has: a ref the page made up is not followed.
    if (found === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more. Close this dialog and look at the Agent list.", 404)
    return await this.#attach(input.botId, { ref: found.ref, ownerAccountId: found.ownerAccountId, agentId: found.agentId, name: found.name }, input.skills, !features.changeFields)
  }

  async #attach(botId: string, agent: NewAgentRef, skills: string[], legacyLabels: boolean): Promise<NewAgentOutcome> {
    const half = (error: unknown): NewAgentOutcome =>
      listChangedCode(error) ? { status: "half", agent, reason: "list_changed" } : { status: "half", agent, reason: "failed", error: errorOf(error) }
    try {
      return await this.#registry.call(botId, async (backend): Promise<NewAgentOutcome> => {
        if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
        // The library may have changed since the dialog listed it: a skill that is gone is a changed list, not a server error.
        if (backend.listLibrarySkills !== undefined) {
          const present = new Set((await backend.listLibrarySkills()).map((skill) => skill.name))
          if (skills.some((name) => !present.has(name))) return { status: "half", agent, reason: "list_changed" }
        }
        // The Agent's revision now, not a remembered one: a retry must work after anything else touched the Agent.
        const current = (await backend.agents()).find((candidate) => candidate.ref === agent.ref)
        if (current === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more.", 404)
        const { change } = await backend.createChange({ tool: ATTACH_TOOL, args: { ref: agent.ref, expectedRevision: current.revision, skills } })
        if (!proposalMatches(change, skills, { legacyLabels })) {
          // Not what the user clicked Create for: never approved. The proposal is withdrawn so it does not wait in the inbox.
          if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
          return { status: "half", agent, reason: "list_changed" }
        }
        const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
        if (decided.state === "applied") return { status: "done", agent, attached: [...skills] }
        const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
        return { status: "half", agent, reason: "failed", error: { code: decided.failure?.code ?? decided.state, message: `VoxLoom did not apply the skills (state: ${decided.state}).${why}` } }
      })
    } catch (error) {
      return half(error)
    }
  }
}

function refOf(result: Record<string, unknown> | undefined, fallbackName: string): NewAgentRef {
  const ref = typeof result?.ref === "string" ? result.ref : ""
  const agentId = typeof result?.agentId === "string" ? result.agentId : ""
  const slash = ref.indexOf("/")
  if (ref === "" || agentId === "" || slash <= 0) throw new AgentApiError("internal_error", "VoxLoom answered without saying which Agent it created. Look at the Agent list before trying again.", 0)
  return { ref, ownerAccountId: ref.slice(0, slash), agentId, name: typeof result?.name === "string" ? result.name : fallbackName }
}

function errorOf(error: unknown): { code: string; message: string } {
  if (error instanceof AgentApiError) return { code: error.code, message: error.message }
  return { code: "internal_error", message: "Something went wrong inside the app." }
}
