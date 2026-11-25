// Which model the conversation's Agent uses, as the header shows it, and the words around changing it. Pure; the effects are in
// hooks/use-agent-model.ts. Only ids and labels the main process gave: the page never names a tool.
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentModelView, AgentView, BotView, IpcError, ModelChoiceView } from "../../shared/model.ts"

/** The select's value for "follow the default model". A model id is never empty, so it cannot collide. */
export const FOLLOW_DEFAULT_VALUE = ""

export interface ModelOption { value: string; label: string; disabled?: boolean }

/** Whether the header offers the model: the owner's own local VoxLoom Agent, on a server that lists models and takes Changes from the app. */
export function showsModel(bot: BotView | null, agent: AgentView | null): agent is AgentView & { model: AgentModelView } {
  const caps = bot?.capabilities
  return bot?.kind === "voxloom" && caps?.models === true && caps.changes && caps.changeFields && agent !== null && agent.owned && agent.kind !== "a2a" && agent.model !== undefined
}

/**
 * The choices: "Default" first (it names the model the default is now, and the Agent keeps following it when it changes), then every
 * listed model. A pinned model the server no longer lists stays visible as the current value, marked, so nothing is hidden.
 */
export function modelOptions(choices: readonly ModelChoiceView[], current: AgentModelView): ModelOption[] {
  const now = choices.find((choice) => choice.isDefault)
  const options: ModelOption[] = [{ value: FOLLOW_DEFAULT_VALUE, label: now === undefined ? "Default model" : `Default (now ${now.label})` }]
  for (const choice of choices) options.push({ value: choice.id, label: choice.label })
  if (current.kind === "pinned" && !choices.some((choice) => choice.id === current.id)) options.push({ value: current.id, label: `${current.id} (no longer available)`, disabled: true })
  return options
}

export const modelValue = (current: AgentModelView): string => (current.kind === "pinned" ? current.id : FOLLOW_DEFAULT_VALUE)

/** What the header says when a change did not happen, with what to do. */
export function modelChangeText(error: IpcError): string { return engineWords(modelChangeWords(error)) }
function modelChangeWords(error: IpcError): string {
  switch (error.code) {
    case "model_unavailable": return `${error.message}`
    case "proposal_changed": return error.message
    // The server's save-time refusal: its own sentence says why (a model the account cannot use, an effort the new model does not offer).
    case "invalid_arguments": return `${error.message} The model was not changed.`
    case "revision_conflict": case "stale": return "The Agent changed in the meantime, so its model was not changed. Pick the model again."
    case "scope_required": return "This VoxLoom sign-in cannot change Agents: it is a usage key, not the owner's login. Sign in as the owner (voxloom login)."
    case "unavailable": case "timeout": case "network_error": return `${error.message} Check that VoxLoom is running, then pick the model again.`
    default: return `The model was not changed: ${error.message} (${error.code})`
  }
}
