import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import type { IpcError, Result } from "../shared/model.ts"
import { BotRail } from "./components/BotRail.tsx"
import { Chat, type TurnActions } from "./components/Chat.tsx"
import { Composer } from "./components/Composer.tsx"
import { ConversationList } from "./components/ConversationList.tsx"
import { StatusLine } from "./components/StatusLine.tsx"
import { appReducer, conversationRows, initialState, selectedAgent } from "./state/app-state.ts"
import { composerGate, emptyChat, runsToFollow, type Turn } from "./state/chat.ts"

const BOT_ID = "voxloom" // F1 has the one local bot; the registry already carries ids for more.

async function unwrap<T>(result: Promise<Result<T>>): Promise<{ ok: true; value: T } | { ok: false; error: IpcError }> { return await result }

export function App() {
  const [state, dispatch] = useReducer(appReducer, initialState)
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set())
  const botId = state.bots[0]?.id ?? BOT_ID
  const status = state.status
  const ready = (status?.sidecar.state === "running" || status?.sidecar.state === "attached") && status.login !== "not_logged_in"

  // ---- status: initial value, then pushes from the main process
  useEffect(() => {
    let live = true
    void unwrap(window.flybots.status()).then((r) => { if (live && r.ok) dispatch({ type: "status", status: r.value }) })
    const off = window.flybots.onStatus((next) => dispatch({ type: "status", status: next }))
    return () => { live = false; off() }
  }, [])

  // ---- bots, Agents and conversations once VoxLoom is reachable and logged in
  const refreshConversations = useCallback(async () => {
    const r = await unwrap(window.flybots.conversations(botId))
    if (r.ok) dispatch({ type: "conversations", conversations: r.value })
  }, [botId])
  useEffect(() => {
    if (!ready) return
    let live = true
    void (async () => {
      const bots = await unwrap(window.flybots.bots())
      if (live && bots.ok) dispatch({ type: "bots", bots: bots.value })
      const agents = await unwrap(window.flybots.agents(botId))
      if (!live) return
      if (agents.ok) dispatch({ type: "agents", agents: agents.value }); else dispatch({ type: "agents_failed", error: agents.error })
      await refreshConversations()
    })()
    const timer = setInterval(() => { void refreshConversations() }, 15_000)
    return () => { live = false; clearInterval(timer) }
  }, [ready, botId, refreshConversations, status?.sidecar.state])

  const agent = selectedAgent(state)
  const conversationId = state.selectedConversation
  const chat = conversationId === null ? emptyChat : state.chats[conversationId] ?? emptyChat
  const rows = useMemo(() => conversationRows(state, Date.now()), [state])

  // ---- history of the selected conversation, loaded once per conversation (chats started here are already current)
  const loaded = useRef(new Set<string>())
  const loadHistory = useCallback(async (id: string) => {
    const r = await unwrap(window.flybots.conversationRuns(botId, id))
    if (r.ok) dispatch({ type: "chat", conversationId: id, action: { type: "history", turns: r.value } })
  }, [botId])
  useEffect(() => {
    if (conversationId === null || loaded.current.has(conversationId) || !ready) return
    if (state.drafts.some((draft) => draft.id === conversationId)) { loaded.current.add(conversationId); return }
    loaded.current.add(conversationId)
    void loadHistory(conversationId)
  }, [conversationId, ready, state.drafts, loadHistory])

  // ---- live runs: listen first, then attach, so the replay cannot be missed
  const followed = useRef(new Map<string, () => void>())
  useEffect(() => {
    const wanted = new Map<string, string>()
    for (const [id, c] of Object.entries(state.chats)) for (const runId of runsToFollow(c)) wanted.set(runId, id)
    for (const [runId, id] of wanted) {
      if (followed.current.has(runId)) continue
      const off = window.flybots.onRun(runId, (message) => {
        if (message.type === "event") dispatch({ type: "chat", conversationId: id, action: { type: "event", runId, event: message.event } })
        else { dispatch({ type: "chat", conversationId: id, action: { type: "end", runId, run: message.run, error: message.error } }); void refreshConversations() }
      })
      followed.current.set(runId, off)
      void unwrap(window.flybots.attachRun(botId, runId)).then((r) => {
        if (!r.ok) dispatch({ type: "chat", conversationId: id, action: { type: "end", runId, run: null, error: r.error } })
      })
    }
    for (const [runId, off] of followed.current) if (!wanted.has(runId)) { off(); followed.current.delete(runId) }
  }, [state.chats, botId, refreshConversations])
  useEffect(() => () => { for (const off of followed.current.values()) off() }, [])

  // ---- actions
  const counter = useRef(0)
  const newConversation = (): void => {
    if (agent === null) return
    const id = crypto.randomUUID()
    loaded.current.add(id)
    dispatch({ type: "new_conversation", id, agentRef: agent.ref, now: Date.now() })
  }

  const send = async (text: string): Promise<boolean> => {
    if (agent === null || conversationId === null) return false
    const key = `local:${counter.current += 1}`
    dispatch({ type: "chat", conversationId, action: { type: "sending", key, input: text } })
    const r = await unwrap(window.flybots.startRun(botId, { agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: text, conversation: conversationId }))
    if (!r.ok) { dispatch({ type: "chat", conversationId, action: { type: "send_failed", key, error: r.error } }); return false }
    dispatch({ type: "chat", conversationId, action: { type: "started", key, run: r.value } })
    void refreshConversations()
    return true
  }

  const withBusy = async <T,>(turn: Turn, work: () => Promise<T>): Promise<T> => {
    setBusyKeys((keys) => new Set(keys).add(turn.key))
    try { return await work() } finally { setBusyKeys((keys) => { const next = new Set(keys); next.delete(turn.key); return next }) }
  }
  const fresh = async (turn: Turn) => {
    if (turn.runId === null || conversationId === null) return null
    const r = await unwrap(window.flybots.getRun(botId, turn.runId))
    if (r.ok) dispatch({ type: "chat", conversationId, action: { type: "run", run: r.value } })
    return r
  }
  const refuse = (error: IpcError): void => {
    if (conversationId !== null) dispatch({ type: "chat", conversationId, action: { type: "notice", error } })
  }

  const actions: TurnActions = {
    reply: (turn, message) => void withBusy(turn, async () => {
      // The revision must be the run's current one: fetch it right before replying.
      const view = await fresh(turn)
      if (view === null || !view.ok) { if (view !== null) refuse(view.error); return }
      const r = await unwrap(window.flybots.reply(botId, view.value.runId, { expectedRevision: view.value.revision, message }))
      if (r.ok && conversationId !== null) dispatch({ type: "chat", conversationId, action: { type: "run", run: r.value } }); else if (!r.ok) refuse(r.error)
    }),
    loadApprovals: (turn) => { void fresh(turn) },
    decide: (turn, approvalId, decision) => withBusy(turn, async () => {
      const view = await fresh(turn)
      if (view === null || !view.ok) return { consoleOnly: false }
      const r = await unwrap(window.flybots.approve(botId, view.value.runId, approvalId, { expectedRevision: view.value.revision, decision }))
      if (r.ok) { if (conversationId !== null) dispatch({ type: "chat", conversationId, action: { type: "run", run: r.value } }); return { consoleOnly: false } }
      if (r.error.code === "confirmation_required") return { consoleOnly: true }
      refuse(r.error)
      return { consoleOnly: false }
    }),
    openConsole: () => { void window.flybots.openConsole() },
    reload: () => { if (conversationId !== null) void loadHistory(conversationId) },
  }

  const cancel = (): void => {
    const active = chat.turns.find((turn) => turn.runId !== null && turn.status !== "completed" && turn.status !== "failed" && turn.status !== "cancelled")
    if (active?.runId == null) return
    void unwrap(window.flybots.cancel(botId, active.runId)).then((r) => {
      if (r.ok && conversationId !== null) dispatch({ type: "chat", conversationId, action: { type: "run", run: r.value } })
      else if (!r.ok) refuse(r.error)
    })
  }

  const gate = composerGate(chat)
  return (
    <div className="app">
      <aside className="sidebar">
        <BotRail bots={state.bots} agents={state.agents} agentsError={state.agentsError} selectedRef={state.selectedAgentRef} status={status} onSelect={(ref) => dispatch({ type: "select_agent", ref })} />
        <ConversationList rows={rows} selected={conversationId} disabled={agent === null} onSelect={(id) => dispatch({ type: "select_conversation", id })} onNew={newConversation} />
      </aside>
      <main className="main">
        {conversationId === null
          ? <p className="empty">{agent === null ? "Waiting for VoxLoom…" : "Pick a conversation, or start a new one."}</p>
          : <>
              <Chat chat={chat} agentName={agent?.name ?? null} status={status} busyKeys={busyKeys} actions={actions} />
              <Composer key={conversationId} gate={gate} agentName={agent?.name ?? null} notice={chat.notice === null ? null : noticeText(chat.notice)} onSend={send} onCancel={cancel} />
            </>}
      </main>
      <StatusLine status={status} onRetry={() => { void window.flybots.retrySidecar() }} onOpenConsole={() => { void window.flybots.openConsole() }} />
    </div>
  )
}

function noticeText(error: IpcError): string {
  if (error.code === "conversation_busy") return "This conversation still has a run in progress; wait for it to finish or cancel it (conversation_busy)."
  if (error.code === "revision_conflict") return "The run changed in the meantime; try again."
  return `${error.message} (${error.code})`
}
