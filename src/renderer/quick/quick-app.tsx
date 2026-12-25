import { hiddenCopies } from "../../shared/account-away.ts"
import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { engineReady, enginesKey } from "../../shared/model.ts"
import { Chat } from "../components/Chat.tsx"
import { useConversationHistory } from "../hooks/use-conversation-history.ts"
import { useRunFollower } from "../hooks/use-run-follower.ts"
import { useTurnActions } from "../hooks/use-turn-actions.ts"
import { visibleTurns, type ChatAction } from "../state/chat.ts"
import { ComposerDrafts } from "../state/composer-drafts.ts"
import { useComposer } from "../hooks/use-composer.ts"
import { shouldSend } from "../state/composer.ts"
import { botOfConversation, currentChat, currentConversationId, hasRunningTurn, initialQuick, optionKey, quickBlocked, quickGate, quickReducer, selectedOption, startRequest, toPrefs, type QuickOption } from "../state/quick.ts"
import { describeStatus } from "../state/status-text.ts"
import { BuiltinIme } from "../components/BuiltinIme.tsx"

export function QuickApp() {
  const [state, dispatch] = useReducer(quickReducer, initialQuick)
  const latest = useRef(state)
  latest.current = state
  const dispatchConversationChat = useCallback((conversationId: string, action: ChatAction) => dispatch({ type: "chat", conversationId, action }), [])
  const hasHistoryTurns = useCallback((id: string) => (latest.current.chats[id]?.turns.length ?? 0) > 0, [])
  const readHistory = useConversationHistory(dispatchConversationChat, hasHistoryTurns)
  const [drafts] = useState(() => new ComposerDrafts())
  const input = useRef<HTMLTextAreaElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const savedPrefs = useRef<string | null>(null)

  const option = selectedOption(state)
  const conversationId = currentConversationId(state)
  const chat = currentChat(state)
  const gate = quickGate(state)

  // ---- the options: every callable Agent of every bot that can be asked now
  const loadOptions = useCallback(async () => {
    const bots = await window.flybots.bots()
    if (!bots.ok) { dispatch({ type: "options", options: [], error: bots.error.message }); return }
    const options: QuickOption[] = []
    let error: string | null = null
    const results = await Promise.all(bots.value.map(async (bot) => {
      if (bot.kind === "voxloom" && !engineReady(latest.current.status, bot.id)) return { bot, agents: [] as QuickOption["agent"][], error: null }
      const r = await window.flybots.agents(bot.id)
      return r.ok ? { bot, agents: r.value, error: null } : { bot, agents: [], error: r.error.message }
    }))
    const hidden = hiddenCopies(latest.current.status)
    for (const result of results) {
      for (const agent of result.agents) if (agent.callable && !(result.bot.id === "voxloom" && hidden.has(agent.agentId))) options.push({ key: optionKey(result.bot.id, agent.ref), botId: result.bot.id, botName: result.bot.name, kind: result.bot.kind, agent })
      if (result.error !== null && result.bot.kind === "voxloom") error = result.error
    }
    options.sort((a, b) => Number(b.kind === "voxloom") - Number(a.kind === "voxloom"))
    dispatch({ type: "options", options, error })
  }, [])

  useEffect(() => {
    let live = true
    void window.flybots.status().then((r) => { if (live && r.ok) dispatch({ type: "status", status: r.value }) })
    void window.flybots.quickLoad().then((r) => { if (live && r.ok) { savedPrefs.current = JSON.stringify(r.value); dispatch({ type: "prefs", prefs: r.value }) } })
    const off = window.flybots.onStatus((status) => dispatch({ type: "status", status }))
    return () => { live = false; off() }
  }, [])
  const engines = enginesKey(state.status)
  useEffect(() => { void loadOptions() }, [loadOptions, engines])

  // ---- shown again: the clipboard toggle never carries over; refresh what can be asked; read the Agent's conversation again
  //      (the chat window talks to the same long-term conversation); focus the input
  const current = useRef<{ botId: string; conversationId: string } | null>(null)
  useEffect(() => window.flybots.onQuickShown(() => {
    dispatch({ type: "shown" })
    void loadOptions()
    const shown = current.current
    if (shown !== null) void readHistory(shown.botId, shown.conversationId, true)
    input.current?.focus()
  }), [loadOptions, readHistory])
  useEffect(() => { input.current?.focus() }, [conversationId])
  useEffect(() => {
    if (gate.enabled && document.activeElement === document.body) input.current?.focus()
  }, [gate.enabled])

  // ---- remember the selection and the conversation ids (never the clipboard toggle)
  const prefsJson = JSON.stringify(toPrefs(state))
  useEffect(() => {
    // Only a change is written: opening the app does not rewrite settings.json.
    if (!state.loaded || savedPrefs.current === prefsJson) return
    savedPrefs.current = prefsJson
    void window.flybots.quickSave(JSON.parse(prefsJson))
  }, [state.loaded, prefsJson])

  // ---- earlier turns of the Agent's conversation
  const history = useRef(new Set<string>())
  useEffect(() => { current.current = option === null || conversationId === null ? null : { botId: option.botId, conversationId } }, [option, conversationId])
  useEffect(() => {
    if (option === null || conversationId === null || history.current.has(conversationId)) return
    history.current.add(conversationId)
    void readHistory(option.botId, conversationId, true)
  }, [option, conversationId, readHistory])

  // ---- live runs keep streaming while the window is hidden
  useRunFollower({
    chats: state.chats,
    botIdFor: (id) => botOfConversation(latest.current, id),
    dispatchChat: dispatchConversationChat,
  })

  // ---- clipboard: only its size is shown
  useEffect(() => {
    if (!state.clipboard.on) return
    let current = true
    void window.flybots.quickClipboardChars().then((r) => { if (current) dispatch({ type: "clipboard_chars", chars: r.ok ? r.value.chars : null }) })
    return () => { current = false }
  }, [state.clipboard.on, state.selectedKey])

  // ---- the window follows its content (up to the main process's cap)
  useEffect(() => {
    const element = root.current
    if (element === null || typeof ResizeObserver === "undefined") return
    let frame = 0
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { void window.flybots.quickResize(Math.ceil(element.getBoundingClientRect().height)) }) })
    observer.observe(element)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [])

  // ---- Esc hides the window (a run in progress keeps running)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); void window.flybots.quickHide() } }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  const chatDispatch = useCallback((action: ChatAction) => { if (conversationId !== null) dispatch({ type: "chat", conversationId, action }) }, [conversationId])
  const openInFlybots = (): void => {
    if (option === null || conversationId === null) return
    void window.flybots.quickOpenInFlybots({ botId: option.botId, agent: { ownerAccountId: option.agent.ownerAccountId, agentId: option.agent.agentId }, conversationId })
  }
  const { actions, busyKeys, cancel } = useTurnActions({
    botId: option?.botId ?? null, conversationId, dispatchChat: chatDispatch, openInFlybots,
    reload: () => { if (option && conversationId) void readHistory(option.botId, conversationId, true) },
  })

  const counter = useRef(0)
  const deliver = async (text: string): Promise<boolean> => {
    const request = startRequest(state, text)
    if (request === null || option === null) return false
    const id = request.conversation
    const key = `local:${counter.current += 1}`
    dispatch({ type: "chat", conversationId: id, action: { type: "sending", key, input: request.input } })
    history.current.add(id)
    const { botId, ...rest } = request
    const r = await window.flybots.startRun(botId, rest)
    if (!r.ok) { dispatch({ type: "chat", conversationId: id, action: { type: "send_failed", key, error: r.error } }); return false }
    if (request.attachClipboard) dispatch({ type: "clipboard_consumed", key: option.key })
    dispatch({ type: "chat", conversationId: id, action: { type: "started", key, run: r.value } })
    return true
  }
  const { text, setText, send, canSend, problem } = useComposer(
    drafts.get(JSON.stringify([state.selectedKey, conversationId])), gate.enabled && option !== null, undefined, deliver)

  const blocked = quickBlocked(state, describeStatus(state.status).text)
  const sessionNote = option?.kind === "a2a" ? "This bot does not keep conversation history." : null
  const hasTurns = visibleTurns(chat).length > 0
  return (
    <div className="quick" ref={root}>
      <div className="quick-bar">
        {state.options.length > 1
          ? <select aria-label="Bot and Agent" value={state.selectedKey ?? ""} onChange={(event) => dispatch({ type: "select", key: event.target.value })}>
              {state.options.map((item) => <option key={item.key} value={item.key}>{item.botName} · {item.agent.name}</option>)}
            </select>
          : <span className="quick-title">{option === null ? "Quick ask" : `${option.botName} · ${option.agent.name}`}</span>}
        <span className="quick-spacer" />
        {hasRunningTurn(state) && <button className="cancel" onClick={() => cancel(chat)}>Cancel</button>}
        <button onClick={openInFlybots} disabled={option === null || !hasTurns} title="Show this conversation in the Flybots window">Open in Flybots</button>
      </div>
      {blocked !== null
        ? <div className="quick-empty" role="status"><p>{blocked}</p><button className="primary" onClick={() => { void window.flybots.quickShowMain() }}>Open Flybots</button></div>
        : <>
            {(hasTurns || chat.historyError) && <Chat key={conversationId} chat={chat} agentName={option?.agent.name ?? null} agentIcon={builtinAgentIcon(option?.agent.icon, option?.agent.ref ?? "")} status={state.status} busyKeys={busyKeys} actions={actions} approvals="handoff" compact />}
            {problem !== null && <p className="note warn" role="alert">{problem}</p>}
            {chat.notice !== null && <p className="note warn" role="alert">{chat.notice.message} ({chat.notice.code})</p>}
            {sessionNote !== null && hasTurns && <p className="note quiet">{sessionNote}</p>}
            <div className="quick-input" data-ime-anchor="">
              <div className="reply">
                <textarea key={conversationId} ref={input} rows={1} value={text} disabled={!gate.enabled || option === null} aria-label="Ask" maxLength={64000}
                  placeholder={gate.enabled ? (option === null ? "Nothing to ask yet" : `Ask ${option.agent.name}…`) : (gate.reason ?? "")}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, text, gate.enabled)) { event.preventDefault(); if (!event.repeat) void send() } }} />
                <button type="button" className="primary" disabled={!canSend} aria-keyshortcuts="Enter" title="Enter to send, Shift+Enter for a new line"
                  onMouseDown={event => event.preventDefault()} onClick={() => void send()}>Send</button>
              </div>
              <label className="clip">
                <input type="checkbox" checked={state.clipboard.on} onChange={() => dispatch({ type: "toggle_clipboard" })} />
                {state.clipboard.on ? ` Clipboard attached${state.clipboard.chars === null ? "" : ` (${state.clipboard.chars.toLocaleString("en-US")} characters)`}` : " Attach clipboard text"}
              </label>
            </div>
          </>}
      <BuiltinIme />
    </div>
  )
}
