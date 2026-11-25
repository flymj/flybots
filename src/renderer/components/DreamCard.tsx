import { GATE_WORDS, KIND_WORDS, SHAREABLE_NOTE, SKIPPED_WORDS, STATE_NOTES, STATE_WORDS, dreamHeadline, provenanceText, shareableChoiceOf, type DreamCandidateView, type DreamSectionView } from "../../shared/group-memory.ts"
import { dreamRows, type DreamRow, type DreamState } from "../state/dream.ts"

export interface DreamCardActions {
  decide(input: { decisions: Array<{ candidateId: string; decision: "approve" | "reject" }>; groupPolicy?: "never"; groupId?: string }): void
  toggle(groupId: string): void
  close(): void
  share(entryId: string, shareable: string | null): void
}

interface Props { state: DreamState; agentName: string; actions: DreamCardActions }

const countOf = (n: number): string => (n === 1 ? "1 thing" : `${n} things`)

/** "May be used in groups: No / All my groups / Only <this group>" for one confirmed memory. */
function ShareControl({ candidate, section, value, error, onShare }: { candidate: DreamCandidateView; section: DreamSectionView; value: string | null | undefined; error: string | undefined; onShare(entryId: string, shareable: string | null): void }) {
  if (candidate.entryId === null) return null
  const entryId = candidate.entryId
  const current = value === undefined ? "none" : value === null ? "none" : value === "groups" ? "groups" : "this"
  return (
    <div className="dream-share">
      <label className="field">
        <span>May be used in groups</span>
        <select aria-label={`May be used in groups: ${candidate.text.slice(0, 40)}`} value={current} onChange={(event) => onShare(entryId, event.target.value === "none" ? null : event.target.value === "groups" ? "groups" : `group:${section.groupId}`)}>
          <option value="none">No</option>
          <option value="groups">All my groups</option>
          <option value="this">Only {section.groupName}</option>
        </select>
      </label>
      <p className="muted dream-share-note">{SHAREABLE_NOTE}</p>
      {error !== undefined && <p className="note warn" role="alert">{error}</p>}
    </div>
  )
}

function Candidate({ candidate, section, state, busy, actions }: { candidate: DreamCandidateView; section: DreamSectionView; state: DreamState; busy: boolean; actions: DreamCardActions }) {
  const passed = candidate.gates.filter((gate) => gate.passed).map((gate) => GATE_WORDS[gate.gate])
  const note = state.notes[candidate.candidateId]
  const shared = candidate.entryId === null ? undefined : state.shareable[candidate.entryId]
  const decide = (decision: "approve" | "reject"): void => actions.decide({ decisions: [{ candidateId: candidate.candidateId, decision }] })
  return (
    <li className="dream-candidate" data-candidate={candidate.candidateId} data-state={candidate.state}>
      <p className="dream-text">{candidate.text}</p>
      <p className="muted dream-meta">
        {KIND_WORDS[candidate.kind]}. {provenanceText(candidate.provenance)}{" "}
        <span className={`dream-state dream-state-${candidate.state}`}>{STATE_WORDS[candidate.state][0]!.toUpperCase()}{STATE_WORDS[candidate.state].slice(1)}{candidate.auto && candidate.state === "probation" ? " (added automatically)" : ""}.</span>{" "}
        {STATE_NOTES[candidate.state]}
      </p>
      {passed.length > 0 && <details className="ask-details"><summary>Why it was proposed</summary><p className="muted">Checked: {passed.join("; ")}.</p></details>}
      <span className="ask-actions dream-actions">
        {candidate.state === "proposed" && <><button className="primary" disabled={busy} onClick={() => decide("approve")}>Approve</button><button disabled={busy} onClick={() => decide("reject")}>Reject</button></>}
        {candidate.state === "probation" && <><button className="primary" disabled={busy} onClick={() => decide("approve")}>Confirm now</button><button disabled={busy} onClick={() => decide("reject")}>Withdraw</button></>}
      </span>
      {candidate.state === "confirmed" && <ShareControl candidate={candidate} section={section} value={shared} error={candidate.entryId === null ? undefined : state.shareErrors[candidate.entryId]} onShare={actions.share} />}
      {note !== undefined && <p className="note warn" role="alert">{note}</p>}
    </li>
  )
}

function Group({ row, agentName, state, actions }: { row: DreamRow; agentName: string; state: DreamState; actions: DreamCardActions }) {
  const { section, waiting, settled } = row
  const open = state.expanded.includes(section.groupId)
  const candidates = open ? section.candidates : []
  const decided = waiting.length === 0
  return (
    <div className="dream-group" data-group={section.groupId}>
      <div className="ask-line">
        <span className="ask-summary dream-headline" title={dreamHeadline(section.groupName, agentName, decided ? settled.length : waiting.length)}>
          {decided ? <>You decided on {countOf(settled.length)} from <strong>{section.groupName}</strong></> : <>From <strong>{section.groupName}</strong> {agentName} would like to remember {countOf(waiting.length)}</>}
        </span>
        <span className="ask-actions">
          {!decided && <button className="primary" disabled={state.busy} onClick={() => actions.decide({ decisions: waiting.map((candidate) => ({ candidateId: candidate.candidateId, decision: "approve" as const })) })}>Approve all</button>}
          <button aria-expanded={open} onClick={() => actions.toggle(section.groupId)}>{open ? "Hide" : "Review"}</button>
          {!decided && <button className="quiet" disabled={state.busy} title={`${agentName} will not propose anything from ${section.groupName} again, and what waits is rejected.`} onClick={() => actions.decide({ decisions: [], groupPolicy: "never", groupId: section.groupId })}>Not from this group again</button>}
          {decided && <button className="quiet" onClick={actions.close}>Done</button>}
        </span>
      </div>
      {candidates.length > 0 && (
        <ul className="dream-candidates">
          {candidates.map((candidate) => <Candidate key={candidate.candidateId} candidate={candidate} section={section} state={state} busy={state.busy} actions={actions} />)}
        </ul>
      )}
    </div>
  )
}

/**
 * What an Agent would like to remember from its groups, as ONE compact card docked above the composer (the approval dock's mechanism): per group
 * "From <group> <Agent> would like to remember N things" with Approve all, Review and Not from this group again. Review lists each candidate
 * in words (what, what kind, who said it and how often, where it stands) with its own Approve and Reject. A first approval puts a memory on
 * probation; approving it again confirms it. Groups the Agent did not look at are listed quietly, with the reason. Only the structured report
 * is drawn: nothing here comes from a model's message text.
 */
export function DreamCard({ state, agentName, actions }: Props) {
  const rows = dreamRows(state)
  if (rows.length === 0) return null
  const skipped = state.report?.skipped ?? []
  return (
    <section className="approval-dock dream-dock" aria-label={`What ${agentName} would like to remember from groups`}>
      <div className="ask dream-card" role="group" aria-label="Dream report">
        {rows.map((row) => <Group key={row.section.groupId} row={row} agentName={agentName} state={state} actions={actions} />)}
        {state.error !== null && <p className="note warn" role="alert">{state.error}</p>}
        {skipped.length > 0 && (
          <details className="ask-details dream-skipped">
            <summary>Not looked at ({skipped.length})</summary>
            <ul className="muted">{skipped.map((item) => <li key={item.groupId}>{item.groupName ?? "A group"}: {SKIPPED_WORDS[item.reason]}.</li>)}</ul>
          </details>
        )}
      </div>
    </section>
  )
}
