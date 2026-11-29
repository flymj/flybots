import { agentPollMs } from "../state/account-refresh.ts"
import { Fragment, useEffect } from "react"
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

export function BotRail({ bots, selectedBotId, groups, selectedRef, status, onSelectBot, onReadGroup, onReadThreads, onSelect, onExport, onImport, onNewAgent, onPublish, sharing, unreadByBot }: Props) {
  const selectedBot = bots.find(bot => bot.id === selectedBotId)
  const host = selectedBot?.kind === "voxloom" ? selectedBot : bots.find(bot => bot.id === "voxloom")
  const availability = newAgentAvailability(host ?? null)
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
      {bots.map(bot => {
        const selected = bot.id === selectedBotId
        const group = groups[bot.id]
        const unread = unreadByBot?.[bot.id] ?? []
        const unreadCount = group?.agents.filter(agent => unread.includes(agent.ref)).length ?? 0
        const botBadge = unreadCount > 0 && <span className="badge group-unread" aria-label={`${bot.name}: unread activity`} title={`${bot.name}: ${unreadCount} unread`}>{unreadCount}</span>
        if (bot.kind === "a2a") {
          const agent = group?.agents[0]
          return <li key={bot.id} className="agent-line">
            <button className={`row agent ${selected ? "selected" : ""}`} aria-current={selected || undefined}
              title={bot.problem ?? bot.host} onClick={() => agent ? onSelect(bot.id, agent.ref) : onSelectBot(bot.id)}>
              <AgentAvatar icon={builtinAgentIcon(agent?.icon, agent?.ref ?? bot.id)} />
              <span className="agent-name">{bot.name}</span>
              <span className="chip">A2A</span>
              {botBadge}
            </button>
            {selected && (group?.error || bot.problem) && <span className="note warn">{group?.error?.message ?? bot.problem}
              {group?.error && <button type="button" className="quiet" onClick={() => { void onReadGroup(bot.id, true) }}>Refresh Agents</button>}
            </span>}
          </li>
        }
        return <Fragment key={bot.id}>
          {!selected && engineReady(status, bot.id) && <LoadGroup id={bot.id} read={onReadGroup} everyMs={agentPollMs(bot.capabilities)} />}
          {!selected && engineReady(status, bot.id) && bot.capabilities?.conversations === true && (group?.agents.length ?? 0) > 0 && onReadThreads &&
            <LoadGroup id={bot.id} read={onReadThreads} everyMs={agentPollMs(bot.capabilities)} />}
          {group?.agents.map((agent, index) => <li key={agent.ref} className="agent-line">
            <button className={`row agent ${selected && agent.ref === selectedRef ? "selected" : ""}`}
              aria-current={selected && agent.ref === selectedRef || undefined} disabled={!agent.callable}
              title={agent.callable ? (bot.server ?? agent.name) : agent.callableReason} onClick={() => onSelect(bot.id, agent.ref)}>
              <AgentAvatar icon={builtinAgentIcon(agent.icon, agent.ref)} />
              <span className="agent-name">{agent.name}</span>
              {bot.server && <span className="chip">{bot.name}</span>}
              {agent.kind === "a2a" && <span className="chip">A2A</span>}
              {index === 0 && botBadge}
              {unread.includes(agent.ref) && <span className="unread-dot" aria-label="New activity" />}
              {!agent.owned && agent.ownerLabel && <span className="agent-owner muted">{agent.ownerLabel}</span>}
            </button>
            {/* Sharing a server's Agent is not built: its A2A listener is reachable only through the ssh forward. */}
            {selected && agent.owned && agent.kind !== "a2a" && <AgentActions name={agent.name}
              onExport={bot.capabilities?.bundles ? () => onExport(agent) : undefined}
              onShare={agent.callable && !bot.server ? () => onPublish(agent) : undefined} />}
          </li>)}
          {(bot.problem || group?.error) && <li className="note warn">{bot.problem ?? group?.error?.message}
            {group?.error && <button type="button" className="quiet" onClick={() => { void onReadGroup(bot.id, true) }}>Refresh Agents</button>}
          </li>}
          {group && !group.agents.length && !group.error && !bot.problem && <li className="note">
            {bot.server ? <button onClick={() => onSelectBot(bot.id)}>{bot.name} · No agents yet</button> : "No agents yet."}
          </li>}
        </Fragment>
      })}
    </ul>
    {selectedBot?.kind === "voxloom" && sharing && <p className={`note ${sharing.error ? "warn" : ""}`} role="status">{sharing.message}</p>}
  </section>
}
