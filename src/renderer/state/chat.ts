// State of one conversation's chat and its transitions, as pure functions (tested without a DOM).
import type { IpcError, LoggedRunEvent, PeerReplyView, RunActivityView, RunFileView, RunImageView, RunViewModel, TurnOrigin, TurnView, WakeView } from "../../shared/model.ts"
import { isTerminalStatus } from "../../shared/model.ts"
import { applyActivityPage, markUnreadable, noActivity, type TurnActivity } from "./activity.ts"
import { mergePeerReplies, toPeerReplyView } from "../../shared/peer-reply.ts"
import { applyCommit, applyDelta, applyReset, emptyAnswer, hasAnswer, visibleCommits, type AnswerState, type CommittedBlock, type PendingBody } from "./answer-stream.ts"

export type TurnStatus = "starting" | "running" | "waiting_input" | "waiting_approval" | "completed" | "failed" | "cancelled"
export const isTerminalTurn = (status: TurnStatus): boolean => status === "completed" || status === "failed" || status === "cancelled"

export interface Failure { code: string; reasonCode?: string; modelFailureLine?: string }

export interface Steer {
  id: string
  input: string
  at: number
  /** The stream boundary and the public prefixes on screen there. History summaries only supply the time. */
  afterSeq?: number
  pending?: readonly PendingBody[]
}

export function afterSteer(block: CommittedBlock, steer: Steer): boolean {
  if (block.readSeq !== undefined && steer.afterSeq !== undefined) return block.readSeq > steer.afterSeq
  if (block.readSeq === undefined && !block.progress && block.outputId === "result") return true
  return (block.at ?? Infinity) >= steer.at
}

export interface Turn {
  /** Local identity: stable before the server has given the run an id. */
  key: string
  runId: string | null
  input: string
  /** `"routine"` when triggered by a scheduled routine rather than a user message. */
  origin?: TurnOrigin
  /** For a `"wake"` turn: what finished (the turn has no user message of its own). */
  wake?: WakeView
  /** Pictures sent with this message (their previews while this window holds them, else only their names: the engine does not return them). */
  images?: readonly RunImageView[]
  /** Non-image files (PDFs, documents, data files) sent with this message. */
  files?: readonly RunFileView[]
  answer: AnswerState
  status: TurnStatus
  /** A quiet one-line phase ("Writing the reply…"), shown while the run is working. */
  phase: string | null
  question: { text: string; choices: string[] } | null
  failure: Failure | null
  /** The event stream broke before the run finished. */
  streamError: IpcError | null
  /** True while the follower is automatically re-establishing an interrupted live stream. */
  streamReconnecting?: boolean
  streamEnded: boolean
  run: RunViewModel | null
  /** What main decided about the control plane for this message (known for messages sent here; null for history). */
  /** What the run did (thinking, tools, calls to other Agents), as far as it was read. Only a bot that reports it fills this. */
  activity: TurnActivity
  /** Other Agents' answers shown as their own messages in this turn, oldest first (the live `peer.reply` events and the run view's `peerReplies`, one entry per call). */
  peerReplies?: readonly PeerReplyView[]
  /** Messages the active Runtime accepted during this turn. */
  steers?: readonly Steer[]
  lastReadSeq?: number
  /** Stream sequence of the latest `waiting_approval` status event, so the card re-fetches if a second approval arrives while mounted. */
  approvalSignal?: number
  /**
   * The engine refused a message on this run and the run never reached a final state, so the page stopped waiting on it
   * and sent the message as a new run. The turn keeps what it showed and stops being the active one; later events of the
   * run still land on it (the engine may own it elsewhere), but cannot make it block the next message again.
   */
  superseded?: boolean
}

export interface ChatState {
  turns: readonly Turn[]
  /** A refused send (for example `conversation_busy`), shown by the composer. */
  notice: IpcError | null
  historyError?: IpcError | undefined
  historyRead?: { request: symbol; startedWith: readonly Turn[] } | undefined
  /** Messages typed while the run waits for an approval, held until it works again (oldest first). */
  queued?: readonly QueuedMessage[]
}

