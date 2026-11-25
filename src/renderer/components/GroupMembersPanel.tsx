import { useState } from "react"
import type { BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { QCA_LINE, ROUTING_LABELS, WAIT_CHOICES, waitWords, type GroupDetailView, type GroupRoutingView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView } from "../../shared/model.ts"
import { addableRows, atMemberLimit, deleteWarning, qcaAddableRows, youExplanation } from "../state/group-members.ts"
import { agentNamer, routingWords } from "../state/groups.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"

interface Props {
  detail: GroupDetailView
  /** The engine's Agents (yours first): what can be added. */
  agents: readonly AgentView[]
  /** The Qoder Cloud Agents of this Flybots (null while being read) and whether this group lives on this computer's VoxLoom, where they are registered. */
  qca?: readonly QcaGroupTargetView[] | null
  local?: boolean
  iconOf(agent: AgentTarget): BuiltinAgentIcon
  /** Each answers the error to show, or null when it worked. */
  onRename(name: string): Promise<string | null>
  onRouting(routing: GroupRoutingView): Promise<string | null>
  /** How long a turn that needs you (an approval, a question) waits before it ends. */
  onWaitSeconds(seconds: number): Promise<string | null>
  onAdd(agent: AgentTarget): Promise<string | null>
  onRemove(agent: AgentTarget): Promise<string | null>
  onDelete(): Promise<string | null>
  onClose(): void
}

/** Who is in the group and why, rename, routing, add and remove your Agents, and delete (after a confirmation). */
export function GroupMembersPanel({ detail, agents, qca = null, local = true, iconOf, onRename, onRouting, onWaitSeconds, onAdd, onRemove, onDelete, onClose }: Props) {
  const [name, setName] = useState(detail.name)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const nameOf = agentNamer(detail)
  const members = detail.members
  const agentCount = members.filter((member) => member.kind === "agent").length
  const rows = addableRows(agents, detail)
  const qcaRows = qcaAddableRows(qca ?? [], detail, local)
  const limit = atMemberLimit(detail)
  const routing = detail.routing
  const [policy, setPolicy] = useState<"mention_only" | "facilitator">(routing.policy === "facilitator" ? "facilitator" : "mention_only")
  const [facilitator, setFacilitator] = useState<string>(routing.facilitator === undefined ? "" : routing.facilitator.agentId)
  const run = async (action: () => Promise<string | null>): Promise<void> => {
    setBusy(true); setError(null)
    try { setError(await action()) } finally { setBusy(false) }
  }
  const agentMembers = members.flatMap((member) => (member.kind === "agent" ? [member] : []))
  const chosen = agentMembers.find((member) => member.agent.agentId === facilitator) ?? agentMembers[0]
  const routingChanged = agentCount >= 2 && (policy !== (routing.policy === "facilitator" ? "facilitator" : "mention_only") || (policy === "facilitator" && chosen?.agent.agentId !== routing.facilitator?.agentId))
  return (
    <aside className="group-members card" aria-label="Members" onKeyDown={(event) => { if (event.key === "Escape") onClose() }}>
      <div className="group-members-head">
        <h2>Members</h2>
        <button className="quiet" onClick={onClose} aria-label="Close members">Close</button>
      </div>
      <form className="group-rename" onSubmit={(event) => { event.preventDefault(); if (name.trim() !== "" && name.trim() !== detail.name) void run(() => onRename(name)) }}>
        <label className="field"><span>Name</span><input type="text" value={name} maxLength={120} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
        <button disabled={busy || name.trim() === "" || name.trim() === detail.name}>Rename</button>
      </form>
      <ul className="member-list">
        {members.map((member, index) => member.kind === "agent" ? (
          <li key={`${member.agent.ownerAccountId}/${member.agent.agentId}`} className="member-row">
            <AgentAvatar icon={iconOf(member.agent)} />
            <span className="member-name">{member.name}{member.agentKind === "qca" ? <> <span className="chip qoder-chip">Qoder</span><span className="muted"> — {QCA_LINE}</span></> : <span className="muted"> — your Agent</span>}</span>
            <button className="quiet" disabled={busy} aria-label={`Remove ${member.name}`} onClick={() => void run(() => onRemove(member.agent))}>Remove</button>
          </li>
        ) : (
          <li key={`h${index}`} className="member-row">
            <span className="group-glyph" aria-hidden="true">{member.kind === "you" ? "You" : "·"}</span>
            <span className="member-name">{member.kind === "you" ? youExplanation(detail) : member.name}</span>
          </li>
        ))}
      </ul>
      <h3 className="card-title">Add one of your Agents</h3>
      {limit && <p className="note warn">This group has the most members VoxLoom allows (32).</p>}
      {!limit && rows.length === 0 && qcaRows.length === 0 && <p className="muted">All your Agents on this engine are already here.</p>}
      <ul className="member-list">
        {rows.map((row) => (
          <li key={row.agent.ref} className="member-row">
            <AgentAvatar icon={iconOf(row.target)} />
            <span className="member-name">{row.agent.name}{row.disabled !== null && <span className="muted"> — {row.disabled}</span>}</span>
            <button className="quiet" disabled={busy || limit || row.disabled !== null} aria-label={`Add ${row.agent.name}`} onClick={() => void run(() => onAdd(row.target))}>Add</button>
          </li>
        ))}
      </ul>
      {qcaRows.length > 0 && (
        <>
          <h3 className="card-title">Add a Qoder Cloud Agent</h3>
          <ul className="member-list">
            {qcaRows.map((row) => (
              <li key={row.botId} className="member-row">
                <span className="group-glyph" aria-hidden="true">Q</span>
                <span className="member-name">{row.name} <span className="chip qoder-chip">Qoder</span><span className="muted"> — {row.line}</span>{row.disabled !== null && <span className="muted"> — {engineWords(row.disabled)}</span>}</span>
                <button className="quiet" disabled={busy || limit || row.disabled !== null} aria-label={`Add ${row.name}`} onClick={() => void run(() => onAdd(row.target))}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="card-title">Who answers a message with no @mention</h3>
      {agentCount < 2 ? <p className="muted">{routing.policy === "single" || agentCount === 1 ? "The one Agent answers every message." : "With no Agent, nobody answers."} With two or more Agents you choose here.</p> : (
        <fieldset className="choice-group" disabled={busy}>
          {(["mention_only", "facilitator"] as const).map((value) => (
            <label key={value} className="choice">
              <input type="radio" name="members-routing" checked={policy === value} onChange={() => setPolicy(value)} />
              <span><strong>{ROUTING_LABELS[value].label}</strong><span className="muted"> — {ROUTING_LABELS[value].sentence}</span></span>
            </label>
          ))}
          {policy === "facilitator" && (
            <select aria-label="Agent that answers" value={chosen?.agent.agentId ?? ""} onChange={(event) => setFacilitator(event.target.value)}>
              {agentMembers.map((member) => <option key={member.agent.agentId} value={member.agent.agentId}>{member.name}</option>)}
            </select>
          )}
          <p className="muted">Now: {routingWords(routing, nameOf)}.</p>
          <button disabled={!routingChanged || (policy === "facilitator" && chosen === undefined)} onClick={() => void run(() => onRouting(policy === "facilitator" && chosen !== undefined ? { policy, facilitator: chosen.agent } : { policy: "mention_only" }))}>Save routing</button>
        </fieldset>
      )}
      <h3 className="card-title">When an Agent needs you</h3>
      <label className="field group-wait-setting">
        <span>Wait for me up to</span>
        <select aria-label="Wait for me up to" value={detail.waitSeconds} disabled={busy} onChange={(event) => void run(() => onWaitSeconds(Number(event.target.value)))}>
          {!WAIT_CHOICES.some((choice) => choice.seconds === detail.waitSeconds) && <option value={detail.waitSeconds}>{waitWords(detail.waitSeconds)}</option>}
          {WAIT_CHOICES.map((choice) => <option key={choice.seconds} value={choice.seconds}>{choice.label}</option>)}
        </select>
      </label>
      <p className="muted">A turn that needs your approval or your answer stays open this long. After that it ends and the Agent says so; you can ask again.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      <div className="group-delete">
        {!confirming ? <button className="danger-quiet" disabled={busy} onClick={() => setConfirming(true)}>Delete group…</button> : (
          <div role="alertdialog" aria-label="Delete group" className="note warn">
            <p>{deleteWarning(detail.name)}</p>
            <div className="choices">
              <button className="danger" disabled={busy} onClick={() => void run(onDelete)}>Delete group</button>
              <button disabled={busy} onClick={() => setConfirming(false)}>Keep it</button>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
