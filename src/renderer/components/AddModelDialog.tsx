import type { useAddModel } from "../hooks/use-add-model.ts"
import { canAdd, DONE_TEXT, SECURE_HINT, type AddModelDialog as Dialog } from "../state/add-model.ts"
import { Modal } from "./BundleDialogs.tsx"
import type { ModelFieldSpec } from "../../shared/model.ts"

function Field({ field, value, disabled, onChange }: { field: ModelFieldSpec; value: string; disabled: boolean; onChange(value: string): void }) {
  const hint = field.description === "" ? null : <span className="muted field-hint">{field.description}</span>
  const label = <span>{field.label}{field.required ? "" : " (optional)"}</span>
  if (field.kind === "choice") {
    return (
      <label className="field">{label}
        <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {(field.required ? [] : [""]).concat(field.choices ?? []).map((choice) => <option key={choice} value={choice}>{choice === "" ? "(default)" : choice}</option>)}
        </select>
        {hint}
      </label>
    )
  }
  if (field.kind === "list") {
    return <label className="field">{label}<textarea rows={2} value={value} disabled={disabled} placeholder="one per line, or separated by commas" onChange={(event) => onChange(event.target.value)} />{hint}</label>
  }
  return <label className="field">{label}<input type="text" name={field.name} autoComplete="off" spellCheck={false} value={value} disabled={disabled} maxLength={field.maxLength === undefined ? undefined : field.maxLength + 20} onChange={(event) => onChange(event.target.value)} />{hint}</label>
}

/** Add a model: the non-secret arguments here, the key in the secure-input window the main process opens next. */
export function AddModelDialogView({ state }: { state: ReturnType<typeof useAddModel> }) {
  const { dialog, dispatch } = state
  if (dialog === null) return null
  const d: Dialog = dialog
  const working = d.phase === "creating" || d.phase === "awaiting_key"
  return (
    <Modal title={d.preset === "t-one" ? "Connect T-One" : "Add a model"} busy={working} onClose={state.close}>
      {d.phase === "loading" && <p role="status">Asking VoxLoom what it needs…</p>}
      {d.phase === "unsupported" && <p className="note warn" role="alert">{d.notice}</p>}
      {d.phase === "done" && (
        <>
          <p role="status">{DONE_TEXT}</p>
          {d.model !== null && <p className="muted">{d.model.message}</p>}
        </>
      )}
      {(d.phase === "form" || d.phase === "creating" || d.phase === "awaiting_key") && (
        <>
          <p className="muted">{d.preset === "t-one" ? "VoxLoom reads the models available to your T-One key and uses the first chat model as the default." : `Adds a model provider to VoxLoom and shares its models with your Agents. ${SECURE_HINT}`}</p>
          {d.fields.map((field) => <Field key={field.name} field={field} value={d.values[field.name] ?? ""} disabled={d.phase !== "form"} onChange={(value) => dispatch({ type: "edit", name: field.name, value })} />)}
          {d.serverError !== null && <p className="note warn" role="alert">{d.serverError}</p>}
          {d.notice !== null && <p className="note warn" role="alert">{d.notice}</p>}
          {d.phase === "creating" && <p role="status">Preparing the change…</p>}
          {d.phase === "awaiting_key" && <p role="status">Enter the {d.secretLabel} in the window that opened. This dialog continues when you are done.</p>}
        </>
      )}
      <div className="choices">
        {d.phase === "form" && <button className="primary" disabled={!canAdd(d)} onClick={() => { void state.submit() }}>{d.preset === "t-one" ? "Enter T-One API Key…" : "Add model…"}</button>}
        {d.phase === "done" || d.phase === "unsupported" ? <button className="primary" onClick={state.close}>Close</button> : <button disabled={d.phase === "creating"} onClick={state.close}>{d.phase === "awaiting_key" ? "Close (the change keeps waiting)" : "Cancel"}</button>}
      </div>
    </Modal>
  )
}
