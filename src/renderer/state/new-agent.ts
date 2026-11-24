// The New Agent dialog (design D1, D7) as a pure state machine, and every sentence it shows. Effects (the IPC calls, the new
// conversation) live in hooks/use-new-agent.ts and app.tsx. The page holds names, descriptions and one submission id; the tool
// calls, the persona text and the proposal check are in the main process.
import { currentEngineKind, engineWords } from "../../shared/engine-words.ts"
import type { BotView, IpcError, LibrarySkillView, ModelChoiceView, ModelListOutcome, ModelReasoningView, NewAgentOutcome, NewAgentRef, SkillsListOutcome } from "../../shared/model.ts"
import { DEFAULT_AGENT_ICON, isAgentIcon } from "../../shared/agent-icons.ts"
import { modelFixCommand } from "./failure.ts"
import { effortSupported } from "./agent-effort.ts"

export const NAME_MAX = 120
export const PURPOSE_MAX = 200

// ---------------------------------------------------------------- availability (design D11)

export const NEEDS_NEWER_NEW_AGENT = "Creating an Agent needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"

/** Whether the rail offers New Agent: nothing at all for an A2A bot, a stated reason where the server cannot do it. */
export type NewAgentAvailability = { kind: "hidden" } | { kind: "disabled"; reason: string } | { kind: "enabled"; skills: boolean }

export function newAgentAvailability(bot: BotView | null): NewAgentAvailability {
  if (bot === null || bot.kind !== "voxloom") return { kind: "hidden" }
  if (bot.capabilities === null) return { kind: "disabled", reason: bot.problem ?? "VoxLoom is not reachable yet." }
  if (!bot.capabilities.changes) return { kind: "disabled", reason: engineWords(NEEDS_NEWER_NEW_AGENT) }
  return { kind: "enabled", skills: bot.capabilities.librarySkills }
}

/** Where a new Agent can run: this computer's engine and every server's, each with why it cannot be chosen right now. */
export interface AgentHost { id: string; name: string; disabledReason: string | null; canAddModel: boolean }

/** The machines of the "Runs on" choice: every VoxLoom-kind bot (the computer first), named as the rail names it. */
export function agentHosts(bots: readonly BotView[]): AgentHost[] {
  return bots.filter((bot) => bot.kind === "voxloom").map((bot) => {
    const availability = newAgentAvailability(bot)
    return {
      id: bot.id, name: bot.server === undefined ? "This computer" : bot.name,
      disabledReason: availability.kind === "enabled" ? null : availability.kind === "disabled" ? availability.reason : "Not available",
      canAddModel: bot.capabilities?.changeFields === true,
    }
  })
}

// ---------------------------------------------------------------- words

/**
 * What the user can do about a failure. `command`: run it in a terminal. `add_model`: the in-app "Add a model" button (this server can
 * take a model from Flybots); `command` is the terminal way, still shown as the alternative.
 */
export type ProblemFix = { kind: "command"; command: string } | { kind: "add_model"; command: string }
export interface Problem { text: string; fix?: ProblemFix; code: string }

/** Says where skills come from: in conversation (a Git or archive link, or a folder the Agent made). */
export const NO_SKILLS_TEXT = "Your skill library is empty, so this Agent starts without skills. To add one later, ask the Agent in its conversation (give it a Git or archive link, or have it make the skill): it installs it for itself, or for all your Agents once you approve."

/** A failure of a step, in words, with what to do next. `step`: where it happened. Every one is retryable from the dialog. */
export function problemOf(error: IpcError, step: "create" | "attach", dataDir: string | null, canAddModel = false): Problem {
  const problem = problemWords(error, step, dataDir, canAddModel)
  const text = engineWords(problem.text)
  // A terminal command reaches whatever `voxloom` is on PATH: for an engine this app runs (packaged, or on a server) the model is added in the app.
  if (problem.fix !== undefined && currentEngineKind() !== "system") {
    return problem.fix.kind === "add_model" ? { code: problem.code, text, fix: { kind: "add_model", command: "" } } : { code: problem.code, text: `${text} Add a model provider under Models (⋯ → Models).` }
  }
  return { ...problem, text }
}
function problemWords(error: IpcError, step: "create" | "attach", dataDir: string | null, canAddModel: boolean): Problem {
  const code = error.code
  const again = step === "create" ? "press Create again" : "press Retry attaching skills"
  switch (code) {
    case "default_model_unavailable":
      // With Add a model in the app (and a server that applies it without a restart) the dialog says so; otherwise the terminal way and the restart it needs.
      return canAddModel
        ? { code, text: `${error.message} Add a model here, then ${again}.`, fix: { kind: "add_model", command: modelFixCommand(dataDir) } }
        : { code, text: `${error.message} Add a model, restart this app so VoxLoom picks it up, then ${again}.`, fix: { kind: "command", command: modelFixCommand(dataDir) } }
    case "scope_required":
      return { code, text: `This VoxLoom sign-in cannot ${step === "create" ? "create Agents" : "give an Agent skills"}: it is a usage key, not the owner's login. Sign in as the owner (voxloom login), then ${again}.` }
    case "unauthorized":
      return { code, text: `VoxLoom did not accept this machine's key. Run voxloom login in a terminal, then ${again}.` }
    case "idempotency_conflict": case "idempotency_reconciliation_required":
      return { code, text: "VoxLoom could not tell whether an earlier attempt already created this Agent. Look at the Agent list; if it is not there, change the name a little and press Create again." }
    case "model_unavailable": case "effort_unsupported":
      return { code, text: error.message }
    case "unsupported": case "invalid_request": case "not_found": case "internal_error":
      return { code, text: error.message }
    case "unavailable": case "timeout": case "network_error":
      return { code, text: `${error.message} Check that VoxLoom is running, then ${again}.` }
    default:
      return { code, text: `${error.message} (${code}) You can ${again}.` }
  }
}