/** A message the page holds while an approval is open; it goes out through the normal send path once the run resumes. */
/**
 * `hold` says what a message the engine did not take waits for: `end` the end of the run, `retry` that or a moment to offer it again, `busy` only that
 * moment (the page knows of no run, but the engine still has one). `attempts` counts how often it was offered.
 */
export interface QueuedMessage { id: string; input: string; at: number; status?: "waiting" | "sending" | "failed"; hold?: QueueHold; attempts?: number }
export type QueueHold = "end" | "retry" | "busy"

export const emptyChat: ChatState = { turns: [], notice: null }

export type ChatAction =
  | { type: "history_started"; request: symbol }
  | { type: "history_failed"; request: symbol; error?: IpcError | undefined }
  | { type: "history"; request?: symbol; turns: readonly TurnView[] }
  | { type: "sending"; key: string; input: string; images?: readonly RunImageView[]; files?: readonly RunFileView[] }
  | { type: "started"; key: string; run: RunViewModel }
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
  /** The runtime accepted a message on the existing run. */
  | { type: "steered"; runId: string; id: string; input: string; at: number }
  | { type: "continued"; previous: RunViewModel; run: RunViewModel; input: string }
  /**
   * The engine refused a message on this run and the run never reached a final state, so the page sends the message as
   * a new run instead. This turn stops being the active one (it is not being followed any more); what it showed stays.
   */
  | { type: "superseded"; runId: string }
  /** The engine later gave the final state of a run this page had stopped waiting on. */
  | { type: "settled"; runId: string; run: RunViewModel }
  /** A message that cannot go now: held here until it can. One that is already in the queue keeps its place. */
  | { type: "queued"; id: string; input: string; at: number; hold?: QueueHold }
  /** A held message may be offered again. */
  | { type: "queue_due"; id: string }
  /** A failed handoff pauses this queue until the user chooses to retry or remove it. */
  | { type: "queue_status"; id: string; status: "waiting" | "sending" | "failed" }
  /** The held message was accepted or removed by the user. */
  | { type: "dequeued"; id: string }
  /** Marks an interrupted active turn as quietly reconnecting while waiting for backoff. */
  | { type: "stream_reconnecting"; runId: string }
  /** Re-opens subscription for an active turn after a transient stream interruption. */
  | { type: "stream_retry"; runId: string }

const PHASES: Record<string, string> = {
  waiting_account: "Waiting for sign-in…",
}
const phaseLabel = (code: string): string | null => PHASES[code] ?? null

export function statusOfView(status: string): TurnStatus {
  if (status === "completed" || status === "failed" || status === "cancelled") return status
  if (status === "waiting_for_input") return "waiting_input"
  if (status === "waiting_for_approval") return "waiting_approval"
  return "running"
}

const blank = (key: string, input: string): Turn => ({ key, runId: null, input, answer: emptyAnswer, status: "starting", phase: null, question: null, failure: null, streamError: null, streamEnded: false, run: null, activity: noActivity })

function failureFromRun(run: RunViewModel): Failure {
  return {
    code: "failed",
    ...(run.failure?.reasonCode === undefined ? {} : { reasonCode: run.failure.reasonCode }),
    ...(run.failure?.modelFailureLine === undefined ? {} : { modelFailureLine: run.failure.modelFailureLine }),
  }
}

function mergeFailure(existing: Failure | null, incoming: Failure | null): Failure | null {
  if (existing === null) return incoming
  if (incoming === null) return existing
  return {
    code: existing.code,
    ...(existing.reasonCode !== undefined ? { reasonCode: existing.reasonCode } : incoming.reasonCode !== undefined ? { reasonCode: incoming.reasonCode } : {}),
    ...(existing.modelFailureLine !== undefined ? { modelFailureLine: existing.modelFailureLine } : incoming.modelFailureLine !== undefined ? { modelFailureLine: incoming.modelFailureLine } : {}),
  }
}

