import { useState } from "react"
import { NO_STEPS_TEXT, stepRows, stepsSummary, type NoteInput, type StepRow } from "../state/activity.ts"
import { isTerminalTurn, type Turn } from "../state/chat.ts"

const LONG_TEXT = 320
/** What stands where a call's answer would be quoted when the conversation already shows it as the other Agent's own message. */
export const ANSWER_SHOWN_TEXT = "Answer shown in the conversation"

/** Text that may be long: the first lines, and the rest on request. Always shown as text, never as markup. */
function Clamp({ text, className }: { text: string; className: string }) {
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

function StepList({ rows }: { rows: readonly StepRow[] }) {
  return (
    <div className="steps-list">
      {rows.map((row) => {
        switch (row.kind) {
          case "thinking": return <div className="step step-thinking" key={row.key}><p className="step-meta">Thinking</p><Clamp className="step-text" text={row.text} /></div>
          case "note": return <p className="step step-note" key={row.key}>{row.text}</p>
          case "notice": return <p className="step step-notice" key={row.key}>{row.text}</p>
          case "tool": return <ToolRow row={row} key={row.key} />
          case "call": return <CallRow row={row} key={row.key} />
        }
      })}
    </div>
  )
}

/**
 * What the Agent did to get to its answer, above the answer: open while the run is going, folded to one line once it is done.
 * `notes`: what the Agent wrote for the reader between its steps (they are part of the same timeline). An earlier turn shows its
 * steps only when the reader asks (`onWant`), because they are read from the server then.
 */
export function Steps({ turn, notes, onWant }: { turn: Turn; notes: readonly NoteInput[]; onWant(turn: Turn): void }) {
  const live = !isTerminalTurn(turn.status)
  const [choice, setChoice] = useState<boolean | null>(null)
  if (turn.runId === null) return null
  if (!turn.activity.wanted) return notes.length > 0 || turn.status === "completed" || turn.status === "failed" ? <p className="steps-ask"><button className="quiet" onClick={() => onWant(turn)}>Show steps</button></p> : null
  const rows = stepRows(turn.activity, turn.runId, { notes, live, ...(turn.peerReplies === undefined ? {} : { shown: new Set(turn.peerReplies.map((reply) => reply.callId)) }) })
  // While it runs and nothing is open: the answer being written, else the run's own phase.
  const idle = turn.answer.pending.some((item) => item.text !== "") ? "Writing the answer…" : turn.status === "waiting_input" ? "Waiting for your answer" : turn.status === "waiting_approval" ? "Waiting for an approval" : turn.phase === null || turn.phase === "Working…" || turn.phase === "Started" || turn.phase === "Received" ? "Thinking…" : turn.phase
  if (rows.length === 0) {
    if (turn.activity.error !== null) return live ? null : <p className="steps-ask muted" role="status">The steps could not be read: {turn.activity.error}</p>
    if (live) return <section className="steps steps-live" aria-label="Steps"><p className="steps-head" aria-live="polite"><span className="steps-summary">{idle}</span></p></section>
    if (!turn.activity.complete) return turn.activity.opened ? <p className="steps-ask muted" role="status">Reading the steps…</p> : null
    return turn.activity.opened ? <p className="steps-ask muted" role="status">{NO_STEPS_TEXT}</p> : null
  }
  const open = choice ?? (live || turn.activity.opened)
  return (
    <section className={`steps ${live ? "steps-live" : ""}`} aria-label="Steps">
      <button className="steps-head" aria-expanded={open} onClick={() => setChoice(!open)}>
        <span className={`steps-caret ${open ? "open" : ""}`} aria-hidden="true">›</span>
        <span className="steps-summary">{stepsSummary(rows, live, idle)}</span>
      </button>
      {open && <StepList rows={rows} />}
      {open && turn.activity.error !== null && <p className="step-meta" role="status">Some steps could not be read: {turn.activity.error}</p>}
    </section>
  )
}
