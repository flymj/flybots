import type { useNewAgent } from "../hooks/use-new-agent.ts"
import { AGENT_ICONS, builtinAgentIcon } from "../../shared/agent-icons.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { type AgentHost, canAttach, canCreate, dialogReasoning, halfText, lacksModel, modelLabel, nameProblem, NAME_MAX, NO_MODEL_YET, NO_SKILLS_TEXT, type NewAgentDialog as Dialog, type Problem } from "../state/new-agent.ts"
import { DEFAULT_EFFORT_VALUE, effortOptions, effortValue } from "../state/agent-effort.ts"
import { Modal } from "./BundleDialogs.tsx"

function ProblemView({ problem, onAddModel }: { problem: Problem; onAddModel?: (() => void) | undefined }) {
  return (
    <div className="note warn" role="alert">
      <p>{problem.text}</p>
      {problem.fix?.kind === "add_model" && onAddModel !== undefined && (
        <>
          <div className="choices"><button className="primary" onClick={onAddModel}>Add a model…</button></div>
          {problem.fix.command !== "" && <><p className="muted">Or in a terminal:</p><pre className="command">{problem.fix.command}</pre></>}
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

/**
 * Which model the Agent thinks with: a choice among the models VoxLoom lists (the default one picked), one model shown as a line,
 * or, with none yet, the way to add one. Never a free-text field: only models the owner added can be chosen.
 */
function ModelField({ dialog, onPick, onAddModel }: { dialog: Dialog; onPick(id: string): void; onAddModel?: (() => void) | undefined }) {
  const { models } = dialog
  if (models.status === "loading") return <p className="muted" role="status">Reading your models…</p>
  if (models.status === "unavailable") return <p className="muted">{models.reason}</p>
  if (models.status === "failed") return <p className="note warn" role="alert">{models.text}</p>
  if (lacksModel(models)) {
    return (
      <div className="note warn" role="alert">
        <p>{NO_MODEL_YET}</p>
        {onAddModel !== undefined && <div className="choices"><button className="primary" onClick={onAddModel}>Add a model provider…</button></div>}
      </div>
    )
  }
  if (models.choices.length === 1) return <p className="muted">Model: {modelLabel(models.choices[0]!)}</p>
  const acpChoices = models.choices.filter((choice) => choice.id.startsWith("acp:"))
  const llmChoices = models.choices.filter((choice) => !choice.id.startsWith("acp:"))
  return (
    <label className="field">
      <span>军机处（模型 / ACP CLI）</span>
      <select value={models.selected ?? ""} disabled={dialog.phase !== "form"} onChange={(event) => onPick(event.target.value)}>
        {acpChoices.length > 0 && llmChoices.length > 0 ? (
          <>
            <optgroup label="LLM 模型">
              {llmChoices.map((choice) => <option key={choice.id} value={choice.id}>{modelLabel(choice)}</option>)}
            </optgroup>
            <optgroup label="ACP CLI">
              {acpChoices.map((choice) => <option key={choice.id} value={choice.id}>{modelLabel(choice)}</option>)}
            </optgroup>
          </>
        ) : (
          models.choices.map((choice) => <option key={choice.id} value={choice.id}>{modelLabel(choice)}</option>)
        )}
      </select>
    </label>
  )
}

/** How deeply the new Agent thinks: only when the selected model offers levels; the default is the model's own setting. */
function EffortField({ dialog, onPick }: { dialog: Dialog; onPick(value: string): void }) {
  const reasoning = dialogReasoning(dialog)
  if (reasoning === undefined) return null
  return (
    <label className="field">
      <span>Thinking</span>
      <select value={effortValue(dialog.effort)} disabled={dialog.phase !== "form"} onChange={(event) => onPick(event.target.value)}>
        {effortOptions(reasoning, dialog.effort).map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
      </select>
    </label>
  )
}

/** The app's icons as a grid of buttons; exactly one is picked. Also used by the conversation header to change an Agent's icon. */
export function IconPicker({ value, disabled = false, onPick }: { value: string; disabled?: boolean; onPick(icon: string): void }) {
  const selected = builtinAgentIcon(value, "")
  return (
    <div className="icon-grid" role="radiogroup" aria-label="Icon">
      {AGENT_ICONS.map((icon) => (
        <button key={icon} type="button" role="radio" aria-checked={icon === selected} aria-label={icon.replaceAll("-", " ")} className={`icon-choice ${icon === selected ? "selected" : ""}`} disabled={disabled} onClick={() => onPick(icon)}><AgentAvatar icon={icon} /></button>
      ))}
    </div>
  )
}

/** The New Agent dialog: a name and an icon, nothing else (everything else is settled in conversation). A dialog opened with a skill list still shows it; after Create, the half-created state says plainly what exists and what does not. */
export function NewAgentDialogView({ state, onAddModel, hosts = [], onHost }: { state: ReturnType<typeof useNewAgent>; onAddModel?: () => void; /** The machines an Agent can be created on; the choice is shown when there is more than one. */ hosts?: readonly AgentHost[]; /** Another machine was chosen: the window follows it, so "Add a model" and the new conversation are that machine's. */ onHost?: (botId: string) => void }) {
  const { dialog, dispatch } = state
  if (dialog === null) return null
  const working = dialog.phase === "creating" || dialog.phase === "attaching"
  const half = dialog.phase === "half" || dialog.phase === "attaching"
  const nameError = dialog.name === "" ? null : nameProblem(dialog.name)
  const fresh = (): string => crypto.randomUUID()
  return (
    <Modal title="New Agent" busy={working} onClose={state.close}>
      {half ? (
        <p role="status">{halfText(dialog)}</p>
      ) : (
        <>
          <label className="field">
            <span>Name</span>
            <input autoFocus value={dialog.name} maxLength={NAME_MAX + 20} disabled={dialog.phase !== "form"} aria-invalid={nameError !== null} onChange={(event) => dispatch({ type: "name", value: event.target.value, submission: fresh() })}
              onKeyDown={(event) => { if (event.key === "Enter" && canCreate(dialog)) void state.create() }} />
          </label>
          {nameError !== null && <p className="note warn" role="alert">{nameError}</p>}
          <IconPicker value={builtinAgentIcon(dialog.icon, dialog.name.trim())} disabled={dialog.phase !== "form"} onPick={(icon) => dispatch({ type: "icon", value: icon })} />
          {hosts.length > 1 && (
            <label className="field">
              <span>Runs on</span>
              <select aria-label="Runs on" value={dialog.botId} disabled={dialog.phase !== "form"} onChange={(event) => { const host = hosts.find((candidate) => candidate.id === event.target.value); if (host !== undefined) { state.setHost(host.id, host.canAddModel); onHost?.(host.id) } }}>
                {hosts.map((host) => <option key={host.id} value={host.id} disabled={host.disabledReason !== null && host.id !== dialog.botId}>{host.name}{host.disabledReason === null ? "" : ` (${host.disabledReason})`}</option>)}
              </select>
              <span className="muted">An Agent lives on one machine and works with that machine's files and tools. Your Agents on other machines can still delegate to it.</span>
            </label>
          )}
          <ModelField dialog={dialog} onPick={(id) => dispatch({ type: "model", id, submission: fresh() })} onAddModel={onAddModel} />
          <EffortField dialog={dialog} onPick={(value) => dispatch({ type: "effort", value: value === DEFAULT_EFFORT_VALUE ? null : value, submission: fresh() })} />
          <p className="muted">That is all. What it is for, how it should talk and what it may use are settled by talking to it: its first conversation opens next.</p>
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