function fromView(turn: TurnView, superseded: boolean): Turn {
  // Only the newest run in a conversation can still be active.
  const outcomeUnknown = superseded && turn.run.status === "unknown"
  const status = outcomeUnknown ? "failed" : statusOfView(turn.run.status)
  const routine = turn.origin === "routine"
  const woke = turn.origin === "wake"
  const silent = isTerminalTurn(status) && turn.run.outcomeKind === "silent"
  const progress = silent ? emptyAnswer : (turn.progress ?? []).reduce((answer, note) => applyCommit(answer, note.id, note.text, true, note.at), emptyAnswer)
  const answer = !silent && isTerminalTurn(status) && turn.run.resultText ? applyCommit(progress, "result", turn.run.resultText, false, turn.run.completedAt) : progress
  return {
    ...blank(`run:${turn.run.runId}`, routine || woke ? "" : turn.input), runId: turn.run.runId, answer, status, run: turn.run,
    ...(routine ? { origin: "routine" as const } : {}),
    ...(woke ? { origin: "wake" as const, wake: turn.wake ?? { kind: "background" as const, title: "" } } : {}),
    ...(turn.run.peerReplies === undefined || turn.run.peerReplies.length === 0 ? {} : { peerReplies: turn.run.peerReplies }),
    ...(turn.images === undefined || turn.images.length === 0 ? {} : { images: turn.images }),
    ...((turn.files ?? turn.run.files) === undefined || (turn.files ?? turn.run.files)!.length === 0 ? {} : { files: turn.files ?? turn.run.files }),
    question: status === "waiting_input" && turn.run.question !== null ? { text: turn.run.question, choices: [] } : null,
    failure: outcomeUnknown ? { code: "failed", reasonCode: "run_outcome_unknown" } : status === "failed" ? failureFromRun(turn.run) : null,
    streamEnded: isTerminalTurn(status),
    ...(turn.steers === undefined ? {} : { steers: turn.steers.map(({ id, at, text }) => ({ id, at, input: text })) }),
  }
}

const mapTurn = (state: ChatState, match: (turn: Turn) => boolean, update: (turn: Turn) => Turn): ChatState => {
  let changed = false
  const turns = state.turns.map((turn) => {
    if (!match(turn)) return turn
    const next = update(turn)
    if (next !== turn) changed = true
    return next
  })
  return changed ? { ...state, turns } : state
}

/** Moves a turn out of a waiting state when the run is evidently working again (events after a question or approval). */
const resumed = (turn: Turn): Turn => (turn.status === "starting" || turn.status === "waiting_input" || turn.status === "waiting_approval" ? { ...turn, status: "running", question: null } : turn)

function recordSteer(turn: Turn, item: Steer, logged = false): Turn {
  const previous = turn.steers ?? []
  const existing = previous.find(entry => entry.id === item.id)
  if (existing?.afterSeq !== undefined && !logged) return turn
  // The receipt and stream echo may race. Once shown, keep the cut even if more tokens arrived between them.
  const boundary = existing?.afterSeq !== undefined
    ? { ...existing, at: item.at }
    : { ...item, afterSeq: turn.lastReadSeq ?? 0, pending: turn.answer.pending }
  const steers = existing ? previous.map(entry => entry.id === item.id ? boundary : entry) : [...previous, boundary]
  return { ...turn, steers, phase: null }
}

