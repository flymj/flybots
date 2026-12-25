import { PRE_JOIN_WORDS } from "../../shared/group-people.ts"
import { MessageList } from "./MessageList.tsx"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import type { BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { sameAgent, turnDetailText, turnOutcomeText, waitingForText, waitingText, type GroupAuthorView, type GroupDetailView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { activityOf, agentNamer, noticeText, personNamer, outcomeShown, timelineHasEarlier, type GroupTimeline as Timeline, type PendingPost } from "../state/groups.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { A2aChip } from "./A2aChip.tsx"
import { PinProposalRow, PinTrace, type PinActions } from "./GroupPins.tsx"
import { Markdown } from "./Markdown.tsx"
import { MessageActions, UserText } from "./MessageActions.tsx"
import type { Quote } from "../state/quote.ts"
import { UserTime } from "./UserTime.tsx"
import { AttachmentList, StagedChips, type FileActions } from "./Attachments.tsx"
import { type ProgressMap } from "../state/attachments.ts"

export interface TimelineActions { retry(eventId: string): void; dismiss(eventId: string): void; loadEarlier(): void | Promise<string | void>; /** Takes back a post that waits for the home. */ withdraw?(eventId: string): void }

interface Props {
  /** Answer one message; `agent` is who wrote it, when an Agent did. */
  onQuote?: ((quote: Quote, agent?: AgentTarget) => void) | undefined
  timeline: Timeline
  detail: GroupDetailView | undefined
  /** The icon an Agent has in this app (the Agent list's, else the app's default for it). */
  iconOf(agent: AgentTarget): BuiltinAgentIcon
  actions: TimelineActions
  /** The machine the group lives on: what a queued post is waiting for. */
  homeName?: string | null
  /** `@all` can be written here (the engine has it): the empty-group hint says so. */
  everyone?: boolean
  /** A private chat: who was put into it is not said. */
  justTwo?: boolean
  /** Pin proposals in the timeline (group memory): absent for an engine without it. */
  pins?: PinActions
  /** What can be done with the files of a message (phase G4). Absent: attachments are listed but nothing can be done with them. */
  files?: FileActions & { /** The person may remove a file of a message by this author (the poster, an admin). */ canRemove(author: GroupAuthorView): boolean; progress: ProgressMap }
}

const NO_FILE_ACTIONS: FileActions = { view: () => undefined, save: () => undefined, saveAll: () => undefined, open: () => undefined, remove: () => undefined, busy: new Set() }

const timeOf = (at: number): string => (at > 0 ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "")

/** The line above a message by an Agent: its name, its Qoder / A2A origin chip and the time (shared with the Agent chat, where another Agent answers in its own voice). */
export function Author({ name, at, qca = false, a2a = false }: { name: string; at: number; qca?: boolean; a2a?: boolean }) {
  return <span className="group-author">{name}{qca && <> <span className="chip qoder-chip" title="Runs in Qoder's cloud on your Qoder account">Qoder</span></>}{a2a && <> <A2aChip /></>}{at > 0 && <time dateTime={new Date(at).toISOString()} className="muted"> · {timeOf(at)}</time>}</span>
}

function PendingBubble({ post, actions, homeName, progress }: { post: PendingPost; actions: TimelineActions; homeName: string | null; progress: ProgressMap }) {
  return (
    <article className={`group-msg group-you pending ${post.status}`} data-event-id={post.eventId}>
      {post.text !== "" && <div className="bubble user"><UserText text={post.text} /></div>}
      {post.files !== undefined && post.files.length > 0 && <StagedChips staged={post.files} progress={progress} locked onRemove={() => undefined} />}
      <UserTime at={post.at} />
      {post.status === "sending" && <p className="phase group-state" role="status">正在发送…</p>}
      {post.status === "queued" && (
        <p className="phase group-state group-queued" role="status" data-queued={post.eventId}>{waitingForText(homeName)}后自动发出。{" "}
          {actions.withdraw !== undefined && <button className="quiet" onClick={() => actions.withdraw!(post.eventId)}>撤回</button>}
          {post.error !== undefined && <span className="note warn" role="alert"> {post.error.message}</span>}</p>
      )}
      {post.status === "failed" && (
        <p className="note warn group-state" role="alert">没有发出：{post.error?.message ?? "连不上 VoxLoom。"}{" "}
          <button className="quiet" onClick={() => actions.retry(post.eventId)}>重试</button>{" "}<button className="quiet" onClick={() => actions.dismiss(post.eventId)}>不发了</button></p>
      )}
    </article>
  )
}

/**
 * The messages of a group, from its folded timeline: each with its author (an Agent with its avatar and name, you on the right), a quiet
 * line for a turn that ended without a message and for who joined or left, progress prose and one "X is thinking…" line while a turn is granted, and the text of a
 * reply as it is written. The same bubbles and Markdown as an Agent's own conversation; none of its approval or run controls.
 */
export function GroupTimeline({ timeline, detail, iconOf, actions, homeName = null, pins, files, everyone = false, justTwo = false, onQuote }: Props) {
  const nameOf = useMemo(() => agentNamer(detail), [detail])
  const personOf = useMemo(() => personNamer(detail, timeline), [detail, timeline])
  const activity = activityOf(timeline)
  const lastPost = timeline.pending.at(-1)
  const earlierButton = useRef<HTMLButtonElement>(null)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [historyProblem, setHistoryProblem] = useState<string>()
  // Keep the boundary between pages in view, leaving room above for context.
  const anchor = useRef<{ row: Element; viewport: Element; top: number } | null>(null)
  const earlier = async () => {
    const viewport = earlierButton.current?.closest(".chat")
    const row = viewport?.querySelector("[data-seq]")
    if (viewport && row) anchor.current = { row, viewport, top: row.getBoundingClientRect().top }
    setLoadingEarlier(true)
    setHistoryProblem(undefined)
    try {
      const problem = await actions.loadEarlier()
      if (problem) { anchor.current = null; setHistoryProblem(engineWords(problem)) }
    } catch {
      anchor.current = null
      setHistoryProblem("没能读取更早的消息，请检查网络后重试。")
    } finally { setLoadingEarlier(false) }
  }
  useLayoutEffect(() => {
    const before = anchor.current
    anchor.current = null
    if (!before || !before.row.isConnected) return
    const delta = before.row.getBoundingClientRect().top - before.top
    if (delta > 0) before.viewport.scrollTop += Math.max(0, delta - before.viewport.clientHeight * 0.25)
  }, [timeline.lowest])
  const isQca = (agent: AgentTarget): boolean => (detail?.members ?? []).some((member) => member.kind === "agent" && member.agentKind === "qca" && sameAgent(member.agent, agent))
  const isA2a = (agent: AgentTarget): boolean => (detail?.members ?? []).some((member) => member.kind === "agent" && member.agentKind === "a2a" && sameAgent(member.agent, agent))
  const author = (who: GroupAuthorView): { name: string; icon: BuiltinAgentIcon | null } => who.kind === "agent" ? { name: nameOf(who.agent), icon: iconOf(who.agent) } : { name: who.kind === "you" ? "我" : who.kind === "person" ? personOf(who) : "群聊", icon: null }
  // Another person's Agent: the wait is its owner's, said in words.
  const ownerOf = (agent: AgentTarget): string | undefined => { const member = (detail?.members ?? []).find((item) => item.kind === "agent" && sameAgent(item.agent, agent)); return member?.kind === "agent" && member.mine === false ? member.ownerName ?? "its owner" : undefined }
  const empty = timeline.loaded && timeline.items.filter((item) => item.kind === "message").length === 0 && timeline.pending.length === 0
  return (
    <MessageList group content={timeline} outgoing={lastPost?.status === "sending" ? lastPost.eventId : undefined}>
        {timelineHasEarlier(timeline) && <p className="group-earlier">
          <button ref={earlierButton} type="button" className="quiet" disabled={loadingEarlier} onClick={() => void earlier()}>
            {loadingEarlier ? "正在读取…" : historyProblem ? "重试" : "查看更早的消息"}
          </button>
          {historyProblem && <span role="alert" className="note warn">{historyProblem}</span>}
        </p>}
        {!timeline.loaded && <p className="phase" role="status">正在打开…</p>}
        {timeline.items.map((item, index) => {
          if (item.kind === "notice") return justTwo && (item.notice.type === "created" || item.notice.type === "joined") ? null : <p key={item.seq} className="group-notice" role="note">{noticeText(item.notice, nameOf, personOf)}</p>
          if (item.kind === "outcome") {
            if (!outcomeShown(timeline, item)) return null
            const text = turnOutcomeText(nameOf(item.agent), item.outcome, item.reason)
            const detail = turnDetailText(item.detail)
            return text === null ? null : <p key={item.seq} className={`group-outcome ${item.outcome}`} role="status" data-outcome={item.outcome}>{engineWords(text)}{detail !== null && <> <q className="group-detail">{detail}</q></>}</p>
          }
          if (item.kind === "waiting") {
            const active = timeline.waits.some((wait) => wait.grantSeq === item.grantSeq)
            return <p key={item.seq} className={`group-outcome group-waiting ${active ? "active" : "past"}`} role="status" data-waiting={item.waitKind}>{waitingText(nameOf(item.agent), item.waitKind, active, ownerOf(item.agent))}</p>
          }
          if (item.kind === "pin") {
            // Without group memory (an older engine, or the group not read yet) there is nothing to decide here, so nothing is drawn.
            if (pins === undefined) return null
            const status = pins.statusOf(item.pinId)
            return status.state === "pending"
              ? <PinProposalRow key={item.seq} pinId={item.pinId} agentName={nameOf(item.proposer)} text={item.text} sources={item.sources} busy={pins.busy.has(item.pinId)} error={pins.errors[item.pinId]} onDecide={pins.decide} confirmBlock={pins.confirmBlocked?.(item.proposer) ?? null} />
              : <PinTrace key={item.seq} agentName={nameOf(item.proposer)} text={item.text} status={status} />
          }
          if (item.redacted === true) return (timeline.items[index - 1] as { redacted?: true } | undefined)?.redacted === true ? null : <p key={item.seq} className="group-notice group-redacted" role="note" data-seq={item.seq}>{PRE_JOIN_WORDS}</p>
          const who = author(item.author)
          const attachments = item.attachments === undefined || item.attachments.length === 0 ? null : (
            <AttachmentList attachments={item.attachments} removed={(handle) => timeline.removedFiles[handle] === true} lostSome={timeline.removedInMessage[item.seq] === true} mayRemove={files?.canRemove(item.author) === true}
              actions={files ?? NO_FILE_ACTIONS} />
          )
          if (item.author.kind === "you") return <article key={item.seq} className="group-msg group-you" data-message="" data-seq={item.seq}>{item.text !== "" && <div className="bubble user"><UserText text={item.text} /></div>}{attachments}<div className="user-meta"><MessageActions name="我" text={item.text} onQuote={onQuote} /><UserTime at={item.at} /></div></article>
          const writer = item.author.kind === "agent" ? item.author.agent : undefined
          return (
            <div key={item.seq} className="agent-message group-msg" data-message="" role="group" aria-label={who.name} data-seq={item.seq}>
              {who.icon !== null && <AgentAvatar icon={who.icon} />}
              <div className="agent-message-content"><Author name={who.name} at={item.at} qca={item.author.kind === "agent" && isQca(item.author.agent)} a2a={item.author.kind === "agent" && isA2a(item.author.agent)} />{item.text !== "" && <div className="bubble agent"><Markdown text={item.text} /></div>}{attachments}<MessageActions name={who.name} text={item.text} onQuote={onQuote && ((quote) => onQuote(quote, writer))} /></div>
            </div>
          )
        })}
        {timeline.pending.map((post) => <PendingBubble key={post.eventId} post={post} actions={actions} homeName={homeName} progress={files?.progress ?? {}} />)}
        {activity.map((entry) => (
          <div key={`${entry.agent.agentId}/${entry.grantSeq}`} className="agent-message group-msg group-live" role="group" aria-label={nameOf(entry.agent)} data-live={entry.grantSeq}>
            <AgentAvatar icon={iconOf(entry.agent)} />
            <div className="agent-message-content">
              <Author name={nameOf(entry.agent)} at={0} qca={isQca(entry.agent)} a2a={isA2a(entry.agent)} />
              {entry.text === ""
                ? <>
                  {entry.monologue?.map((line, idx) => <div key={`${idx}:${line}`} className="step-note"><Markdown text={line} /></div>)}
                  <p className="phase group-thinking" role="status">{nameOf(entry.agent)} {entry.monologue?.length ? "正在处理" : "正在思考"}…</p>
                </>
                : <div className="bubble agent streaming"><Markdown text={entry.text} /></div>}
            </div>
          </div>
        ))}
        {empty && activity.length === 0 && (
          <p className="empty group-empty">还没有消息。{detail?.members.some((member) => member.kind === "agent") !== true ? ""
            : `${detail.routing.policy === "open" ? "Agent 会自己决定要不要回答" : detail.routing.policy === "mention_only" ? "@ 某个 Agent，它才会回答" : "直接写就会有 Agent 回答"}${everyone ? "，@all 可以叫上所有 Agent" : ""}。`}</p>
        )}
    </MessageList>
  )
}
