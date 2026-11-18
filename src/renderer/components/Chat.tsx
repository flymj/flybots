import { useEffect, useMemo, useRef } from "react"
import type { AppStatus, AgentExchangeView } from "../../shared/model.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { displayBlocks } from "../state/answer-stream.ts"
import { isTerminalTurn, type ChatState, type QueuedMessage, type Turn } from "../state/chat.ts"
import { describeFailure } from "../state/failure.ts"
import { useNow } from "../hooks/use-now.ts"
import { entryFor, type ChangesState } from "../state/changes.ts"
import { pausedNote } from "../state/management.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"
import { Markdown } from "./Markdown.tsx"
import { QuestionCard } from "./QuestionCard.tsx"
import { Steps } from "./Steps.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { exchangeNotes, timelineBlocks, type ExchangeNote } from "../state/chat-timeline.ts"

export interface TurnActions {
  reply(turn: Turn, message: string): void
  loadApprovals(turn: Turn): void
  decide(turn: Turn, approvalId: string, decision: "approve" | "reject"): Promise<{ consoleOnly: boolean }>
  openConsole(): void
  reload(): void
  openInFlybots(): void
}

/**
 * Who decides an approval. `decide`: this window (VoxLoom). `external`: the bot's own side (an A2A bot has no approvals
 * Flybots can give). `handoff`: the chat window, because the quick-ask window never shows the approval card.
 */
export type ApprovalMode = "decide" | "external" | "handoff"

/** The Change cards of a chat. Only the chat window has them: the quick-ask window never asks for management, so it has none to draw. */
export interface ChangesUi { state: ChangesState; actions: ChangeCardActions }

/** The steps of a turn (thinking, tools, calls to other Agents). Only a bot that reports them has this; `onWant` asks for an earlier turn's. */
export interface StepsUi { onWant(turn: Turn): void }

interface Props { chat: ChatState; agentName: string | null; status: AppStatus | null; busyKeys: ReadonlySet<string>; actions: TurnActions; approvals?: ApprovalMode; compact?: boolean; changes?: ChangesUi; steps?: StepsUi; exchanges?: readonly AgentExchangeView[]; queued?: readonly QueuedMessage[]; onUnqueue?(key: string): void }

function ExchangeLine({ note }: { note: ExchangeNote }) {
  return <p className="agent-exchange"><span>{note.text}</span><AgentAvatar icon={builtinAgentIcon(undefined, note.peerRef)} /><span>{note.peerName}</span>{note.status !== undefined && <span className="exchange-status">{note.status}</span>}</p>
}

const noExchanges: readonly AgentExchangeView[] = []
const noQueued: readonly QueuedMessage[] = []

export function Chat({ chat, agentName, status, busyKeys, actions, approvals = "decide", compact = false, changes, steps, exchanges = noExchanges, queued = noQueued, onUnqueue }: Props) {
  const now = useNow()
  const end = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // Follow the stream only while the reader is at the bottom; scrolling up to read stops the following.
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView?.({ block: "end" }) }, [chat, exchanges])
  const notes = useMemo(() => exchangeNotes(exchanges), [exchanges])
  const firstAt = chat.turns[0]?.run?.createdAt ?? Infinity
  return (
    <div className={compact ? "chat chat-compact" : "chat"} ref={scroller} onScroll={(event) => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {chat.turns.length === 0 && notes.length === 0 && !compact && <p className="empty">{agentName === null ? "Pick an Agent." : `Ask ${agentName} anything.`}</p>}
      {notes.filter(note => note.at < firstAt).map(note => <ExchangeLine key={note.key} note={note} />)}
      {chat.turns.map((turn, index) => (
        <article className="turn" key={turn.key}>
          <div className="bubble user">{turn.input}</div>
          {pausedNote(turn.management) !== null && <p className="note warn" role="status">{pausedNote(turn.management)}</p>}
          <TurnBody turn={turn} status={status} busy={busyKeys.has(turn.key)} actions={actions} approvals={approvals} steps={steps}
            notices={notes.filter(note => note.at >= (turn.run?.createdAt ?? Infinity) && note.at < (chat.turns[index + 1]?.run?.createdAt ?? Infinity))} />
          {changes !== undefined && (turn.run?.changes ?? []).map((change) => <ChangeCard key={change.changeId} entry={entryFor(changes.state, change)} now={now} actions={changes.actions} />)}
        </article>
      ))}
      {queued.map((message) => (
        <article className="turn" key={message.key}>
          <div className="bubble user queued">{message.input}</div>
          <p className="note quiet">Queued — sends when the current run finishes.{onUnqueue !== undefined && <> <button className="quiet" onClick={() => onUnqueue(message.key)}>Remove</button></>}</p>
        </article>
      ))}
      <div ref={end} />
    </div>
  )
}