export function applyEvent(turn: Turn, logged: LoggedRunEvent): Turn {
  if (turn.streamEnded && isTerminalTurn(turn.status) && logged.event.kind.startsWith("body.")) return turn
  if (turn.lastReadSeq !== undefined && logged.readSeq <= turn.lastReadSeq) return turn
  const { streamReconnecting: _reconnecting, ...clean } = turn
  turn = { ...clean, lastReadSeq: logged.readSeq, streamError: null }
  const event = logged.event as Record<string, unknown> & { kind: string }
  // A run view fetched early can already say "failed" or "completed" while its events are still on the way: the events
  // still count (they carry the reason and the text), they just cannot move a finished turn back to working.
  const live = !isTerminalTurn(turn.status) && turn.superseded !== true
  switch (event.kind) {
    case "user.steer":
      return typeof event.inputId === "string" && typeof event.text === "string" && typeof logged.at === "number"
        ? recordSteer(turn, { id: event.inputId, input: event.text, at: logged.at }, true)
        : turn
    case "peer.reply": {
      // Another Agent's answer, as its own message. A replay of the log and the run view carry the same call id: it is shown once.
      const reply = toPeerReplyView(event)
      return reply === null ? turn : { ...turn, peerReplies: mergePeerReplies(turn.peerReplies, [reply]) ?? [], phase: null }
    }
    case "body.delta": return { ...resumed(turn), answer: applyDelta(turn.answer, String(event.outputId), String(event.delta), logged.readSeq), phase: null }
    case "body.reset": return { ...resumed(turn), answer: applyReset(turn.answer, String(event.outputId)) }
    case "body.commit": return { ...resumed(turn), answer: applyCommit(turn.answer, String(event.outputId), String(event.text), event.purpose === "progress", logged.at, logged.readSeq), phase: null }
    case "stage": return live ? { ...resumed(turn), phase: phaseLabel(String(event.code)) } : turn
    case "status": {
      if (!live) return turn
      const code = String(event.code)
      if (code === "waiting_approval") return { ...turn, status: "waiting_approval", phase: null, approvalSignal: logged.readSeq }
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

/** A terminal result settles the latest reply. Earlier replies keep their commits and frozen prefixes. */
function settledAnswer(answer: AnswerState, run: RunViewModel, lastSteer?: Steer): AnswerState {
  const result = run.resultText
  const settled = { ...answer, pending: [] }
  if (!result) return settled
  const inLatest = (block: CommittedBlock) => !lastSteer || afterSteer(block, lastSteer)
  const lastAnswer = answer.commits.findLast(block => !block.progress && inLatest(block) && block.text.trim() !== "")
  if (lastAnswer?.text === result) return settled
  const commits = answer.commits.filter(block => block.progress || !inLatest(block))
  const body = answer.pending.find(item => item.text !== "" && result.startsWith(item.text))
  const base = { commits, blocks: visibleCommits(commits), pending: body ? [body] : [] }
  return applyCommit(base, body?.outputId ?? "result", result, false, run.completedAt)
}

/** A turn the page stopped waiting on takes the engine's final state; a run that is not final leaves it as it is. */
function settleSuperseded(turn: Turn, run: RunViewModel): Turn {
  if (turn.superseded !== true || !isTerminalStatus(run.status)) return turn
  const { superseded: _gone, streamReconnecting: _reconnecting, ...rest } = turn
  const final = applyView({ ...rest, phase: null, question: null, streamEnded: true, streamError: null }, run, true)
  return { ...final, answer: { ...final.answer, pending: [] } }
}

function applyView(turn: Turn, run: RunViewModel, reconcile = false): Turn {
  const status = isTerminalTurn(turn.status) ? turn.status : statusOfView(run.status)
  let answer = turn.answer
  if (run.outcomeKind === "silent" && isTerminalTurn(status)) {
    answer = emptyAnswer
  } else if (turn.streamEnded && isTerminalTurn(status) && run.resultText) {
    const lastSteer = turn.steers?.at(-1)
    if (reconcile || lastSteer || !hasAnswer(answer)) answer = settledAnswer(answer, run, lastSteer)
  }
  const question = status === "waiting_input" ? (turn.question ?? (run.question === null ? null : { text: run.question, choices: [] })) : null
  const peerReplies = mergePeerReplies(turn.peerReplies, run.peerReplies)
  const fromRun = status === "failed" && (turn.streamEnded || run.failure !== undefined) ? failureFromRun(run) : null
  return { ...turn, ...(peerReplies === undefined ? {} : { peerReplies }), run, status, answer, question, failure: mergeFailure(turn.failure, fromRun) }
}

function advancedDuringHistory(prior: Turn, startedWith: ReadonlyMap<string, Turn> | undefined): boolean {
  if (startedWith === undefined || prior.runId === null) return false
  const start = startedWith.get(prior.runId)
  return start === undefined || start.lastReadSeq !== prior.lastReadSeq || start.run !== prior.run || start.streamEnded !== prior.streamEnded
}

/** A synthetic unknown outcome can be replaced when the engine later knows the result. */
function knownTerminal(turn: Turn): boolean {
  return isTerminalTurn(turn.status) && turn.failure?.reasonCode !== "run_outcome_unknown"
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "history_started":
      return { ...state, historyError: undefined, historyRead: { request: action.request, startedWith: state.turns } }
    case "history_failed":
      return state.historyRead?.request === action.request ? { ...state, historyError: action.error, historyRead: undefined } : state
    case "history": {
      if (action.request !== undefined && state.historyRead?.request !== action.request) return state
      const startedWith = action.request === undefined ? undefined : new Map(
        state.historyRead?.startedWith.flatMap(turn => turn.runId === null ? [] : [[turn.runId, turn] as const]),
      )
      const known = new Set(action.turns.map((turn) => turn.run.runId))
      // Turns being sent right now (no run id yet) or already known live are not lost to a reload.
      const local = state.turns.filter((turn) => turn.runId === null
        || (!known.has(turn.runId) && (!isTerminalTurn(turn.status) || advancedDuringHistory(turn, startedWith))))
      // Steps already read for a run stay with it across a reload, and so does the reason it failed (the history view only says "failed").
      const before = new Map(state.turns.flatMap((turn) => (turn.runId === null ? [] : [[turn.runId, turn] as const])))
      const loaded = action.turns.map((view, index) => {
        const turn = fromView(view, index < action.turns.length - 1)
        const prior = before.get(view.run.runId)
        if (prior === undefined) return turn
        if (knownTerminal(prior) && prior.status !== turn.status) return prior
        if (prior.run !== null && view.run.revision < prior.run.revision) return prior
        if (!knownTerminal(turn) && advancedDuringHistory(prior, startedWith)) return prior
        const origin = turn.origin ?? prior.origin
        const failure = turn.failure !== null && prior.failure !== null && knownTerminal(prior) ? mergeFailure(prior.failure, turn.failure) : turn.failure
        const byId = new Map((turn.steers ?? []).map(item => [item.id, item]))
        for (const item of prior.steers ?? []) byId.set(item.id, { ...item, at: byId.get(item.id)?.at ?? item.at })
        const steers = [...byId.values()].sort((a, b) => a.afterSeq !== undefined && b.afterSeq !== undefined ? a.afterSeq - b.afterSeq : a.at - b.at)
        // The summary may add progress, but lacks the event positions and partial bodies we saw live.
        const missing = turn.answer.commits.filter(note => note.progress && !prior.answer.commits.some(block => block.outputId === note.outputId && block.at === note.at))
        const commits = [...missing, ...prior.answer.commits]
        let answer = missing.length ? { ...prior.answer, commits, blocks: visibleCommits(commits) } : prior.answer
        const sameStatus = turn.status === prior.status
        const waitingApproval = sameStatus && turn.status === "waiting_approval"
        const newerWait = prior.run?.status === view.run.status && view.run.revision > prior.run.revision
        const question = sameStatus && turn.status === "waiting_input" && prior.question !== null
          && (turn.question === null || turn.question.text === prior.question.text)
          ? newerWait ? { text: prior.question.text, choices: [] } : prior.question
          : turn.question
        const run = waitingApproval && view.run.approvals.length === 0 && prior.run?.revision === view.run.revision && prior.run.approvals.length
          ? { ...view.run, approvals: prior.run.approvals } : view.run
        const peerReplies = mergePeerReplies(prior.peerReplies, turn.peerReplies)
        const terminal = isTerminalTurn(turn.status)
        // A turn the page stopped waiting on stays that way while the engine has not settled it; once the engine reports
        // a final state, the turn takes it and the mark goes.
        const superseded = prior.superseded === true && !terminal
        const followTail = terminal && !prior.streamEnded && run.resultText === null && run.outcomeKind !== "silent"
        if (terminal && run.outcomeKind === "silent") answer = emptyAnswer
        else if (terminal && run.resultText !== null) answer = settledAnswer(answer, run, steers.at(-1))
        return {
          ...turn,
          key: prior.key,
          ...(origin === "routine" ? { origin, input: "" } : origin === "wake" ? { origin, input: "", wake: turn.wake ?? prior.wake ?? { kind: "background" as const, title: "" } } : origin === undefined ? {} : { origin }),
          ...(peerReplies === undefined ? {} : { peerReplies }),
          ...(turn.images === undefined && prior.images !== undefined ? { images: prior.images } : {}),
          ...(turn.files === undefined && prior.files !== undefined ? { files: prior.files } : {}),
          ...(waitingApproval && prior.approvalSignal !== undefined ? { approvalSignal: prior.approvalSignal } : {}),
          phase: sameStatus ? prior.phase : turn.phase,
          question,
          streamEnded: turn.streamEnded && !followTail,
          run, failure, answer, activity: prior.activity,
          ...(superseded ? { superseded: true } : {}),
          ...(prior.lastReadSeq === undefined ? {} : { lastReadSeq: prior.lastReadSeq }),
          ...(steers.length ? { steers } : {}),
        }
      })
      return { ...state, turns: [...loaded, ...local], historyError: undefined, historyRead: action.request === undefined ? state.historyRead : undefined }
    }
    case "sending": return { ...state, notice: null, turns: [...state.turns, { ...blank(action.key, action.input), ...(action.images === undefined || action.images.length === 0 ? {} : { images: action.images }), ...(action.files === undefined || action.files.length === 0 ? {} : { files: action.files }) }] }
    case "started": return mapTurn(state, (turn) => turn.key === action.key, (turn) => applyView({ ...turn, runId: action.run.runId }, action.run))
    case "continued": {
      const closed = chatReducer(state, { type: "reconciled", run: action.previous })
      if (closed.turns.some(turn => turn.runId === action.run.runId)) return { ...closed, notice: null }
      const next = blank(`run:${action.run.runId}`, action.input)
      return { ...closed, notice: null, turns: [...closed.turns, applyView({ ...next, runId: action.run.runId }, action.run)] }
    }
    case "send_failed": return { ...state, notice: action.error, turns: state.turns.filter((turn) => turn.key !== action.key) }
    case "event": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => applyEvent(turn, action.event))
    case "end": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => {
      if (turn.streamEnded && isTerminalTurn(turn.status)) return turn
      // A turn the page stopped waiting on takes the engine's final state when the stream ends with one; it never goes back to working.
      if (turn.superseded === true) return action.run === null ? turn : settleSuperseded(turn, action.run)
      const { streamReconnecting: _reconnecting, ...clean } = turn
      const base: Turn = { ...clean, streamEnded: true, streamError: action.error }
      return action.run === null ? base : applyView(base, action.run)
    })
    case "reconciled": return mapTurn(state, (turn) => turn.runId === action.run.runId, (turn) => {
      if (!isTerminalStatus(action.run.status) || (turn.streamEnded && isTerminalTurn(turn.status) && (action.run.status !== "cancelled" || action.run.resultText === null))) return turn
      if (turn.superseded === true) return settleSuperseded(turn, action.run)
      const { streamReconnecting: _reconnecting, ...clean } = turn
      const final = applyView({ ...clean, phase: null, streamEnded: true, streamError: null }, action.run, true)
      return { ...final, answer: { ...final.answer, pending: [] } }
    })
    case "run": return mapTurn(state, (turn) => turn.runId === action.run.runId, (turn) =>
      turn.run !== null && action.run.revision < turn.run.revision ? turn : applyView(turn, action.run))
    case "activity_page": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: applyActivityPage(turn.activity, action.target, action.page) }))
    case "activity_unreadable": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: markUnreadable(turn.activity, action.target) }))
    case "activity_done": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => ({ ...turn, activity: { ...turn.activity, complete: true, error: action.error ?? null } }))
    case "activity_want": return mapTurn(state, (turn) => turn.key === action.key && !turn.activity.wanted, (turn) => ({ ...turn, activity: { ...turn.activity, wanted: true, opened: true } }))
    case "notice": return { ...state, notice: action.error }
    case "dismiss_notice": return state.notice === null ? state : { ...state, notice: null }
    case "steered": return mapTurn({ ...state, notice: null }, turn => turn.runId === action.runId, turn => recordSteer(turn, { id: action.id, input: action.input, at: action.at }))
    case "superseded": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => {
      if (isTerminalTurn(turn.status) || turn.superseded === true) return turn
      const { streamReconnecting: _reconnecting, ...clean } = turn
      // What the turn showed is kept; it is no longer the turn that blocks the next message.
      return { ...clean, superseded: true, phase: null, question: null, streamEnded: true, answer: { ...turn.answer, pending: [] } }
    })
    case "settled": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) => settleSuperseded(turn, action.run))
    case "queued": {
      const queue = state.queued ?? []
      const known = queue.find(item => item.id === action.id)
      const next: QueuedMessage = { id: action.id, input: action.input, at: action.at, ...(action.hold === undefined ? {} : { hold: action.hold, attempts: (known?.attempts ?? 0) + 1 }) }
      return { ...state, notice: null, queued: known === undefined ? [...queue, next] : queue.map(item => item.id === action.id ? next : item) }
    }
    case "queue_due": {
      if (!state.queued?.some(item => item.id === action.id && item.hold !== undefined)) return state
      return { ...state, queued: state.queued.map(item => { if (item.id !== action.id) return item; const { hold: _hold, ...due } = item; return due }) }
    }
    case "queue_status": {
      const [head, ...rest] = state.queued ?? []
      if (head === undefined || head.id !== action.id) return state
      return { ...state, queued: [{ ...head, status: action.status }, ...rest] }
    }
    case "dequeued": {
      const queued = (state.queued ?? []).filter(item => item.id !== action.id)
      return queued.length === (state.queued ?? []).length ? state : { ...state, queued }
    }
    case "stream_reconnecting": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) =>
      isTerminalTurn(turn.status) || turn.superseded === true ? turn : { ...turn, streamReconnecting: true })
    case "stream_retry": return mapTurn(state, (turn) => turn.runId === action.runId, (turn) =>
      isTerminalTurn(turn.status) || turn.superseded === true || !turn.streamEnded ? turn : { ...turn, streamEnded: false, streamReconnecting: true })
  }
}