const skillsLine = (names: readonly string[]): string => (names.length === 0 ? "No skills attached." : `Skills attached: ${names.join(", ")}.`)
export const doneText = (agent: NewAgentRef, attached: readonly string[]): string => `“${agent.name}” is ready. ${skillsLine(attached)}`

export function halfText(dialog: Pick<NewAgentDialog, "agent" | "half">): string {
  const name = dialog.agent?.name ?? "The Agent"
  if (dialog.half === "list_changed") return `“${name}” was created, but its skills were not attached: your skill library changed while you were creating it, or VoxLoom proposed something other than the list you saw, so nothing was approved. Check the list below, then attach again.`
  return `“${name}” was created, but its skills were not attached. It exists and works without them. Retry attaching them, or continue without skills (you can add them later).`
}

// ---------------------------------------------------------------- the model

/**
 * Which model the new Agent gets. `ready`: the server listed its models; `selected` is one of them (null only when there are none,
 * and then nothing can be created until one is added). `unavailable`: an older server that cannot list them, so the Agent gets
 * the default model (the reason is shown). `failed`: the list could not be read; Create still works with the default model.
 */
export type ModelsState =
  | { status: "loading" }
  | { status: "ready"; choices: ModelChoiceView[]; selected: string | null }
  | { status: "unavailable"; reason: string }
  | { status: "failed"; text: string }

export const NO_MODEL_YET = "VoxLoom has no model yet, so there is nothing for this Agent to think with. Add your model provider first; it takes a minute and you only do it once."
export const modelsFailedText = (error: IpcError): string => `Could not read your models: ${error.message} (${error.code}) Create uses your default model.`
/** The label shown for a choice: the default one says so. */
export const modelLabel = (choice: ModelChoiceView): string => (choice.isDefault ? `${choice.label} (default)` : choice.label)

/** The default choice, else the first one, else none. */
const preferred = (choices: readonly ModelChoiceView[]): string | null => (choices.find((choice) => choice.isDefault) ?? choices[0])?.id ?? null

/**
 * The `model` to send with Create: nothing when the default is kept (VoxLoom then uses its default model, as before the picker
 * existed), the id when the user chose another one, or when the server marks none as the default.
 */
export function chosenModel(models: ModelsState): string | undefined {
  if (models.status !== "ready" || models.selected === null) return undefined
  const choice = models.choices.find((candidate) => candidate.id === models.selected)
  return choice === undefined || choice.isDefault ? undefined : choice.id
}
/** There is nothing to create the Agent with: the server listed its models and there are none. */
export const lacksModel = (models: ModelsState): boolean => models.status === "ready" && models.choices.length === 0

// ---------------------------------------------------------------- the thinking effort

/** The reasoning profile of the model the dialog has selected (none when the list is not ready or the model offers no control). */
export function dialogReasoning(dialog: NewAgentDialog): ModelReasoningView | undefined {
  const models = dialog.models
  if (models.status !== "ready") return undefined
  return models.choices.find((choice) => choice.id === models.selected)?.reasoning
}

/** The `thinkingEffort` to send with Create: only a level the selected model still offers; nothing means the model default. */
export function chosenEffort(dialog: NewAgentDialog): string | undefined {
  if (dialog.effort === null) return undefined
  return effortSupported(dialogReasoning(dialog), dialog.effort) ? dialog.effort : undefined
}

// ---------------------------------------------------------------- state

