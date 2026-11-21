import { statusFor, type AgentView, type AppStatus, type BotView, type IpcError } from "../../shared/model.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { AgentActions } from "./AgentActions.tsx"
import { newAgentAvailability } from "../state/new-agent.ts"
import { describeStatus } from "../state/status-text.ts"

interface Props {
  bots: BotView[]
  selectedBotId: string | null
  agents: AgentView[]
  agentsError: IpcError | null
  selectedRef: string | null
  status: AppStatus | null
  onSelectBot(id: string): void
  onSelect(ref: string): void
  /** Agent bundles (VoxLoom only): export an Agent you own, import a file as a new Agent. */
  onExport(agent: AgentView): void
  onPublish(agent: AgentView): void
  sharing: { message: string; error: boolean } | null
  onImport(): void
  /** New Agent (VoxLoom only, gated by the server's capabilities): the small + on the bot's row. */
  onNewAgent(): void
  unreadAgents?: ReadonlySet<string>
}

export function BotRail({ bots, selectedBotId, agents, agentsError, selectedRef, status, onSelectBot, onSelect, onExport, onImport, onNewAgent, onPublish, sharing, unreadAgents }: Props) {
  const shown = bots.length > 0 ? bots : [{ id: "voxloom", kind: "voxloom" as const, name: "VoxLoom", capabilities: null, removable: false, hasKey: false }]
  return (
    <section className="rail" aria-label="Bots and Agents">
      <ul className="bots">
        {shown.map((bot) => {
          const selected = bot.id === (selectedBotId ?? shown[0]?.id)
          const availability = newAgentAvailability(bot)
          return (
            <li key={bot.id}>
              <div className="bot-line">
                <button className={`row bot ${selected ? "selected" : ""}`} aria-current={selected ? "true" : undefined} onClick={() => onSelectBot(bot.id)}>
                  <span className={`dot ${bot.kind === "voxloom" ? `dot-${describeStatus(statusFor(status, bot.id)).tone}` : bot.problem === undefined ? "dot-ok" : "dot-warn"}`} aria-hidden="true" />
                  <span className="title">{bot.name}</span>
                  {bot.kind === "a2a" && <span className="chip">A2A</span>}
                </button>
                {selected && availability.kind !== "hidden" && (
                  <button className="rail-add" aria-label="New Agent" title={availability.kind === "enabled" ? "New Agent" : `New Agent is unavailable: ${availability.reason}`} disabled={availability.kind !== "enabled"} onClick={onNewAgent}>+</button>
                )}
              </div>
              {selected && bot.problem !== undefined && <p className="note">{bot.problem}</p>}
              {selected && agentsError !== null && <p className="note warn">{agentsError.message}</p>}
              {selected && (
                <ul className="agents">
                  {agents.map((agent) => (
                    <li key={agent.ref} className="agent-line">
                      <button
                        className={`row agent ${agent.ref === selectedRef ? "selected" : ""}`}
                        disabled={!agent.callable}
                        title={!agent.callable ? (agent.callableReason ?? "You cannot run this Agent") : agent.kind === "a2a" ? `Remote A2A on ${agent.a2aSummary?.host ?? "provider"}` : undefined}
                        onClick={() => onSelect(agent.ref)}
                      >
                        <AgentAvatar icon={builtinAgentIcon(agent.icon, agent.ref)} />
                        <span className="agent-name" title={agent.name}>{agent.name}</span>
                        {agent.kind === "a2a" && <span className="chip" title={agent.a2aSummary ? `Remote on ${agent.a2aSummary.host}` : "Remote A2A Agent"}>A2A</span>}
                        {unreadAgents?.has(agent.ref) === true && <span className="unread-dot" aria-label="New activity" title="New background or scheduled activity" />}
                        {!agent.owned && agent.ownerLabel !== undefined && <span className="agent-owner muted" title={agent.ownerLabel}>{agent.ownerLabel}</span>}
                      </button>
                      {bot.kind === "voxloom" && agent.owned && agent.kind !== "a2a" && (
                        <AgentActions name={agent.name}
                          onExport={bot.capabilities?.bundles === true ? () => onExport(agent) : undefined}
                          onShare={agent.callable ? () => onPublish(agent) : undefined} />
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {selected && bot.kind === "voxloom" && sharing !== null && <p className={`note ${sharing.error ? "warn" : ""}`} role="status">{sharing.message}</p>}
              {selected && availability.kind === "disabled" && <p className="note quiet" role="status">New Agent is unavailable: {availability.reason}</p>}
              {selected && bot.kind === "voxloom" && (
                <button className="quiet rail-action" title="Connect an A2A or Qoder Cloud Agent, or import a local .vxagent file" onClick={onImport}>Import Agent…</button>
              )}
              {selected && agents.length === 0 && agentsError === null && <p className="note">{bot.kind === "voxloom" ? "No Agents yet." : "Reading the agent card…"}</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
