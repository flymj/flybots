import { useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { ModelOption } from "../state/agent-model.ts"
import type { ManagementHeader } from "../state/management.ts"
import { IconPicker } from "./NewAgentDialog.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"

/**
 * The conversation's title bar: the Agent with its icon (press it to pick another; only where the app keeps icons), and whether this chat
 * may manage VoxLoom (design D5). An A2A bot has no such affordance.
 */
/** The Agent's model as the header offers it (state/agent-model.ts): the choices, the current value, and the outcome of the last pick. */
export interface HeaderModelProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; onPick(value: string): void }
/** The Agent's thinking effort, offered only when its model has levels (state/agent-effort.ts). Same shape as the model's. */
export interface HeaderEffortProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; onPick(value: string): void }

export function ConversationHeader({ agentName, agentRef, icon, onIcon, management, onToggle, model, effort }: { agentName: string | null; agentRef?: string | undefined; icon?: string | undefined; onIcon?: ((icon: string) => void) | undefined; management: ManagementHeader; onToggle(on: boolean): void; model?: HeaderModelProps | undefined; effort?: HeaderEffortProps | undefined }) {
  const [picking, setPicking] = useState(false)
  const shown = builtinAgentIcon(icon, agentRef ?? agentName ?? "")
  return (
    <header className="conversation-header">
      {agentName !== null && (onIcon === undefined
        ? <span className="header-icon"><AgentAvatar icon={shown} /></span>
        : <button className="header-icon" aria-label="Change icon" aria-expanded={picking} title="Change icon" onClick={() => setPicking(!picking)}><AgentAvatar icon={shown} /></button>)}
      <span className="title">{agentName ?? "Conversation"}</span>
      {model !== undefined && (
        <label className="header-model" title="The model this Agent thinks with. Default follows your default model, also when you change it later.">
          <span className="muted">Model</span>
          <select aria-label="Model" value={model.value} disabled={model.busy} onChange={(event) => model.onPick(event.target.value)}>
            {model.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
          </select>
          {model.busy && <span className="muted" role="status">Changing…</span>}
        </label>
      )}
      {effort !== undefined && (
        <label className="header-model" title="How deeply this Agent thinks before answering. Default uses the model's own setting; Off turns thinking off where the model allows it.">
          <span className="muted">Thinking</span>
          <select aria-label="Thinking effort" value={effort.value} disabled={effort.busy} onChange={(event) => effort.onPick(event.target.value)}>
            {effort.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
          </select>
          {effort.busy && <span className="muted" role="status">Changing…</span>}
        </label>
      )}
      {management.kind === "switch" && (
        <label className="management-switch" title="When on, this Agent can change VoxLoom for you in this conversation. Anything big waits for your approval; small changes show a receipt with Undo.">
          <input type="checkbox" role="switch" aria-checked={management.on} checked={management.on} onChange={(event) => onToggle(event.target.checked)} />
          <span>Can manage VoxLoom: {management.on ? "on" : "off"}</span>
        </label>
      )}
      {management.kind === "unavailable" && <span className="muted management-reason" role="status">Cannot manage VoxLoom: {management.reason}</span>}
      {model?.error != null && <p className="note warn header-model-error" role="alert">{model.error}</p>}
      {effort?.error != null && <p className="note warn header-model-error" role="alert">{effort.error}</p>}
      {picking && onIcon !== undefined && <div className="header-icons"><IconPicker value={shown} onPick={(next) => { setPicking(false); onIcon(next) }} /></div>}
    </header>
  )
}
