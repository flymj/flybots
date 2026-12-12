import { useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { THIS_COMPUTER } from "../../shared/groups.ts"
import type { AppStatus, BotView } from "../../shared/model.ts"
import type { AppState } from "../state/app-state.ts"
import { newAgentAvailability } from "../state/new-agent.ts"
import { describeStatus } from "../state/status-text.ts"

/** A successful, empty catalog and a failed read both have zero Agents. Only one should suggest creating one. */
export function WorkspacePlaceholder({ bot, status, catalog, error, onRetry, onNew, onImport, onSettings, onNetwork }: {
  bot: BotView | null
  status: AppStatus | null
  catalog: AppState["railGroups"][string] | undefined
  error: string | null
  onRetry(): Promise<void>
  onNew(bot: BotView): void
  onImport(bot: BotView): void
  onSettings(): void
  onNetwork(): void
}) {
  const [busy, setBusy] = useState(false)
  const engine = bot === null || bot.kind === "voxloom" ? describeStatus(status) : null
  const problem = error ?? catalog?.error?.message ?? bot?.problem
  const create = newAgentAvailability(bot)
  const retry = <button className="primary" type="button" disabled={busy} onClick={() => {
    setBusy(true)
    void onRetry().finally(() => setBusy(false))
  }}>{busy ? "Refreshing…" : "Try again"}</button>
  const settings = <button type="button" onClick={onSettings}>Open settings</button>
  const network = <button type="button" onClick={onNetwork}>Open Network</button>
  const empty = bot && catalog && !catalog.agents.length
  if (engine?.tone === "busy" && !problem && !empty) return <p className="empty" role="status">{engine.text}</p>
  if (engine?.retry) return <section className="workspace-placeholder">
    <Icon name="monitor" size={28} />
    <h2>{engine.text}</h2>
    <p>{engine.detail ?? "Retry the connection below, or open settings to check the engine."}</p>
    <div className="choices">{bot?.server ? network : settings}</div>
  </section>
  if (problem) return <section className="workspace-placeholder">
    <Icon name="refresh" size={28} />
    <h2>Couldn’t load {bot ? bot.name : "your workspace"}</h2>
    <p role="alert">{problem}</p>
    <div className="choices">{retry}{bot?.id === "voxloom" ? settings : network}</div>
  </section>
  if (!bot || !catalog) return <p className="empty" role="status">Loading Agents…</p>
  if (!empty) return <p className="empty">Choose an Agent to open a conversation.</p>
  return <section className="workspace-placeholder">
    <Icon name="message" size={28} />
    <h2>{bot.kind === "voxloom" ? "Start a conversation" : "No Agents available"}</h2>
    <p>{create.kind === "enabled"
      ? `Create an Agent on ${bot.server ? bot.name : THIS_COMPUTER.toLowerCase()} or import an existing one.`
      : create.kind === "disabled" ? create.reason : `${bot.name} didn’t return any Agents. Refresh the list or check the connection.`}</p>
    <div className="choices">
      {create.kind === "enabled" ? <button type="button" className="primary" onClick={() => onNew(bot)}>Create an Agent</button> : retry}
      {bot.kind === "voxloom" ? <button type="button" onClick={() => onImport(bot)}>Import an Agent…</button> : network}
    </div>
  </section>
}
