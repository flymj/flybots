import type { ConversationRow } from "../state/app-state.ts"

interface Props {
  rows: ConversationRow[]
  selected: string | null
  disabled: boolean
  /** A bot with no shared session: no server list, chats live here for this session only. */
  sessionOnly?: boolean
  onSelect(id: string): void
  onNew(): void
}

export function ConversationList({ rows, selected, disabled, sessionOnly = false, onSelect, onNew }: Props) {
  return (
    <section className="conversations" aria-label={sessionOnly ? "Chats" : "Conversations"}>
      <button className="primary new" disabled={disabled} onClick={onNew}>{sessionOnly ? "New chat" : "New conversation"}</button>
      {sessionOnly && <p className="note quiet">This bot does not keep conversation history.</p>}
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <button className={`row ${row.id === selected ? "selected" : ""}`} onClick={() => onSelect(row.id)}>
              <span className="title">{row.title}</span>
              {row.busy && <span className="dot dot-busy" role="img" aria-label="Running" />}
              {!row.draft && !sessionOnly && <time className="muted" dateTime={new Date(row.lastActivityAt).toISOString()}>{formatActivity(row.lastActivityAt)}</time>}
            </button>
          </li>
        ))}
      </ul>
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
