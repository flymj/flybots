import { useState } from "react"
import { DEFAULT_AGENT_ICON } from "../../shared/agent-icons.ts"
import type { ManagementHeader } from "../state/management.ts"
import { IconPicker } from "./NewAgentDialog.tsx"

/**
 * The conversation's title bar: the Agent with its icon (press it to pick another; only where the app keeps icons), and whether this chat
 * may manage VoxLoom (design D5). An A2A bot has no such affordance.
 */
export function ConversationHeader({ agentName, icon, onIcon, management, onToggle }: { agentName: string | null; icon?: string | undefined; onIcon?: ((icon: string) => void) | undefined; management: ManagementHeader; onToggle(on: boolean): void }) {
  const [picking, setPicking] = useState(false)
  const shown = icon ?? DEFAULT_AGENT_ICON
  return (
    <header className="conversation-header">
      {agentName !== null && (onIcon === undefined
        ? <span className="header-icon" aria-hidden="true">{shown}</span>
        : <button className="header-icon" aria-label="Change icon" aria-expanded={picking} title="Change icon" onClick={() => setPicking(!picking)}>{shown}</button>)}
      <span className="title">{agentName ?? "Conversation"}</span>
      {management.kind === "switch" && (
        <label className="management-switch" title="When on, this Agent can change VoxLoom for you in this conversation. Anything big waits for your approval; small changes show a receipt with Undo.">
          <input type="checkbox" role="switch" aria-checked={management.on} checked={management.on} onChange={(event) => onToggle(event.target.checked)} />
          <span>Can manage VoxLoom: {management.on ? "on" : "off"}</span>
        </label>
      )}
      {management.kind === "unavailable" && <span className="muted management-reason" role="status">Cannot manage VoxLoom: {management.reason}</span>}
      {picking && onIcon !== undefined && <div className="header-icons"><IconPicker value={shown} onPick={(next) => { setPicking(false); onIcon(next) }} /></div>}
    </header>
  )
}
