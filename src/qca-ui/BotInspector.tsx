// Bot details: identity, plain-language description and the Bot's conversations.
// Persistent on desktop, a drawer on tablet, a full level on phone. No
// Template/Identity/Webhook vocabulary — people manage bots and conversations.
import { useLayoutEffect, useRef, useState } from "react"
import { QcaAgentSettings } from "./QcaAgentSettings.tsx"
import type { QcaGateway } from "./gateway.ts"
import type { QcaBot } from "./model.ts"
import { BotTile, outcomeDotClass } from "./BotList.tsx"
import { isoTime, relativeTime, type QcaLayout, type WorkspaceApi } from "./useQcaWorkspace.ts"

export type OpenCollaboration = (qcaBotId: string, signal: AbortSignal) => Promise<void>

export function BotInspector({ api, bot, gateway, secureRevision, layout, onClose, onNewConversation, onOpenCollaboration }: {
  api: WorkspaceApi
  bot: QcaBot
  gateway: QcaGateway
  secureRevision: number
  layout: QcaLayout
  onClose: () => void
  onNewConversation?: () => void
  onOpenCollaboration?: OpenCollaboration | undefined
}) {
  const pending = useRef<AbortController | null>(null)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState("")
  useLayoutEffect(() => () => pending.current?.abort(), [bot.id])
  async function openCollaboration() {
    if (!onOpenCollaboration || pending.current) return
    const request = new AbortController()
    pending.current = request
    setOpening(true)
    setOpenError("")
    try { await onOpenCollaboration(bot.id, request.signal) }
    catch (error) {
      if (!request.signal.aborted) setOpenError(error instanceof Error ? error.message : "Could not open private collaboration. Try again from this Bot’s details.")
    } finally {
      pending.current = null
      if (!request.signal.aborted) setOpening(false)
    }
  }
  const { state, dispatch } = api
  const sessions = state.sessionsByBot[bot.id]
  const rows = [...(sessions?.rows ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const creation = state.sessionCreations[bot.id]
  const creating = creation?.status === "pending"
  const sessionError = creation?.status === "failed" ? creation.message : undefined
  return (
    <aside className="inspector" aria-label={`About ${bot.name}`}>
      <div className="inspector-head">
        <BotTile bot={bot} size="large" />
        <div className="inspector-title">
          <h2 className="inspector-name">{bot.name}</h2>
          <span className="inspector-region">{bot.region === "global" ? "Global region" : "China region"}</span>
        </div>
        {layout !== "desktop" && (
          <button type="button" className="icon-btn plain" aria-label="Close details" onClick={onClose}>✕</button>
        )}
      </div>
      {bot.description !== "" && <p className="inspector-desc">{bot.description}</p>}
      <QcaAgentSettings bot={bot} gateway={gateway} secureRevision={secureRevision} />
      {onOpenCollaboration && (
        <div className="inspector-note">
          <button type="button" className="qbtn" disabled={opening} onClick={() => { void openCollaboration() }}>
            {opening ? "Opening private collaboration…" : "Open private collaboration"}
          </button>
          {openError && <p className="qnotice bad" role="alert">{openError}</p>}
        </div>
      )}
      <div className="inspector-section">
        <h3>Conversations</h3>
        <button type="button" className="qbtn" onClick={onNewConversation ?? (() => api.createSession(bot.id))} disabled={creating}>
          {creating ? "Creating…" : sessionError === undefined ? "New conversation" : "Retry new conversation"}
        </button>
      </div>
      {sessionError !== undefined && (
        <div className="inspector-note"><div className="qnotice bad" role="alert"><div className="qnotice-body">{sessionError}</div></div></div>
      )}
      {sessions?.load === "loading" && rows.length === 0 && (
        <div className="inspector-note" role="status"><span className="spinner" aria-hidden="true" /> Loading conversations…</div>
      )}
      {sessions?.load === "error" && (
        <div className="inspector-note">
          <div className="qnotice warn" role="alert">
            <div className="qnotice-body">{sessions.error}</div>
            <button type="button" className="qbtn" onClick={() => api.reloadSessions(bot.id)}>Retry</button>
          </div>
        </div>
      )}
      {sessions?.load === "ready" && rows.length === 0 && (
        <p className="inspector-note">No conversations yet. Start one above.</p>
      )}
      <ul className="session-rows">
        {rows.map(row => (
          <li key={row.id}>
            <button
              type="button" className="session-row" data-selected={state.selectedSessionId === row.id}
              onClick={() => dispatch({ type: "selectSession", sessionId: row.id })}
            >
              <span className="session-row-top">
                <span className={outcomeDotClass(row.outcome)} aria-hidden="true" />
                <span className="session-row-title">{row.title || "Conversation"}</span>
                <time {...(isoTime(row.updatedAt) !== undefined ? { dateTime: isoTime(row.updatedAt) } : {})}>{relativeTime(row.updatedAt)}</time>
              </span>
              {row.preview !== "" && <span className="session-row-preview">{row.preview}</span>}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  )
}