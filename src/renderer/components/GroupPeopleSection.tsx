import { useCallback, useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentControlsState, AgentControlsView, GroupPersonView, PersonPresenceState, PersonRole } from "../../shared/group-people.ts"
import { LINK_CLOSED_WORDS } from "../../shared/group-people.ts"
import { A2A_LINE, type GroupDetailView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { A2aChip } from "./A2aChip.tsx"

export const PERSON_PRESENCE_WORDS: Record<PersonPresenceState, string> = { online: "online", away: "away", offline: "offline", unknown: "not reported" }
export function OwnerDot({ state }: { state: PersonPresenceState }) {
  return <span className={`presence presence-${state}`} role="img" aria-label={PERSON_PRESENCE_WORDS[state]} title={PERSON_PRESENCE_WORDS[state]}>●</span>
}

const sameAgent = (a: AgentTarget, b: AgentTarget): boolean => a.ownerAccountId === b.ownerAccountId && a.agentId === b.agentId
const dailyText = (n: number | null): string => (n === null ? "" : String(n))

interface ControlsProps {
  agentName: string
  state: AgentControlsState | null
  busy: boolean
  error: string | null
  onChange(next: AgentControlsView): void
}

/** The owner's controls for ONE of their Agents in this group: reply, mute, daily budgets, files from others, with the multi-person defaults named. */
export function AgentControlsSection({ agentName, state, busy, error, onChange }: ControlsProps) {
  if (state === null) return <p className="muted" role="status">Reading {agentName}'s settings for this group…</p>
  const c = state.controls
  const d = state.defaults
  const set = (patch: Partial<AgentControlsView>): void => onChange({ ...c, ...patch })
  const budget = (field: "dailyRuns" | "dailyRunsFromOthers", label: string, used: number) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={0} max={10000} inputMode="numeric" aria-label={label} placeholder="no limit" value={dailyText(c[field])} disabled={busy}
        onChange={(event) => { const raw = event.target.value.trim(); set({ [field]: raw === "" ? null : Math.max(0, Math.min(10_000, Math.floor(Number(raw)))) } as Partial<AgentControlsView>) }} />
      <span className="muted">Used today: {used}. Starts again each day (UTC).</span>
    </label>
  )
  return (
    <fieldset className="agent-controls" aria-label={`${agentName} in this group`} disabled={busy}>
      <legend className="card-title">{agentName} in this group</legend>
      <label className="field">
        <span>Reply</span>
        <select aria-label="Reply" value={c.reply} onChange={(event) => set({ reply: event.target.value as AgentControlsView["reply"] })}>
          <option value="automatic">Automatically</option>
          <option value="ask_me">Ask me first</option>
        </select>
        <span className="muted">{c.reply === "ask_me" ? "Its reply is held for you: you approve or reject it above the message box. Nobody else sees it before." : "It answers when someone mentions it."}</span>
      </label>
      <label className="toggle"><input type="checkbox" checked={c.muted} onChange={(event) => set({ muted: event.target.checked })} /><span>Mute here</span></label>
      {c.muted && <p className="muted">While muted, a mention ends at once with “muted” and nothing runs on your model.</p>}
      {budget("dailyRuns", "Runs a day", state.usedToday.runs)}
      {budget("dailyRunsFromOthers", "Runs a day from other people's messages", state.usedToday.runsFromOthers)}
      <label className="field">
        <span>Files from others</span>
        <select aria-label="Files from others" value={c.files} onChange={(event) => set({ files: event.target.value as AgentControlsView["files"] })}>
          <option value="all">All files</option>
          <option value="images_only">Images only</option>
          <option value="none">None</option>
        </select>
      </label>
      <p className="muted">In a group with other people the starting values are: up to {d.dailyRuns ?? "unlimited"} runs a day, {d.dailyRunsFromOthers ?? "unlimited"} of them from other people, {d.files === "images_only" ? "images only" : d.files === "none" ? "no files" : "all files"}. They bound what strangers can make your Agent spend on your model; loosen them if you trust the group.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
    </fieldset>
  )
}