export interface SkillRow extends LibrarySkillView { ticked: boolean }
export type SkillsState =
  | { status: "loading" }
  | { status: "ready"; rows: SkillRow[] }
  | { status: "unavailable"; reason: string }
  | { status: "failed"; text: string }

export interface NewAgentDialog {
  botId: string
  name: string
  /** The icon picked in the dialog (one of the app's icons); stored by the app once the Agent exists. */
  icon: string
  purpose: string
  /** Minted by the page for one submission: a retry of the same Create sends the same one (so no second Agent is made), an edit mints a new one. */
  submission: string
  skills: SkillsState
  models: ModelsState
  /** The thinking effort picked for the new Agent (null = the model's default); only a level the selected model offers. */
  effort: string | null
  /** form: filling in. creating: step 1 running. half: the Agent exists without its skills. attaching: step 2 running again. */
  phase: "form" | "creating" | "half" | "attaching"
  agent: NewAgentRef | null
  half: "failed" | "list_changed" | null
  problem: Problem | null
  /** What the dialog says after a model was added: press Create again. */
  note: string | null
  dataDir: string | null
  /** This server can take a model from Flybots (`changeFields`): the no-model failure offers the in-app button. */
  canAddModel: boolean
}
export type NewAgentState = NewAgentDialog | null

export type NewAgentAction =
  | { type: "open"; botId: string; submission: string; dataDir: string | null; skills: boolean; canAddModel?: boolean }
  /** Another machine was chosen under "Runs on": the Agent will be created on that engine, whose models are read next. What was typed stays. */
  | { type: "host"; botId: string; submission: string; canAddModel: boolean }
  /** A model was added from this dialog's no-model failure: the failure is cleared and Create works again (the same submission, so no second Agent). */
  | { type: "model_added"; message: string }
  | { type: "skills_loaded"; outcome: SkillsListOutcome; /** After the list changed under the dialog: keep what was ticked. */ reload?: boolean }
  | { type: "skills_failed"; error: IpcError }
  | { type: "models_loaded"; outcome: ModelListOutcome }
  | { type: "models_failed"; error: IpcError }
  /** Choosing another model is another configuration: a new submission, so the idempotency key is never reused with a different model. */
  | { type: "model"; id: string; submission: string }
  /** Choosing another thinking effort is another configuration too (null = the model's default). */
  | { type: "effort"; value: string | null; submission: string }
  | { type: "name"; value: string; submission: string }
  | { type: "icon"; value: string }
  | { type: "purpose"; value: string; submission: string }
  | { type: "tick"; name: string; on: boolean }
  | { type: "create" }
  | { type: "create_failed"; error: IpcError }
  | { type: "outcome"; outcome: NewAgentOutcome }
  | { type: "attach" }
  | { type: "attach_failed"; error: IpcError }
  | { type: "close" }

export const tickedNames = (dialog: NewAgentDialog): string[] => (dialog.skills.status === "ready" ? dialog.skills.rows.filter((row) => row.ticked).map((row) => row.name) : [])
export const nameProblem = (name: string): string | null => (name.trim() === "" ? "Give the Agent a name." : name.trim().length > NAME_MAX ? `The name can have at most ${NAME_MAX} characters.` : null)
export const purposeProblem = (purpose: string): string | null => (purpose.trim().length > PURPOSE_MAX ? `The purpose can have at most ${PURPOSE_MAX} characters.` : null)
export const canCreate = (dialog: NewAgentDialog): boolean => dialog.phase === "form" && nameProblem(dialog.name) === null && purposeProblem(dialog.purpose) === null && dialog.skills.status !== "loading" && dialog.models.status !== "loading" && !lacksModel(dialog.models)
/** Attaching again needs at least one skill ticked; "Continue without skills" is the way out of none. */
export const canAttach = (dialog: NewAgentDialog): boolean => dialog.phase === "half" && tickedNames(dialog).length > 0

