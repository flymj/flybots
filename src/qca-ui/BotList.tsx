import type { ReactNode } from "react"
// The home surface: a compact, recency-ordered list of Bots with their latest
// conversation, not a task dashboard. Also exports the small shared atoms
// (identity tile, outcome dot/label) the other workspace surfaces reuse.
import type { QcaBot, QcaBotRow, QcaOutcome } from "./model.ts"
import { accentStyle } from "./accent.ts"
import { isoTime, relativeTime, type WorkspaceState } from "./useQcaWorkspace.ts"

export { accentInk, accentStyle } from "./accent.ts"

/** The Bot's identity block: its accent, its initial. Color is the identity. */
export function BotTile({ bot, size }: { bot: QcaBot; size?: "small" | "large" }) {
  const initial = bot.name.trim().charAt(0).toUpperCase() || "B"
  return (
    <span className={`bot-tile${size ? ` ${size}` : ""}`} style={accentStyle(bot.accent)} aria-hidden="true">{initial}</span>
  )
}

export function outcomeDotClass(outcome: QcaOutcome | undefined): string {
  switch (outcome) {
    case "running": return "qdot running"
    case "waiting": return "qdot waiting"
    case "complete": return "qdot ok"
    case "failed": return "qdot bad"
    case "cancelled": return "qdot"
    case "unavailable": return "qdot bad"
    default: return "qdot"
  }
}

export function outcomeLabel(outcome: QcaOutcome | undefined): string {
  switch (outcome) {
    case "running": return "Working"
    case "waiting": return "Needs your decision"
    case "complete": return "Ready"
    case "failed": return "Turn failed"
    case "cancelled": return "Cancelled"
    case "unavailable": return "Unavailable"
    case "unknown": return "State unclear"
    default: return "No activity yet"
  }
}

export function credentialLabel(state: WorkspaceState): string {
  const credential = state.credentials[state.region]
  if (!credential) return "Checking…"
  switch (credential.state) {
    case "connected": return "Connected"
    case "missing": return "Connect Qoder"
    case "invalid": return "Reconnect Qoder"
    default: return "Unavailable"
  }
}

export function credentialDotClass(state: WorkspaceState): string {
  const credential = state.credentials[state.region]
  if (!credential) return "qdot"
  switch (credential.state) {
    case "connected": return "qdot ok"
    case "missing": return "qdot warn"
    case "invalid": return "qdot bad"
    default: return "qdot bad"
  }
}

export function BotList({ windowControl, state, rows, onSelect, onSearch, onNewBot, onAccount, onRetry, onOpenLocal }: {
  windowControl?: ReactNode
  state: WorkspaceState
  rows: QcaBotRow[]
  onSelect: (botId: string) => void
  onSearch: (value: string) => void
  onNewBot: () => void
  onAccount: () => void
  onRetry: () => void
  /** Desktop only: opens the complete local VoxLoom app. Absent on mobile, where there is no local page. */
  onOpenLocal?: () => void
}) {
  const view = state.catalog.view
  const searching = state.search.trim() !== ""
  return (
    <section className="botlist" aria-label="Bots">
      <header className="botlist-head">
        <h1>Bots</h1>
        {windowControl}
        <button type="button" className="icon-btn" aria-label="New bot" title="New bot" onClick={onNewBot}>+</button>
      </header>
      <div className="botlist-search">
        <input
          type="search" aria-label="Search bots" placeholder="Search"
          value={state.search} onChange={event => onSearch(event.target.value)}
        />
      </div>
      {state.catalog.error !== undefined && (
        <div className="botlist-note">
          <div className="qnotice warn" role="alert">
            <div className="qnotice-body">{state.catalog.error}</div>
            <button type="button" className="qbtn" onClick={onRetry}>Retry</button>
          </div>
        </div>
      )}
      {state.catalog.load === "loading" && !view && (
        <div className="botlist-note" role="status"><span className="spinner" aria-hidden="true" /> Loading your bots…</div>
      )}
      {view && view.bots.length === 0 && state.catalog.load !== "loading" && (
        <div className="botlist-empty">
          <p>No bots yet. A bot is a Qoder agent you can talk to from here.</p>
          <button type="button" className="qbtn primary" onClick={onNewBot}>New bot</button>
        </div>
      )}
      {view && view.bots.length > 0 && rows.length === 0 && searching && (
        <div className="botlist-note" role="status">No bots match “{state.search.trim()}”.</div>
      )}
      <ul className="bot-rows">
        {rows.map(row => (
          <li key={row.bot.id}>
            <button
              type="button" className="bot-row" style={accentStyle(row.bot.accent)}
              data-selected={state.selectedBotId === row.bot.id}
              onClick={() => onSelect(row.bot.id)}
            >
              <BotTile bot={row.bot} />
              <span className="bot-row-body">
                <span className="bot-row-top">
                  <span className="bot-name">{row.bot.name}</span>
                  {row.latest && <time {...(isoTime(row.latest.updatedAt) !== undefined ? { dateTime: isoTime(row.latest.updatedAt) } : {})}>{relativeTime(row.latest.updatedAt)}</time>}
                </span>
                <span className="bot-row-preview">{row.latest?.preview || row.bot.description || "No conversations yet"}</span>
              </span>
              {row.latest?.outcome === "running" && <span className="qdot running" role="img" aria-label="Running" title="Running" />}
              {row.latest?.outcome === "waiting" && <span className="qdot waiting" role="img" aria-label="Waiting for you" title="Waiting for you" />}
            </button>
          </li>
        ))}
      </ul>
      <footer className="botlist-foot">
        {onOpenLocal && (
          <button type="button" className="local-chip" onClick={onOpenLocal} aria-label="Local agents" title="Open the complete local VoxLoom app">
            <span className="local-glyph" aria-hidden="true">⌂</span>
            <span className="account-label">Local agents · 本地助手</span>
            <span aria-hidden="true">›</span>
          </button>
        )}
        <button type="button" className="account-chip" onClick={onAccount} aria-label="QCA account">
          <span className={credentialDotClass(state)} aria-hidden="true" />
          <span className="account-label">QCA account · {credentialLabel(state)}</span>
          <span aria-hidden="true">›</span>
        </button>
      </footer>
    </section>
  )
}