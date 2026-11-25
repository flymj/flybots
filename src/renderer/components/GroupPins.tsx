import type { PinProposalView, PinView } from "../../shared/group-memory.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { PinStatus } from "../state/groups.ts"
import { pinTraceText } from "../state/groups.ts"

/** What the pin rows need from the group view: where each proposal stands, which are being decided, a refusal in words, and the decision itself. */
export interface PinActions {
  statusOf(pinId: string): PinStatus
  busy: ReadonlySet<string>
  errors: Readonly<Record<string, string>>
  decide(pinId: string, decision: "confirm" | "reject"): void
  /** Why Confirm is not possible for a proposal of this Agent (`pin_self_confirm`), or null. */
  confirmBlocked?(proposer: AgentTarget): string | null
}

/**
 * An Agent's proposal for the room's pinboard, as one compact row (the same row as an approval in the dock): "<Agent> proposes to pin: <text>"
 * with Confirm and Reject. Nothing is pinned until a person confirms; the text is the Agent's, shown as plain text.
 */
export function PinProposalRow({ pinId, agentName, text, sources, busy, error, onDecide, confirmBlock = null }: { confirmBlock?: string | null; pinId: string; agentName: string; text: string; sources: number; busy: boolean; error?: string | undefined; onDecide(pinId: string, decision: "confirm" | "reject"): void }) {
  return (
    <div className="ask approval pin-proposal" role="group" aria-label="Pin proposal" data-pin={pinId}>
      <div className="ask-line">
        <span className="ask-title">{agentName} proposes to pin:</span>
        <span className="ask-summary" title={text}>{text}</span>
        <span className="ask-actions">
          <button className="primary" disabled={busy || confirmBlock !== null} title={confirmBlock ?? undefined} onClick={() => onDecide(pinId, "confirm")}>Confirm</button>
          <button disabled={busy} onClick={() => onDecide(pinId, "reject")}>Reject</button>
        </span>
      </div>
      {sources > 0 && <p className="muted pin-sources">It cites {sources === 1 ? "1 message" : `${sources} messages`} of this group. Once pinned, every Agent of the group reads it.</p>}
      {confirmBlock !== null && <p className="muted pin-blocked">{confirmBlock}</p>}
      {error !== undefined && <p className="note warn" role="alert">{error}</p>}
    </div>
  )
}

/** A settled proposal: one quiet line in the timeline. */
export function PinTrace({ agentName, text, status }: { agentName: string; text: string; status: Exclude<PinStatus, { state: "pending" }> }) {
  return <p className="group-notice group-pin-trace" role="note" data-pin-state={status.state}>{pinTraceText(agentName, text, status)}</p>
}

/** The proposals still waiting, above the composer, so one that scrolled out of sight is not lost. */
export function PinDock({ proposals, nameOf, actions }: { proposals: readonly PinProposalView[]; nameOf(agent: AgentTarget): string; actions: PinActions }) {
  if (proposals.length === 0) return null
  return (
    <section className="approval-dock group-pin-dock" aria-label={`Pin proposals waiting for you (${proposals.length})`}>
      {proposals.length > 1 && <p className="approval-dock-count muted">{proposals.length} pin proposals are waiting for you</p>}
      {proposals.map((proposal) => (
        <PinProposalRow key={proposal.pinId} pinId={proposal.pinId} agentName={nameOf(proposal.proposer)} text={proposal.text} sources={proposal.sources} busy={actions.busy.has(proposal.pinId)} error={actions.errors[proposal.pinId]} onDecide={actions.decide} confirmBlock={actions.confirmBlocked?.(proposal.proposer) ?? null} />
      ))}
    </section>
  )
}

const dayOf = (at: number): string => new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })

/** What the room agreed on: each pin with who confirmed it (and when, as far as this window saw it), and Remove. */
export function GroupPinsPanel({ pins, addedAt, removable, blocked, busy, error, onRemove, onClose }: {
  pins: readonly PinView[]
  addedAt(pinId: string): number | null
  /** Why a pin cannot be removed now (the group's home is away), or null. */
  blocked: string | null
  removable: boolean
  busy: ReadonlySet<string>
  error: string | null
  onRemove(pinId: string): void
  onClose(): void
}) {
  return (
    <aside className="group-members group-pins card" aria-label="Pinned" onKeyDown={(event) => { if (event.key === "Escape") onClose() }}>
      <div className="group-members-head">
        <h2>Pinned</h2>
        <button className="quiet" onClick={onClose} aria-label="Close pinned">Close</button>
      </div>
      <p className="muted">What this group agreed on. Every Agent of the group reads these before it answers. An Agent can only propose; a person confirms.</p>
      {blocked !== null && <p className="note warn" role="status">{blocked}</p>}
      {pins.length === 0 ? <p className="muted pin-empty">Nothing is pinned yet. When an Agent proposes something, it shows in the conversation and above the message box for you to confirm.</p> : (
        <ul className="pin-list">
          {pins.map((pin) => {
            const at = addedAt(pin.pinId)
            return (
              <li key={pin.pinId} className="pin-item" data-pin={pin.pinId}>
                <span className="pin-text">{pin.text}</span>
                <span className="muted pin-meta">Confirmed by {pin.confirmedBy.kind === "you" ? "you" : pin.confirmedBy.name}{at !== null && at > 0 ? `, ${dayOf(at)}` : ""}</span>
                {removable && <button className="quiet" disabled={busy.has(pin.pinId) || blocked !== null} aria-label={`Remove pin: ${pin.text.slice(0, 40)}`} onClick={() => onRemove(pin.pinId)}>Remove</button>}
              </li>
            )
          })}
        </ul>
      )}
      {error !== null && <p className="note warn" role="alert">{error}</p>}
    </aside>
  )
}