export function newAgentReducer(state: NewAgentState, action: NewAgentAction): NewAgentState {
  if (action.type === "open") return { botId: action.botId, name: "", icon: DEFAULT_AGENT_ICON, purpose: "", submission: action.submission, skills: action.skills ? { status: "loading" } : { status: "unavailable", reason: "" }, models: { status: "loading" }, effort: null, phase: "form", agent: null, half: null, problem: null, note: null, dataDir: action.dataDir, canAddModel: action.canAddModel === true }
  if (state === null || action.type === "close") return null
  switch (action.type) {
    case "host": return state.phase !== "form" || action.botId === state.botId ? state : { ...state, botId: action.botId, submission: action.submission, models: { status: "loading" }, effort: null, problem: null, note: null, dataDir: null, canAddModel: action.canAddModel }
    case "skills_loaded": {
      if (action.outcome.status === "unsupported") return { ...state, skills: { status: "unavailable", reason: action.outcome.reason } }
      const before = state.skills.status === "ready" ? new Map(state.skills.rows.map((row) => [row.name, row.ticked])) : new Map<string, boolean>()
      // A first load ticks everything (design D7); a reload keeps the user's choices, and a skill that is new to the list starts unticked.
      const rows = action.outcome.skills.map((skill): SkillRow => ({ ...skill, ticked: action.reload === true ? before.get(skill.name) === true : true }))
      return { ...state, skills: { status: "ready", rows } }
    }
    case "models_loaded": {
      if (action.outcome.status === "unsupported") return { ...state, models: { status: "unavailable", reason: action.outcome.reason } }
      const choices = action.outcome.models
      // A reload (after a model was added) keeps the user's choice while it is still listed.
      const previous = state.models.status === "ready" ? state.models.selected : null
      const kept = previous !== null && choices.some((choice) => choice.id === previous) ? previous : null
      const models: ModelsState = { status: "ready", choices, selected: kept ?? preferred(choices) }
      // A model is there now: the "no model" failure of an earlier Create is over.
      const problem = choices.length > 0 && (state.problem?.code === "default_model_unavailable" || state.problem?.code === "model_unavailable") ? null : state.problem
      // The effort survives a reload only while the selected model still offers it.
      const effort = effortSupported(choices.find((choice) => choice.id === models.selected)?.reasoning, state.effort) ? state.effort : null
      return { ...state, models, effort, problem }
    }
    case "models_failed": return { ...state, models: { status: "failed", text: modelsFailedText(action.error) } }
    case "model": {
      if (state.phase !== "form" || state.models.status !== "ready" || !state.models.choices.some((choice) => choice.id === action.id)) return state
      // An effort the new model does not offer goes back to the model default.
      const effort = effortSupported(state.models.choices.find((choice) => choice.id === action.id)?.reasoning, state.effort) ? state.effort : null
      return { ...state, models: { ...state.models, selected: action.id }, effort, submission: action.submission, problem: null }
    }
    case "effort": {
      if (state.phase !== "form" || !effortSupported(dialogReasoning(state), action.value)) return state
      return { ...state, effort: action.value, submission: action.submission, problem: null }
    }
    case "skills_failed": return { ...state, skills: { status: "failed", text: `${action.error.message} (${action.error.code}) Close this dialog and try again, or create the Agent without skills.` } }
    // Editing starts a new submission: the same key must not be reused with different content.
    case "name": return state.phase === "form" ? { ...state, name: action.value, submission: action.submission, problem: null } : state
    // The icon is not part of what the server is asked to create: picking another one is not a new submission.
    case "icon": return isAgentIcon(action.value) ? { ...state, icon: action.value } : state
    case "purpose": return state.phase === "form" ? { ...state, purpose: action.value, submission: action.submission, problem: null } : state
    case "tick":
      if ((state.phase !== "form" && state.phase !== "half") || state.skills.status !== "ready") return state
      return { ...state, skills: { status: "ready", rows: state.skills.rows.map((row) => (row.name === action.name ? { ...row, ticked: action.on } : row)) } }
    case "model_added": return { ...state, problem: state.problem?.code === "default_model_unavailable" ? null : state.problem, note: action.message }
    case "create": return state.phase === "form" ? { ...state, phase: "creating", problem: null, note: null } : state
    // Nothing was created: back to the form with the reason; the submission is kept, so pressing Create again reuses it.
    case "create_failed": return state.phase !== "creating" ? state : { ...state, phase: "form", problem: problemOf(action.error, "create", state.dataDir, state.canAddModel) }
    case "outcome": {
      if (state.phase !== "creating" && state.phase !== "attaching") return state
      const outcome = action.outcome
      // `done` is final: the dialog is over and the caller opens the Agent's conversation.
      if (outcome.status === "done") return null
      return {
        ...state, phase: "half", agent: outcome.agent, half: outcome.reason,
        problem: outcome.reason === "failed" ? problemOf(outcome.error, "attach", state.dataDir, state.canAddModel) : null,
      }
    }
    case "attach": return state.phase === "half" ? { ...state, phase: "attaching", problem: null } : state
    case "attach_failed": return state.phase !== "attaching" ? state : { ...state, phase: "half", half: "failed", problem: problemOf(action.error, "attach", state.dataDir, state.canAddModel) }
  }
}

/** Whether the list shown must be asked for again before the user decides. */
export const needsListReload = (outcome: NewAgentOutcome): boolean => outcome.status === "half" && outcome.reason === "list_changed"
