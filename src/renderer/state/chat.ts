// State of one conversation's chat and its transitions, as pure functions (tested without a DOM).
import type { IpcError, LoggedRunEvent, ManagementDecision, RunActivityView, RunViewModel, TurnView } from "../../shared/model.ts"
import { isTerminalStatus } from "../../shared/model.ts"
import { applyActivityPage, markUnreadable, noActivity, type TurnActivity } from "./activity.ts"
import { applyCommit, applyDelta, applyReset, emptyAnswer, hasAnswer, type AnswerState } from "./answer-stream.ts"

export type TurnStatus = "starting" | "running" | "waiting_input" | "waiting_approval" | "completed" | "failed" | "cancelled"
export const isTerminalTurn = (status: TurnStatus): boolean => status === "completed" || status === "failed" || status === "cancelled"

export interface Failure { code: string; reasonCode?: string; modelFailureLine?: string }

export interface Turn {
  /** Local identity: stable before the server has given the run an id. */
  key: string
  runId: string | null
  input: string
  answer: AnswerState
  status: TurnStatus
  /** A quiet one-line phase ("Writing the reply…"), shown while the run is working. */
  phase: string | null
  question: { text: string; choices: string[] } | null
  failure: Failure | null
  /** The event stream broke before the run finished. */
  streamError: IpcError | null
  streamEnded: boolean
  run: RunViewModel | null
  /** What main decided about the control plane for this message (known for messages sent here; null for history). */
  management: ManagementDecision | null
  /** What the run did (thinking, tools, calls to other Agents), as far as it was read. Only a bot that reports it fills this. */
  activity: TurnActivity
}

export interface QueuedMessage { key: string; input: string }

export interface ChatState {
  turns: readonly Turn[]
  /** A refused send (for example `conversation_busy`), shown by the composer. */
  notice: IpcError | null
  /** Messages sent while a run is active: they go out in order once the conversation is idle. */
  queued: readonly QueuedMessage[]
}

export const emptyChat: ChatState = { turns: [], notice: null, queued: [] }

export type ChatAction =
  | { type: "history"; turns: readonly TurnView[] }
  | { type: "sending"; key: string; input: string }
  | { type: "started"; key: string; run: RunViewModel; management?: ManagementDecision }
  | { type: "send_failed"; key: string; error: IpcError }
  | { type: "event"; runId: string; event: LoggedRunEvent }
  | { type: "end"; runId: string; run: RunViewModel | null; error: IpcError | null }
  | { type: "reconciled"; run: RunViewModel }
  | { type: "run"; run: RunViewModel }
  /** A page of the steps of `target` (the turn's own run, or the run of an Agent it called), for the turn whose run is `runId`. */
  | { type: "activity_page"; runId: string; target: string; page: RunActivityView }
  /** `target` cannot be read (another account's run): it is not asked for again. */
  | { type: "activity_unreadable"; runId: string; target: string }
  /** Everything was read after the run finished, or reading failed for good (`error` says why). */
  | { type: "activity_done"; runId: string; error?: string }
  /** The reader opened the steps of an earlier turn. */
  | { type: "activity_want"; key: string }
  | { type: "notice"; error: IpcError }
  | { type: "dismiss_notice" }
  /** A message sent while a run is active: held here until the conversation is idle. */
  | { type: "queue"; key: string; input: string }
  | { type: "unqueue"; key: string }
  /** A refused auto-send goes back to the front of the queue, keeping its order. */
  | { type: "requeue"; key: string; input: string }

const PHASES: Record<string, string> = {
  running: "Working…",
  waiting_account: "Waiting for sign-in…",
}
const phaseLabel = (code: string): string | null => PHASES[code] ?? null

export function statusOfView(status: string): TurnStatus {
  if (status === "completed" || status === "failed" || status === "cancelled") return status
  if (status === "waiting_for_input") return "waiting_input"
  if (status === "waiting_for_approval") return "waiting_approval"
  return "running"
}

const blank = (key: string, input: string): Turn => ({ key, runId: null, input, answer: emptyAnswer, status: "starting", phase: null, question: null, failure: null, streamError: null, streamEnded: false, run: null, management: null, activity: noActivity })

function fromView(turn: TurnView): Turn {
  const status = statusOfView(turn.run.status)
  const progress = (turn.progress ?? []).reduce((answer, note) => applyCommit(answer, note.id, note.text, true, note.at), emptyAnswer)
  const answer = isTerminalTurn(status) && turn.run.resultText ? applyCommit(progress, "result", turn.run.resultText, false, turn.run.completedAt) : progress
  return {
    ...blank(`run:${turn.run.runId}`, turn.input), runId: turn.run.runId, answer, status, run: turn.run,
    question: status === "waiting_input" && turn.run.question !== null ? { text: turn.run.question, choices: [] } : null,
    failure: status === "failed" ? { code: "failed" } : null,
    streamEnded: isTerminalTurn(status),
  }
}

