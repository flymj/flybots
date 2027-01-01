// Only opaque IDs, display labels and chat content cross this interface.
// The SwiftUI sheet owns the complete provider and agent configuration.
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core"
import { Fragment, useCallback, useEffect, useRef, useState } from "react"
import { MobileAgentMarkdown } from "../qca-ui/MobileAgentMarkdown.tsx"
import { QcaVoiceBar } from "../qca-ui/QcaVoiceBar.tsx"
import { useQcaVoice } from "../qca-ui/use-qca-voice.ts"
import type { VoiceClient } from "../qca-ui/voice-client.ts"
import { Icon } from "../shared/Icon.tsx"
import { useTimeline } from "../shared/use-timeline.ts"
import { VOICE_WAIT_MESSAGE, VOICE_WAIT_MS } from "../shared/voice-call-state.ts"

type Agent = { id: string; name: string; model: string; provider: string }
type Exchange = { id: string; prompt: string; reply: string }
type Edit = { mode: "provider" | "create" } | { mode: "edit"; agentId: string }
type Request = { agentId: string; submission: string; text: string }
type History = { turns: Exchange[]; hasMore: boolean }
export interface DeviceAgentClient {
  list(): Promise<{ agents: Agent[] }>
  manage(input: Edit): Promise<{ agentId?: string } | undefined>
  history(input: { agentId: string; before?: string }): Promise<History>
  send(input: Request): Promise<Exchange>
  cancel(input: Pick<Request, "agentId" | "submission">): Promise<void>
  addListener(name: "partial", onPartial: (update: Request) => void): Promise<PluginListenerHandle>
}

const native = registerPlugin<DeviceAgentClient>("FlybotsLocalAgents")
const problem = (cause: unknown) => cause instanceof Error && cause.message ? cause.message : "本机助手暂时不可用，请重试。"
type Thread = {
  draft: string
  page?: History
  pending?: Request
  partial?: string
  error?: string
  failed?: Request
}

