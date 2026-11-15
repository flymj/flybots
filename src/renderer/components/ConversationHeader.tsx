import type { ManagementHeader } from "../state/management.ts"

/** The conversation's title bar: the Agent, and whether this chat may manage VoxLoom (design D5). An A2A bot has no such affordance. */
export function ConversationHeader({ agentName, management, onToggle }: { agentName: string | null; management: ManagementHeader; onToggle(on: boolean): void }) {
  return (
    <header className="conversation-header">
      <span className="title">{agentName ?? "Conversation"}</span>
      {management.kind === "switch" && (
        <label className="management-switch" title="When on, this Agent can change VoxLoom for you in this conversation. Anything big waits for your approval; small changes show a receipt with Undo.">
          <input type="checkbox" role="switch" aria-checked={management.on} checked={management.on} onChange={(event) => onToggle(event.target.checked)} />
          <span>Can manage VoxLoom: {management.on ? "on" : "off"}</span>
        </label>
      )}
      {management.kind === "unavailable" && <span className="muted management-reason" role="status">Cannot manage VoxLoom: {management.reason}</span>}
    </header>
  )
}