const mapTurn = (state: ChatState, match: (turn: Turn) => boolean, update: (turn: Turn) => Turn): ChatState => {
  let changed = false
  const turns = state.turns.map((turn) => { if (!match(turn)) return turn; changed = true; return update(turn) })
  return changed ? { ...state, turns } : state
}

/** Moves a turn out of a waiting state when the run is evidently working again (events after a question or approval). */
const resumed = (turn: Turn): Turn => (turn.status === "starting" || turn.status === "waiting_input" || turn.status === "waiting_approval" ? { ...turn, status: "running", question: null } : turn)

export function applyEvent(turn: Turn, logged: LoggedRunEvent): Turn {
  const event = logged.event as Record<string, unknown> & { kind: string }
  // A run view fetched early can already say "failed" or "completed" while its events are still on the way: the events
  // still count (they carry the reason and the text), they just cannot move a finished turn back to working.
  const live = !isTerminalTurn(turn.status)
  switch (event.kind) {
    case "body.delta": return { ...resumed(turn), answer: applyDelta(turn.answer, String(event.outputId), String(event.delta)), phase: null }
    case "body.reset": return { ...resumed(turn), answer: applyReset(turn.answer, String(event.outputId)) }
    case "body.commit": return { ...resumed(turn), answer: applyCommit(turn.answer, String(event.outputId), String(event.text), event.purpose === "progress", typeof logged.at === "number" ? logged.at : undefined), phase: null }
    case "stage": return live ? { ...resumed(turn), phase: phaseLabel(String(event.code)) } : turn
    case "status": {
      if (!live) return turn
      const code = String(event.code)
      if (code === "waiting_approval") return { ...turn, status: "waiting_approval", phase: null }
      if (code === "waiting_input") return { ...turn, status: "waiting_input", phase: null }
      return { ...resumed(turn), phase: phaseLabel(code) }
    }
    case "question": {
      if (!live) return turn
      const interaction = event.interaction as { choices?: unknown } | undefined
      const choices = Array.isArray(interaction?.choices) ? interaction.choices.filter((choice): choice is string => typeof choice === "string") : []
      return { ...turn, status: "waiting_input", phase: null, question: { text: String(event.text ?? ""), choices } }
    }
    case "terminal": {
      const code = String(event.code)
      const status: TurnStatus = code === "completed" ? "completed" : code === "cancelled" ? "cancelled" : "failed"
      const failure: Failure | null = status === "failed"
        ? { code, ...(typeof event.reasonCode === "string" ? { reasonCode: event.reasonCode } : {}), ...(typeof event.modelFailureLine === "string" ? { modelFailureLine: event.modelFailureLine } : {}) }
        : null
      return { ...turn, status, phase: null, question: null, failure }
    }
    default: return turn // body.start and kinds a newer server adds
  }
}

/**
 * A view of the run fetched from the server: its status wins over what events implied. The answer text and a generic
 * failure are filled in from it only once the event stream is over, so they never pre-empt what the events say.
 */
