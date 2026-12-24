import { useState } from "react"
import type { RobotChatDetailView, RobotChatView, RobotView } from "../../shared/dingtalk-robots.ts"
import { durationText } from "../../shared/process-summary.ts"
import { formatActivity } from "./ConversationList.tsx"

export interface RobotChatRow { robot: RobotView; chat: RobotChatView }

/** The DingTalk chats one Agent answers now, newest first. What was cleared, or belonged to another Agent, stays among the earlier conversations. */
export function robotChatsOf(robots: readonly RobotView[], agentId: string | null): RobotChatRow[] {
  return robots.flatMap((robot) => robot.agentId === agentId ? robot.chats.filter((chat) => chat.current).map((chat) => ({ robot, chat })) : [])
    .sort((a, b) => (b.chat.lastMessageAt ?? 0) - (a.chat.lastMessageAt ?? 0))
}

const STATUS = { queued: "在排队", running: "正在回答", answered: "已回答", failed: "没有回答" } as const
const CONNECTION = { connected: "已连接", connecting: "正在连接", failed: "没有连上" } as const

export function DingTalkChatList({ robots, agentId, selected, onSelect }: { robots: readonly RobotView[]; agentId: string | null; selected: string | null; onSelect(conversation: string): void }) {
  const mine = robots.filter((robot) => robot.agentId === agentId)
  if (mine.length === 0) return null
  const rows = robotChatsOf(mine, agentId)
  return (
    <section className="dingtalk-chats" aria-label="钉钉群">
      <h3 className="card-title">钉钉群</h3>
      {mine.filter((robot) => robot.connection !== "connected").map((robot) => (
        <p key={robot.robotId} className={`note ${robot.connection === "failed" ? "warn" : "quiet"}`} role="status">{robot.name}：{robot.connectionDetail ?? CONNECTION[robot.connection]}</p>
      ))}
      {rows.length === 0 ? <p className="muted">还没有群里的消息。把机器人加进钉钉群，再 @ 它。</p> : (
        <ul>
          {rows.map(({ robot, chat }) => (
            <li key={chat.conversation}>
              <button className={`row ${chat.conversation === selected ? "selected" : ""}`} aria-current={chat.conversation === selected ? "true" : undefined} title={`${robot.name} · ${chat.title}`} onClick={() => onSelect(chat.conversation)}>
                <span className="title">{chat.title}{chat.kind === "direct" ? "（单聊）" : ""}</span>
                {chat.problem !== null && <span className="badge" role="img" aria-label="最近一条没有回答" title={chat.problem}>!</span>}
                {chat.lastMessageAt !== null && <time className="muted" dateTime={new Date(chat.lastMessageAt).toISOString()}>{formatActivity(chat.lastMessageAt)}</time>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Above the conversation of one DingTalk chat: the messages that got no answer and why, what the Agent noted, and starting the chat over. */
export function DingTalkChatPanel({ detail, robot, error, onClear }: { detail: RobotChatDetailView; robot: RobotView | null; error: string | null; onClear(): Promise<string | null> }) {
  const [asking, setAsking] = useState(false)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { chat, messages, notes } = detail
  const unanswered = messages.filter((message) => message.status === "failed")
  const waiting = messages.filter((message) => message.status === "queued" || message.status === "running").length
  const clear = async (): Promise<void> => {
    setWorking(true); setProblem(null)
    const failed = await onClear()
    setWorking(false)
    if (failed === null) setAsking(false)
    else setProblem(failed)
  }
  return (
    <section className="dingtalk-chat-panel" aria-label={`钉钉群 ${chat.title}`}>
      <p className="dingtalk-chat-head">
        <strong>{chat.title}</strong>
        <span className="muted">
          {detail.robotName} · {detail.removed ? "机器人已移除" : !chat.current ? "清除或更换 Agent 之前的记录" : robot === null ? "" : CONNECTION[robot.connection]} · {chat.messageCount} 条消息
          {waiting > 0 ? ` · ${waiting} 条正在处理` : ""}
        </span>
        {chat.current && !asking && <button className="quiet" onClick={() => { setAsking(true); setProblem(null) }}>清除这个群的上下文…</button>}
      </p>
      {asking && (
        <div role="alertdialog" aria-label="清除这个群的上下文" className="note warn">
          <p>清除以后，它在这个{chat.kind === "group" ? "群" : "单聊"}里从头开始，不再记得之前说过的话，它自己记下的 {notes.length} 条笔记也会删掉，不能恢复。其他群不受影响。以前的聊天记录和运行步骤还能在“Earlier conversations”里看。</p>
          <div className="choices">
            <button className="danger" disabled={working} onClick={() => void clear()}>{working ? "正在清除…" : "清除"}</button>
            <button disabled={working} onClick={() => setAsking(false)}>先不清除</button>
          </div>
        </div>
      )}
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {error !== null && <p className="note warn" role="status">{error}</p>}
      {unanswered.length > 0 && (
        <details>
          <summary>没有回答的消息（{unanswered.length}）</summary>
          <ul className="dingtalk-chat-items">
            {[...unanswered].reverse().map((message) => (
              <li key={message.id}>
                <p><strong>{message.sender}</strong> <time className="muted" dateTime={new Date(message.at).toISOString()}>{formatActivity(message.at)}</time> {message.text}</p>
                <p className="muted">{message.detail}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary>每条消息的处理情况（{messages.length}）</summary>
        <ul className="dingtalk-chat-items">
          {[...messages].reverse().map((message) => (
            <li key={message.id}>
              <p><strong>{message.sender}</strong> {message.text}</p>
              <p className="muted">
                <time dateTime={new Date(message.at).toISOString()}>{formatActivity(message.at)}</time> · {STATUS[message.status]}
                {message.model !== null ? ` · 模型 ${message.model}` : ""}{message.tookMs !== null ? ` · 用时 ${durationText(message.tookMs)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      </details>
      <details>
        <summary>它在这里记下的内容（{notes.length}）</summary>
        {notes.length === 0 ? <p className="muted">还没有笔记。它仍然记得这个{chat.kind === "group" ? "群" : "单聊"}里的对话。</p> : (
          <ul className="dingtalk-chat-items">{notes.map((note, index) => <li key={index}><p>{note.text}</p></li>)}</ul>
        )}
      </details>
    </section>
  )
}
