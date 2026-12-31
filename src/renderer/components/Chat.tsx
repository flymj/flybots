import { QUIET_WORDS, useQuiet } from "../hooks/use-quiet.ts"
import { FileStrip, Lightbox, Picture, type FileActions } from "./Attachments.tsx"
import { saveAllKey } from "../state/attachments.ts"
import { MessageList } from "./MessageList.tsx"
import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import type { AppStatus, AgentExchangeView, ApprovalDecision, RunArtifactView, RunFileView, RunImageView } from "../../shared/model.ts"
import { formatBytes, type GroupAttachmentView } from "../../shared/attachments.ts"
import { builtinAgentIcon, type BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import type { DisplayBlock } from "../state/answer-stream.ts"
import { isTerminalTurn, visibleTurns, type ChatState, type Turn } from "../state/chat.ts"
import { continuePromptForTurn, describeFailure, savedDraftPathOfTurn } from "../state/failure.ts"
import { engineKind, engineWords } from "../../shared/engine-words.ts"
import { useNow } from "../hooks/use-now.ts"
import { entryFor, cardKind, needsAnswer, standingCreatedText, standingFailedText, turnReadyForPendingChanges, type ChangesState } from "../state/changes.ts"
import type { PlaceChoice } from "../../shared/ipc.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { ChangeCard, ChangeTrace, type ChangeCardActions } from "./ChangeCard.tsx"
import { Markdown } from "./Markdown.tsx"
import { QuestionCard } from "./QuestionCard.tsx"
import { Steps, type ExtraRow } from "./Steps.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { ReceivedTask } from "./ReceivedTask.tsx"
import { Author } from "./GroupTimeline.tsx"
import { MessageActions, UserText, type OnQuote } from "./MessageActions.tsx"
import { UserTime } from "./UserTime.tsx"
import type { PeerReplyView } from "../../shared/model.ts"
import { chatReplies, exchangeNotes, timelineBlocks, withoutSilentToken, type ExchangeNote } from "../state/chat-timeline.ts"
import { processFoldable, splitReply } from "../state/agent-groups.ts"

export interface TurnActions {
  reply(turn: Turn, message: string): Promise<boolean>
  loadApprovals(turn: Turn): void | Promise<unknown>
  decide(turn: Turn, approvalId: string, decision: ApprovalDecision, where?: PlaceChoice): Promise<{ consoleOnly: boolean }>
  cancelRun?(turn: Turn): void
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

/**
 * Where what waits for the reader is drawn. `inline`: as cards in the conversation. `docked`: the window shows them in the
 * dock above the composer (ApprovalDock), and the conversation keeps one quiet line in their place.
 */
export type AsksPlacement = "inline" | "docked"

/** How an Agent that answers in its own voice looks in this app: its icon, and whether it is a Qoder Cloud Agent (an A2A one otherwise, from the reply's own `remote`). */
export interface PeerLook { icon: BuiltinAgentIcon; qoder: boolean }
export type PeerLookup = (agent: { ownerAccountId: string; agentId: string }) => PeerLook | null

interface Props { /** Answer one message: absent where nothing can be written. */ onQuote?: OnQuote | undefined; exchangeBotId?: string | null; readOnly?: boolean; onQueuedAction?: (id: string, action: "retry" | "remove") => void; peers?: PeerLookup; chat: ChatState; agentName: string | null; agentIcon: BuiltinAgentIcon; status: AppStatus | null; busyKeys: ReadonlySet<string>; actions: TurnActions; approvals?: ApprovalMode; asks?: AsksPlacement; compact?: boolean; changes?: ChangesUi; steps?: StepsUi; exchanges?: readonly AgentExchangeView[]; onConfigureImagegen?: (() => void) | undefined; onContinue?: ((prompt: string) => void) | undefined }

export function AgentMessage({ icon, name, children }: { icon: BuiltinAgentIcon; name: string; children: ReactNode }) {
  return <div className="agent-message" role="group" aria-label={name}><AgentAvatar icon={icon} /><div className="agent-message-content">{children}</div></div>
}

/** The quiet line that stands where a user message would: the Agent was woken by finished background work or an inbound A2A call. */
export const wakeLine = (wake: { kind: "background" | "watch" | "a2a"; title: string } | undefined): string => {
  const title = wake?.title ?? ""
  if (wake?.kind === "watch") return title === "" ? "Watch triggered" : `Watch: ${title}`
  if (wake?.kind === "a2a") return title === "" ? "Inbound A2A exchange" : `Inbound A2A: ${title}`
  return title === "" ? "Background task finished" : `Background task finished: ${title}`
}

/** Another Agent's answer, drawn as that Agent's own message: its avatar, name and origin chip (the same author line as a group message), the full text, no copy by the asked Agent. */
export function PeerMessage({ reply, peers, onQuote }: { reply: PeerReplyView; peers: PeerLookup | undefined; onQuote?: OnQuote | undefined }) {
  const look = peers?.(reply.agent) ?? null
  const qoder = look?.qoder === true
  return (
    <div className="agent-message group-msg peer-reply" role="group" data-message="" aria-label={reply.name} data-peer-call={reply.callId}>
      <AgentAvatar icon={look?.icon ?? builtinAgentIcon(undefined, `${reply.agent.ownerAccountId}/${reply.agent.agentId}`)} />
      <div className="agent-message-content"><Author name={reply.name} at={reply.at} qca={qoder} a2a={reply.remote && !qoder} /><div className="bubble agent"><Markdown text={reply.text} /></div><MessageActions name={reply.name} text={reply.text} onQuote={onQuote} /></div>
    </div>
  )
}

/** The bot whose engine keeps the shown exchanges: the received tasks read their steps from it. */
const ExchangeBot = createContext<string | null>(null)
function ExchangeLine({ note }: { note: ExchangeNote }) {
  const botId = useContext(ExchangeBot)
  if (note.task !== undefined) return <ReceivedTask task={note.task} botId={botId} />
  return <p className="agent-exchange"><span>{note.text}</span><AgentAvatar icon={builtinAgentIcon(undefined, note.peerRef)} /><span>{note.peerName}</span>{note.status !== undefined && <span className="exchange-status">{note.status}</span>}</p>
}

const artifactToAttachment = (artifact: RunArtifactView): GroupAttachmentView => ({
  handle: artifact.handle,
  kind: artifact.kind === "file" ? "file" : "image",
  name: artifact.name,
  mediaType: artifact.mediaType,
  size: artifact.sizeBytes,
  typeWords: artifact.typeWords,
})

/** Markdown owns inline pictures. Keep the artifact list compact. */
export function TurnArtifacts({ artifacts, fileActions }: { artifacts: readonly RunArtifactView[]; fileActions: FileActions }) {
  if (artifacts.length === 0) return null
  const files = artifacts.map(artifactToAttachment)
  return (
    <div className="attachments turn-artifacts">
      <FileStrip files={files} all={files} actions={fileActions} mayRemove={false} />
    </div>
  )
}

const UNCONFIGURED_IMAGEGEN_RE = /imagegen_unconfigured|尚未配置生图|未配置生图|未配置图像生成|Image generation is not configured/i

function needsImagegenConfig(turn: Turn, blocks: readonly DisplayBlock[]): boolean {
  if (Object.values(turn.activity.runs).some((run) => run.items.some((item) => item.kind === "tool" && (item.name === "imagegen.generate" || item.name === "image.generate") && (item.errorCode === "imagegen_unconfigured" || (item.output !== undefined && item.output.includes("imagegen_unconfigured")))))) {
    return true
  }
  if ((turn.run?.artifacts?.length ?? 0) > 0) return false
  return blocks.some((block) => block.kind === "answer" && UNCONFIGURED_IMAGEGEN_RE.test(block.text))
}

const noExchanges: readonly AgentExchangeView[] = []
export function Chat({ readOnly, onQueuedAction, peers, chat, agentName, agentIcon, status, busyKeys, actions, approvals = "decide", asks = "inline", compact = false, changes, steps, exchanges = noExchanges, exchangeBotId = null, onConfigureImagegen, onContinue, onQuote }: Props) {
  const now = useNow()
  const [lightbox, setLightbox] = useState<GroupAttachmentView | null>(null)
  const [artifactBusy, setArtifactBusy] = useState<ReadonlySet<string>>(() => new Set())
  const [artifactNotice, setArtifactNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const runArtifactAction = async (handle: string, fn: () => Promise<{ ok: boolean; text: string | null }>): Promise<void> => {
    setArtifactBusy((prev) => new Set(prev).add(handle))
    try {
      const outcome = await fn()
      if (outcome.text !== null) setArtifactNotice({ ok: outcome.ok, text: outcome.text })
    } finally {
      setArtifactBusy((prev) => { const next = new Set(prev); next.delete(handle); return next })
    }
  }
  const fileActions: FileActions = useMemo(() => ({
    view: (attachment) => setLightbox(attachment),
    save: (handle) => { void runArtifactAction(handle, async () => { const r = await window.flybots.saveAttachment(handle); return r.ok ? { ok: true, text: r.value.status === "saved" ? `Saved ${r.value.name}.` : null } : { ok: false, text: r.error.message } }) },
    open: (handle) => { void runArtifactAction(handle, async () => { const r = await window.flybots.openAttachment(handle); return r.ok ? { ok: true, text: r.value.status === "opened" ? `Opened ${r.value.name}.` : null } : { ok: false, text: r.error.message } }) },
    saveAll: (handles) => { void runArtifactAction(saveAllKey(handles), async () => { const r = await window.flybots.saveAttachments([...handles]); return r.ok ? { ok: true, text: r.value.status === "saved" ? `Saved ${r.value.name}.` : null } : { ok: false, text: r.error.message } }) },
    remove: () => undefined,
    busy: artifactBusy,
  }), [artifactBusy])
  const notes = useMemo(() => exchangeNotes(exchanges), [exchanges])
  const turns = visibleTurns(chat)
  const empty = turns.length === 0 && notes.length === 0 && !chat.queued?.length
  const latest = turns.at(-1)
  const outgoing = latest?.status === "starting" ? latest.key : latest?.steers?.at(-1)?.id
  const firstAt = turns[0]?.run?.createdAt ?? Infinity
  let routineFailures: ReactNode[] = []
  let routineGroupKey = ""
  const flushRoutineFailures = () => {
    if (routineFailures.length === 0) return null
    const group = <details className="run-inspection" key={`routine-failures/${routineGroupKey}`}>
      <summary>{routineFailures.length === 1 ? "1 routine run failed" : `${routineFailures.length} routine runs failed`}</summary>
      {routineFailures}
    </details>
    routineFailures = []
    return group
  }
  return (
    <ExchangeBot.Provider value={exchangeBotId}><MessageList compact={compact} content={chat} extra={exchanges} outgoing={outgoing}>
      {artifactNotice !== null && <p className={`note artifact-notice${artifactNotice.ok ? "" : " warn"}`} role="status">{artifactNotice.text} <button type="button" className="quiet" onClick={() => setArtifactNotice(null)}>Dismiss</button></p>}
      {empty && chat.historyRead && <p className="empty" role="status">Loading conversation…</p>}
      {empty && !chat.historyRead && !chat.historyError && !compact && (
        readOnly || agentName === null
          ? <p className="empty">{readOnly ? "This earlier conversation has no messages." : "Pick an Agent."}</p>
          : <div className="empty chat-intro">
              <AgentAvatar icon={agentIcon} />
              <h2>Ask {agentName} anything.</h2>
              <p><span><kbd>Enter</kbd> to send</span><span><kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</span></p>
            </div>
      )}
      {notes.filter(note => note.at < firstAt).map(note => <ExchangeLine key={note.key} note={note} />)}
      {turns.flatMap((turn, index) => chatReplies(turn).flatMap((reply, i, replies) => {
        const next = replies[i + 1]
        const until = next?.at ?? turns[index + 1]?.run?.createdAt ?? Infinity
        const attachedFiles = turn.files ?? turn.run?.files
        const userImages = i === 0 && turn.origin !== "routine" && turn.images !== undefined && turn.images.length > 0 ? turn.images : null
        const userFiles = i === 0 && turn.origin !== "routine" && attachedFiles !== undefined && attachedFiles.length > 0 ? attachedFiles : null
        const showUserBubble = reply.input !== "" && !(i === 0 && turn.origin === "routine")
        const showUserTime = showUserBubble || ((userImages !== null || userFiles !== null) && turn.origin !== "wake")
        const replyNotices = notes.filter(note => note.at >= reply.at && note.at < until)
        const article = <article className="turn" key={`${turn.key}/${reply.key}`} data-origin={turn.origin}>
          {userImages !== null && <TurnImages images={userImages} />}
          {userFiles !== null && <TurnFiles files={userFiles} />}
          {i === 0 && turn.origin === "wake" && <p className="phase wake-line" data-wake={turn.wake?.kind ?? "background"}>{wakeLine(turn.wake)}</p>}
          {(showUserBubble || showUserTime) && <div className="user-message" data-message="">
            {showUserBubble && <div className="bubble user"><UserText text={reply.input} /></div>}
            <div className="user-meta">{showUserBubble && <MessageActions name="我" text={reply.input} onQuote={onQuote} />}{showUserTime && <UserTime at={reply.at} />}</div>
          </div>}
          <TurnBody turn={turn} onQuote={onQuote} peers={peers} showPeers={i === 0} agentName={agentName ?? "Agent"} agentIcon={agentIcon} status={status} busy={busyKeys.has(turn.key)} actions={actions} approvals={approvals} asks={asks} steps={steps}
            blocks={reply.blocks} interrupted={next !== undefined} from={i === 0 ? 0 : reply.at} until={next?.at ?? Infinity} notices={replyNotices} fileActions={fileActions} onConfigureImagegen={onConfigureImagegen} onContinue={index === turns.length - 1 ? onContinue : undefined} />
          {next === undefined && changes !== undefined && (turn.run?.changes ?? []).map((change) => {
            const entry = entryFor(changes.state, change)
            if (needsAnswer(cardKind(entry.change, now))) {
              if (!turnReadyForPendingChanges(turn)) return null
              return asks === "docked"
                ? <p key={change.changeId} className="ask-pointer" role="status" data-change-id={change.changeId}><span className="ask-pointer-dot" aria-hidden="true" />Waiting for you below: {entry.change.summary}</p>
                : <ChangeCard key={change.changeId} entry={entry} now={now} actions={changes.actions} />
            }
            return <ChangeTrace key={change.changeId} entry={entry} now={now} actions={changes.actions} />
          })}
        </article>
        if (turn.origin === "routine" && turn.status === "failed" && turn.failure !== null && turn.streamError === null
          && replies.length === 1 && reply.blocks.length === 0 && replyNotices.length === 0
          && !turn.superseded && turn.run?.standing === undefined && !(turn.peerReplies?.length || turn.run?.artifacts?.length || turn.run?.changes?.length)
          && describeFailure(turn.failure, status?.dataDir ?? null, engineKind(status?.sidecar)).fix === undefined) {
          if (routineFailures.length === 0) routineGroupKey = turn.key
          routineFailures.push(article)
          return []
        }
        return [flushRoutineFailures(), article]
      }))}
      {flushRoutineFailures()}
      {(chat.queued ?? []).map((item) => (
        item.status === "sending" && latest?.status === "starting" && latest.input === item.input ? null :
        <article className="turn" key={`queued:${item.id}`} data-queued="true">
          <div className="bubble user queued"><UserText text={item.input} /></div>
          <UserTime at={item.at} />
          {item.status === "failed" ? (
            <p className="note warn queue-failed" role="alert">
              Queue paused. Check whether this message arrived before retrying.
              {onQueuedAction && <>
                {" "}<button type="button" className="quiet" onClick={() => onQueuedAction(item.id, "retry")}>Retry</button>
                {" "}<button type="button" className="quiet" onClick={() => onQueuedAction(item.id, "remove")}>Remove from queue</button>
              </>}
            </p>
          ) : <p className="phase" role="status">{item.status === "sending" && item.attempts === undefined ? "Sending…" : chat.queued?.[0]?.status === "failed" ? "Waiting for the paused queue." : "Queued until the Agent is ready."}
            {(item.status !== "sending" || item.attempts !== undefined) && onQueuedAction && <>{" "}<button type="button" className="quiet" disabled={item.status === "sending"} onClick={() => onQueuedAction(item.id, "remove")}>Remove from queue</button></>}
          </p>}
        </article>
      ))}
      {chat.historyError && (
        <p className="note warn history-error" role="alert">
          {empty ? "Could not load history." : "History may be incomplete."} {engineWords(chat.historyError.message, engineKind(status?.sidecar))}
          {chat.historyError.code !== "unsupported" && <> <button type="button" className="quiet" onClick={actions.reload}>Retry history</button></>}
        </p>
      )}
      {lightbox !== null && <Lightbox picture={lightbox} onClose={() => setLightbox(null)} onSave={(handle) => fileActions.save(handle)} />}
    </MessageList></ExchangeBot.Provider>
  )
}

interface TurnControlsProps {
  turn: Turn
  agentName: string
  agentIcon: BuiltinAgentIcon
  status: AppStatus | null
  busy: boolean
  actions: TurnActions
  approvals: ApprovalMode
  asks: AsksPlacement
  onContinue?: ((prompt: string) => void) | undefined
}

function TurnBody({ notices, blocks: rawBlocks, interrupted, from, until, steps, fileActions, onConfigureImagegen, peers, showPeers, onQuote, ...controls }: TurnControlsProps & { notices: readonly ExchangeNote[]; blocks: readonly DisplayBlock[]; interrupted: boolean; from: number; until: number; steps: StepsUi | undefined; fileActions: FileActions; onConfigureImagegen?: (() => void) | undefined; peers: PeerLookup | undefined; showPeers: boolean; onQuote: OnQuote | undefined }) {
  const { turn, agentName, agentIcon } = controls
  const peerReplies = showPeers ? turn.peerReplies ?? [] : []
  const blocks = withoutSilentToken(rawBlocks, (turn.peerReplies?.length ?? 0) > 0)
  const artifacts = !interrupted ? turn.run?.artifacts : undefined
  const onViewArtifact = (artifact: RunArtifactView) => fileActions.view(artifactToAttachment(artifact))
  const showImagegenSetup = !interrupted && onConfigureImagegen !== undefined && isTerminalTurn(turn.status) && needsImagegenConfig(turn, blocks)
  const { notes, answers } = splitReply(blocks, from)
  // Messages to other Agents from before the answer sit in the process; later ones follow the reply.
  const timeline = timelineBlocks(blocks, notices, turn.run?.completedAt ?? Number.MAX_SAFE_INTEGER - 1)
  const lastAnswerAt = timeline.findLastIndex((item) => item.kind === "answer")
  const extras: ExtraRow[] = timeline.flatMap((item, index) => item.kind === "exchange" && (lastAnswerAt < 0 || index < lastAnswerAt) ? [{ kind: "extra" as const, key: item.key, at: item.at, node: <ExchangeLine note={item} /> }] : [])
  const trailing = timeline.flatMap((item, index) => item.kind === "exchange" && lastAnswerAt >= 0 && index > lastAnswerAt ? [item] : [])
  // While the connection is being restored, that line is the one live line.
  const live = !interrupted && turn.superseded !== true && (turn.status === "starting" || turn.status === "running") && turn.streamError === null && turn.streamReconnecting !== true
  // A working run that sends nothing for a minute says so (presentation only; Stop is the composer's).
  const quiet = useQuiet(`${turn.lastReadSeq ?? 0}|${turn.phase ?? ""}|${turn.status}|${blocks.length}`, live)
  const idle = answers.some((block) => block.streaming) ? "Writing the answer…" : turn.phase
    ?? (turn.status === "starting" ? "Sending…" : turn.origin === "routine" ? "Running routine…" : blocks.length > 0 ? "Working…" : `Waiting for ${agentName} to reply…`)
  const answered = answers.length > 0 || (turn.peerReplies?.length ?? 0) > 0 || (turn.run?.artifacts?.length ?? 0) > 0
    || (interrupted && turn.answer.blocks.some((block) => !block.progress))
  const note = (text: string) => <Markdown text={text} artifacts={artifacts} onViewArtifact={onViewArtifact} />
  return (
    <div className="reply-body">
      {peerReplies.map((reply) => <PeerMessage key={reply.callId} reply={reply} peers={peers} onQuote={onQuote} />)}
      <Steps turn={turn} notes={notes} onWant={steps?.onWant} foldable={processFoldable(turn, answered)} live={live} idle={idle} extras={extras} renderNote={note} from={from} until={until} last={!interrupted}
        quiet={quiet ? <span className="phase-quiet" data-quiet="true"> {QUIET_WORDS}</span> : null} wrap={(content) => <AgentMessage icon={agentIcon} name={agentName}>{content}</AgentMessage>}>
        {answers.length === 0 ? null : <div className="agent-answer" data-message="">
          {answers.map((block) => <div key={block.key} className={`bubble agent${block.streaming ? " streaming" : ""}`}><Markdown text={block.text} artifacts={artifacts} onViewArtifact={onViewArtifact} /></div>)}
          {!live && !answers.some((block) => block.streaming) && <MessageActions name={agentName} text={answers.map((block) => block.text).join("\n\n")} onQuote={onQuote} />}
        </div>}
      </Steps>
      {trailing.map((item) => <ExchangeLine key={item.key} note={item} />)}
      {artifacts !== undefined && artifacts.length > 0 && (
        <AgentMessage icon={agentIcon} name={agentName}>
          <TurnArtifacts artifacts={artifacts} fileActions={fileActions} />
        </AgentMessage>
      )}
      {showImagegenSetup && (
        <div className="card" role="region" aria-label="Configure image generation">
          <p className="card-text">尚未配置生图模型。支持 OpenAI、阿里云百炼（Bailian）与 Google Gemini / Imagen，配置后即可直接生图。</p>
          <div className="choices">
            <button type="button" className="primary" onClick={onConfigureImagegen}>配置生图模型…</button>
          </div>
        </div>
      )}
      {!interrupted && <TurnControls {...controls} />}
    </div>
  )
}

function TurnControls({ turn, agentName, agentIcon, status, busy, actions, approvals, asks, onContinue }: TurnControlsProps) {
  const hasSavedDraft = turn.failure !== null && turn.failure.reasonCode === undefined && savedDraftPathOfTurn(turn) !== null
  const failure = turn.failure === null
    ? null
    : hasSavedDraft
      ? describeFailure({ ...turn.failure, reasonCode: "termination_goal_unconfirmed" }, status?.dataDir ?? null, engineKind(status?.sidecar))
      : describeFailure(turn.failure, status?.dataDir ?? null, engineKind(status?.sidecar))
  const canContinue = failure?.resumable === true && onContinue !== undefined
  return (
    <>
      {turn.status === "waiting_input" && turn.question !== null && (
        <AgentMessage icon={agentIcon} name={agentName}>
          <QuestionCard text={turn.question.text} choices={turn.question.choices} busy={busy} onReply={(message) => actions.reply(turn, message)} />
        </AgentMessage>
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
      {turn.status === "waiting_approval" && approvals === "decide" && asks === "docked" && (
        <p className="ask-pointer" role="status"><span className="ask-pointer-dot" aria-hidden="true" />{agentName} is waiting for your approval below.</p>
      )}
      {turn.status === "waiting_approval" && approvals === "decide" && asks === "inline" && (
        <ApprovalCard run={turn.run} busy={busy} refreshKey={turn.approvalSignal}
          onNeedView={() => actions.loadApprovals(turn)} onDecide={(id, decision, where) => actions.decide(turn, id, decision, where)} agentName={agentName ?? undefined} />
      )}
      {/* What an approve_always decision did beyond this one approval (design D5): said plainly, with the way out. */}
      {turn.run?.standing !== undefined && (turn.run.standing.status === "created"
        ? <p className="note" role="status">{standingCreatedText(turn.run.standing.scope)}</p>
        : <p className="note warn" role="alert">{standingFailedText(turn.run.standing.message)}</p>)}
      {turn.status === "cancelled" && <p className="note">{turn.run?.resultText ? "Interrupted." : "Cancelled."}</p>}
      {turn.superseded === true && (
        <p className="note warn" role="status">
          这条回复还没结束就不再接受新消息，你的消息已作为新一轮发送。已显示的内容保留在这里；这条回复的最终结果仍在向引擎确认，确认后会自动更新。
          {turn.runId !== null && !isTerminalTurn(turn.status) && actions.cancelRun !== undefined && (
            turn.run?.cancellationRequested === true
              ? <> <button type="button" className="quiet" disabled>正在停止…</button></>
              : <> <button type="button" className="quiet" onClick={() => actions.cancelRun?.(turn)}>停止这条回复</button></>
          )}
        </p>
      )}
      {failure !== null && (
        <div className="card failure" role="alert">
          <p className="card-text">{failure.title}</p>
          {failure.fix !== undefined && <pre className="command">{failure.fix}</pre>}
          {canContinue && (
            <div className="choices">
              <button type="button" className="primary" disabled={busy} onClick={() => onContinue(continuePromptForTurn(turn))}>{failure.continueLabel ?? "继续补完"}</button>
            </div>
          )}
        </div>
      )}
      {turn.streamReconnecting === true && !isTerminalTurn(turn.status) ? (
        <p className="phase stream-reconnecting" role="status"><span className="dot dot-busy" aria-hidden="true" />Reconnecting to live updates… <button type="button" className="quiet" onClick={actions.reload}>Reload</button></p>
      ) : turn.streamError !== null && (
        <p className="note warn" role="alert">Lost the connection to this run ({turn.streamError.message}). <button className="quiet" onClick={actions.reload}>Reload</button></p>
      )}
    </>
  )
}

/** The pictures sent with a message: a thumbnail where this window still holds one, else the name as "[image: name]" (the engine does not return pictures). */
export function TurnImages({ images }: { images: readonly RunImageView[] }) {
  const lost = images.some((image) => image.previewHandle === undefined)
  return (
    <div className="turn-images">
      <div className="turn-images-row">
        {images.map((image, index) => image.previewHandle === undefined
          ? <span key={index} className="chip turn-image-name">[image: {image.name}]</span>
          : <span key={index} className="turn-image" title={image.name}><Picture handle={image.previewHandle} name={image.name} /></span>)}
      </div>
      {lost && <p className="muted turn-images-note">Flybots keeps the pictures you send for this session only; the engine does not return them, so earlier ones show their names.</p>}
    </div>
  )
}

/** Non-image files (PDFs, documents, data files) sent with a turn: materialized as read-only snapshots for the Agent. */
export function TurnFiles({ files }: { files: readonly RunFileView[] }) {
  return (
    <div className="turn-images">
      <div className="turn-images-row">
        {files.map((file, index) => (
          <span key={`${file.name}-${index}`} className="chip turn-image-name" title={`${file.name} (${file.mediaType})`}>
            {file.name}{file.sizeBytes > 0 ? ` · ${formatBytes(file.sizeBytes)}` : ""}
          </span>
        ))}
      </div>
    </div>
  )
}
