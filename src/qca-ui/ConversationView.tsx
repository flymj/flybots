import type { ReactNode } from "react"
// The conversation workspace: dark user bubbles, quiet agent text, collapsible
// execution steps, inline allow/deny approvals and a persistent composer.
// Every visible state comes from the projection or a real load/action failure —
// nothing here seeds a success. A running turn accepts a draft but never sends.
// An imported A2A peer reuses the same timeline: committed bodies, a question
// card for INPUT_REQUIRED (answered, never approved), and an actionable banner
// when the connection itself is invalid or unreachable.
import { useContext, useEffect, useMemo, useRef, useState } from "react"
import type { A2aBot } from "./a2a-model.ts"
import type { QcaBot, QcaMessage, QcaStep, QcaTool } from "./model.ts"
import { BotTile, outcomeDotClass, outcomeLabel } from "./BotList.tsx"
import { canSend, latestSessionOf, relativeTime, type QcaLayout, type WorkspaceApi } from "./useQcaWorkspace.ts"

import { ComposerTools, type ComposerDictation } from "./ComposerTools.tsx"
import type { QcaGateway } from "./gateway.ts"
import { renderMarkdown } from "../renderer/state/markdown.ts"
import { MONOLOGUE_HEADING, MONOLOGUE_WINDOW, selectA2aMonologueStages } from "../shared/monologue.ts"

import { MobileMarkdown, MessageImages } from "./MessageImages.tsx"

function AnswerMarkdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div className="qca-markdown" dangerouslySetInnerHTML={{ __html: html }} onClick={event => {
    const anchor = (event.target as Element).closest("a")
    if (!anchor) return
    if (!/^https?:\/\//i.test(anchor.getAttribute("href") ?? "")) {
      event.preventDefault()
      return
    }
    anchor.target = "_blank"
    anchor.rel = "noopener noreferrer"
  }} />
}

const INPUT_PREVIEW_MAX = 2000

function inputPreview(tool: QcaTool): string {
  const text = JSON.stringify(tool.input, null, 2) ?? ""
  return text.length > INPUT_PREVIEW_MAX ? `${text.slice(0, INPUT_PREVIEW_MAX)}…` : text
}

function toolKindLabel(tool: QcaTool): string {
  if (tool.kind === "mcp") return tool.server ? `MCP · ${tool.server}` : "MCP tool"
  if (tool.kind === "custom") return "Custom tool"
  return "Built-in tool"
}

function StepDetails({ step }: { step: QcaStep }) {
  const tool = step.tool
  return (
    <details className={`step state-${tool.status}`}>
      <summary>
        <span className="step-chevron" aria-hidden="true">▸</span>
        <span className="step-name">{tool.name || "tool"}</span>
        <span className="step-state">{tool.status}</span>
      </summary>
      <div className="step-body">
        <span className="step-label">{toolKindLabel(tool)} · input</span>
        <pre>{inputPreview(tool)}</pre>
        {tool.result !== undefined && (
          <>
            <span className="step-label">result</span>
            <pre>{tool.result.length > INPUT_PREVIEW_MAX ? `${tool.result.slice(0, INPUT_PREVIEW_MAX)}…` : tool.result}</pre>
          </>
        )}
      </div>
    </details>
  )
}

function ApprovalCard({ tool, busy, onDecide }: { tool: QcaTool; busy: boolean; onDecide: (decision: "allow" | "deny") => void }) {
  // A custom tool is blocked by definition: it needs a client integration
  // Flybots does not have. No Allow/Deny is offered — a confirmation here
  // would pretend to resolve something this client cannot run.
  const blocked = tool.status === "blocked" || tool.kind === "custom"
  const name = tool.name || "this tool"
  return (
    <div className={`approval${blocked ? " blocked" : ""}`} role="group" aria-label={blocked ? `Blocked tool ${name}` : `Approval for ${name}`}>
      <div className="approval-head">
        <span className={blocked ? "qdot warn" : "qdot waiting"} aria-hidden="true" />
        <span className="approval-title">{blocked ? `${name} needs another client` : `Allow ${name} to run?`}</span>
        <span className="approval-kind">{toolKindLabel(tool)}</span>
      </div>
      <pre>{inputPreview(tool)}</pre>
      {blocked
        ? <p className="approval-note">This step must be handled in a client that supports the “{name}” tool. Flybots does not provide that integration, so nothing can run or be resolved here.</p>
        : (
          <>
            <p className="approval-note">The bot is waiting for your decision before it continues.</p>
            <div className="approval-actions">
              <button type="button" className="qbtn accent" disabled={busy} onClick={() => onDecide("allow")}>{busy ? "Sending…" : "Allow"}</button>
              <button type="button" className="qbtn" disabled={busy} onClick={() => onDecide("deny")}>{busy ? "Sending…" : "Deny"}</button>
            </div>
          </>
        )}
    </div>
  )
}

