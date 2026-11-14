import type { ConversationRow } from "../state/app-state.ts"

export function ConversationList({ rows, selected, disabled, onSelect, onNew }: { rows: ConversationRow[]; selected: string | null; disabled: boolean; onSelect(id: string): void; onNew(): void }) {
  return (
    <section className="conversations" aria-label="Conversations">
      <button className="primary new" disabled={disabled} onClick={onNew}>New conversation</button>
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
