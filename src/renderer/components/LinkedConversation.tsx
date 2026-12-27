import { useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { ConversationHeader } from "./ConversationHeader.tsx"
import { Composer } from "./Composer.tsx"
import { MessageList } from "./MessageList.tsx"
import { MessageActions, UserText } from "./MessageActions.tsx"
import { Markdown } from "./Markdown.tsx"
import { AgentMessage } from "./Chat.tsx"
import type { ComposerDraft } from "../state/composer-drafts.ts"
import type { useLinkedAgents } from "../hooks/use-linked-agents.ts"
import { activeLinkedTasks, linkedGate, linkedHistory, linkedStatus } from "../state/linked-chat.ts"

export function LinkedConversation({ id, links, draftFor, manage }: {
  id: string
  links: ReturnType<typeof useLinkedAgents>
  draftFor(task?: string): ComposerDraft
  manage(): void
}) {
  const { snapshot, call, error, submissions } = links
  const [notice, setNotice] = useState<string | null>(null)
  const [choice, choose] = useState<string | null>(null)
  const contact = snapshot?.contacts.find(c => c.id === id && c.direction === "out")
  const refresh = () => { void call({ op: "sync" }).then(() => setNotice(null), () => setNotice("暂时无法刷新，请稍后重试。")) }
  if (!snapshot || !contact) return <div className="note" role="status">
    {error ?? (snapshot ? "未找到这个 Agent，请刷新连接。" : "正在读取会话…")}
    <button type="button" onClick={refresh}>刷新</button>
  </div>
  const history = linkedHistory(snapshot, id)
  const active = activeLinkedTasks(history)
  // A legacy profile may have several parallel requests. Never silently
  // choose which one an unqualified reply should be sent to.
  const task = active.length === 1 ? active[0] : active.find(t => t.id === choice)
  const ambiguous = active.length > 1 && !task
  const draft = draftFor(task?.state === "input" ? task.id : undefined)
  const gate = linkedGate(contact, task)
  if (ambiguous) gate.enabled = false
  const send = async (value: string) => {
    const text = value.trim()
    if (!gate.enabled || !text || (task && task.state !== "input")) return false
    if (text.length > 4096) { setNotice("单条消息最多 4096 个字符，请分开发送。"); return false }
    const submission = submissions.prepare(id, task?.id, text)
    try {
      await call(submission.command)
      submission.accepted()
      setNotice(null)
      return true
    } catch {
      setNotice("尚未确认送达，请刷新后核对会话。重试同一条消息会沿用原消息编号。")
      return false
    }
  }
  const cancel = () => {
    if (task && gate.canCancel) void call({ op: "cancel", taskId: task.id })
      .then(() => setNotice(null), () => setNotice("未能确认取消，请刷新会话。"))
  }
  const lastSent = history.flatMap(t => t.messages).findLast(m => m.author === "requester")
  const onQuote = gate.enabled ? draft.answer : undefined
  const network = snapshot.connection === "online" ? null : snapshot.connection === "off" ? "连接已关闭" : "正在连接，消息会保留在本机"
  return <div className="conversation-layout"><div className="conversation-chat">
    <ConversationHeader agentName={contact.name} agentRef={`pm:${id}`} onOpenSettings={manage}/>
    <MessageList content={snapshot} outgoing={lastSent?.messageId}>
      {!history.length && <p className="note">{contact.state === "active" ? `给 ${contact.name} 发消息` : "还没有消息"}</p>}
      {history.map(t => <article className="turn" key={t.contextId}>
        {t.messages.map(m => m.author === "requester"
          ? <div className="user-message" data-message="" key={m.messageId}>
              <div className="bubble user"><UserText text={m.text} /></div>
              <div className="user-meta"><MessageActions name="我" text={m.text} onQuote={onQuote} /></div>
            </div>
          : <AgentMessage key={m.messageId} icon={builtinAgentIcon(undefined, id)} name={contact.name}>
              <div data-message=""><div className="bubble agent"><Markdown text={m.text} /></div>
                <MessageActions name={contact.name} text={m.text} onQuote={onQuote} /></div>
            </AgentMessage>)}
        {linkedStatus(t) && <div className="note" role="status">{linkedStatus(t)}</div>}
      </article>)}
    </MessageList>
    {active.length > 1 && <label className="note">选择要继续的消息
      <select value={task?.id ?? ""} onChange={e => choose(e.target.value)}>
        <option value="">请选择…</option>
        {active.map(t => <option value={t.id} key={t.id}>{t.messages[0]?.text.slice(0, 54)} · {t.id.slice(0,8)}</option>)}
      </select>
    </label>}
    {(network || error || snapshot.warning || contact.state === "pending") && <div className="note" role="status">
      {error || network || snapshot.warning} <button type="button" className="quiet" onClick={refresh}>刷新</button>
      <button type="button" className="quiet" onClick={manage}>连接设置</button>
    </div>}
    <Composer draft={draft} gate={gate} agentName={contact.name} notice={notice}
      onDismissNotice={() => setNotice(null)} onSend={send} onCancel={cancel} />
  </div></div>
}