/** Turns whose steps should be read now: asked for, not read to the end, and the run has an id. */
export const turnsWantingActivity = (state: ChatState): Turn[] => state.turns.filter((turn) => turn.runId !== null && turn.activity.wanted && !turn.activity.complete)

/**
 * A proactive run that ended with nothing worth showing (for example a routine that answered NO_REPLY or was suppressed). A turn that showed another Agent's answer is never silent here:
 * the engine calls it `silent` because the asked Agent added nothing, but the reply is the message.
 */
export const isSilentTurn = (turn: Turn): boolean =>
  turn.run?.outcomeKind === "silent" && isTerminalTurn(turn.status) && (turn.steers?.length ?? 0) === 0 && (turn.peerReplies?.length ?? 0) === 0

/** Turns shown in the conversation (silent proactive runs stay hidden). */
export const visibleTurns = (state: ChatState): Turn[] => state.turns.filter((turn) => !isSilentTurn(turn))

/** The interactive turn that is still in progress, if any (background routine runs do not block chatting). */
export const activeTurn = (state: ChatState): Turn | null => state.turns.find((turn) => turn.origin !== "routine" && !isTerminalTurn(turn.status) && turn.superseded !== true) ?? null

/** The unfinished turn the Stop button acts on: the active turn, or a stepped-aside turn the engine has not settled yet. */
export const cancellableTurn = (state: ChatState): Turn | null =>
  activeTurn(state)
  ?? state.turns.findLast((turn) => turn.origin !== "routine" && turn.superseded === true && turn.runId !== null && !isTerminalTurn(turn.status))
  ?? null

