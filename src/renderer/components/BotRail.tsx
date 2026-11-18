import type { AgentView, AppStatus, BotView, IpcError } from "../../shared/model.ts"
import { DEFAULT_AGENT_ICON } from "../../shared/agent-icons.ts"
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
}

export function BotRail({ bots, selectedBotId, agents, agentsError, selectedRef, status, onSelectBot, onSelect, onExport, onImport, onNewAgent, onPublish, sharing }: Props) {
  const tone = describeStatus(status).tone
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
                  <span className={`dot ${bot.kind === "voxloom" ? `dot-${tone}` : bot.problem === undefined ? "dot-ok" : "dot-warn"}`} aria-hidden="true" />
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
                      <button className={`row agent ${agent.ref === selectedRef ? "selected" : ""}`} disabled={!agent.callable} title={agent.callable ? undefined : (agent.callableReason ?? "You cannot run this Agent")} onClick={() => onSelect(agent.ref)}>
                        <span className="agent-icon" aria-hidden="true">{agent.icon ?? DEFAULT_AGENT_ICON}</span>{agent.name}{agent.ownerLabel === undefined ? "" : <span className="muted"> · {agent.ownerLabel}</span>}
                      </button>
                      {bot.kind === "voxloom" && bot.capabilities?.bundles === true && agent.owned && (
                        <button className="quiet agent-action" aria-label={`Export ${agent.name} as a file`} title="Export this Agent as a .vxagent file" onClick={() => onExport(agent)}>Export…</button>
                      )}
                      {bot.kind === "voxloom" && agent.owned && agent.callable && (
                        <button className="quiet agent-action" aria-label={`Share ${agent.name} over A2A`} onClick={() => onPublish(agent)}>Share…</button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {selected && bot.kind === "voxloom" && sharing !== null && <p className={`note ${sharing.error ? "warn" : ""}`} role="status">{sharing.message}</p>}
              {selected && availability.kind === "disabled" && <p className="note quiet" role="status">New Agent is unavailable: {availability.reason}</p>}
              {selected && bot.kind === "voxloom" && bot.capabilities?.bundles === true && (
                <button className="quiet rail-action" title="Create a new Agent from a .vxagent file" onClick={onImport}>Import Agent…</button>
              )}
              {selected && agents.length === 0 && agentsError === null && <p className="note">{bot.kind === "voxloom" ? "No Agents yet." : "Reading the agent card…"}</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
