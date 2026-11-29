import { agentPollMs } from "../state/account-refresh.ts"
import { Fragment, useEffect, useState } from "react"
import { engineReady, type AgentView, type AppStatus, type BotView } from "../../shared/model.ts"
import type { AppState } from "../state/app-state.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { AgentActions } from "./AgentActions.tsx"
import { newAgentAvailability } from "../state/new-agent.ts"

interface Props {
  bots: BotView[]
  selectedBotId: string | null
  groups: AppState["railGroups"]
  selectedRef: string | null
  status: AppStatus | null
  onSelectBot(id: string): void
  onReadGroup(id: string, reportFailure?: boolean): Promise<void>
  onReadThreads?(id: string): Promise<void>
  onSelect(id: string, ref: string): void
  /** Agent bundles (VoxLoom only): export an Agent you own, import a file as a new Agent. */
  onExport(agent: AgentView): void
  onPublish(agent: AgentView): void
  sharing: { message: string; error: boolean } | null
  onImport(bot: BotView): void
  /** New Agent (VoxLoom only, gated by the server's capabilities): the small + on the bot's row. */
  onNewAgent(bot: BotView): void
  unreadByBot?: AppState["unreadByBot"]
}

function LoadGroup({ id, read, everyMs }: { id: string; read: Props["onReadGroup"]; everyMs: number }) {
  useEffect(() => {
    void read(id, true)
    const refresh = () => { if (!document.hidden) void read(id) }
    const timer = setInterval(refresh, everyMs)
    window.addEventListener("focus", refresh)
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh) }
  }, [id, read, everyMs])
  return null
}

const ORDER_KEY = "flybots.agent-rail-order"

function readOrder(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(ORDER_KEY) ?? "null")
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []
  } catch { return [] }
}