function applyView(turn: Turn, run: RunViewModel): Turn {
  const status = isTerminalTurn(turn.status) ? turn.status : statusOfView(run.status)
  const answer = turn.streamEnded && status === "completed" && !hasAnswer(turn.answer) && run.resultText ? applyCommit(turn.answer, "result", run.resultText, false, run.completedAt) : turn.answer
  const question = status === "waiting_input" ? (turn.question ?? (run.question === null ? null : { text: run.question, choices: [] })) : null
  return { ...turn, run, status, answer, question, failure: turn.failure ?? (turn.streamEnded && status === "failed" ? { code: "failed" } : null) }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "history": {
      const known = new Set(action.turns.map((turn) => turn.run.runId))
      // Turns being sent right now (no run id yet) or already known live are not lost to a reload.
      const local = state.turns.filter((turn) => turn.runId === null || (!known.has(turn.runId) && !isTerminalTurn(turn.status)))
      // Steps already read for a run stay with it across a reload, and so does the reason it failed (the history view only says "failed").
      const before = new Map(state.turns.flatMap((turn) => (turn.runId === null ? [] : [[turn.runId, turn] as const])))
      const loaded = action.turns.map((view) => {
        const turn = fromView(view)
        const prior = before.get(view.run.runId)
        if (prior === undefined) return turn
        const failure = turn.failure !== null && prior.failure !== null ? prior.failure : turn.failure
        const hasLiveText = prior.answer.blocks.length !== 0 || prior.answer.pending.length !== 0
        let answer = turn.answer
        if (hasLiveText && !isTerminalTurn(turn.status)) answer = prior.answer
        else if (view.progress === undefined) {
          const publicNotes = prior.answer.blocks.filter(block => block.progress)
          answer = [...publicNotes, ...turn.answer.blocks].reduce(
            (state, block) => applyCommit(state, block.outputId, block.text, block.progress, block.at), emptyAnswer,
          )
        }
        return { ...turn, failure, answer, activity: prior.activity }
      })
      return { notice: state.notice, queued: state.queued, turns: [...loaded, ...local] }
    }
    case "sending": return { ...state, notice: null, turns: [...state.turns, blank(action.key, action.input)] }
    case "started": return mapTurn(state, (turn) => turn.key === action.key, (turn) => applyView({ ...turn, runId: action.run.runId, management: action.management ?? null }, action.run))
    case "send_failed": return { ...state, notice: action.error, turns: state.turns.filter((turn) => turn.key !== action.key) }
    case "event": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => applyEvent(turn, action.event))
    case "end": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => {
      const base: Turn = { ...turn, streamEnded: true, streamError: action.error }
      return action.run === null ? base : applyView(base, action.run)
    })
    case "reconciled": return mapTurn(state, (turn) => turn.runId === action.run.runId, (turn) => {
      if (!isTerminalStatus(action.run.status) || (turn.streamEnded && isTerminalTurn(turn.status))) return turn
      let answer: AnswerState = { ...turn.answer, pending: [] }
      if (action.run.status === "completed" && action.run.resultText !== null) {
        const progress = answer.blocks.filter(block => block.progress)
        answer = applyCommit({ ...emptyAnswer, blocks: progress, commits: progress }, "result", action.run.resultText, false, action.run.completedAt)
      }
      return applyView({ ...turn, answer, phase: null, streamEnded: true, streamError: null }, action.run)
    })
    case "run": return mapTurn(state, (turn) => turn.runId === action.run.runId, (turn) => applyView(turn, action.run))
    case "activity_page": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: applyActivityPage(turn.activity, action.target, action.page) }))
    case "activity_unreadable": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: markUnreadable(turn.activity, action.target) }))
    case "activity_done": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: { ...turn.activity, complete: true, error: action.error ?? null } }))
    case "activity_want": return mapTurn(state, (turn) => turn.key === action.key && !turn.activity.wanted, (turn) => ({ ...turn, activity: { ...turn.activity, wanted: true, opened: true } }))
    case "notice": return { ...state, notice: action.error }
    case "dismiss_notice": return state.notice === null ? state : { ...state, notice: null }
    case "queue": return { ...state, queued: [...state.queued, { key: action.key, input: action.input }] }
    case "unqueue": return state.queued.some((message) => message.key === action.key) ? { ...state, queued: state.queued.filter((message) => message.key !== action.key) } : state
    case "requeue": return { ...state, queued: [{ key: action.key, input: action.input }, ...state.queued] }
  }
}

/** Turns whose steps should be read now: asked for, not read to the end, and the run has an id. */
export const turnsWantingActivity = (state: ChatState): Turn[] => state.turns.filter((turn) => turn.runId !== null && turn.activity.wanted && !turn.activity.complete)

/** The turn that is still in progress, if any. */
export const activeTurn = (state: ChatState): Turn | null => state.turns.find((turn) => !isTerminalTurn(turn.status)) ?? null

/** Runs whose stream the renderer should be listening to: until the stream ends (a finished run still delivers its last message). */
export const runsToFollow = (state: ChatState): string[] => state.turns.flatMap((turn) => (turn.runId !== null && !turn.streamEnded ? [turn.runId] : []))

export interface ComposerGate { enabled: boolean; reason: string | null; canCancel: boolean }

/** Enabled unless a run of this conversation is in progress (the server would answer `conversation_busy`). */
export function composerGate(state: ChatState): ComposerGate {
  const active = activeTurn(state)
  if (active === null) return { enabled: true, reason: null, canCancel: false }
  const reason = active.status === "waiting_input" ? "The Agent is waiting for your answer above."
    : active.status === "waiting_approval" ? "The Agent is waiting for an approval above."
    : active.status === "starting" ? "Sending…"
    : "The Agent is answering. You can send the next message when it is done."
  return { enabled: false, reason, canCancel: active.runId !== null && active.run?.cancellationRequested !== true }
}

/** The chat window keeps the input open while a run is active: a send answers a question or queues for when the run finishes. */
export function chatGate(state: ChatState): ComposerGate {
  const active = activeTurn(state)
  if (active === null) return { enabled: true, reason: null, canCancel: false }
  const reason = active.status === "waiting_input" ? "The Agent is waiting for your answer. Type it below to reply."
    : active.status === "waiting_approval" ? "The Agent is waiting for an approval above. New messages queue until it is decided."
    : active.status === "starting" ? "Sending…"
    : "The Agent is answering. New messages queue and send when it finishes."
  return { enabled: true, reason, canCancel: active.runId !== null && active.run?.cancellationRequested !== true }
}

/** The queued message to send now: only when no run is active and no refused send waits to be dismissed. */
export function nextQueued(state: ChatState): QueuedMessage | null {
  return activeTurn(state) === null && state.notice === null ? state.queued[0] ?? null : null
}

export { isTerminalStatus }