/** The A2A INPUT_REQUIRED card: the peer's question, answered in plain text. No Allow/Deny — A2A has no approvals. */
function A2aQuestionCard({ question, busy, onAnswer }: { question: string; busy: boolean; onAnswer: (text: string) => void }) {
  const [answer, setAnswer] = useState("")
  const ready = answer.trim() !== "" && !busy
  return (
    <div className="approval" role="group" aria-label="Question from the agent">
      <div className="approval-head">
        <span className="qdot waiting" aria-hidden="true" />
        <span className="approval-title">The agent asks</span>
        <span className="approval-kind">A2A</span>
      </div>
      <pre>{question}</pre>
      <p className="approval-note">Answer to let the agent continue.</p>
      <div className="approval-actions">
        <input
          type="text" aria-label="Answer" placeholder="Your answer" value={answer} disabled={busy}
          onChange={event => setAnswer(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && ready) { onAnswer(answer); setAnswer("") } }}
        />
        <button
          type="button" className="qbtn accent" disabled={!ready}
          onPointerDown={event => { event.preventDefault(); if (ready) { onAnswer(answer); setAnswer("") } }}
          onClick={() => { onAnswer(answer); setAnswer("") }}
        >
          {busy ? "Sending…" : "Send answer"}
        </button>
      </div>
    </div>
  )
}

type TimelineItem = { kind: "message"; at: number; message: QcaMessage } | { kind: "step"; at: number; step: QcaStep } | { kind: "stage"; at: number; id: string; text: string }
type TurnActivity = { id: string; prompt?: QcaMessage; activity: TimelineItem[] }

function timelineTurns(items: readonly TimelineItem[]): TurnActivity[] {
  const turns: TurnActivity[] = []
  let turn: TurnActivity | undefined
  for (const item of items) {
    if (item.kind === "message" && item.message.role === "user") {
      turn = { id: item.message.id, prompt: item.message, activity: [] }
      turns.push(turn)
    } else {
      if (!turn) {
        turn = { id: item.kind === "message" ? item.message.id : item.kind === "step" ? item.step.eventId : item.id, activity: [] }
        turns.push(turn)
      }
      turn.activity.push(item)
    }
  }
  return turns
}

function AgentMessage({ message }: { message: QcaMessage }) {
  const Markdown = useContext(MobileMarkdown) ?? AnswerMarkdown
  return <div className="msg agent"><div className="bubble-agent"><Markdown text={message.text} /><MessageImages images={message.images} label="Agent image" />{message.streaming && <span className="caret" aria-hidden="true" />}</div></div>
}

