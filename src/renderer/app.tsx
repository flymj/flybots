import { useCallback, useEffect, useMemo, useReducer, useRef } from "react"
import type { IpcError, Result } from "../shared/model.ts"
import { BotRail } from "./components/BotRail.tsx"
import { BotsView } from "./components/BotsView.tsx"
import { BundleDialogs } from "./components/BundleDialogs.tsx"
import { Chat } from "./components/Chat.tsx"
import { Composer } from "./components/Composer.tsx"
import { ConversationList } from "./components/ConversationList.tsx"
import { SettingsPage } from "./components/SettingsPage.tsx"
import { StatusLine } from "./components/StatusLine.tsx"
import { useBundles } from "./hooks/use-bundles.ts"
import { useRunFollower } from "./hooks/use-run-follower.ts"
import { useTurnActions } from "./hooks/use-turn-actions.ts"
import { appReducer, conversationRows, initialState, listsConversations, selectedAgent, selectedBot, type View } from "./state/app-state.ts"
import { composerGate, emptyChat, type ChatAction } from "./state/chat.ts"

async function unwrap<T>(result: Promise<Result<T>>): Promise<{ ok: true; value: T } | { ok: false; error: IpcError }> { return await result }

export function App() {
  const [state, dispatch] = useReducer(appReducer, initialState)
  const bot = selectedBot(state)
  const botId = state.selectedBotId
  const status = state.status
  const sidecarReady = (status?.sidecar.state === "running" || status?.sidecar.state === "attached") && status.login !== "not_logged_in"
  // The local VoxLoom needs its sidecar; an A2A bot is reachable on its own.
  const ready = bot === null ? sidecarReady : bot.kind === "voxloom" ? sidecarReady : true
  const hasList = listsConversations(bot)

  // ---- status: initial value, then pushes from the main process
  useEffect(() => {
    let live = true
    void unwrap(window.flybots.status()).then((r) => { if (live && r.ok) dispatch({ type: "status", status: r.value }) })
    const off = window.flybots.onStatus((next) => dispatch({ type: "status", status: next }))
    return () => { live = false; off() }
  }, [])

  // ---- the quick-ask window can ask for a conversation to be shown
  useEffect(() => window.flybots.onOpenConversation((target) => dispatch({ type: "open_target", target, now: Date.now() })), [])

  // ---- bots (the list also carries each bot's capabilities, which is what the UI offers)
  const refreshBots = useCallback(async () => {
    const r = await unwrap(window.flybots.bots())
    if (r.ok) dispatch({ type: "bots", bots: r.value })
  }, [])
  useEffect(() => { void refreshBots() }, [refreshBots, status?.sidecar.state, status?.login])

  // ---- Agents and conversations of the selected bot, once it is reachable
  const refreshConversations = useCallback(async () => {
    if (botId === null || !hasList) return
    const r = await unwrap(window.flybots.conversations(botId))
    if (r.ok) dispatch({ type: "conversations", conversations: r.value })
  }, [botId, hasList])
  useEffect(() => {
    if (!ready || botId === null) return
    let live = true
    void (async () => {
      const agents = await unwrap(window.flybots.agents(botId))
      if (!live) return
      if (agents.ok) dispatch({ type: "agents", agents: agents.value }); else dispatch({ type: "agents_failed", error: agents.error })
      await refreshConversations()
    })()
    const timer = hasList ? setInterval(() => { void refreshConversations() }, 15_000) : null
    return () => { live = false; if (timer !== null) clearInterval(timer) }
  }, [ready, botId, hasList, refreshConversations, status?.sidecar.state])

  // ---- Agent bundles: an imported Agent shows up in the rail and is selected
  const bundles = useBundles({
    onImported: (result, importedBotId) => {
      void (async () => {
        const agents = await unwrap(window.flybots.agents(importedBotId))
        if (agents.ok) dispatch({ type: "agents", agents: agents.value })
        dispatch({ type: "show_view", view: "chat" })
        dispatch({ type: "select_agent", ref: result.agent.ref })
      })()
    },
  })

  const agent = selectedAgent(state)
  const conversationId = state.selectedConversation
  const chat = conversationId === null ? emptyChat : state.chats[conversationId] ?? emptyChat
  const rows = useMemo(() => conversationRows(state, Date.now()), [state])

  // ---- history of the selected conversation, loaded once per conversation (chats started here are already current)
  const loaded = useRef(new Set<string>())
  const loadHistory = useCallback(async (id: string) => {
    if (botId === null) return
    const r = await unwrap(window.flybots.conversationRuns(botId, id))
    if (r.ok) dispatch({ type: "chat", conversationId: id, action: { type: "history", turns: r.value } })
  }, [botId])
  useEffect(() => {
    if (conversationId === null || loaded.current.has(conversationId) || !ready) return
    // A chat started here is current; one opened from quick ask exists on the peer, so its history is worth asking for.
    if (state.drafts.some((draft) => draft.id === conversationId && draft.remote !== true)) { loaded.current.add(conversationId); return }
    loaded.current.add(conversationId)
    void loadHistory(conversationId)
  }, [conversationId, ready, state.drafts, loadHistory])

  // ---- live runs
  useRunFollower({
    chats: state.chats,
    botIdFor: (id) => state.botOf[id] ?? botId,
    dispatchChat: (id, action) => dispatch({ type: "chat", conversationId: id, action }),
    onEnd: () => { void refreshConversations() },
  })

  // ---- actions
  const counter = useRef(0)
  const newConversation = (): void => {
    if (agent === null) return
    const id = crypto.randomUUID()
    loaded.current.add(id)
    dispatch({ type: "new_conversation", id, agentRef: agent.ref, now: Date.now() })
  }

  const chatDispatch = useCallback((action: ChatAction) => { if (conversationId !== null) dispatch({ type: "chat", conversationId, action }) }, [conversationId])
  const { actions, busyKeys, cancel } = useTurnActions({
    botId, conversationId, dispatchChat: chatDispatch,
    openConsole: () => { void window.flybots.openConsole() },
    reload: () => { if (conversationId !== null) void loadHistory(conversationId) },
  })

  const send = async (text: string): Promise<boolean> => {
    if (agent === null || conversationId === null || botId === null) return false
    const key = `local:${counter.current += 1}`
    dispatch({ type: "chat", conversationId, action: { type: "sending", key, input: text } })
    const r = await unwrap(window.flybots.startRun(botId, { agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: text, conversation: conversationId }))
    if (!r.ok) { dispatch({ type: "chat", conversationId, action: { type: "send_failed", key, error: r.error } }); return false }
    dispatch({ type: "chat", conversationId, action: { type: "started", key, run: r.value } })
    void refreshConversations()
    return true
  }

  const gate = composerGate(chat)
  const show = (view: View): void => dispatch({ type: "show_view", view })
  return (
    <div className="app">
      <aside className="sidebar">
        <BotRail bots={state.bots} selectedBotId={botId} agents={state.agents} agentsError={state.agentsError} selectedRef={state.selectedAgentRef} status={status}
          onSelectBot={(id) => dispatch({ type: "select_bot", id })} onSelect={(ref) => dispatch({ type: "select_agent", ref })}
          onExport={(target) => { if (botId !== null) bundles.openExport(botId, { ownerAccountId: target.ownerAccountId, agentId: target.agentId, name: target.name }) }} onImport={() => { if (botId !== null) void bundles.startImport(botId) }} />
        <ConversationList rows={rows} selected={conversationId} disabled={agent === null} sessionOnly={bot !== null && !hasList && bot.kind === "a2a"} onSelect={(id) => dispatch({ type: "select_conversation", id })} onNew={newConversation} />
        <nav className="views" aria-label="Views">
          {(["chat", "bots", "settings"] as const).map((view) => (
            <button key={view} className={`row ${state.view === view ? "selected" : ""}`} aria-current={state.view === view ? "page" : undefined} onClick={() => show(view)}>{view === "chat" ? "Chat" : view === "bots" ? "Bots" : "Settings"}</button>
          ))}
        </nav>
      </aside>
      <main className="main">
        {state.view === "bots" && <BotsView status={status} onChanged={(bots) => dispatch({ type: "bots", bots })} />}
        {state.view === "settings" && <SettingsPage status={status} />}
        {state.view === "chat" && (conversationId === null
          ? <p className="empty">{agent === null ? (ready ? "Waiting for the agent…" : "Waiting for VoxLoom…") : "Pick a conversation, or start a new one."}</p>
          : <>
              <Chat chat={chat} agentName={agent?.name ?? null} status={status} busyKeys={busyKeys} actions={actions} approvals={bot?.kind === "a2a" ? "external" : "decide"} />
              <Composer key={conversationId} gate={gate} agentName={agent?.name ?? null} notice={chat.notice === null ? null : noticeText(chat.notice)} onSend={send} onCancel={() => cancel(chat)} />
            </>)}
      </main>
      <BundleDialogs bundles={bundles} />
      <StatusLine status={status} onRetry={() => { void window.flybots.retrySidecar() }} onOpenConsole={() => { void window.flybots.openConsole() }} />
    </div>
  )
}
function noticeText(error: IpcError): string {
  if (error.code === "conversation_busy") return "This conversation still has a run in progress; wait for it to finish or cancel it (conversation_busy)."
  if (error.code === "revision_conflict") return "The run changed in the meantime; try again."
  return `${error.message} (${error.code})`
}
