import { useCallback, useEffect, useState } from "react"
import { MODEL_LOADING_DETAIL, MODEL_LOADING_TEXT, modelsLoading } from "../state/models-loading.ts"
import type { AppStatus, BotView, DeclaredModelCapabilities, ImagegenDefaultView, ImagegenProviderView, ImagegenQuality, LocalModelChoice, ModelChoiceView, ModelContextWindowSource, ProviderDiscoveryOutcome, ProviderView } from "../../shared/model.ts"

const serviceLabels = { ollama: "Ollama", "lm-studio": "LM Studio" } as const
export const CONTEXT_WINDOW_PRESETS = [32_000, 64_000, 128_000, 200_000, 256_000, 272_000, 400_000, 512_000, 1_000_000, 2_000_000] as const

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    const rounded = Number(millions.toFixed(1))
    return `${rounded}M`
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(tokens)
}

export function contextWindowSourceTitle(tokens: number, source?: ModelContextWindowSource): string {
  const exact = `${tokens.toLocaleString("en-US")} tokens`
  switch (source) {
    case "explicit": return `Context window: ${exact} (configured override)`
    case "provider": return `Context window: ${exact} (reported by provider)`
    case "default": return `Context window: ${exact} (model catalog default)`
    case "family_default": return `Context window: ${exact} (inferred from model family)`
    case "fallback": return `Context window: ${exact} (fallback estimate — override in provider editor if larger)`
    default: return `Context window: ${exact}`
  }
}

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
  onAddImagegen?: (() => void) | undefined
  onConnectTOne?: (() => void) | undefined
  onModelChanged(): void
}