interface PeopleProps {
  people: GroupPersonView[]
  myRole: "admin" | "member" | null
  busy: boolean
  /** Why people-management is not possible from here (a member copy, a closed link), or null. */
  blocked: string | null
  onRole(person: GroupPersonView, role: PersonRole): void
  onRemovePerson(person: GroupPersonView): void
  onRemoveMine(agent: AgentTarget): void
  /** The controls of one of YOUR Agents, drawn under it. */
  controlsOf?(agent: AgentTarget, name: string): React.ReactNode
}

/** The members grouped by PERSON: each with their role, a presence dot, "(you)", and their Agents. Admins change roles and remove people. */
export function PeopleList({ people, myRole, busy, blocked, onRole, onRemovePerson, onRemoveMine, controlsOf }: PeopleProps) {
  const admin = myRole === "admin"
  return (
    <ul className="people-list">
      {people.map((person) => (
        <li key={person.handle} className="person" data-person={person.you ? "you" : "other"}>
          <div className="member-row person-head">
            <OwnerDot state={person.presence} />
            <span className="member-name"><strong>{person.name}</strong>{person.you && <span className="muted"> (you)</span>} <span className={`chip role-chip role-${person.role}`}>{person.role === "admin" ? "admin" : "member"}</span><span className="muted"> · {PERSON_PRESENCE_WORDS[person.presence]}</span></span>
            {admin && !person.you && (
              <>
                <button type="button" className="quiet" disabled={busy || blocked !== null} title={blocked ?? undefined} aria-label={person.role === "admin" ? `Make ${person.name} a member` : `Make ${person.name} an admin`} onClick={() => onRole(person, person.role === "admin" ? "member" : "admin")}>{person.role === "admin" ? "Make member" : "Make admin"}</button>
                <button type="button" className="quiet" disabled={busy || blocked !== null} title={blocked ?? undefined} aria-label={`Remove ${person.name}`} onClick={() => onRemovePerson(person)}>Remove…</button>
              </>
            )}
          </div>
          {blocked !== null && admin && !person.you && <p className="muted person-blocked">{blocked}</p>}
          <ul className="member-list person-agents">
            {person.agents.length === 0 && <li className="muted">No Agents here.</li>}
            {person.agents.map((agent) => (
              <li key={agent.agent.agentId} className="agent-of-person">
                <div className="member-row">
                  <span className="member-name">{agent.name}{agent.qca && <> <span className="chip qoder-chip">Qoder</span></>}{agent.a2a === true && <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></>}{agent.qca && agent.presence !== undefined && <span className="muted"> — {PERSON_PRESENCE_WORDS[agent.presence]}{agent.ownerReachable === false ? `; ${person.name}'s computer is not connected` : ""}</span>}</span>
                  {person.you && <button type="button" className="quiet" disabled={busy} aria-label={`Take ${agent.name} out of the group`} onClick={() => onRemoveMine(agent.agent)}>Remove</button>}
                </div>
                {person.you && controlsOf?.(agent.agent, agent.name)}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

interface SectionProps {
  detail: GroupDetailView
  /** The engine of this computer holds groupInvitations: invitations and the rest are offered. */
  supported: boolean
  onInvite(): void
  onLeft(): void
}

/** People of a group with other people (members panel): who is there, roles, leaving, the invitation entry point, and the controls of each of your Agents. */
export function GroupPeopleSection({ detail, supported, onInvite, onLeft }: SectionProps) {
  const [people, setPeople] = useState<GroupPersonView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [controls, setControls] = useState<Record<string, AgentControlsState>>({})
  const [controlErrors, setControlErrors] = useState<Record<string, string>>({})
  const botId = detail.botId
  const groupId = detail.groupId
  const closed = detail.people.closed
  const memberKey = detail.members.map((member) => member.kind === "agent" ? member.agent.agentId : member.kind).join(",") + detail.people.myRole
  const load = useCallback(async (): Promise<void> => {
    const result = await window.flybots.groupPeople(botId, groupId)
    if (result.ok) { setPeople(result.value); setError(null) } else setError(engineWords(result.error.message))
  }, [botId, groupId])
  useEffect(() => { if (supported) void load() }, [supported, load, memberKey])
  const mine = (people ?? []).flatMap((person) => (person.you ? person.agents : []))
  const mineKey = mine.map((agent) => agent.agent.agentId).join(",")
  useEffect(() => {
    if (!supported || closed !== null) return
    for (const agent of mine) {
      void window.flybots.groupAgentControls(botId, groupId, agent.agent).then((result) => {
        if (result.ok) setControls((all) => ({ ...all, [agent.agent.agentId]: result.value }))
        else setControlErrors((all) => ({ ...all, [agent.agent.agentId]: engineWords(result.error.message) }))
      })
    }
  }, [supported, closed, botId, groupId, mineKey])
  if (!supported) return <p className="muted people-unsupported">{engineWords("This VoxLoom is too old to hold groups with other people. Update it (voxloom update) to invite people or join a group.")}</p>
  const run = async (action: () => Promise<{ ok: true; people?: GroupPersonView[]; note?: string } | { ok: false; message: string }>): Promise<void> => {
    setBusy(true); setError(null); setNote(null)
    const outcome = await action()
    setBusy(false)
    if (!outcome.ok) { setError(engineWords(outcome.message)); return }
    if (outcome.people !== undefined) setPeople(outcome.people)
    if (outcome.note !== undefined) setNote(outcome.note)
  }
  const admin = detail.people.myRole === "admin"
  const blocked = closed !== null ? LINK_CLOSED_WORDS[closed] : detail.place.viaHome ? null : "This computer holds only a copy of the group. Changes to people are made on the group's home."
  return (
    <section className="group-people" aria-label="People">
      <h3 className="card-title">People</h3>
      {closed !== null && <p className="note warn" role="status">{LINK_CLOSED_WORDS[closed]}</p>}
      {people === null && error === null && <p className="muted" role="status">Reading the people…</p>}
      {people !== null && (
        <PeopleList people={people} myRole={detail.people.myRole} busy={busy} blocked={blocked}
          onRole={(person, role) => { void run(async () => { const r = await window.flybots.setGroupPersonRole(botId, groupId, person.handle, role); return r.ok ? { ok: true, people: r.value } : { ok: false, message: r.error.message } }) }}
          onRemovePerson={(person) => { void run(async () => { const r = await window.flybots.removeGroupPerson(botId, groupId, person.handle); return r.ok ? { ok: true, people: r.value.people, note: `${person.name} was removed. ${r.value.note}` } : { ok: false, message: r.error.message } }) }}
          onRemoveMine={(agent) => { void run(async () => { const r = await window.flybots.removeMyGroupAgent(botId, groupId, agent); return r.ok ? { ok: true, people: r.value.people, ...(r.value.state === "pending" ? { note: "Taking your Agent out is waiting for the group's home." } : {}) } : { ok: false, message: r.error.message } }) }}
          controlsOf={(agent, name) => (
            <AgentControlsSection agentName={name} state={controls[agent.agentId] ?? null} busy={busy} error={controlErrors[agent.agentId] ?? null}
              onChange={(next) => { void (async () => { setControlErrors((all) => ({ ...all, [agent.agentId]: "" })); const r = await window.flybots.setGroupAgentControls(botId, groupId, agent, next); if (r.ok) setControls((all) => ({ ...all, [agent.agentId]: r.value })); else setControlErrors((all) => ({ ...all, [agent.agentId]: engineWords(r.error.message) })) })() }} />
          )} />
      )}
      {note !== null && <p className="note" role="status">{note}</p>}
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {closed === null && (
        <div className="choices">
          {admin && <button type="button" disabled={busy || !detail.place.viaHome} title={detail.place.viaHome ? undefined : "Only the group's home can invite people."} onClick={onInvite}>Invite someone…</button>}
          <button type="button" className="danger-quiet" disabled={busy} onClick={() => { void run(async () => { const r = await window.flybots.leaveGroup(botId, groupId); if (r.ok) onLeft(); return r.ok ? { ok: true, note: r.value.state === "pending" ? "Leaving is waiting for the group's home to log it." : "You left the group." } : { ok: false, message: r.error.message } }) }}>Leave group…</button>
        </div>
      )}
    </section>
  )
}

export const mineOf = (people: readonly GroupPersonView[]): GroupPersonView["agents"] => people.flatMap((person) => (person.you ? person.agents : []))
export const isMineAgent = (people: readonly GroupPersonView[], agent: AgentTarget): boolean => mineOf(people).some((item) => sameAgent(item.agent, agent))