/** Runs whose stream the renderer should be listening to: until the stream ends (a finished run still delivers its last message). */
export const runsToFollow = (state: ChatState): string[] => state.turns.flatMap((turn) => (turn.runId !== null && !turn.streamEnded ? [turn.runId] : []))

/** Runs of turns the page stopped waiting on whose final state the engine has not given yet: keep asking until it settles. */
export const runsAwaitingOutcome = (state: ChatState): string[] => state.turns.flatMap((turn) => (turn.runId !== null && turn.superseded === true ? [turn.runId] : []))

/** How long to wait before a message the engine did not take is offered again. */
export const retryDelay = (attempts: number): number => Math.min(30_000, 1_000 * 2 ** Math.max(0, attempts - 1))
/** An engine takes at most 128 inputs for one run, and older ones count refused attempts: from here on, wait for the run to end. */
export const MAX_QUEUE_ATTEMPTS = 60

/** The oldest held message, when it can go now: no interactive turn is in the way, or the run is working (a steer can take it). */
export function nextQueued(state: ChatState): QueuedMessage | null {
  const first = state.queued?.[0]
  if (first === undefined || first.status === "sending" || first.status === "failed") return null
  const active = activeTurn(state)
  if (active === null) return first.hold === "busy" ? null : first
  return active.status === "running" && first.hold === undefined ? first : null
}