function TurnTimeline({ turn, pending, confirming, onDecide }: {
  turn: TurnActivity
  pending: QcaTool | undefined
  confirming: string | undefined
  onDecide: (toolUseId: string, decision: "allow" | "deny") => void
}) {
  const { activity, prompt } = turn
  const hasTools = activity.some(item => item.kind === "step")
  const stages = activity.filter(item => item.kind === "stage")
  const visibleStages = selectA2aMonologueStages(stages, MONOLOGUE_WINDOW)
  const hasAgentReply = activity.some(item => item.kind === "message" && item.message.role === "agent" && item.message.text.trim() !== "")
  const Markdown = useContext(MobileMarkdown) ?? AnswerMarkdown
  const last = activity.at(-1)
  const reply = hasTools && last?.kind === "message" ? last.message : undefined
  const approval = pending && activity.some(item => item.kind === "step" && item.step.tool.toolUseId === pending.toolUseId) ? pending : undefined
  const details = hasTools ? activity.filter(item => item.kind === "message"
    ? item.message !== reply
    : item.kind === "step" ? item.step.tool.toolUseId !== approval?.toolUseId : true) : []
  const toolCount = details.filter(item => item.kind === "step").length
  return <>
    {prompt && <div className="msg user"><div className="bubble-user">{prompt.text}<MessageImages images={prompt.images} label="Attached image" /></div></div>}
    {details.length > 0 && <details className="step run-details">
      <summary>
        <span className="step-chevron" aria-hidden="true">▸</span>
        Run details
        {toolCount > 0 && <span className="step-state">{toolCount} {toolCount === 1 ? "tool call" : "tool calls"}</span>}
      </summary>
      <div className="step-body">
        {details.map(item => item.kind === "step"
          ? <StepDetails key={item.step.eventId} step={item.step} />
          : item.kind === "stage"
            ? <div className="stage-line" key={item.id}><time>{relativeTime(item.at)}</time><span>{item.text}</span></div>
            : <AgentMessage key={item.message.id} message={item.message} />)}
      </div>
    </details>}
    {/* An A2A turn has no tool calls to show; surface rolling human-intent thoughts while running and fold once answered. */}
    {!hasTools && visibleStages.length > 0 && !hasAgentReply && (
      <div className="stage-trace monologue-box" role="log" aria-label="Progress">
        <div className="monologue-head"><span className="monologue-dot" aria-hidden="true" /><span>{MONOLOGUE_HEADING}</span></div>
        <div className="monologue-lines">
          {visibleStages.map((item, idx) => (
            <div className={`monologue-line ${idx === visibleStages.length - 1 ? "is-current" : "is-earlier"}`} key={item.id}>
              <Markdown text={item.text} />
            </div>
          ))}
        </div>
      </div>
    )}
    {!hasTools && visibleStages.length > 0 && hasAgentReply && (
      <details className="step run-details">
        <summary>
          <span className="step-chevron" aria-hidden="true">▸</span>
          思考与排查记录
          <span className="step-state">{visibleStages.length} 条</span>
        </summary>
        <div className="step-body">
          {visibleStages.map(item => <div className="stage-line" key={item.id}><time>{relativeTime(item.at)}</time><span>{item.text}</span></div>)}
        </div>
      </details>
    )}
    {approval && <ApprovalCard tool={approval} busy={confirming === approval.toolUseId} onDecide={decision => onDecide(approval.toolUseId, decision)} />}
    {reply && <AgentMessage message={reply} />}
    {!hasTools && activity.map(item => item.kind === "message" && <AgentMessage key={item.message.id} message={item.message} />)}
  </>
}

