import { useEffect, useId, useState } from "react"
import type { useAddModel } from "../hooks/use-add-model.ts"
import { canAdd, DONE_TEXT, listEntries, SECURE_HINT, type AddModelDialog as Dialog } from "../state/add-model.ts"
import { Modal } from "./BundleDialogs.tsx"
import type { ModelFieldSpec, ProviderDiscoveryOutcome } from "../../shared/model.ts"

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
    return <label className="field">{label}<textarea rows={2} value={value} disabled={disabled} placeholder="one per line, or separated by commas (or use Discover below)" onChange={(event) => onChange(event.target.value)} />{hint}</label>
  }
  return <label className="field">{label}<input type="text" name={field.name} autoComplete="off" spellCheck={false} value={value} disabled={disabled} maxLength={field.maxLength === undefined ? undefined : field.maxLength + 20} onChange={(event) => onChange(event.target.value)} />{hint}</label>
}

/** Add a model: the non-secret arguments here, the key in the secure-input window the main process opens next. */
export function AddModelDialogView({ state }: { state: ReturnType<typeof useAddModel> }) {
  const { dialog, dispatch } = state
  const [discovering, setDiscovering] = useState(false)
  const [discovery, setDiscovery] = useState<ProviderDiscoveryOutcome | null>(null)
  const [discoverError, setDiscoverError] = useState<string | null>(null)
  const [discoveryKey, setDiscoveryKey] = useState("")
  const [showDiscoveryKey, setShowDiscoveryKey] = useState(false)
  const discoveryKeyId = useId()

  useEffect(() => {
    setDiscovering(false)
    setDiscovery(null)
    setDiscoverError(null)
    setDiscoveryKey("")
    setShowDiscoveryKey(false)
  }, [dialog?.botId, dialog?.preset, dialog === null])

  if (dialog === null) return null
  const d: Dialog = dialog
  const working = d.phase === "creating" || d.phase === "awaiting_key"
  const baseUrl = (d.values.baseUrl ?? "").trim()
  const apiFormat = (d.values.apiFormat ?? "").trim() || undefined
  const selectedModels = new Set(listEntries(d.values.models ?? ""))

  const discover = async (): Promise<void> => {
    if (baseUrl === "" || discovering) return
    setDiscovering(true); setDiscoverError(null); setDiscovery(null)
    const key = discoveryKey.trim()
    const r = await window.flybots.discoverProviderModels(baseUrl, apiFormat, key === "" ? undefined : key)
    setDiscovering(false)
    if (!r.ok) { setDiscoverError(r.error.message); return }
    setDiscovery(r.value)
    if (r.value.status === "listed" && r.value.models.length > 0 && selectedModels.size === 0) {
      dispatch({ type: "edit", name: "models", value: r.value.models.slice(0, 32).join("\n") })
    }
  }

  const toggleModel = (modelId: string, on: boolean): void => {
    const next = new Set(selectedModels)
    if (on) next.add(modelId)
    else next.delete(modelId)
    dispatch({ type: "edit", name: "models", value: [...next].join("\n") })
  }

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
          {d.preset !== "t-one" && d.phase === "form" && d.fields.some((f) => f.name === "baseUrl") && (
            <>
              <div className="field">
                <label htmlFor={discoveryKeyId}>API key for listing models (optional)</label>
                <div className="secret-input-row">
                  <input id={discoveryKeyId} type={showDiscoveryKey ? "text" : "password"} className={showDiscoveryKey ? "secret-text" : undefined} value={discoveryKey} disabled={discovering} placeholder="Used only to fetch /models below; not saved here" autoComplete="off" spellCheck={false} onChange={(e) => setDiscoveryKey(e.target.value)} />
                  <button type="button" className="quiet secret-toggle" disabled={discovering} aria-pressed={showDiscoveryKey} aria-label={showDiscoveryKey ? "Hide API key" : "Show API key"} onClick={() => setShowDiscoveryKey((v) => !v)}>{showDiscoveryKey ? "Hide" : "Show"}</button>
                </div>
              </div>
              <div className="choices">
                <button type="button" disabled={discovering || baseUrl === ""} onClick={() => { void discover() }}>
                  {discovering ? "Testing & discovering…" : "Discover models & test URL"}
                </button>
              </div>
            </>
          )}
          {discoverError !== null && <p className="note warn" role="alert">{discoverError}</p>}
          {discovery !== null && discovery.status !== "listed" && (
            <p className={`note ${discovery.status === "unreachable" ? "warn" : ""}`} role="status">{discovery.message}</p>
          )}
          {discovery !== null && discovery.status === "listed" && (
            <section className="card" aria-label="Discovered models">
              <p className="card-title">Discovered models ({discovery.models.length})</p>
              <div className="choices">
                <button type="button" className="quiet" onClick={() => dispatch({ type: "edit", name: "models", value: discovery.models.slice(0, 32).join("\n") })}>Select all (up to 32)</button>
                <button type="button" className="quiet" onClick={() => dispatch({ type: "edit", name: "models", value: "" })}>Clear</button>
              </div>
              <div className="choices">
                {discovery.models.map((id) => (
                  <label key={id} className="toggle">
                    <input type="checkbox" checked={selectedModels.has(id)} onChange={(e) => toggleModel(id, e.target.checked)} />
                    <span>{id}</span>
                  </label>
                ))}
              </div>
            </section>
          )}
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