export interface ComposerGate { enabled: boolean; reason: string | null; canCancel: boolean; cancelling?: boolean }

function cancelControls(turn: Turn | null): Pick<ComposerGate, "canCancel" | "cancelling"> {
  if (turn === null || turn.runId === null) return { canCancel: false }
  if (turn.run?.cancellationRequested === true) return { canCancel: false, cancelling: true }
  return { canCancel: true }
}

/** Enabled unless a run of this conversation is in progress (the server would answer `conversation_busy`). */
export function composerGate(state: ChatState): ComposerGate {
  const active = activeTurn(state)
  if (active === null) return { enabled: true, reason: null, ...cancelControls(cancellableTurn(state)) }
  const reason = active.status === "waiting_input" ? "The Agent is waiting for your answer above."
    : active.status === "waiting_approval" ? "The Agent is waiting for an approval above."
    : active.status === "starting" ? "Sending…"
    : "The Agent is answering. You can send the next message when it is done."
  return { enabled: false, reason, ...cancelControls(active) }
}

/** The chat input stays editable while a run is active. */
export function chatGate(state: ChatState): ComposerGate {
  const active = activeTurn(state)
  if (active === null) return { enabled: true, reason: null, ...cancelControls(cancellableTurn(state)) }
  const reason = active.status === "waiting_input" ? "The Agent is waiting for your answer. Type it below to reply."
    : active.status === "waiting_approval" ? "The Agent is waiting for an approval above. Messages you send now are queued until it resumes."
    : active.status === "starting" ? "Sending…"
    : null
  return { enabled: true, reason, ...cancelControls(active) }
}

export { isTerminalStatus }