export function DeviceAgents({ voice, onClose, client = native }: {
  voice: VoiceClient
  onClose(): void
  client?: DeviceAgentClient
}) {
  const [agents, setAgents] = useState<Agent[]>()
  const [selected, select] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState("")
  // Retain drafts and in-flight sends when the user goes back or switches
  // agents. Committed exchanges always live in native protected storage.
  const [threads, setThreads] = useState<Record<string, Thread>>({})
  const busy = useRef(new Set<string>())
  const patch = useCallback((id: string, edit: (old: Thread) => Thread) => {
    setThreads(all => ({ ...all, [id]: edit(all[id] ?? { draft: "" }) }))
  }, [])
  const reload = useCallback(async () => {
    setError("")
    const { agents } = await client.list()
    setAgents(agents)
    setThreads(all => Object.fromEntries(Object.entries(all).filter(([id]) => agents.some(agent => agent.id === id))))
  }, [client])
  useEffect(() => {
    void reload().catch(cause => setError(problem(cause)))
    const listener = client.addListener("partial", update => {
      patch(update.agentId, old => old.pending?.submission === update.submission ? { ...old, partial: update.text } : old)
    }).catch(() => undefined)
    return () => { void listener.then(handle => handle?.remove()) }
  }, [client, patch, reload])

  async function manage(input: Edit) {
    setEditing(true)
    try {
      const result = await client.manage(input)
      if (input.mode === "edit" && result?.agentId) patch(input.agentId, old => ({ draft: old.draft }))
      await reload()
      if (result?.agentId) select(result.agentId)
    } catch (cause) { setError(problem(cause)) }
    finally { setEditing(false) }
  }

  async function send(request: Request, typed: boolean): Promise<string> {
    const { agentId } = request
    if (busy.current.has(agentId)) return "助手正在回复，请稍后再试。"
    busy.current.add(agentId)
    patch(agentId, old => ({ draft: typed ? "" : old.draft, ...(old.page && { page: old.page }), pending: request }))
    try {
      const turn = await client.send(request)
      patch(agentId, old => ({
        draft: old.draft,
        page: { turns: [...(old.page?.turns ?? []).filter(row => row.id !== turn.id), turn], hasMore: old.page?.hasMore ?? false },
      }))
      return turn.reply
    } catch (cause) {
      const error = problem(cause)
      patch(agentId, ({ pending, ...old }) => ({ ...old, failed: request, error }))
      return error
    } finally { busy.current.delete(agentId) }
  }

  const agent = agents?.find(item => item.id === selected)
  return <div className="qca" data-layout="phone">
    {agent
      ? <DeviceChat key={agent.id} agent={agent} client={client} voice={voice} onBack={() => select(undefined)}
          error={error} edit={() => void manage({ mode: "edit", agentId: agent.id })} editing={editing}
          thread={threads[agent.id] ?? { draft: "" }} patch={edit => patch(agent.id, edit)} send={send} />
      : <section className="botlist" aria-label="本机助手">
          <header className="botlist-head">
            <button className="icon-btn plain" type="button" onClick={onClose} aria-label="返回 Bots"><Icon name="chevron-left" /></button>
            <h1>本机助手</h1>
            <button type="button" className="icon-btn plain" disabled={editing} aria-label="模型设置" onClick={() => void manage({ mode: "provider" })}><Icon name="settings" /></button>
            <button type="button" className="icon-btn add-bot" disabled={editing} aria-label="创建本机助手" onClick={() => void manage({ mode: "create" })}><Icon name="plus" /></button>
          </header>
          <ul className="bot-rows">
            {error && <li className="qnotice bad" role="alert">{error}<button className="qbtn" onClick={() => void reload().catch(cause => setError(problem(cause)))}>重试</button></li>}
            {!agents && !error && <li className="botlist-note">读取中…</li>}
            {agents?.length === 0 && <li className="botlist-empty setup">
              <Icon name="message" size={32} /><h2>创建你的第一个助手</h2>
              <p>用自己的 API Key 直接与模型对话。角色和历史保存在本机，无需连接电脑。</p>
              <button type="button" className="qbtn primary" disabled={editing} onClick={() => void manage({ mode: "create" })}>创建助手</button>
            </li>}
            {agents?.map(item => <li key={item.id}>
              <button type="button" className="bot-row" onClick={() => select(item.id)}>
                <span className="bot-tile" aria-hidden="true">{Array.from(item.name)[0]}</span>
                <span className="bot-row-body">
                  <span className="bot-name">{item.name}</span>
                  <span className="bot-row-preview">{threads[item.id]?.pending ? "正在回复 · " : threads[item.id]?.failed ? "发送未完成 · " : threads[item.id]?.draft ? "草稿 · " : ""}{item.provider} · {item.model}</span>
                </span>
                <Icon name="chevron-right" size={16} />
              </button>
            </li>)}
          </ul>
          <footer className="botlist-foot">
            <button className="account-chip" type="button" disabled={editing} onClick={() => void manage({ mode: "provider" })}>
              <Icon name="layers" /><span className="account-label">服务商与 API Key</span><Icon name="chevron-right" size={15} />
            </button>
          </footer>
        </section>}
  </div>
}

