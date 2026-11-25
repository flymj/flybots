// The Memory section of the members panel as pure functions: what the choices say, and the result of forgetting in words.
import { engineWords } from "../../shared/engine-words.ts"
import { NO_GROUP_MEMORY, type ForgetView, type GroupMemoryOverview } from "../../shared/group-memory.ts"
import type { GroupDetailView } from "../../shared/groups.ts"

export interface MemoryState { status: "idle" | "loading" | "ready" | "failed"; overview: GroupMemoryOverview | null; error: string | null }
export const emptyMemory: MemoryState = { status: "idle", overview: null, error: null }

export type MemoryAction =
  | { type: "loading" }
  | { type: "loaded"; overview: GroupMemoryOverview }
  | { type: "failed"; error: string }

export function memoryReducer(state: MemoryState, action: MemoryAction): MemoryState {
  switch (action.type) {
    case "loading": return state.status === "ready" ? state : { ...state, status: "loading", error: null }
    case "loaded": return { status: "ready", overview: action.overview, error: null }
    case "failed": return { status: state.overview === null ? "failed" : "ready", overview: state.overview, error: action.error }
  }
}

/** Why the Memory section cannot be used, in the words of the engine in use; null when it can. */
export function memoryProblem(detail: GroupDetailView): string | null {
  return detail.memory.supported ? null : engineWords(NO_GROUP_MEMORY)
}

/** What "Forget" did, in one sentence. */
export function forgottenText(agentName: string, result: ForgetView, alsoPromoted: boolean): string {
  const parts: string[] = []
  parts.push(result.notebook ? `${agentName}'s notes about this group are gone` : `${agentName} had no notes about this group`)
  if (result.candidates > 0) parts.push(`${result.candidates === 1 ? "1 thing" : `${result.candidates} things`} it had proposed to remember ${result.candidates === 1 ? "was" : "were"} dropped`)
  if (alsoPromoted) parts.push(result.promoted === 0 ? "nothing in its memory came from this group" : `${result.promoted === 1 ? "1 entry" : `${result.promoted} entries`} came out of its memory`)
  return `${parts.join("; ")}.`
}
