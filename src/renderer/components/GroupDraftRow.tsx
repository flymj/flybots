import { useCallback, useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { GroupDraftView } from "../../shared/group-people.ts"
import type { AgentTarget } from "../../shared/ipc.ts"

interface RowProps {
  name: string
  draft: GroupDraftView
  busy: boolean
  error: string | null
  onDecide(decision: "approve" | "reject"): void
}

/** A reply of YOUR Agent held for you (`Reply: Ask me first`): the text it drafted, which only you see, and Approve (it is posted as it is) or Reject (the turn ends). */
export function GroupDraftRow({ name, draft, busy, error, onDecide }: RowProps) {
  return (
    <div className="group-wait-item group-draft" data-wait="draft">
      <p className="approval-dock-count muted">{name} drafted a reply</p>
      <blockquote className="group-draft-text">{draft.text}</blockquote>
      <p className="muted">Approving posts it exactly as it is, as {name}. Rejecting ends the turn; nothing is posted.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      <div className="choices">
        <button type="button" className="primary" disabled={busy} onClick={() => onDecide("approve")}>Approve</button>
        <button type="button" disabled={busy} onClick={() => onDecide("reject")}>Reject</button>
      </div>
    </div>
  )
}

interface DockProps {
  rows: ReadonlyArray<{ agent: AgentTarget; name: string; draft: GroupDraftView; busy: boolean; error: string | null }>
  onDecide(agent: AgentTarget, grantSeq: number, decision: "approve" | "reject"): void
}

export function GroupDraftDock({ rows, onDecide }: DockProps) {
  if (rows.length === 0) return null
  return (
    <section className="approval-dock group-wait-dock group-draft-dock" aria-label={`Drafts waiting for you (${rows.length})`}>
      {rows.map((row) => <GroupDraftRow key={`${row.agent.agentId}/${row.draft.grantSeq}`} name={row.name} draft={row.draft} busy={row.busy} error={row.error} onDecide={(decision) => onDecide(row.agent, row.draft.grantSeq, decision)} />)}
    </section>
  )
}

/** The held drafts of my Agents that the timeline says are waiting (`turn.waiting` of kind draft). The text is read from the Agent's own engine, through the main process. */
export function useGroupDrafts(botId: string | null, groupId: string | null, waits: ReadonlyArray<{ agent: AgentTarget; grantSeq: number }>, nameOf: (agent: AgentTarget) => string) {
  const [drafts, setDrafts] = useState<Record<number, GroupDraftView>>({})
  const [busy, setBusy] = useState<Record<number, boolean>>({})
  const [errors, setErrors] = useState<Record<number, string>>({})
  const key = waits.map((wait) => `${wait.agent.agentId}:${wait.grantSeq}`).join(",")
  const read = useCallback(async (): Promise<void> => {
    if (botId === null || groupId === null) return
    const agents = [...new Map(waits.map((wait) => [wait.agent.agentId, wait.agent])).values()]
    const next: Record<number, GroupDraftView> = {}
    for (const agent of agents) {
      const result = await window.flybots.groupDrafts(botId, groupId, agent)
      if (result.ok) for (const draft of result.value) next[draft.grantSeq] = draft
      else for (const wait of waits) if (wait.agent.agentId === agent.agentId) setErrors((all) => ({ ...all, [wait.grantSeq]: engineWords(result.error.message) }))
    }
    setDrafts(next)
  }, [botId, groupId, key])
  useEffect(() => { if (waits.length === 0) setDrafts({}); else void read() }, [read, waits.length])
  const decide = useCallback(async (agent: AgentTarget, grantSeq: number, decision: "approve" | "reject"): Promise<void> => {
    if (botId === null || groupId === null) return
    setBusy((all) => ({ ...all, [grantSeq]: true })); setErrors((all) => ({ ...all, [grantSeq]: "" }))
    const result = await window.flybots.decideGroupDraft(botId, groupId, agent, grantSeq, decision)
    setBusy((all) => ({ ...all, [grantSeq]: false }))
    if (result.ok) setDrafts((all) => { const { [grantSeq]: _gone, ...rest } = all; return rest })
    else { setErrors((all) => ({ ...all, [grantSeq]: engineWords(result.error.message) })); await read() }
  }, [botId, groupId, read])
  const rows = waits.flatMap((wait) => { const draft = drafts[wait.grantSeq]; return draft === undefined ? [] : [{ agent: wait.agent, name: nameOf(wait.agent), draft, busy: busy[wait.grantSeq] === true, error: (errors[wait.grantSeq] ?? "") === "" ? null : errors[wait.grantSeq]! }] })
  return { rows, decide }
}