export function BotRail({ bots, selectedBotId, groups, selectedRef, status, onSelectBot, onReadGroup, onReadThreads, onSelect, onExport, onImport, onNewAgent, onPublish, sharing, unreadByBot }: Props) {
  const [order, setOrder] = useState(readOrder)
  const [orderError, setOrderError] = useState(false)
  const selectedBot = bots.find(bot => bot.id === selectedBotId)
  const host = selectedBot?.kind === "voxloom" ? selectedBot : bots.find(bot => bot.id === "voxloom")
  const availability = newAgentAvailability(host ?? null)
  const rank = new Map(order.map((key, index) => [key, index]))
  const rows = bots.flatMap(bot => {
    const agents = groups[bot.id]?.agents ?? []
    return bot.kind === "a2a"
      ? [{ bot, agent: agents[0], key: JSON.stringify([bot.id]) }]
      : agents.map(agent => ({ bot, agent, key: JSON.stringify([bot.id, agent.ref]) }))
  }).sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length))
  const firstByBot = new Set<string>()

  function move(index: number, direction: -1 | 1) {
    const current = rows.map(row => row.key)
    const next = index + direction
    const key = current[index]!
    current[index] = current[next]!
    current[next] = key
    const visible = new Set(current)
    const all = [...new Set([...order, ...rows.map(row => row.key)])]
    let position = 0
    const updated = all.map(key => visible.has(key) ? current[position++]! : key)
    setOrder(updated)
    try {
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(updated))
      setOrderError(false)
    } catch { setOrderError(true) }
  }
  return <section className="rail" aria-label="Agents">
    <div className="rail-heading">
      <span>Agents</span>
      {host && <div>
        <button type="button" className="rail-import" onClick={() => onImport(host)}>Import Agent…</button>
        <button type="button" className="rail-add" aria-label="New Agent" disabled={availability.kind !== "enabled"}
          title={availability.kind === "disabled" ? availability.reason : "New Agent"} onClick={() => onNewAgent(host)}>+</button>
      </div>}
    </div>
    <ul className="agents">
      {rows.map(({ bot, agent, key }, index) => {
        const selected = bot.id === selectedBotId
        const unread = unreadByBot?.[bot.id] ?? []
        const first = !firstByBot.has(bot.id)
        firstByBot.add(bot.id)
        const unreadCount = first ? groups[bot.id]?.agents.filter(entry => unread.includes(entry.ref)).length ?? 0 : 0
        const botBadge = unreadCount > 0 && <span className="badge group-unread" aria-label={`${bot.name}: unread activity`} title={`${bot.name}: ${unreadCount} unread`}>{unreadCount}</span>
        const standalone = bot.kind === "a2a"
        const name = standalone ? bot.name : agent?.name ?? bot.name
        const canManage = selected && agent?.owned && agent.kind !== "a2a" && !standalone
        return <li key={key} className="agent-line">
          {standalone ? <button className={`row agent ${selected ? "selected" : ""}`} aria-current={selected || undefined}
              title={bot.problem ?? bot.host} onClick={() => agent ? onSelect(bot.id, agent.ref) : onSelectBot(bot.id)}>
              <AgentAvatar icon={builtinAgentIcon(agent?.icon, agent?.ref ?? bot.id)} />
              <span className="agent-name">{name}</span>
              <span className="chip">A2A</span>
              {botBadge}
            </button> : agent && <button className={`row agent ${selected && agent.ref === selectedRef ? "selected" : ""}`}
              aria-current={selected && agent.ref === selectedRef || undefined} disabled={!agent.callable}
              title={agent.callable ? (bot.server ?? agent.name) : agent.callableReason} onClick={() => onSelect(bot.id, agent.ref)}>
              <AgentAvatar icon={builtinAgentIcon(agent.icon, agent.ref)} />
              <span className="agent-name">{name}</span>
              {bot.server && <span className="chip">{bot.name}</span>}
              {agent.kind === "a2a" && <span className="chip">A2A</span>}
              {botBadge}
              {unread.includes(agent.ref) && <span className="unread-dot" aria-label="New activity" />}
              {!agent.owned && agent.ownerLabel && <span className="agent-owner muted">{agent.ownerLabel}</span>}
            </button>}
          <AgentActions name={name}
            onMoveUp={index > 0 ? () => move(index, -1) : undefined}
            onMoveDown={index < rows.length - 1 ? () => move(index, 1) : undefined}
            onExport={canManage && bot.capabilities?.bundles ? () => onExport(agent) : undefined}
            onShare={canManage && agent.callable && !bot.server ? () => onPublish(agent) : undefined} />
        </li>
      })}
      {bots.map(bot => {
        const selected = bot.id === selectedBotId
        const group = groups[bot.id]
        if (bot.kind === "a2a" && !selected) return null
        const poll = bot.kind !== "a2a" && !selected && engineReady(status, bot.id)
        return <Fragment key={bot.id}>
          {poll && <LoadGroup id={bot.id} read={onReadGroup} everyMs={agentPollMs(bot.capabilities)} />}
          {poll && bot.capabilities?.conversations === true && (group?.agents.length ?? 0) > 0 && onReadThreads &&
            <LoadGroup id={bot.id} read={onReadThreads} everyMs={agentPollMs(bot.capabilities)} />}
          {(bot.problem || group?.error) && <li className="note warn">{bot.kind === "a2a" ? group?.error?.message ?? bot.problem : bot.problem ?? group?.error?.message}
            {group?.error && <button type="button" className="quiet" onClick={() => { void onReadGroup(bot.id, true) }}>Refresh Agents</button>}
          </li>}
          {bot.kind !== "a2a" && group && !group.agents.length && !group.error && !bot.problem && <li className="note">
            {bot.server ? <button onClick={() => onSelectBot(bot.id)}>{bot.name} · No agents yet</button> : "No agents yet."}
          </li>}
        </Fragment>
      })}
    </ul>
    {orderError && <p className="note warn" role="status">Could not save the Agent order. Move an Agent again to retry.</p>}
    {selectedBot?.kind === "voxloom" && sharing && <p className={`note ${sharing.error ? "warn" : ""}`} role="status">{sharing.message}</p>}
  </section>
}
