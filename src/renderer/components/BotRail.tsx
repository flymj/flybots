import type { AgentView, AppStatus, BotView, IpcError } from "../../shared/model.ts"
import { describeStatus } from "../state/status-text.ts"

interface Props {
  bots: BotView[]
  agents: AgentView[]
  agentsError: IpcError | null
  selectedRef: string | null
  status: AppStatus | null
  onSelect(ref: string): void
}

export function BotRail({ bots, agents, agentsError, selectedRef, status, onSelect }: Props) {
  const tone = describeStatus(status).tone
  const bot = bots[0]
  return (
    <section className="rail" aria-label="Bots and Agents">
      <h2 className="rail-bot"><span className={`dot dot-${tone}`} aria-hidden="true" />{bot?.name ?? "VoxLoom"}</h2>
      {bot?.problem !== undefined && <p className="note">{bot.problem}</p>}
      {agentsError !== null && <p className="note warn">{agentsError.message}</p>}
      <ul className="agents">
        {agents.map((agent) => (
          <li key={agent.ref}>
            <button className={`row ${agent.ref === selectedRef ? "selected" : ""}`} disabled={!agent.callable} title={agent.callable ? undefined : (agent.callableReason ?? "You cannot run this Agent")} onClick={() => onSelect(agent.ref)}>
              {agent.name}{agent.ownerLabel === undefined ? "" : <span className="muted"> · {agent.ownerLabel}</span>}
            </button>
          </li>
        ))}
      </ul>
      {agents.length === 0 && agentsError === null && <p className="note">No Agents yet.</p>}
    </section>
  )
}
