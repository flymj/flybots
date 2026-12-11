// How deep the conversation's Agent thinks, as the header shows it, and the words around changing it. Pure; the effects are in
// hooks/use-agent-effort.ts. The levels come from the effective model's reasoning profile (main process projected); the page never
// names a level the model does not offer, except to keep an unsupported current value visible.
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentModelView, AgentView, BotView, IpcError, ModelChoiceView, ModelReasoningView } from "../../shared/model.ts"
import { showsModel, type ModelOption } from "./agent-model.ts"

/** The select's value for "the model's default" (null on the server). No level is empty, so it cannot collide. */
export const DEFAULT_EFFORT_VALUE = ""

const LEVEL_LABELS: Record<string, string> = {
  none: "Disable thinking", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra",
}
export const effortLabel = (level: string): string => LEVEL_LABELS[level] ?? level

/** The reasoning profile of the model the Agent actually uses: its pinned model, or the default one when it follows the default. */
export function effectiveReasoning(choices: readonly ModelChoiceView[], current: AgentModelView): ModelReasoningView | undefined {
  const choice = current.kind === "pinned" ? choices.find((row) => row.id === current.id) : choices.find((row) => row.isDefault)
  return choice?.reasoning
}

/** Whether the header offers the effort: everything the model select needs, plus a server that reports the effort and a model that offers levels. */
export function showsEffort(bot: BotView | null, agent: AgentView | null, choices: readonly ModelChoiceView[] | null): agent is AgentView & { model: AgentModelView; thinkingEffort: string | null } {
  return showsModel(bot, agent) && agent.kind !== "a2a" && agent.thinkingEffort !== undefined && choices !== null && effectiveReasoning(choices, agent.model) !== undefined
}

/**
 * Whether the header shows the thinking control at all: an owned VoxLoom Agent on an engine that reports the effort. A model
 * without a reasoning profile still gets the control, explained and limited to its default, so the feature is never silently
 * absent (the user cannot otherwise tell "this model cannot" from "this app cannot").
 */
export function showsEffortControl(bot: BotView | null, agent: AgentView | null, choices: readonly ModelChoiceView[] | null): agent is AgentView & { model: AgentModelView; thinkingEffort: string | null } {
  return showsModel(bot, agent) && agent.kind !== "a2a" && agent.thinkingEffort !== undefined && choices !== null
}

/** Why a model offers no levels, and what that means for turning thinking off. */
export const NO_LEVELS_NOTE = "This model does not report thinking levels to VoxLoom, so its thinking cannot be changed or turned off here: it runs with the model's own default."
/** Why a model with levels cannot be turned off. */
export const NO_OFF_NOTE = "This model does not allow thinking to be turned off; the lowest level is the closest."

/** The choices for a model without a reasoning profile: its default, "auto" when active, plus any unsupported value kept visible. */
export function effortOptionsWithoutLevels(current: string | null): ModelOption[] {
  const options: ModelOption[] = [{ value: DEFAULT_EFFORT_VALUE, label: "Model default" }]
  if (current === "auto") options.push({ value: "auto", label: "Auto (let the model decide)" })
  else if (current !== null) options.push({ value: current, label: `${effortLabel(current)} (not supported by this model)`, disabled: true })
  return options
}

/** What the control says under it, or undefined: why there are no levels, or why "Off" is missing. */
export function effortNote(reasoning: ModelReasoningView | undefined): string | undefined {
  if (reasoning === undefined) return NO_LEVELS_NOTE
  return reasoning.levels.includes("none") && reasoning.offAllowed !== false ? undefined : NO_OFF_NOTE
}

/** Whether the model's profile accepts this effort (`auto` and null always pass; `none` only when thinking may be turned off). */
export function effortSupported(reasoning: ModelReasoningView | undefined, effort: string | null): boolean {
  if (effort === null || effort === "auto") return true
  return reasoning !== undefined && reasoning.levels.includes(effort) && (effort !== "none" || reasoning.offAllowed !== false)
}

/**
 * The choices: "Default" first (the model's own default effort), then the levels the model offers in its order ("Off" only when
 * allowed), then "Auto" (the runtime chooses per turn). A current effort the model does not support stays visible, marked, so
 * nothing is hidden.
 */
export function effortOptions(reasoning: ModelReasoningView, current: string | null): ModelOption[] {
  const options: ModelOption[] = [{ value: DEFAULT_EFFORT_VALUE, label: reasoning.default === undefined ? "Default" : `Default (${effortLabel(reasoning.default)})` }]
  const offered = new Set<string>([DEFAULT_EFFORT_VALUE, "auto"])
  for (const level of reasoning.levels) {
    if (level === "none" && reasoning.offAllowed === false) continue
    offered.add(level)
    options.push({ value: level, label: effortLabel(level) })
  }
  options.push({ value: "auto", label: "Auto (let the model decide)" })
  if (current !== null && !offered.has(current)) options.push({ value: current, label: `${effortLabel(current)} (not supported by this model)`, disabled: true })
  return options
}

export const effortValue = (current: string | null): string => current ?? DEFAULT_EFFORT_VALUE

/** What the header says when a change did not happen, with what to do. */
export function effortChangeText(error: IpcError): string { return engineWords(effortChangeWords(error)) }
function effortChangeWords(error: IpcError): string {
  switch (error.code) {
    case "effort_unsupported": case "proposal_changed": case "unsupported": return error.message
    // The server's save-time refusal (`invalid_arguments`) already names the levels the model offers: say that, and what to do.
    case "invalid_arguments": return `${error.message} The thinking effort was not changed; pick a level the model offers, or the model default.`
    case "revision_conflict": case "stale": return "The Agent changed in the meantime, so its thinking effort was not changed. Pick the effort again."
    case "scope_required": return "This VoxLoom sign-in cannot change Agents: it is a usage key, not the owner's login. Sign in as the owner (voxloom login)."
    case "unavailable": case "timeout": case "network_error": return `${error.message} Check that VoxLoom is running, then pick the effort again.`
    default: return `The thinking effort was not changed: ${error.message} (${error.code})`
  }
}
/** Whether a failed effort change means the levels the control showed were not the ones really offered (the model list is then read again). */
export const effortRefusalStale = (error: IpcError): boolean => error.code === "invalid_arguments" || error.code === "effort_unsupported"
