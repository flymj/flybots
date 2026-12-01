import { useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { JoinEngineChoice, JoinPreviewView } from "../../shared/group-people.ts"
import { A2A_LINE, ROUTING_LABELS } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { Modal } from "./BundleDialogs.tsx"
import { A2aChip } from "./A2aChip.tsx"

const MB = 1024 * 1024
const sizeWords = (bytes: number): string => (bytes >= 1024 * MB ? `${Math.round(bytes / (1024 * MB))} GB` : `${Math.max(1, Math.round(bytes / MB))} MB`)
const RETENTION: Record<string, string> = { forever: "kept as long as the group exists", "90d": "kept for 90 days", "30d": "kept for 30 days" }
const ROUTING_WORDS: Record<string, string> = { mention_only: "an Agent answers only when it is @mentioned", open: "free conversation: every Agent decides by itself whether to answer a message with no @mention", facilitator: "one Agent answers messages with no @mention", single: "the one Agent answers every message", all: "every Agent answers" }

export interface JoinChoice { botId: string; agents: AgentTarget[]; justMe: boolean }
const keyOf = (agent: AgentTarget): string => `${agent.ownerAccountId}/${agent.agentId}`
export const canJoin = (choice: JoinChoice): boolean => choice.justMe || choice.agents.length > 0

interface CardProps {
  preview: JoinPreviewView
  choice: JoinChoice
  busy: boolean
  error: string | null
  onChoice(choice: JoinChoice): void
  onAccept(): void
  onDecline(): void
  onClose(): void
}

/**
 * The consent card a person reads before joining a group of other people: who invites (with the engine fingerprint to compare out of band),
 * who is already there, what the group does with memory and files, who answers, what "your Agent runs on your model" means, what history
 * they get, and which of their own Agents come along (or none). Nothing is joined by reading it; Accept is the one act.
 */
export function JoinConsentCard({ preview, choice, busy, error, onChoice, onAccept, onDecline, onClose }: CardProps) {
  const engine: JoinEngineChoice | undefined = preview.engines.find((item) => item.botId === choice.botId)
  const g = preview.group
  const toggle = (agent: AgentTarget, on: boolean): void => {
    const others = choice.agents.filter((item) => keyOf(item) !== keyOf(agent))
    onChoice({ ...choice, justMe: false, agents: on ? [...others, agent] : others })
  }
  return (
    <Modal title={`Join “${g.name}”`} busy={busy} onClose={onClose}>
      <div className="join-card">
        <p><strong>{preview.invitedBy.name}</strong> invites you. Their computer's fingerprint is <code>{preview.invitedBy.fingerprint}</code>: check it with them in another way (a call, a message) before you join.</p>
        {preview.note !== null && <p className="muted">“{preview.note}”</p>}
        <h3 className="card-title">Who is there</h3>
        {preview.people.length === 0 ? <p className="muted">{g.peopleCount} {g.peopleCount === 1 ? "person" : "people"} and {g.agentCount} Agent{g.agentCount === 1 ? "" : "s"}.</p> : (
          <ul className="member-list join-people">
            {preview.people.map((person) => (
              <li key={person.handle} className="member-row">
                <span className="member-name"><strong>{person.name}</strong>{person.role === "admin" && <> <span className="chip">admin</span></>}
                  <span className="muted">{person.agents.length === 0 ? " — no Agents" : ` — ${person.agents.map((agent) => agent.name).join(", ")}`}</span></span>
              </li>
            ))}
          </ul>
        )}
        <h3 className="card-title">What the group does</h3>
        <ul className="join-terms">
          <li><strong>Who answers:</strong> {ROUTING_WORDS[g.routing] ?? ROUTING_LABELS.mention_only.sentence}.</li>
          <li><strong>Memory:</strong> {g.memory === "stays_here" ? "what is said here stays in this group: your Agents do not carry it into their long-term memory." : "your Agents may learn from this group and keep what they learn (you can turn that off for each Agent, and forget it later)."}</li>
          <li><strong>Files:</strong> up to {sizeWords(g.files.maxFileBytes)} each, {sizeWords(g.files.quotaBytes)} in all, {RETENTION[g.files.retention] ?? g.files.retention}.</li>
          <li><strong>History:</strong> {g.history === "all" ? "you receive the whole conversation." : "earlier messages are not shared with new members: you see the messages from the moment you join."}</li>
        </ul>
        <p className="note">{preview.standing !== "" ? engineWords(preview.standing) : "Your Agents run on your own model, with your tools and files, when someone mentions them. Only you decide what they may do."} Your Agent will run on your model when mentioned.</p>
        {preview.alreadyMember && <p className="note warn" role="alert">You are already in this group.</p>}
        {preview.engines.length > 1 && (
          <label className="field">
            <span>Join from</span>
            <select aria-label="Join from" value={choice.botId} disabled={busy} onChange={(event) => onChoice({ botId: event.target.value, agents: [], justMe: false })}>
              {preview.engines.map((item) => <option key={item.botId} value={item.botId}>{item.name}</option>)}
            </select>
          </label>
        )}
        <fieldset className="choice-group" disabled={busy}>
          <legend className="card-title">Which of your Agents join</legend>
          {(engine?.myAgents ?? []).length === 0 && <p className="muted">You have no Agent on {engine?.name ?? "this computer"} that can join. You can join as yourself and add Agents later.</p>}
          {(engine?.myAgents ?? []).map((item) => (
            <label key={keyOf(item.agent)} className="choice">
              <input type="checkbox" checked={choice.agents.some((agent) => keyOf(agent) === keyOf(item.agent))} onChange={(event) => toggle(item.agent, event.target.checked)} />
              <span><strong>{item.name}</strong>{item.a2a === true && <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></>}</span>
            </label>
          ))}
          <label className="choice">
            <input type="checkbox" checked={choice.justMe} onChange={(event) => onChoice({ ...choice, justMe: event.target.checked, agents: event.target.checked ? [] : choice.agents })} />
            <span><strong>Just me</strong><span className="muted"> — no Agent now; you can add yours from the members list.</span></span>
          </label>
        </fieldset>
        {error !== null && <p className="note warn" role="alert">{error}</p>}
        <div className="choices">
          <button type="button" className="primary" disabled={busy || preview.alreadyMember || !canJoin(choice)} onClick={onAccept}>Join the group</button>
          <button type="button" disabled={busy} onClick={onDecline}>Decline the invitation</button>
          <button type="button" disabled={busy} onClick={onClose}>Not now</button>
        </div>
      </div>
    </Modal>
  )
}

interface Props { onJoined(botId: string, groupId: string): void; onClose(): void }

/** "Join with an invitation…": the code is read by the main process from the clipboard on a press (or typed), the card is read from the home, and nothing is joined until Accept. */
export function JoinGroupDialog({ onJoined, onClose }: Props) {
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<JoinPreviewView | null>(null)
  const [choice, setChoice] = useState<JoinChoice>({ botId: "", agents: [], justMe: false })
  const [allowPrivate, setAllowPrivate] = useState(false)

  const read = async (source: { mode: "clipboard" } | { mode: "text"; code: string }): Promise<void> => {
    setBusy(true); setError(null)
    const result = await window.flybots.previewGroupInvitation({ source, ...(allowPrivate ? { allowPrivate: true } : {}) })
    setBusy(false)
    if (!result.ok) { setError(engineWords(result.error.message)); return }
    if (result.value.status === "empty") { setError(result.value.reason); return }
    setPreview(result.value.preview)
    setChoice({ botId: result.value.preview.botId, agents: [], justMe: false })
  }
  const accept = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true); setError(null)
    const result = await window.flybots.acceptGroupInvitation({ handle: preview.handle, botId: choice.botId, agents: choice.agents, asHumanOnly: choice.justMe })
    setBusy(false)
    if (!result.ok) { setError(engineWords(result.error.message)); return }
    onJoined(result.value.botId, result.value.groupId)
  }
  const decline = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    const result = await window.flybots.declineGroupInvitation(preview.handle)
    setBusy(false)
    if (!result.ok) setError(engineWords(result.error.message)); else onClose()
  }
  if (preview !== null) {
    return <JoinConsentCard preview={preview} choice={choice} busy={busy} error={error} onChoice={setChoice} onAccept={() => { void accept() }} onDecline={() => { void decline() }} onClose={onClose} />
  }
  return (
    <Modal title="Join with an invitation" busy={busy} onClose={onClose}>
      <p className="muted">Someone invited you to a group of people. Copy the invitation code they sent you, then press the button: Flybots reads it from the clipboard and shows what you would be joining. Nothing is joined until you say so.</p>
      <div className="choices">
        <button type="button" className="primary" disabled={busy} onClick={() => { void read({ mode: "clipboard" }) }}>Read the code from the clipboard</button>
      </div>
      <label className="field">
        <span>Or paste or type the code</span>
        <input autoFocus value={code} placeholder="vxgi1_…" spellCheck={false} autoComplete="off" disabled={busy} onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && code.trim() !== "") void read({ mode: "text", code }) }} />
      </label>
      <label className="toggle"><input type="checkbox" checked={allowPrivate} disabled={busy} onChange={(event) => setAllowPrivate(event.target.checked)} /><span>The address is on a private network and I know whose computer it is</span></label>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      <div className="choices">
        <button type="button" disabled={busy || code.trim() === ""} onClick={() => { void read({ mode: "text", code }) }}>Show the invitation</button>
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  )
}
