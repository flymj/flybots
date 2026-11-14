import { useEffect, useRef } from "react"
import type { AppStatus } from "../../shared/model.ts"
import { displayBlocks } from "../state/answer-stream.ts"
import { isTerminalTurn, type ChatState, type Turn } from "../state/chat.ts"
import { describeFailure } from "../state/failure.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { Markdown } from "./Markdown.tsx"
import { QuestionCard } from "./QuestionCard.tsx"

export interface TurnActions {
  reply(turn: Turn, message: string): void
  loadApprovals(turn: Turn): void
  decide(turn: Turn, approvalId: string, decision: "approve" | "reject"): Promise<{ consoleOnly: boolean }>
  openConsole(): void
  reload(): void
}

interface Props { chat: ChatState; agentName: string | null; status: AppStatus | null; busyKeys: ReadonlySet<string>; actions: TurnActions }

export function Chat({ chat, agentName, status, busyKeys, actions }: Props) {
  const end = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // Follow the stream only while the reader is at the bottom; scrolling up to read stops the following.
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView?.({ block: "end" }) }, [chat])
  return (
    <div className="chat" ref={scroller} onScroll={(event) => { const el = event.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
      {chat.turns.length === 0 && <p className="empty">{agentName === null ? "Pick an Agent." : `Ask ${agentName} anything.`}</p>}
      {chat.turns.map((turn) => (
        <article className="turn" key={turn.key}>
          <div className="bubble user">{turn.input}</div>
          <TurnBody turn={turn} status={status} busy={busyKeys.has(turn.key)} actions={actions} />
        </article>
      ))}
      <div ref={end} />
    </div>
  )
}

function TurnBody({ turn, status, busy, actions }: { turn: Turn; status: AppStatus | null; busy: boolean; actions: TurnActions }) {
  const blocks = displayBlocks(turn.answer)
  const failure = turn.failure === null ? null : describeFailure(turn.failure, status?.dataDir ?? null)
  return (
    <div className="reply-body">
      {blocks.map((block) => block.kind === "progress"
        ? <p className="progress" key={block.key}>{block.text}</p>
        : <div className={`bubble agent ${block.streaming ? "streaming" : ""}`} key={block.key}><Markdown text={block.text} /></div>)}
      {!isTerminalTurn(turn.status) && turn.status !== "waiting_input" && turn.status !== "waiting_approval" && (
        <p className="phase" aria-live="polite">{turn.phase ?? (turn.status === "starting" ? "Sending…" : "Working…")}</p>
      )}
      {turn.status === "waiting_input" && turn.question !== null && (
        <QuestionCard text={turn.question.text} choices={turn.question.choices} busy={busy} onReply={(message) => actions.reply(turn, message)} />
      )}
      {turn.status === "waiting_input" && turn.question === null && <p className="phase">The Agent is waiting for your answer.</p>}
      {turn.status === "waiting_approval" && (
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