export function ConversationView({ dictation, loadModels, windowControl, api, bot, a2a, layout, streamFailure, onBack, onNewConversation, onToggleInspector }: {
  dictation?: ComposerDictation | undefined
  loadModels?: QcaGateway["sessionModels"]
  api: WorkspaceApi
  bot: QcaBot
  /** The imported A2A peer behind this bot, when it is one. */
  a2a?: A2aBot | undefined
  layout: QcaLayout
  streamFailure?: string | undefined
  onBack: () => void
  onNewConversation?: () => void
  windowControl?: ReactNode
  onToggleInspector: () => void
}) {
  const { state, dispatch } = api
  const sessionId = state.selectedSessionId
  const entry = sessionId !== undefined ? state.conversations[sessionId] : undefined
  const conversation = entry?.projection?.conversation
  const sessions = state.sessionsByBot[bot.id]
  const modelOverride = entry?.session ? entry.session.modelOverride : sessions?.rows.find(row => row.id === sessionId)?.modelOverride
  const requestedModel = entry?.unconfirmedModelOverride
  const modelUnconfirmed = requestedModel !== undefined && (modelOverride?.model !== requestedModel.model
    || (requestedModel.effort !== undefined && modelOverride.effort !== requestedModel.effort))
  const draft = sessionId !== undefined ? state.drafts[sessionId] ?? "" : ""
  const sendable = sessionId !== undefined && canSend(state, sessionId) && (draft.trim() !== "" || !!entry?.attachments?.length)
  const busyTurn = conversation?.outcome === "running" || entry?.session?.outcome === "running" || entry?.cancelling === true
  const timelineRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const items = useMemo<TimelineItem[]>(() => {
    if (!conversation) return []
    const merged: TimelineItem[] = [
      ...conversation.messages.map(message => ({ kind: "message" as const, at: message.at, message })),
      ...conversation.steps.map(step => ({ kind: "step" as const, at: step.at, step })),
      ...(conversation.trace ?? []).map(line => ({ kind: "stage" as const, at: line.at, id: line.id, text: line.text })),
    ]
    // Preserve Forward event order when a timestamp is shared by a message and a tool call.
    let eventOrder: Map<string, number> | undefined
    const orderOf = (item: TimelineItem) => {
      eventOrder ??= new Map(Array.from(entry?.projection?.applied ?? [], (id, index) => [id, index]))
      return eventOrder.get(item.kind === "message" ? item.message.id : item.kind === "step" ? item.step.eventId : item.id) ?? (item.kind === "message" && item.message.role === "user" ? -1 : Number.MAX_SAFE_INTEGER)
    }
    merged.sort((a, b) => a.at - b.at || orderOf(a) - orderOf(b))
    return merged
  }, [conversation, entry?.projection?.applied])
  const turns = useMemo(() => timelineTurns(items), [items])

  const tail = conversation?.messages[conversation.messages.length - 1]
  useEffect(() => {
    const element = timelineRef.current
    if (element && nearBottomRef.current) element.scrollTop = element.scrollHeight
  }, [sessionId, items.length, tail?.text.length, conversation?.pendingTool?.toolUseId])
  useEffect(() => { nearBottomRef.current = true }, [sessionId])
  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${Math.min(element.scrollHeight, 132)}px`
  }, [draft, sessionId])

  const refresh = () => { if (sessionId !== undefined) dispatch({ type: "refresh", sessionId }) }
  const newConversation = onNewConversation ?? (() => api.createSession(bot.id))
  const creation = state.sessionCreations[bot.id]
  const creating = creation?.status === "pending"
  const sessionError = creation?.status === "failed" ? creation.message : undefined
  const outcome = entry?.session?.outcome ?? conversation?.outcome
  // A brand-new conversation with no events has no state to be unclear about.
  const untouched = conversation !== undefined && conversation.messages.length === 0 && conversation.steps.length === 0
  const send = () => {
    if (sessionId === undefined || !sendable) return
    nearBottomRef.current = true
    if (timelineRef.current) timelineRef.current.scrollTop = timelineRef.current.scrollHeight
    api.send(sessionId)
  }

  // A2A has no attachments or session model overrides: those tools never appear.
  const composerApi: WorkspaceApi = { ...api }
  if (a2a) { delete composerApi.pickAttachment; delete composerApi.updateSessionModel }

  const header = (
    <header className="chat-head">
      {layout === "phone" && (
        <button type="button" className="icon-btn plain back-btn" aria-label="Back to Bots" onClick={onBack}>‹</button>
      )}
      <BotTile bot={bot} size="small" />
      <div className="chat-head-title">
        <span className="chat-head-name">{bot.name}</span>
        <span className="chat-head-status">
          <span className={untouched ? "qdot" : outcomeDotClass(outcome)} aria-hidden="true" />
          {untouched ? "No activity yet" : outcomeLabel(outcome)}
        </span>
      </div>
      <div className="chat-head-actions">
        {windowControl}
        <button type="button" className="qbtn" onClick={newConversation} disabled={creating}>{creating ? "Creating…" : sessionError === undefined ? "New conversation" : "Retry new conversation"}</button>
        {layout !== "desktop" && (
          <button type="button" className="icon-btn plain" aria-label="Bot details" title="Bot details" onClick={onToggleInspector}>ⓘ</button>
        )}
      </div>
    </header>
  )

  // An invalid or unreachable peer states its problem with a way out: retry the
  // connection test, or import the connection again. Never a silent empty chat.
  const a2aNotice = a2a && a2a.state !== "ready" ? (
    <div className="chat-banners">
      <div className="qnotice bad" role="alert">
        <div className="qnotice-body">
          <p className="qnotice-title">{a2a.state === "invalid" ? "This connection needs re-import" : "This A2A peer is unreachable"}</p>
          <p>{a2a.problem ?? "The peer did not answer. Retry, or import the connection again."}</p>
        </div>
        <button type="button" className="qbtn" onClick={() => api.a2aRetry?.()}>Retry</button>
        <button type="button" className="qbtn" onClick={() => dispatch({ type: "a2aImport", open: true })}>Re-import</button>
      </div>
    </div>
  ) : null

  // A bot with no open conversation yet: its sessions are loading, empty or failed.
  if (sessionId === undefined || !entry) {
    const latest = latestSessionOf(sessions?.rows ?? [])
    return (
      <section className="chat" aria-label={`Conversation with ${bot.name}`}>
        {header}
        {a2aNotice}
        <div className="qca-placeholder">
          {sessions?.load === "loading" && <><span className="spinner" aria-hidden="true" /><p>Loading conversations…</p></>}
          {sessions?.load === "error" && (
            <>
              <h2>Conversations did not load</h2>
              <p>{sessions.error}</p>
              <button type="button" className="qbtn" onClick={() => api.reloadSessions(bot.id)}>Retry</button>
            </>
          )}
          {sessions?.load === "ready" && sessions.rows.length === 0 && (
            <>
              <BotTile bot={bot} size="large" />
              <h2>{bot.name}</h2>
              <p>No conversations yet. Start one and say hello.</p>
              <button type="button" className="qbtn primary" onClick={newConversation} disabled={creating}>{creating ? "Creating…" : sessionError === undefined ? "New conversation" : "Retry new conversation"}</button>
            </>
          )}
          {latest !== undefined && (
            <button type="button" className="qbtn primary" onClick={() => dispatch({ type: "selectSession", sessionId: latest.id })}>
              Open latest conversation
            </button>
          )}
          {sessionError !== undefined && <div className="qnotice bad" role="alert"><div className="qnotice-body">{sessionError}</div></div>}
        </div>
      </section>
    )
  }

  const pending = conversation?.pendingTool
  const composerDisabled = !conversation || conversation.outcome === "unavailable"
  const hint = entry.sending !== undefined ? "Sending…"
    : busyTurn ? `${bot.name} is working — you can keep writing.`
    : pending?.status === "blocked" ? "A step above needs a client that supports that tool."
    : conversation?.outcome === "waiting" ? (entry.a2a?.question !== undefined ? "Answer the question above to continue." : "Waiting for your decision above.")
    : entry.stale ? "Saved messages are shown. Refresh to continue."
    : conversation?.outcome === "unavailable" ? "This conversation is unavailable."
    : conversation?.outcome === "unknown" && conversation.messages.length > 0 ? "Refresh to see where this turn ended."
    : undefined

  return (
    <section className="chat" aria-label={`Conversation with ${bot.name}`}>
      {header}
      {a2aNotice}
      {modelOverride && (
        <div className="chat-session-model">
          <span><strong>Session model override</strong> · {modelOverride.model}{modelOverride.effort !== undefined && ` · Reasoning ${modelOverride.effort}`}</span>
          <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"} aria-label="Refresh session model override">Refresh</button>
        </div>
      )}
      {(entry.stale || streamFailure !== undefined || sessionError !== undefined || modelUnconfirmed) && (
        <div className="chat-banners">
          {modelUnconfirmed && (
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body">Qoder created this conversation. The requested override is unconfirmed. Refresh to check the model and reasoning.</div>
              {!modelOverride && <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>}
            </div>
          )}
          {entry.stale && (
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">Showing saved messages</p><p>{entry.error ?? "The latest state could not be read."}</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
          {streamFailure !== undefined && (
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">Live updates paused</p><p>{streamFailure}</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
          {sessionError !== undefined && (
            <div className="qnotice bad" role="alert"><div className="qnotice-body">{sessionError}</div></div>
          )}
        </div>
      )}
      <div
        className="timeline" ref={timelineRef}
        onLoadCapture={event => {
          if (event.target instanceof HTMLImageElement && nearBottomRef.current) {
            event.currentTarget.scrollTop = event.currentTarget.scrollHeight
          }
        }}
        onScroll={event => {
          const element = event.currentTarget
          nearBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
      >
        <div className="timeline-inner">
          {entry.load === "loading" && !conversation && (
            <div className="timeline-loading" role="status"><span className="spinner" aria-hidden="true" /> Loading the conversation…</div>
          )}
          {entry.load === "error" && !conversation && (
            <div className="qnotice bad" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">The conversation did not load</p><p>{entry.error}</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Retry</button>
            </div>
          )}
          {conversation && items.length === 0 && entry.load !== "loading" && (
            <div className="timeline-empty">
              <BotTile bot={bot} size="large" />
              <p>This is the very beginning of your conversation with {bot.name}.<br />Say hello below.</p>
            </div>
          )}
          {turns.map(turn => <TurnTimeline key={turn.id} turn={turn}
            pending={pending && (conversation?.outcome === "waiting" || pending.status === "blocked") ? pending : undefined}
            confirming={entry.confirming}
            onDecide={(toolUseId, decision) => api.confirm(sessionId, toolUseId, decision)} />)}
          {a2a && entry.a2a?.question !== undefined && (
            <A2aQuestionCard question={entry.a2a.question} busy={entry.sending !== undefined} onAnswer={text => api.a2aReply?.(sessionId, text)} />
          )}
          {conversation && conversation.outcome === "failed" && (
            <div className="qnotice bad" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">This turn failed</p><p>{conversation.error ?? "Qoder ended the turn with an error."}</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
          {conversation && conversation.outcome === "unavailable" && (
            <div className="qnotice bad" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">This conversation is unavailable</p><p>Qoder can no longer reach it. Refresh to check again.</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
          {conversation && conversation.outcome === "unknown" && conversation.messages.length > 0 && entry.load !== "loading" && (
            <div className="qnotice warn" role="status">
              <div className="qnotice-body"><p className="qnotice-title">The latest state is unclear</p><p>Refresh to see where this turn ended.</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
        </div>
      </div>
      <div className="composer">
        <div className="composer-inner">
          {entry.actionError !== undefined && <div className="composer-error" role="alert">{entry.actionError}</div>}
          {hint !== undefined && (
            <div className="composer-hint" role="status">
              <span className={busyTurn ? "qdot running" : entry.stale || conversation?.outcome === "unknown" ? "qdot waiting" : "qdot"} aria-hidden="true" />
              <span>{hint}</span>
              {(busyTurn || entry.cancelling === true) && (
                <button type="button" className="qbtn danger" onClick={() => api.cancel(sessionId)} disabled={entry.cancelling === true}>
                  {entry.cancelling === true ? "Cancelling…" : "Cancel"}
                </button>
              )}
            </div>
          )}
          <div className="composer-card">
            <div className="composer-row">
              <textarea
                ref={textareaRef} rows={1} aria-label="Message"
                placeholder={`Message ${bot.name}`}
                value={draft} disabled={composerDisabled}
                onChange={event => dispatch({ type: "draft", sessionId, text: event.target.value })}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    send()
                  }
                }}
              />
              {/* Send fires on pointerdown: on a phone, waiting for click lets the textarea blur first,
                  the keyboard dismisses, the composer moves with the viewport, and the tap never lands.
                  preventDefault keeps the keyboard open; onClick remains for keyboard activation. */}
              <button
                type="button" className="send-btn" aria-label="Send" title="Send" disabled={!sendable}
                onPointerDown={event => { event.preventDefault(); send() }}
                onClick={send}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
            {(dictation || (!a2a && (api.pickAttachment || api.updateSessionModel))) && !composerDisabled && <ComposerTools key={sessionId} api={composerApi} sessionId={sessionId} botId={bot.id} model={modelOverride} load={loadModels} dictation={dictation} field={textareaRef} />}
          </div>
        </div>
      </div>
    </section>
  )
}
