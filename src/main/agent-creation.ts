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

/** The Agent was refused for want of a model: nothing was created. What the user can do about it is the dialog's sentence (state/new-agent.ts), so F5 can offer an in-app button there. */
export const NO_MODEL_MESSAGE = "VoxLoom has no model yet, so no Agent was created."
/** The error code of that refusal, as the page sees it. */
export const NO_MODEL_CODE = "default_model_unavailable"

const IDEMPOTENCY_PREFIX = "flybots-new-agent:"
const ATTACH_TOOL = "attach_agent_skills"

const skillView = (skill: LibrarySkill): LibrarySkillView => ({
  name: String(skill.name).slice(0, 128), description: typeof skill.description === "string" ? skill.description.slice(0, 500) : "",
  level: skill.level === "write" || skill.level === "high" ? skill.level : "read",
})

/**
 * Whether a pending attach Change lists exactly `shown`, nothing more and nothing less. The server writes each item's label in its own
 * words, so an item is matched by the skill name it ends with (the longest one, so "pdf" never claims "my pdf"); every item must match
 * one shown name and every shown name exactly one item. Anything unreadable fails: nothing is approved on a guess.
 */
export function proposalMatches(change: ChangeInfo, shown: readonly string[]): boolean {
  if (change.tool !== ATTACH_TOOL || change.state !== "pending" || change.tier !== "confirm") return false
  if (Array.isArray(change.fields) && change.fields.length > 0) return false
  const names = [...new Set(shown)]
  if (names.length !== shown.length || change.items.length !== names.length) return false
  const claimed = new Map<string, number>()
  for (const item of change.items) {
    const label = typeof item.label === "string" ? item.label.trim() : ""
    const hit = names.filter((name) => label === name || label.endsWith(` ${name}`) || label.endsWith(`:${name}`) || label.endsWith(`：${name}`)).sort((a, b) => b.length - a.length)[0]
    if (hit === undefined) return false
    claimed.set(hit, (claimed.get(hit) ?? 0) + 1)
  }
  return names.every((name) => claimed.get(name) === 1)
}

const isNoModel = (error: unknown): boolean => error instanceof AgentApiError && error.code === "invalid_request" && error.message.startsWith(NO_MODEL_CODE)
/** The library changed under the dialog: the skill is gone or differs from the one the list showed. */
const listChangedCode = (error: unknown): boolean => error instanceof AgentApiError && (error.code === "skill_changed" || error.code === "confirmation_mismatch")

export interface CreateInput { botId: string; submission: string; name: string; purpose?: string; skills: string[] }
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
    const agent = await this.#registry.call(input.botId, async (backend): Promise<NewAgentRef> => {
      if (backend.createChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
      try {
        const { result } = await backend.createChange({ tool: "create_agent", args: { name, instructions: starterPersona(name, input.purpose), idempotencyKey: `${IDEMPOTENCY_PREFIX}${input.submission}` } })
        return refOf(result, name)
      } catch (error) {
        if (isNoModel(error)) throw new AgentApiError(NO_MODEL_CODE, NO_MODEL_MESSAGE, 0)
        throw error
      }
    })
    return input.skills.length === 0 ? { status: "done", agent, attached: [] } : await this.#attach(input.botId, agent, input.skills)
  }

  /** The second step again, for an Agent that exists without its skills ("Retry attaching skills", or the list was shown again). */
  async attachSkills(input: AttachInput): Promise<NewAgentOutcome> {
    const features = await this.#registry.features(input.botId, { fresh: true })
    if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_CREATE, 0)
    const agents = await this.#registry.call(input.botId, (backend) => backend.agents())
    const found = agents.find((candidate) => candidate.ref === input.ref)
    // Only an Agent the owner has: a ref the page made up is not followed.
    if (found === undefined) throw new AgentApiError("not_found", "VoxLoom does not list this Agent any more. Close this dialog and look at the Agent list.", 404)
    return await this.#attach(input.botId, { ref: found.ref, ownerAccountId: found.ownerAccountId, agentId: found.agentId, name: found.name }, input.skills)
  }

  async #attach(botId: string, agent: NewAgentRef, skills: string[]): Promise<NewAgentOutcome> {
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
        if (!proposalMatches(change, skills)) {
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
