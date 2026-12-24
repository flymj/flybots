import { useCallback, useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentControlsState, AgentControlsView, GroupPersonView, PersonPresenceState, PersonRole } from "../../shared/group-people.ts"
import { LINK_CLOSED_WORDS } from "../../shared/group-people.ts"
import { A2A_LINE, type GroupDetailView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { A2aChip } from "./A2aChip.tsx"

export const PERSON_PRESENCE_WORDS: Record<PersonPresenceState, string> = { online: "在线", away: "离开", offline: "离线", unknown: "状态未知" }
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
  if (state === null) return <p className="muted" role="status">正在读取 {agentName} 的设置…</p>
  const c = state.controls
  const d = state.defaults
  const set = (patch: Partial<AgentControlsView>): void => onChange({ ...c, ...patch })
  const budget = (field: "dailyRuns" | "dailyRunsFromOthers", label: string, used: number) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={0} max={10000} inputMode="numeric" aria-label={label} placeholder="不限" value={dailyText(c[field])} disabled={busy}
        onChange={(event) => { const raw = event.target.value.trim(); set({ [field]: raw === "" ? null : Math.max(0, Math.min(10_000, Math.floor(Number(raw)))) } as Partial<AgentControlsView>) }} />
      <span className="muted">今天已用 {used} 次，UTC 0 点重新计算。</span>
    </label>
  )
  return (
    <details className="agent-controls-fold"><summary className="muted">回复方式和每日次数</summary>
    <fieldset className="agent-controls" aria-label={`${agentName} 在这个群里的设置`} disabled={busy}>
      <label className="field">
        <span>回复方式</span>
        <select aria-label="回复方式" value={c.reply} onChange={(event) => set({ reply: event.target.value as AgentControlsView["reply"] })}>
          <option value="automatic">自动回复</option>
          <option value="ask_me">先让我确认</option>
        </select>
        <span className="muted">{c.reply === "ask_me" ? "它写好的回复会先给你看，你同意后别人才看得到。" : "有人 @ 它时直接回答。"}</span>
      </label>
      <label className="toggle"><input type="checkbox" checked={c.muted} onChange={(event) => set({ muted: event.target.checked })} /><span>在这个群里静音</span></label>
      {c.muted && <p className="muted">静音时别人 @ 它也不会回答，不会用你的模型。</p>}
      {budget("dailyRuns", "每天最多次数", state.usedToday.runs)}
      {budget("dailyRunsFromOthers", "其中由别人触发的最多次数", state.usedToday.runsFromOthers)}
      <label className="field">
        <span>别人发的文件</span>
        <select aria-label="别人发的文件" value={c.files} onChange={(event) => set({ files: event.target.value as AgentControlsView["files"] })}>
          <option value="all">都可以读</option>
          <option value="images_only">只读图片</option>
          <option value="none">都不读</option>
        </select>
      </label>
      <p className="muted">它用的是你的模型，所以默认每天最多 {d.dailyRuns ?? "不限"} 次，其中别人触发的最多 {d.dailyRunsFromOthers ?? "不限"} 次。</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
    </fieldset></details>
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
            <span className="member-name"><strong>{person.name}</strong>{person.you && <span className="muted">（我）</span>} <span className={`chip role-chip role-${person.role}`}>{person.role === "admin" ? "管理员" : "成员"}</span><span className="muted"> · {PERSON_PRESENCE_WORDS[person.presence]}</span></span>
            {admin && !person.you && (
              <>
                <button type="button" className="quiet" disabled={busy || blocked !== null} title={blocked ?? undefined} aria-label={person.role === "admin" ? `取消 ${person.name} 的管理员` : `把 ${person.name} 设为管理员`} onClick={() => onRole(person, person.role === "admin" ? "member" : "admin")}>{person.role === "admin" ? "取消管理员" : "设为管理员"}</button>
                <button type="button" className="quiet" disabled={busy || blocked !== null} title={blocked ?? undefined} aria-label={`移出 ${person.name}`} onClick={() => onRemovePerson(person)}>移出…</button>
              </>
            )}
          </div>
          {blocked !== null && admin && !person.you && <p className="muted person-blocked">{blocked}</p>}
          <ul className="member-list person-agents">
            {person.agents.length === 0 && <li className="muted">没有带 Agent</li>}
            {person.agents.map((agent) => (
              <li key={agent.agent.agentId} className="agent-of-person">
                <div className="member-row">
                  <span className="member-name">{agent.name}{agent.qca && <> <span className="chip qoder-chip">Qoder</span></>}{agent.a2a === true && <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></>}{agent.qca && agent.presence !== undefined && <span className="muted"> — {PERSON_PRESENCE_WORDS[agent.presence]}{agent.ownerReachable === false ? `，${person.name} 的电脑没有连上` : ""}</span>}</span>
                  {person.you && <button type="button" className="quiet" disabled={busy} aria-label={`把 ${agent.name} 移出群聊`} onClick={() => onRemoveMine(agent.agent)}>移出</button>}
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
  const blocked = closed !== null ? LINK_CLOSED_WORDS[closed] : detail.place.viaHome ? null : "只能在建群的那台电脑上改成员。"
  return (
    <section className="group-people" aria-label="群里的人">
      <h3 className="card-title">群里的人</h3>
      {closed !== null && <p className="note warn" role="status">{LINK_CLOSED_WORDS[closed]}</p>}
      {people === null && error === null && <p className="muted" role="status">正在读取…</p>}
      {people !== null && (
        <PeopleList people={people} myRole={detail.people.myRole} busy={busy} blocked={blocked}
          onRole={(person, role) => { void run(async () => { const r = await window.flybots.setGroupPersonRole(botId, groupId, person.handle, role); return r.ok ? { ok: true, people: r.value } : { ok: false, message: r.error.message } }) }}
          onRemovePerson={(person) => { void run(async () => { const r = await window.flybots.removeGroupPerson(botId, groupId, person.handle); return r.ok ? { ok: true, people: r.value.people, note: `已移出 ${person.name}。${r.value.note}` } : { ok: false, message: r.error.message } }) }}
          onRemoveMine={(agent) => { void run(async () => { const r = await window.flybots.removeMyGroupAgent(botId, groupId, agent); return r.ok ? { ok: true, people: r.value.people, ...(r.value.state === "pending" ? { note: "建群的电脑连上后，你的 Agent 就会移出。" } : {}) } : { ok: false, message: r.error.message } }) }}
          controlsOf={(agent, name) => (
            <AgentControlsSection agentName={name} state={controls[agent.agentId] ?? null} busy={busy} error={controlErrors[agent.agentId] ?? null}
              onChange={(next) => { void (async () => { setControlErrors((all) => ({ ...all, [agent.agentId]: "" })); const r = await window.flybots.setGroupAgentControls(botId, groupId, agent, next); if (r.ok) setControls((all) => ({ ...all, [agent.agentId]: r.value })); else setControlErrors((all) => ({ ...all, [agent.agentId]: engineWords(r.error.message) })) })() }} />
          )} />
      )}
      {note !== null && <p className="note" role="status">{note}</p>}
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {closed === null && (
        <div className="choices">
          {admin && <button type="button" disabled={busy || !detail.place.viaHome} title={detail.place.viaHome ? undefined : "只能在建群的那台电脑上邀请人。"} onClick={onInvite}>邀请人…</button>}
          <button type="button" className="danger-quiet" disabled={busy} onClick={() => { void run(async () => { const r = await window.flybots.leaveGroup(botId, groupId); if (r.ok) onLeft(); return r.ok ? { ok: true, note: r.value.state === "pending" ? "建群的电脑连上后，你就会退出。" : "你已退出群聊。" } : { ok: false, message: r.error.message } }) }}>退出群聊…</button>
        </div>
      )}
    </section>
  )
}

export const mineOf = (people: readonly GroupPersonView[]): GroupPersonView["agents"] => people.flatMap((person) => (person.you ? person.agents : []))
export const isMineAgent = (people: readonly GroupPersonView[], agent: AgentTarget): boolean => mineOf(people).some((item) => sameAgent(item.agent, agent))
