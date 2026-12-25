import { Icon } from "../shared/Icon.tsx"
import { hasConversationDraft } from "./directory.ts"
import { outcomeDotClass, outcomeLabel } from "./BotList.tsx"
import { isoTime, relativeTime, type WorkspaceApi } from "./useQcaWorkspace.ts"

export function SessionList({ api, botId, onNewConversation }: {
  api: WorkspaceApi
  botId: string
  onNewConversation?: (() => void) | undefined
}) {
  const { state, dispatch } = api
  const sessions = state.sessionsByBot[botId]
  const rows = [...(sessions?.rows ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const creation = state.sessionCreations[botId]
  const creating = creation?.status === "pending"
  const failed = creation?.status === "failed"
  const action = creating ? "Creating…" : failed ? "Retry new conversation" : "New conversation"
  return <>
    <div className="inspector-section">
      <h3>Conversations</h3>
      <button type="button" className="icon-btn plain" aria-label={action} title={action}
        onClick={onNewConversation ?? (() => api.createSession(botId))} disabled={creating}>
        <Icon name={failed ? "refresh" : "plus"} />
      </button>
    </div>
    {failed && <div className="inspector-note"><div className="qnotice bad" role="alert"><div className="qnotice-body">{creation.message}</div></div></div>}
    {sessions?.load === "loading" && !rows.length && <div className="inspector-note" role="status">Loading conversations…</div>}
    {sessions?.error && <div className="inspector-note">
      <div className="qnotice warn" role="alert">
        <div className="qnotice-body">{sessions.error}</div>
        <button type="button" className="qbtn" onClick={() => api.reloadSessions(botId)}>Retry</button>
      </div>
    </div>}
    {sessions?.load === "ready" && !rows.length && !sessions.error && (
      <p className="inspector-note">No conversations yet. Use + to start one.</p>
    )}
    <ul className="session-rows">
      {rows.map(row => {
        const draft = hasConversationDraft(state, row.id)
        return <li key={row.id}>
          <button
            type="button" className="session-row" data-selected={state.selectedSessionId === row.id}
            aria-current={state.selectedSessionId === row.id || undefined}
            onClick={() => dispatch({ type: "selectSession", sessionId: row.id })}
          >
            <span className="session-row-top">
              <span className={outcomeDotClass(row.outcome)} role="img" aria-label={outcomeLabel(row.outcome)} />
              <span className="session-row-title">{row.title || "Conversation"}</span>
              {row.updatedAt > 0 && <time dateTime={isoTime(row.updatedAt)}>{relativeTime(row.updatedAt)}</time>}
            </span>
            {(draft || row.preview) && <span className="session-row-preview">
              {draft && <strong className="draft-indicator">Draft · </strong>}{row.preview}
            </span>}
          </button>
        </li>
      })}
    </ul>
  </>
}
