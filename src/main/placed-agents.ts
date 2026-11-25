// "Create on <machine>": an Agent's proposal to create an Agent names a machine (`agentPlacement`); the engine it was proposed on can only
// create it there, so the app, which owns the other machines, creates it on the machine the owner chose and then rejects the proposal.
// Only the machine fields of the proposal are used: its name (the item with field `displayName` or `name`) and, when the proposal exposes
// them as a machine field with their full text, its instructions. A model id is never carried across engines (models differ per engine: the
// target's default is used). Without exposed instructions the new Agent gets the starter persona and its setup conversation opens, exactly
// like the New Agent dialog. Creation is idempotent: the submission id is derived from the proposal's id and the target (placement.ts).
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { NewAgentRef, PlacementView } from "../shared/model.ts"
import { NO_MODEL_CODE, type AgentCreation } from "./agent-creation.ts"
import { placedSubmission } from "./placement.ts"
import { oneLine } from "./starter-persona.ts"

/** The longest instructions text carried over; a longer one is not carried (the starter persona is used instead). */
export const CARRIED_INSTRUCTIONS_MAX = 20_000

export interface PlacedCreation { botId: string; machine: string; agent: NewAgentRef }

export interface PlacedDeps {
  creation: AgentCreation
  /** The bot exists, is a VoxLoom engine, and is connected right now. */
  state(botId: string): "connected" | "offline" | "missing"
}

const itemsOf = (items: unknown): Array<Record<string, unknown>> =>
  (Array.isArray(items) ? items : []).filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)

/** The name the proposal gives the Agent, from its machine fields. */
export function proposedName(items: unknown): string | undefined {
  for (const item of itemsOf(items)) {
    if ((item.field === "displayName" || item.field === "name") && typeof item.after === "string") {
      const name = oneLine(item.after)
      if (name !== "") return name
    }
  }
  return undefined
}

/** The proposal's instructions, only when it exposes the full text as a machine field. */
export function proposedInstructions(items: unknown): string | undefined {
  for (const item of itemsOf(items)) {
    if (item.field === "instructions" && typeof item.text === "string" && item.text.trim() !== "" && item.text.length <= CARRIED_INSTRUCTIONS_MAX) return item.text
  }
  return undefined
}

export class PlacedAgents {
  readonly #deps: PlacedDeps
  constructor(deps: PlacedDeps) { this.#deps = deps }

  /** The machine a placement points at, or an error that says what to do. */
  target(placement: PlacementView | undefined): { botId: string; name: string } {
    if (placement === undefined) throw new AgentApiError("invalid_request", "This proposal does not name a machine.", 0)
    if (placement.target === "here") throw new AgentApiError("invalid_request", "That machine is the one this proposal is already on. Approve it to create the Agent here.", 0)
    if (placement.target === "unknown") throw new AgentApiError("invalid_request", `Flybots runs no machine named “${placement.name}”. Choose “Create here instead”, or reject it and ask the Agent again.`, 0)
    return placement.target
  }

  /**
   * Creates the Agent on the target machine and returns it; throws, creating nothing, when the machine is not connected or refuses.
   * `key` is the proposal's id (the retry key).
   */
  async create(key: string, placement: PlacementView | undefined, items: unknown): Promise<PlacedCreation> {
    const target = this.target(placement)
    const state = this.#deps.state(target.botId)
    if (state === "missing") throw new AgentApiError("unavailable", `Flybots cannot create Agents on ${target.name} (it is not a VoxLoom machine Flybots has). Choose “Create here instead”.`, 0)
    if (state === "offline") throw new AgentApiError("unavailable", `Connect ${target.name} first (it is not connected now), then try again. Nothing was created; the request is still waiting.`, 0)
    const name = proposedName(items)
    if (name === undefined) throw new AgentApiError("invalid_request", "VoxLoom's proposal does not carry a name Flybots can read, so nothing was created. Ask the Agent again.", 0)
    const instructions = proposedInstructions(items)
    try {
      const outcome = await this.#deps.creation.create({ botId: target.botId, submission: placedSubmission(key, target.botId), name, skills: [], ...(instructions === undefined ? {} : { instructions }) })
      return { botId: target.botId, machine: target.name, agent: outcome.agent }
    } catch (error) {
      if (error instanceof AgentApiError) {
        const why = error.code === NO_MODEL_CODE ? `${target.name} has no model yet: add one there (Models), then try again.` : error.message
        throw new AgentApiError(error.code, `Could not create the Agent on ${target.name}: ${why} Nothing was created and the request is still waiting.`, error.status)
      }
      throw new AgentApiError("internal_error", `Could not create the Agent on ${target.name}. Nothing was created and the request is still waiting; you can try again.`, 0)
    }
  }
}

/** The sentence for the engine's refusal to create a placed Agent on the engine it was proposed on. */
export const PLACEMENT_ELSEWHERE_MESSAGE = "This Agent was proposed for another machine, so it was not created here. Choose “Create on” that machine, or “Create here instead”."
