import { useState } from "react"
import { GROUP_MEMORY_POLICIES, ON_LEAVE_LABELS, ON_LEAVE_SETTINGS, POLICY_LABELS, PROMOTE_LABELS, PROMOTE_NOTES, PROMOTE_SETTINGS, type AgentGroupMemoryView, type ForgetView, type GroupMemoryPolicy, type OnLeaveSetting, type PromoteSetting } from "../../shared/group-memory.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { forgottenText, memoryProblem, type MemoryState } from "../state/group-memory.ts"
import { A2A_NO_MEMORY, sameAgent, type GroupDetailView } from "../../shared/groups.ts"

export interface MemoryActions {
  state: MemoryState
  /** Each answers the error to show, or null when it worked. */
  setPolicy(policy: GroupMemoryPolicy): Promise<string | null>
  setAgent(agent: AgentTarget, patch: { promote?: PromoteSetting; onLeave?: OnLeaveSetting }): Promise<string | null>
  forget(agent: AgentTarget, alsoPromoted: boolean): Promise<{ error: string } | { result: ForgetView }>
}

function AgentMemory({ row, external, busy, blocked, actions, run }: { row: AgentGroupMemoryView; /** An imported A2A Agent: answered by its provider, it keeps no group memory here. */ external: boolean; busy: boolean; blocked: string | null; actions: MemoryActions; run(action: () => Promise<string | null>): Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const [also, setAlso] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const forget = async (): Promise<void> => {
    setWorking(true); setError(null); setDone(null)
    const outcome = await actions.forget(row.agent, also)
    setWorking(false)
    if ("error" in outcome) { setError(outcome.error); return }
    setDone(forgottenText(row.name, outcome.result, also)); setAsking(false); setAlso(false)
  }
  return (
    <div className="memory-agent" data-agent={row.agent.agentId}>
      <p className="memory-agent-name"><strong>{row.name}</strong></p>
      {external && <p className="muted group-a2a-memory" role="status">{A2A_NO_MEMORY}</p>}
      {!external && row.error !== undefined && <p className="note warn" role="status">{row.error}</p>}
      {!external && row.supported && row.error === undefined && (
        <>
          <label className="field">
            <span>What {row.name} learns here goes to its memory</span>
            <select aria-label={`${row.name}: promote`} value={row.promote} disabled={busy} onChange={(event) => void run(() => actions.setAgent(row.agent, { promote: event.target.value as PromoteSetting }))}>
              {PROMOTE_SETTINGS.map((value) => <option key={value} value={value}>{PROMOTE_LABELS[value]}</option>)}
            </select>
          </label>
          <p className="muted memory-note">{PROMOTE_NOTES[row.promote]}</p>
          <label className="field">
            <span>When {row.name} leaves this group, its notes here</span>
            <select aria-label={`${row.name}: on leave`} value={row.onLeave} disabled={busy} onChange={(event) => void run(() => actions.setAgent(row.agent, { onLeave: event.target.value as OnLeaveSetting }))}>
              {ON_LEAVE_SETTINGS.map((value) => <option key={value} value={value}>{ON_LEAVE_LABELS[value]}</option>)}
            </select>
          </label>
          {!asking ? <button className="quiet memory-forget" disabled={busy || working} onClick={() => { setAsking(true); setDone(null) }}>Forget what {row.name} learnt in this group…</button> : (
            <div role="alertdialog" aria-label={`Forget what ${row.name} learnt here`} className="note warn memory-forget-ask">
              <p>This removes {row.name}'s private notes about this group and the things it proposed to remember from it. It cannot be undone.</p>
              <label className="choice">
                <input type="checkbox" checked={also} disabled={working} onChange={(event) => setAlso(event.target.checked)} />
                <span>Also remove what {row.name} already keeps in its memory because of this group</span>
              </label>
              {also && <p className="muted">Flybots asks once more in a system window before it removes those.</p>}
              <div className="choices">
                <button className="danger" disabled={working || blocked !== null} onClick={() => void forget()}>{also ? "Forget everything…" : "Forget"}</button>
                <button disabled={working} onClick={() => { setAsking(false); setAlso(false); setError(null) }}>Not now</button>
              </div>
            </div>
          )}
        </>
      )}
      {done !== null && <p className="muted" role="status">{done}</p>}
      {error !== null && <p className="note warn" role="alert">{error}</p>}
    </div>
  )
}

/**
 * The Memory section of the members panel: whether what is said here may be learnt by members' Agents (the group's own setting, changed at its
 * home), and for each of YOUR Agents in the group what its owner chose: where its learning goes, what happens to its notes when it leaves, and
 * forgetting. Where the engine has no group memory the section says so (in the words of the engine in use) and nothing can be set.
 */
export function GroupMemorySection({ detail, memory, blocked }: { detail: GroupDetailView; memory: MemoryActions; blocked: string | null }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = memoryProblem(detail)
  const { state } = memory
  const policy = state.overview?.policy ?? detail.memory.policy
  const run = async (action: () => Promise<string | null>): Promise<void> => {
    setBusy(true); setError(null)
    try { setError(await action()) } finally { setBusy(false) }
  }
  return (
    <section className="group-memory" aria-label="Memory">
      <h3 className="card-title">Memory</h3>
      {problem !== null ? <p className="note quiet" role="status">{problem}</p> : (
        <>
          <fieldset className="choice-group" disabled={busy || blocked !== null}>
            {GROUP_MEMORY_POLICIES.map((value) => (
              <label key={value} className="choice">
                <input type="radio" name="members-memory-policy" checked={policy === value} onChange={() => void run(() => memory.setPolicy(value))} />
                <span><strong>{POLICY_LABELS[value].label}</strong><span className="muted"> — {POLICY_LABELS[value].sentence}</span></span>
              </label>
            ))}
          </fieldset>
          {blocked !== null && <p className="note warn" role="status">{blocked}. The group's setting waits for that machine.</p>}
          {state.status === "loading" && state.overview === null && <p className="muted" role="status">Reading what your Agents keep…</p>}
          {state.status === "failed" && <p className="note warn" role="alert">{state.error}</p>}
          {state.overview !== null && state.overview.agents.length === 0 && <p className="muted">None of your Agents is in this group, so there is nothing of yours to set here.</p>}
          {state.overview?.agents.map((row) => <AgentMemory key={`${row.agent.ownerAccountId}/${row.agent.agentId}`} row={row} external={detail.members.some((member) => member.kind === "agent" && member.agentKind === "a2a" && sameAgent(member.agent, row.agent))} busy={busy} blocked={null} actions={memory} run={run} />)}
          {state.status === "ready" && state.error !== null && <p className="note warn" role="alert">{state.error}</p>}
          {error !== null && <p className="note warn" role="alert">{error}</p>}
        </>
      )}
    </section>
  )
}