/** Models configuration page for the selected VoxLoom bot: list models, set default, add provider, connect T-One, or use local models. */
export function ModelsPage({ bot, status, refreshKey = 0, onAddModel, onAddImagegen, onConnectTOne, onModelChanged }: Props) {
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
    modelCapabilities: DeclaredModelCapabilities
    discovered: ProviderDiscoveryOutcome | null
    manual: string
  } | null>(null)
  /** The engine says its executor has not read the current model configuration yet. */
  const [executorLoading, setExecutorLoading] = useState(false)
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null)

  const [imagegenProviders, setImagegenProviders] = useState<ImagegenProviderView[] | null>(null)
  const [imagegenDefault, setImagegenDefault] = useState<ImagegenDefaultView | null>(null)
  const [imagegenRevision, setImagegenRevision] = useState<number | undefined>(undefined)
  const [imagegenCanManage, setImagegenCanManage] = useState(false)
  const [imagegenUnsupported, setImagegenUnsupported] = useState<string | null>(null)
  const [imagegenBusyId, setImagegenBusyId] = useState<string | null>(null)
  const [confirmDeleteImagegenId, setConfirmDeleteImagegenId] = useState<string | null>(null)
  const [editingImagegen, setEditingImagegen] = useState<{
    providerId: string
    label: string
    baseUrl: string
    models: string[]
    defaultModel: string
    size: string
    quality: ImagegenQuality
    manual: string
  } | null>(null)

  const botId = bot?.kind === "voxloom" ? bot.id : null
  const canDiscoverLocal = bot?.id === "voxloom" && status?.sidecar.state === "running" && status.sidecar.bundled !== undefined

  const refresh = useCallback(async (): Promise<ModelChoiceView[] | null> => {
    if (botId === null) return null
    setError(null)
    const [mRes, pRes, igRes] = await Promise.all([
      window.flybots.listModels(botId),
      window.flybots.listProviders(botId),
      typeof window.flybots.listImagegenProviders === "function" ? window.flybots.listImagegenProviders(botId) : Promise.resolve(null),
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

    if (igRes !== null) {
      if (igRes.ok) {
        if (igRes.value.status === "unsupported") {
          setImagegenUnsupported(igRes.value.reason)
          setImagegenProviders(null)
        } else {
          setImagegenUnsupported(null)
          setImagegenProviders(igRes.value.providers)
          setImagegenDefault(igRes.value.defaultImagegen)
          setImagegenRevision(igRes.value.revision)
          setImagegenCanManage(igRes.value.canManage)
        }
      } else {
        setImagegenProviders(null)
        setImagegenUnsupported(`${igRes.error.message} (${igRes.error.code})`)
      }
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
      modelCapabilities: p.modelCapabilities ? structuredClone(p.modelCapabilities) : {},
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
      modelCapabilities: prev?.providerId === p.providerId ? prev.modelCapabilities : (p.modelCapabilities ? structuredClone(p.modelCapabilities) : {}),
      discovered: r.value,
      manual: prev?.providerId === p.providerId ? prev.manual : "",
    }))
  }

  const saveProvider = async (): Promise<void> => {
    if (botId === null || editing === null || editing.models.length === 0) return
    setProviderBusyId(editing.providerId); setError(null); setNotice(null)
    const filteredCaps: DeclaredModelCapabilities = {}
    for (const modelId of editing.models) {
      const cap = editing.modelCapabilities[modelId]
      if (cap && (cap.imageInput !== undefined || cap.pdfInput !== undefined || cap.contextWindow !== undefined)) {
        filteredCaps[modelId] = {
          ...(cap.imageInput === undefined ? {} : { imageInput: cap.imageInput }),
          ...(cap.pdfInput === undefined ? {} : { pdfInput: cap.pdfInput }),
          ...(cap.contextWindow === undefined ? {} : { contextWindow: cap.contextWindow }),
        }
      }
    }
    const r = await window.flybots.updateProvider({
      botId,
      providerId: editing.providerId,
      label: editing.label.trim() || editing.providerId,
      baseUrl: editing.baseUrl.trim(),
      apiFormat: editing.apiFormat,
      models: editing.models,
      sharedModels: editing.models,
      modelCapabilities: filteredCaps,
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

  const startEditImagegen = (p: ImagegenProviderView): void => {
    setConfirmDeleteImagegenId(null)
    setEditingImagegen({
      providerId: p.providerId,
      label: p.label,
      baseUrl: p.baseUrl ?? "",
      models: [...p.models],
      defaultModel: p.defaultModel,
      size: p.defaults.size,
      quality: p.defaults.quality,
      manual: "",
    })
  }

  const saveImagegenProvider = async (): Promise<void> => {
    if (botId === null || editingImagegen === null || editingImagegen.models.length === 0) return
    setImagegenBusyId(editingImagegen.providerId); setError(null); setNotice(null)
    const r = await window.flybots.updateImagegenProvider({
      botId,
      providerId: editingImagegen.providerId,
      label: editingImagegen.label.trim() || editingImagegen.providerId,
      ...(editingImagegen.baseUrl.trim() === "" ? {} : { baseUrl: editingImagegen.baseUrl.trim() }),
      models: editingImagegen.models,
      defaultModel: editingImagegen.models.includes(editingImagegen.defaultModel) ? editingImagegen.defaultModel : editingImagegen.models[0]!,
      size: editingImagegen.size,
      quality: editingImagegen.quality,
      ...(imagegenRevision === undefined ? {} : { revision: imagegenRevision }),
    })
    setImagegenBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setError(r.value.reason); return }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    setEditingImagegen(null)
    setNotice("生图提供方配置已更新，立即生效。")
  }

  const rotateImagegenKey = async (p: ImagegenProviderView): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(p.providerId); setError(null); setNotice(null)
    const r = await window.flybots.rotateImagegenProviderKey(botId, p.providerId, imagegenRevision)
    setImagegenBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "busy") { setError(r.value.message); return }
    setNotice(`请在弹出的安全窗口中为「${p.label}」输入新的 API 密钥。`)
  }

  const makeDefaultImagegen = async (p: ImagegenProviderView): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(p.providerId); setError(null); setNotice(null)
    const r = await window.flybots.setDefaultImagegen(botId, p.providerId, p.defaultModel)
    setImagegenBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setError(r.value.reason); return }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    setNotice(`已将默认生图设为 ${p.label} (${p.defaultModel})。`)
  }

  const deleteImagegenProvider = async (providerId: string): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(providerId); setConfirmDeleteImagegenId(null); setError(null); setNotice(null)
    const r = await window.flybots.removeImagegenProvider(botId, providerId, imagegenRevision)
    setImagegenBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setError(r.value.reason); return }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    if (editingImagegen?.providerId === providerId) setEditingImagegen(null)
    setNotice(`已删除生图提供方 “${providerId}”。`)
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
        {models !== null && models.length > 0 && models.some((model) => !model.id.startsWith("acp:")) && !models.some((model) => model.isDefault) && (
          <p className="note warn" role="status">
            No default model is set yet. Click “Set as default” on a model below so new Agents and Agents following the default use it automatically.
          </p>
        )}
        {models !== null && models.length > 0 && (
          <ul className="bot-list">
            {models.map((model) => {
              const isAcp = model.id.startsWith("acp:")
              return (
                <li className="card" key={model.id}>
                  <p className="card-title">
                    {model.label}
                    {isAcp && <span className="chip">ACP CLI</span>}
                    {model.isDefault && <span className="chip">Default</span>}
                    {model.contextWindow !== undefined && (
                      <span className="chip" title={contextWindowSourceTitle(model.contextWindow, model.contextWindowSource)}>
                        {formatContextWindow(model.contextWindow)} ctx
                      </span>
                    )}
                    {model.capabilities?.imageInput && <span className="chip">Vision</span>}
                    {model.capabilities?.pdfInput && <span className="chip">PDF</span>}
                  </p>
                  <p className="muted">{model.id}</p>
                  {!isAcp && !model.isDefault && (
                    <div className="choices">
                      <button disabled={busyId !== null} onClick={() => { void setDefault(model.id) }}>
                        {busyId === model.id ? "Setting default…" : "Set as default"}
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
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
                        {editing.models.length > 0 && (
                          <div className="field">
                            <span>Model capabilities &amp; context window (optional overrides)</span>
                            <span className="muted">Leave on Auto to use provider-reported or model-family defaults, or override Vision, PDF input, and context window per model.</span>
                            {editing.models.map((id) => {
                              const cap = editing.modelCapabilities[id] ?? {}
                              const visionVal = cap.imageInput === true ? "on" : cap.imageInput === false ? "off" : "auto"
                              const pdfVal = cap.pdfInput === true ? "on" : cap.pdfInput === false ? "off" : "auto"
                              const ctxVal = cap.contextWindow !== undefined ? String(cap.contextWindow) : "auto"
                              const discoveredCtx = editing.discovered?.status === "listed" ? editing.discovered.contextWindows?.[id] : undefined
                              const catalogCtx = models?.find((m) => m.id === `${p.providerId}.${id}` || m.id === id)?.contextWindow
                              const autoCtxLabel = discoveredCtx !== undefined
                                ? `Auto (provider: ${formatContextWindow(discoveredCtx)})`
                                : catalogCtx !== undefined
                                  ? `Auto (${formatContextWindow(catalogCtx)})`
                                  : "Auto"
                              const ctxChoices = [...new Set([
                                ...CONTEXT_WINDOW_PRESETS,
                                ...(cap.contextWindow === undefined ? [] : [cap.contextWindow]),
                                ...(discoveredCtx === undefined ? [] : [discoveredCtx]),
                              ])].sort((a, b) => a - b)
                              const setCap = (field: "imageInput" | "pdfInput", mode: string) => {
                                const nextCaps: DeclaredModelCapabilities = { ...editing.modelCapabilities }
                                const nextEntry = { ...(nextCaps[id] ?? {}) }
                                if (mode === "on") nextEntry[field] = true
                                else if (mode === "off") nextEntry[field] = false
                                else delete nextEntry[field]
                                if (nextEntry.imageInput === undefined && nextEntry.pdfInput === undefined && nextEntry.contextWindow === undefined) delete nextCaps[id]
                                else nextCaps[id] = nextEntry
                                setEditing({ ...editing, modelCapabilities: nextCaps })
                              }
                              const setContextWindow = (value: string) => {
                                const nextCaps: DeclaredModelCapabilities = { ...editing.modelCapabilities }
                                const nextEntry = { ...(nextCaps[id] ?? {}) }
                                if (value === "auto") {
                                  delete nextEntry.contextWindow
                                } else {
                                  const parsed = Number(value)
                                  if (Number.isSafeInteger(parsed) && parsed > 0) nextEntry.contextWindow = parsed
                                }
                                if (nextEntry.imageInput === undefined && nextEntry.pdfInput === undefined && nextEntry.contextWindow === undefined) delete nextCaps[id]
                                else nextCaps[id] = nextEntry
                                setEditing({ ...editing, modelCapabilities: nextCaps })
                              }
                              return (
                                <div key={id} className="choices" style={{ alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                                  <span className="muted" style={{ flex: 1, minWidth: "120px", overflow: "hidden", textOverflow: "ellipsis" }}>{id}</span>
                                  <label style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                                    <span className="muted">Context</span>
                                    <select aria-label={`${id} context window`} value={ctxVal} disabled={busy} onChange={(e) => setContextWindow(e.target.value)}>
                                      <option value="auto">{autoCtxLabel}</option>
                                      {ctxChoices.map((tokens) => (
                                        <option key={tokens} value={String(tokens)}>{formatContextWindow(tokens)}</option>
                                      ))}
                                    </select>
                                  </label>
                                  <label style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                                    <span className="muted">Vision</span>
                                    <select aria-label={`${id} vision`} value={visionVal} disabled={busy} onChange={(e) => setCap("imageInput", e.target.value)}>
                                      <option value="auto">Auto</option>
                                      <option value="on">On</option>
                                      <option value="off">Off</option>
                                    </select>
                                  </label>
                                  <label style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                                    <span className="muted">PDF</span>
                                    <select aria-label={`${id} pdf`} value={pdfVal} disabled={busy} onChange={(e) => setCap("pdfInput", e.target.value)}>
                                      <option value="auto">Auto</option>
                                      <option value="on">On</option>
                                      <option value="off">Off</option>
                                    </select>
                                  </label>
                                </div>
                              )
                            })}
                          </div>
                        )}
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

      {imagegenUnsupported !== null && <p className="note" role="status">{imagegenUnsupported}</p>}
      {imagegenProviders !== null && imagegenUnsupported === null && (
        <section className="card" aria-label="Image generation">
          <p className="card-title">图像生成 / Image generation ({imagegenProviders.length})</p>
          <p className="muted">配置 OpenAI、阿里云百炼（Bailian）或 Google Gemini / Imagen 生图服务后，Agent 即可在对话中直接生图并内联展示，无需重启。</p>
          {imagegenCanManage && onAddImagegen !== undefined && (
            <div className="choices">
              <button type="button" className="primary" onClick={onAddImagegen}>添加生图提供方…</button>
            </div>
          )}
          {imagegenProviders.length === 0 && (
            <p className="muted">尚未配置生图模型。点击上方「添加生图提供方…」即可配置。</p>
          )}
          {imagegenProviders.length > 0 && (
            <ul className="bot-list">
              {imagegenProviders.map((p) => {
                const isDefault = imagegenDefault?.providerId === p.providerId
                const isEditing = editingImagegen?.providerId === p.providerId
                const busy = imagegenBusyId === p.providerId
                return (
                  <li className="card" key={p.providerId}>
                    <p className="card-title">
                      {p.label} <span className="chip">{p.adapter}</span>
                      {p.apiKeyConfigured && <span className="chip">Key saved</span>}
                      {isDefault && <span className="chip">Default</span>}
                    </p>
                    <p className="muted">{p.providerId}{p.baseUrl ? ` · ${p.baseUrl}` : ""}</p>
                    <p className="muted">默认模型：{p.defaultModel} · 尺寸：{p.defaults.size} · 画质：{p.defaults.quality}</p>
                    <p className="muted">可用模型 ({p.models.length})：{p.models.join(", ")}</p>
                    {imagegenCanManage && (
                      <div className="choices">
                        {!isDefault && (
                          <button type="button" disabled={busy} onClick={() => { void makeDefaultImagegen(p) }}>
                            设为默认
                          </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => { if (isEditing) setEditingImagegen(null); else startEditImagegen(p) }}>
                          {isEditing ? "收起编辑" : "编辑配置"}
                        </button>
                        <button type="button" disabled={busy} onClick={() => { void rotateImagegenKey(p) }}>
                          更新 API 密钥…
                        </button>
                        {confirmDeleteImagegenId === p.providerId ? (
                          <>
                            <button type="button" className="danger" disabled={busy} onClick={() => { void deleteImagegenProvider(p.providerId) }}>确认删除</button>
                            <button type="button" disabled={busy} onClick={() => setConfirmDeleteImagegenId(null)}>取消</button>
                          </>
                        ) : (
                          <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmDeleteImagegenId(p.providerId)}>删除</button>
                        )}
                      </div>
                    )}
                    {isEditing && editingImagegen !== null && (
                      <div className="form" style={{ marginTop: "10px" }}>
                        <label className="field">
                          <span>显示名称</span>
                          <input type="text" value={editingImagegen.label} disabled={busy} onChange={(e) => setEditingImagegen({ ...editingImagegen, label: e.target.value })} />
                        </label>
                        <label className="field">
                          <span>Base URL</span>
                          <input type="text" value={editingImagegen.baseUrl} disabled={busy} spellCheck={false} onChange={(e) => setEditingImagegen({ ...editingImagegen, baseUrl: e.target.value })} />
                        </label>
                        <div className="field">
                          <span>添加生图模型 ID</span>
                          <div className="choices">
                            <input type="text" value={editingImagegen.manual} disabled={busy} placeholder="如 gpt-image-1 / qwen-image-3.0-pro / gemini-2.5-flash-image" onChange={(e) => setEditingImagegen({ ...editingImagegen, manual: e.target.value })} />
                            <button type="button" disabled={busy || editingImagegen.manual.trim() === ""} onClick={() => {
                              const merged = withManualModel(editingImagegen.models, editingImagegen.manual)
                              setEditingImagegen({ ...editingImagegen, ...merged })
                            }}>添加</button>
                          </div>
                        </div>
                        <div className="choices">
                          {editingImagegen.models.map((id) => (
                            <label key={id} className="toggle">
                              <input type="checkbox" checked={true} disabled={busy || editingImagegen.models.length <= 1} onChange={() => {
                                const next = editingImagegen.models.filter((m) => m !== id)
                                setEditingImagegen({ ...editingImagegen, models: next, defaultModel: next.includes(editingImagegen.defaultModel) ? editingImagegen.defaultModel : (next[0] ?? "") })
                              }} />
                              <span>{id}</span>
                            </label>
                          ))}
                        </div>
                        <label className="field">
                          <span>默认模型</span>
                          <select value={editingImagegen.defaultModel} disabled={busy} onChange={(e) => setEditingImagegen({ ...editingImagegen, defaultModel: e.target.value })}>
                            {editingImagegen.models.map((id) => <option key={id} value={id}>{id}</option>)}
                          </select>
                        </label>
                        <div className="choices">
                          <label className="field" style={{ flex: 1 }}>
                            <span>默认尺寸</span>
                            <select value={editingImagegen.size} disabled={busy} onChange={(e) => setEditingImagegen({ ...editingImagegen, size: e.target.value })}>
                              {["1024x1024", "16:9", "9:16", "4:3", "3:4", "2K", "auto"].map((s) => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </label>
                          <label className="field" style={{ flex: 1 }}>
                            <span>默认画质</span>
                            <select value={editingImagegen.quality} disabled={busy} onChange={(e) => setEditingImagegen({ ...editingImagegen, quality: e.target.value as ImagegenQuality })}>
                              <option value="standard">standard</option>
                              <option value="high">high</option>
                              <option value="fast">fast</option>
                              <option value="auto">auto</option>
                            </select>
                          </label>
                        </div>
                        <div className="choices">
                          <button type="button" className="primary" disabled={busy || editingImagegen.models.length === 0} onClick={() => { void saveImagegenProvider() }}>
                            {busy ? "保存中…" : "保存配置"}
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