function TurnBody({ turn, status, busy, actions, approvals, steps, notices }: { turn: Turn; status: AppStatus | null; busy: boolean; actions: TurnActions; approvals: ApprovalMode; steps: StepsUi | undefined; notices: readonly ExchangeNote[] }) {
  const all = displayBlocks(turn.answer)
  const blocks = timelineBlocks(all, notices, turn.run?.completedAt ?? Number.MAX_SAFE_INTEGER - 1)
  const failure = turn.failure === null ? null : describeFailure(turn.failure, status?.dataDir ?? null)
  return (
    <div className="reply-body">
      {blocks.map((block) => block.kind === "exchange"
        ? <ExchangeLine key={block.key} note={block} />
        : block.kind === "progress"
        ? <div className="bubble agent agent-progress" key={block.key}><Markdown text={block.text} /></div>
        : <div className={`bubble agent ${block.streaming ? "streaming" : ""}`} key={block.key}><Markdown text={block.text} /></div>)}
      {!isTerminalTurn(turn.status) && turn.status !== "waiting_input" && turn.status !== "waiting_approval" && !all.some(block => block.streaming) && (
        <p className="phase" aria-live="polite">{turn.phase ?? (turn.status === "starting" ? "Sending…" : "Working…")}</p>
      )}
      {turn.status === "waiting_input" && turn.question !== null && (
        <QuestionCard text={turn.question.text} choices={turn.question.choices} busy={busy} onReply={(message) => actions.reply(turn, message)} />
      )}
      {turn.status === "waiting_input" && turn.question === null && <p className="phase">The Agent is waiting for your answer.</p>}
      {turn.status === "waiting_approval" && approvals === "handoff" && (
        <div className="card approval" role="group" aria-label="Approval needed">
          <p className="card-text">This needs an approval. Decide it in the Flybots window.</p>
          <button className="primary" onClick={actions.openInFlybots}>Open in Flybots</button>
        </div>
      )}
      {turn.status === "waiting_approval" && approvals === "external" && (
        <p className="note" role="status">This bot is waiting for an approval that is given on the bot's own side. Flybots cannot decide it.</p>
      )}
      {turn.status === "waiting_approval" && approvals === "decide" && (
        <ApprovalCard run={turn.run} busy={busy} consoleAvailable={status?.consoleAvailable === true}
          onNeedView={() => actions.loadApprovals(turn)} onDecide={(id, decision) => actions.decide(turn, id, decision)} onOpenConsole={actions.openConsole} />
      )}
      {turn.status === "cancelled" && <p className="note">Cancelled.</p>}
      {failure !== null && (
        <div className="card failure" role="alert"><p className="card-text">{failure.title}</p>{failure.fix !== undefined && <pre className="command">{failure.fix}</pre>}</div>
      )}
      {turn.streamError !== null && (
        <p className="note warn" role="alert">Lost the connection to this run ({turn.streamError.message}). <button className="quiet" onClick={actions.reload}>Reload</button></p>
      )}
      {steps !== undefined && turn.runId !== null && isTerminalTurn(turn.status) && (
        <details className="run-inspection" onToggle={event => { if (event.currentTarget.open) steps.onWant(turn) }}>
          <summary>Run details</summary>
          {turn.activity.wanted && <Steps turn={turn} notes={[]} onWant={steps.onWant} />}
        </details>
      )}
    </div>
  )
}
