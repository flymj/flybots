import type { ConversationRow } from "../state/app-state.ts"

interface Props {
  /** The selected Agent's earlier conversations (its long-term conversation is not one of them). */
  rows: ConversationRow[]
  selected: string | null
  /** The Agent's long-term conversation is what is shown now. */
  inThread: boolean
  agentName: string | null
  /** A bot with no shared session: its conversation lives here for this session only. */
  sessionOnly?: boolean
  onSelect(id: string): void
  onThread(): void
}

/**
 * The Agent is what the owner talks to: one long-term conversation per Agent (shared/agent-thread.ts), opened by selecting the
 * Agent. Conversations from before that, if any, stay readable here, collapsed.
 */
export function ConversationList({ rows, selected, inThread, agentName, sessionOnly = false, onSelect, onThread }: Props) {
  if (sessionOnly) return <p className="note quiet conversations">This bot does not keep conversation history.</p>
  if (rows.length === 0 && inThread) return null
  return (
    <section className="conversations" aria-label="Earlier conversations">
      {!inThread && agentName !== null && <button className="primary new" onClick={onThread}>Back to {agentName}</button>}
      {rows.length > 0 && (
        <details open={!inThread}>
          <summary className="muted">Earlier conversations ({rows.length})</summary>
          <ul>
            {rows.map((row) => (
              <li key={row.id}>
                <button className={`row ${row.id === selected ? "selected" : ""}`} onClick={() => onSelect(row.id)}>
                  <span className="title">{row.title}</span>
                  {row.busy && <span className="dot dot-busy" role="img" aria-label="Running" />}
                  {!row.draft && <time className="muted" dateTime={new Date(row.lastActivityAt).toISOString()}>{formatActivity(row.lastActivityAt)}</time>}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

/** "14:05" for today, "Nov 12" otherwise. Server timestamps are milliseconds. */
export function formatActivity(at: number, now: Date = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ""
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" })
}
