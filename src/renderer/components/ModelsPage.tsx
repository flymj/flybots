import { useCallback, useEffect, useState } from "react"
import type { AppStatus, BotView, LocalModelChoice, ModelChoiceView } from "../../shared/model.ts"

const serviceLabels = { ollama: "Ollama", "lm-studio": "LM Studio" } as const

interface Props {
  bot: BotView | null
  status: AppStatus | null
  refreshKey?: number
  onAddModel?: (() => void) | undefined
  onConnectTOne?: (() => void) | undefined
  onModelChanged(): void
  onOpenConsole(): void
}

/** Models configuration page for the selected VoxLoom bot: list models, set default, add provider, connect T-One, or use local models. */
export function ModelsPage({ bot, status, refreshKey = 0, onAddModel, onConnectTOne, onModelChanged, onOpenConsole }: Props) {
  const [models, setModels] = useState<ModelChoiceView[] | null>(null)
  const [unsupported, setUnsupported] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelChoice[] | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

  const botId = bot?.kind === "voxloom" ? bot.id : null
  const canDiscoverLocal = bot?.id === "voxloom" && status?.sidecar.state === "running" && status.sidecar.bundled !== undefined

  const refresh = useCallback(async () => {
    if (botId === null) return
    setError(null)
    const r = await window.flybots.listModels(botId)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setUnsupported(r.value.reason); setModels([]); return }
    setUnsupported(null)
    setModels(r.value.models)
  }, [botId])

  useEffect(() => { void refresh() }, [refresh, refreshKey])

  const setDefault = async (modelId: string): Promise<void> => {
    if (botId === null) return
    setBusyId(modelId); setError(null); setNotice(null)
    const r = await window.flybots.setDefaultModel(botId, modelId)
    setBusyId(null)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    setNotice(r.value.status === "unchanged" ? "That model is already the default." : "Default model updated.")
    await refresh()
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
      {notice !== null && <p className="note" role="status">{notice}</p>}
      {unsupported !== null && <p className="note warn" role="status">{unsupported}</p>}

      <section className="card" aria-label="Configured models">
        <p className="card-title">Available models</p>
        <div className="choices">
          {onAddModel !== undefined && <button className="primary" onClick={onAddModel}>Add model provider…</button>}
          {onConnectTOne !== undefined && <button onClick={onConnectTOne}>Connect T-One…</button>}
          <button onClick={() => { void refresh() }}>Refresh</button>
          <button className="quiet" onClick={onOpenConsole}>Open VoxLoom Console</button>
        </div>
        {models === null && <p className="muted">Loading models…</p>}
        {models !== null && models.length === 0 && unsupported === null && (
          <p className="muted">No models configured yet. Add a model provider or connect T-One above.</p>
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