function DeviceChat({ agent, thread, patch, send, voice, client, onBack, edit, editing, error }: {
  agent: Agent
  thread: Thread
  patch(edit: (old: Thread) => Thread): void
  send(request: Request, typed: boolean): Promise<string>
  voice: VoiceClient
  client: DeviceAgentClient
  onBack(): void
  edit(): void
  editing: boolean
  error: string
}) {
  const { draft, page, pending, failed } = thread
  const [readError, setReadError] = useState("")
  const [reading, setReading] = useState(false)
  const [retry, setRetry] = useState(0)
  const { timeline, inner, measure, jump, showJump } = useTimeline(agent.id, page, thread.partial)
  const submit = (text: string, typed: boolean) => send({ agentId: agent.id, submission: crypto.randomUUID().toUpperCase(), text }, typed)
  const ui = useQcaVoice(voice, {
    key: agent.id,
    agentName: agent.name,
    // The agent already has its own context. A separate speech provider
    // does not need the user's conversation history to read out the answer.
    recap: () => "",
    ask: async (text, active) => {
      if (!active()) return null
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const waiting = new Promise<string>(resolve => { timer = setTimeout(() => resolve(VOICE_WAIT_MESSAGE), VOICE_WAIT_MS) })
        const reply = await Promise.race([submit(text, false), waiting])
        return active() ? reply : null
      } finally { clearTimeout(timer) }
    },
  })
  const talking = ui.call !== null && ui.call.phase !== "ended"
  useEffect(() => {
    if (page || editing) return
    let live = true
    setReadError("")
    void client.history({ agentId: agent.id }).then(result => {
      if (live) patch(old => ({ ...old, page: result }))
    }, cause => { if (live) setReadError(problem(cause)) })
    return () => { live = false }
  }, [client, agent.id, page, retry, editing])

  async function older() {
    const before = page?.turns[0]?.id
    if (!before) return
    setReading(true)
    setReadError("")
    try {
      const result = await client.history({ agentId: agent.id, before })
      patch(old => old.page?.turns[0]?.id === before
        ? { ...old, page: { turns: [...result.turns, ...old.page.turns], hasMore: result.hasMore } } : old)
    } catch (cause) { setReadError(problem(cause)) }
    finally { setReading(false) }
  }

  const canSend = !!page && !pending && !!draft.trim() && !talking && !editing
  return <section className="chat" aria-label={agent.name}>
    <header className="chat-head">
      <button type="button" className="icon-btn plain" onClick={onBack} aria-label="返回本机助手"><Icon name="chevron-left" /></button>
      <div className="chat-head-title">
        <span className="chat-head-name">{agent.name}</span>
        <span className="chat-head-status"><span className="chat-head-context">{agent.provider} · {agent.model}</span></span>
      </div>
      <button type="button" className="icon-btn plain" onClick={ui.startOrConfigure} disabled={ui.busy || !page || (!!pending && !talking)} aria-label={talking ? "挂断" : "语音通话"}><Icon name="phone" /></button>
      <button type="button" className="icon-btn plain" onClick={edit} disabled={editing || !!pending || talking || reading} aria-label="编辑助手"><Icon name="settings" /></button>
    </header>
    <div className="timeline" ref={timeline} onScroll={measure}>
      <div className="timeline-inner" ref={inner}>
        {error && <div className="qnotice bad" role="alert">{error}</div>}
        {readError && <div className="qnotice bad" role="alert">{readError}
          <button className="qbtn" onClick={() => page ? void older() : setRetry(value => value + 1)}>重试</button>
        </div>}
        {!page && !readError && <div className="timeline-loading">读取对话…</div>}
        {page?.hasMore && !readError && <button className="qbtn quiet" disabled={reading} onClick={() => void older()}>查看更早的对话</button>}
        {page?.turns.length === 0 && !pending && !failed && <div className="timeline-empty">
          发送第一条消息，或点电话开始语音对话。<br />通话时语音服务商会接收语音及助手回复。
        </div>}
        {page?.turns.map(turn => <Fragment key={turn.id}>
          <div className="msg user"><div className="bubble-user">{turn.prompt}</div></div>
          <div className="msg agent"><div className="bubble-agent"><MobileAgentMarkdown text={turn.reply} /></div></div>
        </Fragment>)}
        {(pending ?? failed) && <div className="msg user"><div className="bubble-user">{(pending ?? failed)?.text}</div></div>}
        {(pending || thread.partial) && <div className="msg agent"><div className="bubble-agent">
          {thread.partial || "正在回复…"}{pending && <span className="caret" />}
        </div></div>}
        {thread.error && <div className="qnotice bad" role="alert">
          <span className="qnotice-body">{thread.error}</span>
          {failed && <button className="qbtn" disabled={talking} onClick={() => void send(failed, false)}>重试</button>}
        </div>}
      </div>
    </div>
    <footer className="composer">
      {showJump && <button type="button" className="timeline-jump" aria-label="最新消息" onClick={jump}><Icon name="arrow-down" /></button>}
      <div className="composer-inner">
        <QcaVoiceBar voice={ui} agentName={agent.name} />
        <div className="composer-card"><div className="composer-row">
          <textarea value={draft} aria-label="消息" rows={2} placeholder="输入消息"
            onChange={event => { const draft = event.target.value; patch(old => ({ ...old, draft })) }}
            onKeyDown={event => {
              if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey) && canSend) {
                event.preventDefault()
                void submit(draft, true)
              }
            }} />
          {pending ? <button type="button" className="send-btn" aria-label="停止回复" onClick={() => {
            void client.cancel({ agentId: agent.id, submission: pending.submission })
              .catch(cause => patch(old => ({ ...old, error: problem(cause) })))
          }}><Icon name="stop" /></button>
            : <button type="button" className="send-btn" aria-label="发送" disabled={!canSend} onClick={() => void submit(draft, true)}><Icon name="arrow-up" /></button>}
        </div></div>
      </div>
    </footer>
  </section>
}
