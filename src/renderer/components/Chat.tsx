import { useEffect, useRef } from "react"
import type { AppStatus } from "../../shared/model.ts"
import { displayBlocks } from "../state/answer-stream.ts"
import { isTerminalTurn, type ChatState, type Turn } from "../state/chat.ts"
import { describeFailure } from "../state/failure.ts"
import { useNow } from "../hooks/use-now.ts"
import { entryFor, type ChangesState } from "../state/changes.ts"
import { pausedNote } from "../state/management.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"
import { Markdown } from "./Markdown.tsx"
import { QuestionCard } from "./QuestionCard.tsx"
import { Steps } from "./Steps.tsx"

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

interface Props { chat: ChatState; agentName: string | null; status: AppStatus | null; busyKeys: ReadonlySet<string>; actions: TurnActions; approvals?: ApprovalMode; compact?: boolean; changes?: ChangesUi; steps?: StepsUi }

export function Chat({ chat, agentName, status, busyKeys, actions, approvals = "decide", compact = false, changes, steps }: Props) {
  const now = useNow()
  const end = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // Follow the stream only while the reader is at the bottom; scrolling up to read stops the following.
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView?.({ block: "end" }) }, [chat])
  return (
    <div className={compact ? "chat chat-compact" : "chat"} ref={scroller} onScroll={(event) => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {chat.turns.length === 0 && !compact && <p className="empty">{agentName === null ? "Pick an Agent." : `Ask ${agentName} anything.`}</p>}
      {chat.turns.map((turn) => (
        <article className="turn" key={turn.key}>
          <div className="bubble user">{turn.input}</div>
          {pausedNote(turn.management) !== null && <p className="note warn" role="status">{pausedNote(turn.management)}</p>}
          <TurnBody turn={turn} status={status} busy={busyKeys.has(turn.key)} actions={actions} approvals={approvals} steps={steps} />
          {changes !== undefined && (turn.run?.changes ?? []).map((change) => <ChangeCard key={change.changeId} entry={entryFor(changes.state, change)} now={now} actions={changes.actions} />)}
        </article>
      ))}
      <div ref={end} />
    </div>
  )
}

function TurnBody({ turn, status, busy, actions, approvals, steps }: { turn: Turn; status: AppStatus | null; busy: boolean; actions: TurnActions; approvals: ApprovalMode; steps: StepsUi | undefined }) {
  const all = displayBlocks(turn.answer)
  // With steps, what the Agent wrote along the way belongs to their timeline; the bubbles below are the answer alone.
  const timeline = steps !== undefined && turn.runId !== null
  const notes = timeline ? all.flatMap((block) => (block.kind === "progress" ? [{ key: block.key, at: block.at ?? 0, text: block.text }] : [])) : []
  const blocks = timeline ? all.filter((block) => block.kind !== "progress") : all
  const failure = turn.failure === null ? null : describeFailure(turn.failure, status?.dataDir ?? null)
  return (
    <div className="reply-body">
      {timeline && <Steps turn={turn} notes={notes} onWant={steps.onWant} />}
      {blocks.map((block) => block.kind === "progress"
        ? <p className="progress" key={block.key}>{block.text}</p>
        : <div className={`bubble agent ${block.streaming ? "streaming" : ""}`} key={block.key}><Markdown text={block.text} /></div>)}
      {!isTerminalTurn(turn.status) && turn.status !== "waiting_input" && turn.status !== "waiting_approval" && !(timeline && turn.activity.wanted && turn.activity.error === null) && (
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
    </div>
  )
}
