import { useEffect, useState } from "react"
import type { AgentModelOption, AgentSessionModelOverride } from "../shared/agent-settings.ts"

export function useQcaModelChoice<Target extends string>(
  target: Target,
  loadModels: ((target: Target) => Promise<AgentModelOption[]>) | undefined,
  initial?: AgentSessionModelOverride,
) {
  const [model, setModel] = useState(initial?.model ?? "")
  const [effort, setEffort] = useState(initial?.effort ?? "")
  const [reload, setReload] = useState(0)
  const [catalog, setCatalog] = useState<{ options: AgentModelOption[] } | { error: string }>()
  const options = catalog && "options" in catalog ? catalog.options : []
  const selected = options.find(option => option.id === model)
  const efforts = selected?.efforts ?? []
  const invalidSelection = model !== "" && (!selected || (effort !== "" && !efforts.some(option => option.id === effort)))

  useEffect(() => {
    if (loadModels === undefined) return
    let active = true
    void loadModels(target).then(
      options => { if (active) setCatalog({ options }) },
      error => {
        if (active) setCatalog({ error: error instanceof Error ? error.message : "Qoder models could not be loaded." })
      },
    )
    return () => { active = false }
  }, [target, loadModels, reload])

  return {
    model, effort, catalog, options, selected, efforts, invalidSelection, setEffort,
    choice: selected ? { model, ...(effort === "" ? {} : { effort }) } : undefined,
    setModel: (value: string) => { setModel(value); setEffort("") },
    reload: () => { setCatalog(undefined); setReload(value => value + 1) },
  }
}

export function QcaModelFields({ selection, defaultLabel, busy }: {
  selection: ReturnType<typeof useQcaModelChoice>
  defaultLabel: string
  busy?: boolean
}) {
  const { model, effort, catalog, options, selected, efforts, invalidSelection, setModel, setEffort, reload } = selection
  return (
    <>
      <label className="qfield">
        <span>Model</span>
        <select value={model} disabled={busy} onChange={event => setModel(event.target.value)}>
          <option value="">{defaultLabel}</option>
          {model && !selected && <option value={model}>{model}</option>}
          {options.filter(option => defaultLabel !== "Auto" || option.id !== "auto" || !!option.efforts?.length).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
      {efforts.length > 0 && (
        <label className="qfield">
          <span>Reasoning effort</span>
          <select value={effort} disabled={busy} onChange={event => setEffort(event.target.value)}>
            <option value="">Model default</option>
            {effort && !efforts.some(option => option.id === effort) && <option value={effort}>{effort}</option>}
            {efforts.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        </label>
      )}
      {catalog === undefined && <p className="qdialog-sub" role="status">Loading Qoder models…</p>}
      {catalog && "error" in catalog && (
        <div>
          <p role="alert">{catalog.error}</p>
          <button type="button" className="qbtn" disabled={busy} onClick={reload}>Reload models</button>
        </div>
      )}
      {catalog && "options" in catalog && options.length === 0 && (
        <p className="qdialog-sub">Qoder lists no model choices. Use {defaultLabel} or check model access in Qoder.</p>
      )}
      {catalog && "options" in catalog && invalidSelection && <p role="alert">Choose a model and reasoning effort that Qoder currently offers.</p>}
      {selected && !invalidSelection && efforts.length === 0 && (
        <p className="qdialog-sub">Qoder lists no adjustable reasoning effort for this model.</p>
      )}
    </>
  )
}
