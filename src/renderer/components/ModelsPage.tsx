import { useCallback, useEffect, useState } from "react"
import { MODEL_LOADING_DETAIL, MODEL_LOADING_TEXT, modelsLoading } from "../state/models-loading.ts"
import type { AppStatus, BotView, LocalModelChoice, ModelChoiceView, ProviderDiscoveryOutcome, ProviderView } from "../../shared/model.ts"

const serviceLabels = { ollama: "Ollama", "lm-studio": "LM Studio" } as const

/** Merge a hand-typed model id into the editor's selection; a blank or already-selected id only clears the box. */
export function withManualModel(models: string[], manual: string): { models: string[]; manual: string } {
  const id = manual.trim()
  if (id === "" || models.includes(id)) return { models, manual: "" }
  return { models: [...models, id], manual: "" }
}

interface Props {
  bot: BotView | null
  status: AppStatus | null
  refreshKey?: number
  onAddModel?: (() => void) | undefined
  onConnectTOne?: (() => void) | undefined
  onModelChanged(): void
}

/** Models configuration page for the selected VoxLoom bot: list models, set default, add provider, connect T-One, or use local models. */
export function ModelsPage({ bot, status, refreshKey = 0, onAddModel, onConnectTOne, onModelChanged }: Props) {
  const [models, setModels] = useState<ModelChoiceView[] | null>(null)
  const [unsupported, setUnsupported] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelChoice[] | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

  const [providers, setProviders] = useState<ProviderView[] | null>(null)
  const [providersRevision, setProvidersRevision] = useState<number | undefined>(undefined)
  const [providersUnsupported, setProvidersUnsupported] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [editing, setEditing] = useState<{
    providerId: string
    label: string
    baseUrl: string
    apiFormat: ProviderView["apiFormat"]
    models: string[]
    discovered: ProviderDiscoveryOutcome | null
    manual: string
  } | null>(null)
  /** The engine says its executor has not read the current model configuration yet. */
  const [executorLoading, setExecutorLoading] = useState(false)
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null)

  const botId = bot?.kind === "voxloom" ? bot.id : null
  const canDiscoverLocal = bot?.id === "voxloom" && status?.sidecar.state === "running" && status.sidecar.bundled !== undefined

  const refresh = useCallback(async (): Promise<ModelChoiceView[] | null> => {
    if (botId === null) return null
    setError(null)
    const [mRes, pRes] = await Promise.all([
      window.flybots.listModels(botId),
      window.flybots.listProviders(botId),
    ])
    let listedModels: ModelChoiceView[] | null = null
    if (!mRes.ok) { setError(`${mRes.error.message} (${mRes.error.code})`); return null }
    if (mRes.value.status === "unsupported") { setUnsupported(mRes.value.reason); setModels([]); listedModels = [] }
    else { setUnsupported(null); setModels(mRes.value.models); listedModels = mRes.value.models }
    setExecutorLoading(modelsLoading(mRes.value))

    if (pRes.ok) {
      if (pRes.value.status === "unsupported") { setProvidersUnsupported(pRes.value.reason); setProviders(null) }
      else { setProvidersUnsupported(null); setProviders(pRes.value.providers); setProvidersRevision(pRes.value.revision) }
    } else {
      setProviders(null)
      setProvidersUnsupported(`${pRes.error.message} (${pRes.error.code})`)
    }
    return listedModels
  }, [botId])

  useEffect(() => { void refresh() }, [refresh, refreshKey])

  const setDefault = async (modelId: string): Promise<void> => {
    if (botId === null) return
    setBusyId(modelId); setError(null); setNotice(null)
    const r = await window.flybots.setDefaultModel(botId, modelId)
    if (!r.ok) { setBusyId(null); setError(`${r.error.message} (${r.error.code})`); return }
    setNotice(r.value.status === "unchanged" ? "That model is already the default." : "Default model updated.")
    // VoxLoom reconciles the tenant's default model asynchronously (usually <= 1-2s); wait briefly so the Default chip flips right away.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const latest = await refresh()
      if (latest === null || latest.some((model) => model.id === modelId && model.isDefault)) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    setBusyId(null)
    onModelChanged()
  }

  const scanLocal = async (): Promise<void> => {
    setLocalBusy(true); setLocalError(null)
    const r = await window.flybots.discoverLocalModels()
    setLocalBusy(false)
    if (!r.ok) { setLocalError(r.error.message); setLocalModels([]); return }
    setLocalModels(r.value)
  }

  const useLocal = async (choice: LocalModelChoice): Promise<void> => {
    setLocalBusy(true); setLocalError(null); setNotice(null)
    const r = await window.flybots.useLocalModel(choice)
    setLocalBusy(false)
    if (!r.ok) { setLocalError(r.error.message); return }
    setNotice(r.value.message)
    await refresh()
    onModelChanged()
  }

  const startEdit = (p: ProviderView): void => {
    setConfirmDeleteId(null)
    setEditing({
      providerId: p.providerId,
      label: p.label,
      baseUrl: p.baseUrl,
      apiFormat: p.apiFormat,
      models: [...p.models],
      discovered: null,
      manual: "",
    })
  }

  const testAndRefreshProvider = async (p: ProviderView): Promise<void> => {
    if (botId === null) return
    setProviderBusyId(p.providerId); setError(null); setNotice(null)
    const r = await window.flybots.discoverStoredProvider(botId, p.providerId)
    setProviderBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "listed") {
      setNotice(`Connection OK for “${p.label}”: found ${r.value.models.length} model(s). Select models below and Save.`)
    }
    setEditing((prev) => ({
      providerId: p.providerId,
      label: prev?.providerId === p.providerId ? prev.label : p.label,
      baseUrl: prev?.providerId === p.providerId ? prev.baseUrl : p.baseUrl,
      apiFormat: prev?.providerId === p.providerId ? prev.apiFormat : p.apiFormat,
      models: prev?.providerId === p.providerId ? prev.models : [...p.models],
      discovered: r.value,
      manual: prev?.providerId === p.providerId ? prev.manual : "",
    }))
  }

  const saveProvider = async (): Promise<void> => {
    if (botId === null || editing === null || editing.models.length === 0) return
    setProviderBusyId(editing.providerId); setError(null); setNotice(null)
    const r = await window.flybots.updateProvider({
      botId,
      providerId: editing.providerId,
      label: editing.label.trim() || editing.providerId,
      baseUrl: editing.baseUrl.trim(),
      apiFormat: editing.apiFormat,
      models: editing.models,
      sharedModels: editing.models,
      ...(providersRevision === undefined ? {} : { revision: providersRevision }),
    })
    setProviderBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setError(r.value.reason); return }
    setProviders(r.value.providers)
    setProvidersRevision(r.value.revision)
    setEditing(null)
    setNotice("Provider updated. VoxLoom reloads the model configuration automatically.")
    await refresh()
    onModelChanged()
  }

  const rotateKey = async (p: ProviderView): Promise<void> => {
    if (botId === null) return
    setProviderBusyId(p.providerId); setError(null); setNotice(null)
    const r = await window.flybots.rotateProviderKey(botId, p.providerId, providersRevision)
    setProviderBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "busy") { setError(r.value.message); return }
    setNotice(`Enter the new API key for “${p.label}” in the secure window.`)
  }

  const deleteProvider = async (providerId: string): Promise<void> => {
    if (botId === null) return
    setProviderBusyId(providerId); setConfirmDeleteId(null); setError(null); setNotice(null)
    const r = await window.flybots.removeProvider(botId, providerId, providersRevision)
    setProviderBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setError(r.value.reason); return }
    setProviders(r.value.providers)
    setProvidersRevision(r.value.revision)
    if (editing?.providerId === providerId) setEditing(null)
    setNotice(`Deleted provider “${providerId}”.`)
    await refresh()
    onModelChanged()
  }

  if (bot === null || bot.kind !== "voxloom") {
    return (
      <div className="page">
        <h1>Models</h1>
        <p className="muted">Select a VoxLoom bot in the left panel to configure its models.</p>
      </div>
    )
  }

  return (
    <div className="page">
      <h1>Models</h1>
      <p className="muted">Models configured in {bot.name}. New Agents and Agents set to Default use the default model.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {executorLoading && <p className="note" role="status" data-models-loading="">{MODEL_LOADING_TEXT} {MODEL_LOADING_DETAIL}</p>}
      {notice !== null && <p className="note" role="status">{notice}</p>}
      {unsupported !== null && <p className="note warn" role="status">{unsupported}</p>}

      <section className="card" aria-label="Configured models">
        <p className="card-title">Available models</p>
        <div className="choices">
          {onAddModel !== undefined && <button className="primary" onClick={onAddModel}>Add model provider…</button>}
          {onConnectTOne !== undefined && <button onClick={onConnectTOne}>Connect T-One…</button>}
          <button onClick={() => { void refresh() }}>Refresh</button>
        </div>
        {models === null && <p className="muted">Loading models…</p>}
        {models !== null && models.length === 0 && unsupported === null && (
          <p className="muted">No models configured yet. Add a model provider or connect T-One above.</p>
        )}
        {models !== null && models.length > 0 && !models.some((model) => model.isDefault) && (
          <p className="note warn" role="status">
            No default model is set yet. Click “Set as default” on a model below so new Agents and Agents following the default use it automatically.
          </p>
        )}
        {models !== null && models.length > 0 && (
          <ul className="bot-list">
            {models.map((model) => (
              <li className="card" key={model.id}>
                <p className="card-title">
                  {model.label}
                  {model.isDefault && <span className="chip">Default</span>}
                </p>
                <p className="muted">{model.id}</p>
                {!model.isDefault && (
                  <div className="choices">
                    <button disabled={busyId !== null} onClick={() => { void setDefault(model.id) }}>
                      {busyId === model.id ? "Setting default…" : "Set as default"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {providersUnsupported !== null && <p className="note" role="status">{providersUnsupported}</p>}
      {providers !== null && providersUnsupported === null && (
        <section className="card" aria-label="Model providers">
          <p className="card-title">Model providers ({providers.length})</p>
          <p className="muted">Refresh and test a provider using its saved API key, choose which models to expose, or delete a provider.</p>
          <p className="muted">A provider whose endpoint cannot list its models still takes them by hand in the editor.</p>
          {providers.length === 0 && <p className="muted">No providers configured yet.</p>}
          {providers.length > 0 && (
            <ul className="bot-list">
              {providers.map((p) => {
                const isEditing = editing?.providerId === p.providerId
                const busy = providerBusyId === p.providerId
                const allCandidateModels = isEditing
                  ? [...new Set([...editing.models, ...(editing.discovered?.status === "listed" ? editing.discovered.models : [])])]
                  : p.models
                return (
                  <li className="card" key={p.providerId}>
                    <p className="card-title">
                      {p.label} <span className="chip">{p.apiFormat}</span>
                      {p.apiKeyConfigured && <span className="chip">Key saved</span>}
                    </p>
                    <p className="muted">{p.providerId} · {p.baseUrl}</p>
                    <p className="muted">Models ({p.models.length}): {p.models.join(", ") || "none"}</p>
                    <div className="choices">
                      <button type="button" disabled={busy} onClick={() => { void testAndRefreshProvider(p) }}>
                        {busy ? "Testing…" : "Refresh & test"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => { if (isEditing) setEditing(null); else startEdit(p) }}>
                        {isEditing ? "Close editor" : "Edit / models"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => { void rotateKey(p) }}>
                        Update API key…
                      </button>
                      {confirmDeleteId === p.providerId ? (
                        <>
                          <button type="button" className="danger" disabled={busy} onClick={() => { void deleteProvider(p.providerId) }}>Confirm delete</button>
                          <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                        </>
                      ) : (
                        <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmDeleteId(p.providerId)}>Delete</button>
                      )}
                    </div>
                    {isEditing && (
                      <div className="form" style={{ marginTop: "10px" }}>
                        <label className="field">
                          <span>Label</span>
                          <input type="text" value={editing.label} disabled={busy} onChange={(e) => setEditing({ ...editing, label: e.target.value })} />
                        </label>
                        <label className="field">
                          <span>Base URL</span>
                          <input type="text" value={editing.baseUrl} disabled={busy} onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })} />
                        </label>
                        <label className="field">
                          <span>API format</span>
                          <select value={editing.apiFormat} disabled={busy} onChange={(e) => setEditing({ ...editing, apiFormat: e.target.value as ProviderView["apiFormat"] })}>
                            <option value="openai">openai</option>
                            <option value="openai-responses">openai-responses</option>
                            <option value="anthropic">anthropic</option>
                          </select>
                        </label>
                        <div className="field">
                          <span>Add a model id by hand</span>
                          <div className="choices">
                            <input aria-label="Model id to add" type="text" value={editing.manual} disabled={busy} placeholder="model id exactly as the provider expects it" onChange={(e) => setEditing({ ...editing, manual: e.target.value })} />
                            <button type="button" disabled={busy || editing.manual.trim() === ""} onClick={() => setEditing({ ...editing, ...withManualModel(editing.models, editing.manual) })}>Add</button>
                          </div>
                          <span className="muted">For endpoints that cannot list their models; the id is stored exactly as typed and Save keeps it.</span>
                        </div>
                        {editing.discovered !== null && editing.discovered.status !== "listed" && (
                          <p className="note warn" role="status">{editing.discovered.message}</p>
                        )}
                        <p className="card-title">Select models ({editing.models.length} selected)</p>
                        <div className="choices">
                          {allCandidateModels.map((id) => {
                            const checked = editing.models.includes(id)
                            return (
                              <label key={id} className="toggle">
                                <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...editing.models, id]
                                    : editing.models.filter((m) => m !== id)
                                  setEditing({ ...editing, models: next })
                                }} />
                                <span>{id}</span>
                              </label>
                            )
                          })}
                        </div>
                        <div className="choices">
                          <button type="button" className="primary" disabled={busy || editing.models.length === 0 || editing.baseUrl.trim() === ""} onClick={() => { void saveProvider() }}>
                            {busy ? "Saving…" : "Save provider"}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {canDiscoverLocal && (
        <section className="card" aria-label="Local models">
          <p className="card-title">Local models (Ollama / LM Studio)</p>
          <p className="muted">Scan for models running locally on this computer and set one as the default.</p>
          <div className="choices">
            <button disabled={localBusy} onClick={() => { void scanLocal() }}>
              {localBusy ? "Scanning…" : localModels === null ? "Scan local models" : "Scan again"}
            </button>
          </div>
          {localError !== null && <p className="note warn" role="alert">{localError}</p>}
          {localModels !== null && localModels.length === 0 && localError === null && (
            <p className="muted">No local models found. Start Ollama or LM Studio with a model loaded, then scan again.</p>
          )}
          {localModels !== null && localModels.length > 0 && (
            <ul className="bot-list">
              {localModels.map((choice) => (
                <li className="card" key={`${choice.service}/${choice.model}`}>
                  <p className="card-title">{choice.model} <span className="chip">{serviceLabels[choice.service]}</span></p>
                  <div className="choices">
                    <button disabled={localBusy} onClick={() => { void useLocal(choice) }}>Use as default</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
