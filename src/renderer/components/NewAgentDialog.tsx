import type { useNewAgent } from "../hooks/use-new-agent.ts"
import { canAttach, canCreate, halfText, nameProblem, NAME_MAX, NO_SKILLS_TEXT, purposeProblem, PURPOSE_MAX, type NewAgentDialog as Dialog, type Problem } from "../state/new-agent.ts"
import { Modal } from "./BundleDialogs.tsx"

function ProblemView({ problem, onAddModel }: { problem: Problem; onAddModel?: (() => void) | undefined }) {
  return (
    <div className="note warn" role="alert">
      <p>{problem.text}</p>
      {problem.fix?.kind === "add_model" && onAddModel !== undefined && (
        <>
          <div className="choices"><button className="primary" onClick={onAddModel}>Add a model…</button></div>
          <p className="muted">Or in a terminal:</p>
          <pre className="command">{problem.fix.command}</pre>
        </>
      )}
      {problem.fix?.kind === "command" && <pre className="command">{problem.fix.command}</pre>}
    </div>
  )
}

function Skills({ dialog, onTick }: { dialog: Dialog; onTick(name: string, on: boolean): void }) {
  const { skills } = dialog
  const editable = dialog.phase === "form" || dialog.phase === "half"
  if (skills.status === "loading") return <p role="status">Reading your skill library…</p>
  if (skills.status === "unavailable") return skills.reason === "" ? null : <p className="muted">{skills.reason}</p>
  if (skills.status === "failed") return <p className="note warn" role="alert">{skills.text}</p>
  if (skills.rows.length === 0) return <p className="muted">{NO_SKILLS_TEXT}</p>
  return (
    <fieldset className="choice-group" disabled={!editable}>
      <legend className="card-title">Skills from your library</legend>
      {skills.rows.map((row) => (
        <label key={row.name} className="choice">
          <input type="checkbox" checked={row.ticked} onChange={(event) => onTick(row.name, event.target.checked)} />
          <span><strong>{row.name}</strong> <span className="chip">access: {row.level}</span>{row.description === "" ? null : <span className="muted"> — {row.description}</span>}</span>
        </label>
      ))}
      <p className="muted">Skills widen what the Agent can do. Attaching them waits for your approval, which your Create click gives for exactly this list.</p>
    </fieldset>
  )
}

/** The New Agent dialog: name, purpose and the skill list; after Create, the half-created state says plainly what exists and what does not. */
export function NewAgentDialogView({ state, onAddModel }: { state: ReturnType<typeof useNewAgent>; onAddModel?: () => void }) {
  const { dialog, dispatch } = state
  if (dialog === null) return null
  const working = dialog.phase === "creating" || dialog.phase === "attaching"
  const half = dialog.phase === "half" || dialog.phase === "attaching"
  const nameError = dialog.name === "" ? null : nameProblem(dialog.name)
  const purposeError = purposeProblem(dialog.purpose)
  const fresh = (): string => crypto.randomUUID()
  return (
    <Modal title="New Agent" busy={working} onClose={state.close}>
      {half ? (
        <p role="status">{halfText(dialog)}</p>
      ) : (
        <>
          <p className="muted">A new Agent has its own memory and conversations. It is a persona, not a separate account: anything you let it manage, it manages with your rights.</p>
          <label className="field">
            <span>Name</span>
            <input value={dialog.name} maxLength={NAME_MAX + 20} disabled={dialog.phase !== "form"} aria-invalid={nameError !== null} onChange={(event) => dispatch({ type: "name", value: event.target.value, submission: fresh() })} />
          </label>
          {nameError !== null && <p className="note warn" role="alert">{nameError}</p>}
          <label className="field">
            <span>What is it for? (optional, one line)</span>
            <input value={dialog.purpose} maxLength={PURPOSE_MAX + 20} disabled={dialog.phase !== "form"} aria-invalid={purposeError !== null} onChange={(event) => dispatch({ type: "purpose", value: event.target.value, submission: fresh() })} />
          </label>
          {purposeError !== null && <p className="note warn" role="alert">{purposeError}</p>}
        </>
      )}
      <Skills dialog={dialog} onTick={(name, on) => dispatch({ type: "tick", name, on })} />
      {dialog.problem !== null && <ProblemView problem={dialog.problem} onAddModel={onAddModel} />}
      {dialog.note !== null && <p role="status">{dialog.note}</p>}
      {dialog.phase === "creating" && <p role="status">Creating the Agent…</p>}
      {dialog.phase === "attaching" && <p role="status">Attaching the skills…</p>}
      <div className="choices">
        {!half && <button className="primary" disabled={!canCreate(dialog)} onClick={() => { void state.create() }}>{dialog.phase === "creating" ? "Creating…" : "Create"}</button>}
        {half && <button className="primary" disabled={!canAttach(dialog)} onClick={() => { void state.retryAttach() }}>{dialog.phase === "attaching" ? "Attaching…" : dialog.half === "list_changed" ? "Attach skills" : "Retry attaching skills"}</button>}
        {half && <button disabled={working} onClick={state.continueWithout}>Continue without skills</button>}
        {!half && <button disabled={working} onClick={state.close}>Cancel</button>}
      </div>
    </Modal>
  )
}
