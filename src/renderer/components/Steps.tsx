import { Fragment, useState, type ReactNode } from "react"
import { liveStepText, needsAttention, NO_STEPS_TEXT, outcomeFacts, stepRows, type NoteInput, type StepRow } from "../state/activity.ts"
import { isTerminalTurn, type Turn } from "../state/chat.ts"
import { PROCESS_FALLBACK, processSummary, stepCount } from "../../shared/process-summary.ts"
import { useFold } from "../../shared/use-fold.ts"

const LONG_TEXT = 320
/** What stands where a call's answer would be quoted when the conversation already shows it as the other Agent's own message. */
export const ANSWER_SHOWN_TEXT = "Answer shown in the conversation"

/** Text that may be long: the first lines, and the rest on request. Always shown as text, never as markup. */
export function Clamp({ text, className }: { text: string; className: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > LONG_TEXT
  return (
    <p className={className}>
      {long && !open ? `${text.slice(0, LONG_TEXT)}…` : text}
      {long && <> <button className="quiet" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button></>}
    </p>
  )
}

const TOOL_STATE_TEXT: Record<string, string> = { failed: "failed", cancelled: "cancelled", waiting_approval: "waiting for approval" }

function ToolRow({ row }: { row: Extract<StepRow, { kind: "tool" }> }) {
  const state = TOOL_STATE_TEXT[row.state]
  const head = (
    <>
      <span className={`step-dot step-dot-${row.state}`} aria-hidden="true" />
      <span className="step-label">{row.label}</span>
      {row.subject !== "" && <span className="step-subject"> {row.subject}</span>}
      {state !== undefined && <span className={`chip ${row.state === "failed" ? "chip-bad" : ""}`}>{state}{row.errorCode === undefined ? "" : `: ${row.errorCode}`}</span>}
      {row.state !== "failed" && row.summary !== undefined && <span className="muted"> · {row.summary}</span>}
    </>
  )
  const detail = row.input !== undefined || row.output !== undefined || (row.state === "failed" && row.summary !== undefined)
  if (!detail) return <div className="step step-tool">{head}</div>
  return (
    <details className="step step-tool">
      <summary>{head}</summary>
      <p className="step-meta">Tool: <code>{row.name}</code></p>
      {row.input !== undefined && <><p className="step-meta">Input</p><pre className="step-pre">{row.input}</pre></>}
      {row.state === "failed" && row.summary !== undefined && <p className="note warn">{row.summary}</p>}
      {row.output !== undefined && <><p className="step-meta">Result</p><pre className="step-pre">{row.output}</pre></>}
    </details>
  )
}

function CallRow({ row }: { row: Extract<StepRow, { kind: "call" }> }) {
  const { call } = row
  return (
    <div className={`step step-call step-call-${row.tone}`} role="group" aria-label={`${row.title}: ${row.stateText}`}>
      <p className="step-call-title"><span className={`step-dot step-dot-${row.tone === "busy" ? "running" : row.tone === "ok" ? "done" : row.tone === "bad" ? "failed" : "waiting_approval"}`} aria-hidden="true" />{row.title} <span className={`chip ${row.tone === "bad" ? "chip-bad" : ""}`}>{row.stateText}</span></p>
      {call.request !== "" && <><p className="step-meta">It asked</p><Clamp className="step-quote" text={call.request} /></>}
      {row.steps.length > 0 && <StepList rows={row.steps} />}
      {row.stepsNote !== null && <p className="step-meta">{row.stepsNote}</p>}
      {call.question !== null && <><p className="step-meta">{call.agentName ?? "The other Agent"} asked back</p><Clamp className="step-quote" text={call.question} /></>}
      {call.result !== null && !row.answerShown && <><p className="step-meta">{call.agentName ?? "The other Agent"} answered</p><Clamp className="step-quote" text={call.result} /></>}
      {call.result !== null && row.answerShown && <p className="step-meta" data-answer-shown="true">{ANSWER_SHOWN_TEXT}</p>}
    </div>
  )
}

/** Something else that happened at a time of the turn (a message to another Agent): always shown, in its place. */
export interface ExtraRow { kind: "extra"; key: string; at: number; node: ReactNode }
type Row = StepRow | ExtraRow

type RenderNote = (text: string) => ReactNode
const plainNote: RenderNote = (text) => text

export function StepList({ rows, renderNote = plainNote }: { rows: readonly Row[]; renderNote?: RenderNote }) {
  return (
    <div className="steps-list">
      {rows.map((row) => {
        switch (row.kind) {
          case "note": return <div className="step step-note" key={row.key}>{renderNote(row.text)}</div>
          case "notice": return <p className="step step-notice" key={row.key}>{row.text}</p>
          case "tool": return <ToolRow row={row} key={row.key} />
          case "call": return <CallRow row={row} key={row.key} />
          case "extra": return <Fragment key={row.key}>{row.node}</Fragment>
        }
      })}
    </div>
  )
}

export interface StepsProps {
  turn: Turn
  /** What the Agent wrote for the reader on the way: progress prose, read as normal text. */
  notes: readonly NoteInput[]
  /** Asks for the steps (they are read from the server only then). Absent: this Agent reports none. */
  onWant?: ((turn: Turn) => void) | undefined
  /** The turn ran to an answer: the process folds to one line above it. */
  foldable?: boolean
  /** The turn is working: exactly one activity line, saying `idle` when no step is open. */
  live?: boolean
  idle?: string
  /** Appended to the activity line when nothing has arrived for a while. */
  quiet?: ReactNode
  extras?: readonly ExtraRow[]
  renderNote?: RenderNote
  /** The part of the run these steps belong to (a turn that was steered has several); `last` is the one that has the run's end. */
  from?: number
  until?: number
  last?: boolean
  /** The answer, drawn between the process and the activity line. */
  children?: ReactNode
  /** Draws the Agent's message around all of it; not called when there is nothing to draw. */
  wrap?: (content: ReactNode) => ReactNode
}

/**
 * A turn on the way to its answer, one shape everywhere: the progress prose, then (while running) one activity line, then the
 * answer. Once the answer is there the whole process is one line above it, opened on request. A turn without one stays open.
 */
export function Steps({ turn, notes, onWant, foldable = turn.status === "completed", live = turn.status === "starting" || turn.status === "running", idle = "Thinking…", quiet, extras = [], renderNote, from = 0, until = Infinity, last = true, children, wrap = (content) => content }: StepsProps) {
  const { choice, held, choose } = useFold(foldable)
  const { activity, runId } = turn
  const terminal = isTerminalTurn(turn.status)
  const steps = stepRows(activity, runId ?? "", { notes, live: !terminal, ...(turn.peerReplies === undefined ? {} : { shown: new Set(turn.peerReplies.map((reply) => reply.callId)) }) })
    .filter((row) => row.kind === "note" || (row.at >= from && row.at < until))
  const rows: Row[] = [...steps, ...extras].sort((a, b) => a.at - b.at)
  const work = steps.filter((row) => row.kind !== "note")
  const readable = onWant !== undefined && runId !== null && last
  const canRead = readable && !activity.wanted
  // Opened because the reader asked for it (an earlier turn), or because a turn without an answer stays open.
  const open = choice ?? (activity.opened || (!foldable && !live && activity.wanted))
  const pinned = needsAttention(steps)
  const shown = open ? rows : rows.filter((row) => row.kind === "extra" || pinned.has(row.key) || ((!foldable || held) && row.kind === "note"))
  const read = readable && activity.wanted && activity.complete && activity.error === null
  const reading = readable && activity.wanted && !activity.complete
  const hasHead = !live && (work.length > 0 || canRead || (activity.opened && readable) || (foldable && (notes.length > 0 || reading)))
  // Held prose with no tools behind it is all there is to open: the line says it is open.
  const expanded = open || (held && work.length === 0 && notes.length > 0)
  const toggle = () => {
    choose(!expanded)
    if (!expanded && canRead) onWant(turn)
  }

  const startedAt = turn.run?.createdAt, endedAt = turn.run?.completedAt
  const counted = stepCount(steps.flatMap((row) => row.kind === "notice" ? [] : [row.kind === "note" ? "prose" as const : "work" as const]))
  const summary = !foldable && work.length === 0 ? PROCESS_FALLBACK : processSummary({
    ...(last && startedAt !== undefined && startedAt > 0 && endedAt !== undefined ? { durationMs: endedAt - startedAt } : {}),
    ...(read ? { steps: counted } : {}),
    updates: notes.length,
    ...(read ? outcomeFacts(steps) : {}),
  })

  const status = !open ? null
    : activity.error !== null ? (work.length === 0 ? `The steps could not be read: ${activity.error}` : `Some steps could not be read: ${activity.error}`)
    : work.length > 0 ? null
    : reading ? "Reading the steps…"
    : read && activity.opened && notes.length === 0 ? NO_STEPS_TEXT
    : null

  const head = !hasHead ? null : (
    <button key="head" className="steps-head" aria-expanded={expanded} onClick={toggle}>
      <span className={`steps-caret ${expanded ? "open" : ""}`} aria-hidden="true">›</span>
      <span className="steps-summary">{summary}</span>
    </button>
  )
  const list = shown.length === 0 ? null : <StepList key="list" rows={shown} {...(renderNote === undefined ? {} : { renderNote })} />
  const process = !hasHead && shown.length === 0 && status === null ? null : (
    <section className={`steps${open && work.length > 0 ? " steps-open" : ""}`} aria-label="Steps">
      {held ? [list, head] : [head, list]}
      {status !== null && <p className="step-meta" role="status">{status}</p>}
    </section>
  )
  const line = !live ? null : (
    <div className="turn-live">
      {(work.length > 0 || readable) && (
        <button className="steps-head" aria-expanded={open} onClick={toggle}>
          <span className={`steps-caret ${open ? "open" : ""}`} aria-hidden="true">›</span>
          Steps
        </button>
      )}
      <p className="phase" role="status">{liveStepText(steps.filter((row) => row.kind !== "note"), idle)}{quiet}</p>
    </div>
  )
  if (process === null && line === null && !children) return null
  return <>{wrap(<>{process}{children}{line}</>)}</>
}
