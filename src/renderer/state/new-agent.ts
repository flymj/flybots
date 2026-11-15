// The New Agent dialog (design D1, D7) as a pure state machine, and every sentence it shows. Effects (the IPC calls, the new
// conversation) live in hooks/use-new-agent.ts and app.tsx. The page holds names, descriptions and one submission id; the tool
// calls, the persona text and the proposal check are in the main process.
import type { BotView, IpcError, LibrarySkillView, NewAgentOutcome, NewAgentRef, SkillsListOutcome } from "../../shared/model.ts"
import { modelFixCommand } from "./failure.ts"

export const NAME_MAX = 120
export const PURPOSE_MAX = 200

// ---------------------------------------------------------------- availability (design D11)

export const NEEDS_NEWER_NEW_AGENT = "Creating an Agent needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"

/** Whether the rail offers New Agent: nothing at all for an A2A bot, a stated reason where the server cannot do it. */
export type NewAgentAvailability = { kind: "hidden" } | { kind: "disabled"; reason: string } | { kind: "enabled"; skills: boolean }

export function newAgentAvailability(bot: BotView | null): NewAgentAvailability {
  if (bot === null || bot.kind !== "voxloom") return { kind: "hidden" }
  if (bot.capabilities === null) return { kind: "disabled", reason: bot.problem ?? "VoxLoom is not reachable yet." }
  if (!bot.capabilities.changes) return { kind: "disabled", reason: NEEDS_NEWER_NEW_AGENT }
  return { kind: "enabled", skills: bot.capabilities.librarySkills }
}

// ---------------------------------------------------------------- words

/**
 * What the user can do about a failure. `command`: run it in a terminal. `add_model`: the in-app "Add a model" button (this server can
 * take a model from Flybots); `command` is the terminal way, still shown as the alternative.
 */
export type ProblemFix = { kind: "command"; command: string } | { kind: "add_model"; command: string }
export interface Problem { text: string; fix?: ProblemFix; code: string }

export const NO_SKILLS_TEXT = "Your skill library is empty, so this Agent starts without skills. You can add skills to the library later and give them to the Agent."

/** A failure of a step, in words, with what to do next. `step`: where it happened. Every one is retryable from the dialog. */
export function problemOf(error: IpcError, step: "create" | "attach", dataDir: string | null, canAddModel = false): Problem {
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
  purpose: string
  /** Minted by the page for one submission: a retry of the same Create sends the same one (so no second Agent is made), an edit mints a new one. */
  submission: string
  skills: SkillsState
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
  /** A model was added from this dialog's no-model failure: the failure is cleared and Create works again (the same submission, so no second Agent). */
  | { type: "model_added"; message: string }
  | { type: "skills_loaded"; outcome: SkillsListOutcome; /** After the list changed under the dialog: keep what was ticked. */ reload?: boolean }
  | { type: "skills_failed"; error: IpcError }
  | { type: "name"; value: string; submission: string }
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
export const canCreate = (dialog: NewAgentDialog): boolean => dialog.phase === "form" && nameProblem(dialog.name) === null && purposeProblem(dialog.purpose) === null && dialog.skills.status !== "loading"
/** Attaching again needs at least one skill ticked; "Continue without skills" is the way out of none. */
export const canAttach = (dialog: NewAgentDialog): boolean => dialog.phase === "half" && tickedNames(dialog).length > 0

export function newAgentReducer(state: NewAgentState, action: NewAgentAction): NewAgentState {
  if (action.type === "open") return { botId: action.botId, name: "", purpose: "", submission: action.submission, skills: action.skills ? { status: "loading" } : { status: "unavailable", reason: "" }, phase: "form", agent: null, half: null, problem: null, note: null, dataDir: action.dataDir, canAddModel: action.canAddModel === true }
  if (state === null || action.type === "close") return null
  switch (action.type) {
    case "skills_loaded": {
      if (action.outcome.status === "unsupported") return { ...state, skills: { status: "unavailable", reason: action.outcome.reason } }
      const before = state.skills.status === "ready" ? new Map(state.skills.rows.map((row) => [row.name, row.ticked])) : new Map<string, boolean>()
      // A first load ticks everything (design D7); a reload keeps the user's choices, and a skill that is new to the list starts unticked.
      const rows = action.outcome.skills.map((skill): SkillRow => ({ ...skill, ticked: action.reload === true ? before.get(skill.name) === true : true }))
      return { ...state, skills: { status: "ready", rows } }
    }
    case "skills_failed": return { ...state, skills: { status: "failed", text: `${action.error.message} (${action.error.code}) Close this dialog and try again, or create the Agent without skills.` } }
    // Editing starts a new submission: the same key must not be reused with different content.
    case "name": return state.phase === "form" ? { ...state, name: action.value, submission: action.submission, problem: null } : state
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
