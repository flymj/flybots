import { useCallback, useEffect, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import type { LocalModelChoice } from "../../shared/model.ts"
import type { Welcome } from "../state/welcome.ts"

const serviceLabels = { ollama: "Ollama", "lm-studio": "LM Studio" }

function DiscoveredModels({ onEnabled }: { onEnabled(): void }) {
  const [models, setModels] = useState<LocalModelChoice[] | null>(null)
  const [selected, setSelected] = useState("")
  const [applying, setApplying] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [scan, setScan] = useState(0)
  useEffect(() => {
    let active = true
    void window.flybots.discoverLocalModels().then(result => {
      if (!active) return
      setModels(result.ok ? result.value : [])
      if (result.ok && result.value.length === 1) setSelected("0")
      if (!result.ok) setProblem(result.error.message)
    }).catch(() => {
      if (active) {
        setModels([])
        setProblem("Could not scan for local models. Try again or connect a provider.")
      }
    })
    return () => { active = false }
  }, [scan])
  const rescan = useCallback(() => {
    setModels(null)
    setSelected("")
    setProblem(null)
    setScan(value => value + 1)
  }, [])
  const selectedModel = selected === "" ? undefined : models?.[Number(selected)]
  async function useSelectedModel() {
    if (selectedModel === undefined || applying) return
    setApplying(true)
    setProblem(null)
    try {
      const result = await window.flybots.useLocalModel(selectedModel)
      if (!result.ok) setProblem(result.error.message)
      else onEnabled()
    } catch {
      setProblem("Could not finish model setup. Check the VoxLoom status and try again.")
    } finally {
      setApplying(false)
    }
  }
  return <section aria-label="Local models" className="welcome-models">
    <h3><Icon name="monitor" size={17} /> On this computer</h3>
    {models === null && <p role="status">Looking for models in Ollama and LM Studio…</p>}
    {models?.length === 0 && problem === null && <p role="status">No models found. Start Ollama or the LM Studio local server with a model available, then scan again.</p>}
    {models !== null && models.length > 0 && <label className="field">Models found on this computer
      <select value={selected} onChange={event => setSelected(event.target.value)} disabled={applying}>
        <option value="">Choose a model</option>
        {models.map((choice, index) => <option key={`${choice.service}/${choice.model}`} value={index}>{serviceLabels[choice.service]} · {choice.model}</option>)}
      </select>
    </label>}
    {problem !== null && <p className="note warn" role="alert">{problem}</p>}
    {models !== null && <div className="choices">
      {models.length > 0 && <button className="primary" type="button" disabled={selectedModel === undefined || applying} onClick={() => { void useSelectedModel() }}>{applying ? "Setting up…" : "Use this model"}</button>}
      <button className="quiet" type="button" disabled={applying} onClick={rescan}>Scan again</button>
    </div>}
  </section>
}

export function WelcomeCard({ welcome, onAddModel, onConnectTOne, onModelEnabled }: { welcome: Welcome; onAddModel?: (() => void) | undefined; onConnectTOne?: (() => void) | undefined; onModelEnabled(): void }) {
  const button = welcome.addModel && onAddModel !== undefined
  return (
    <section className="card welcome" aria-label={welcome.title}>
      <div className="welcome-symbol"><Icon name="message" size={24} /></div>
      <h2>{welcome.title}</h2>
      <p className="card-text">{welcome.text}</p>
      {(button || onConnectTOne) && <section className="welcome-providers">
        <h3><Icon name="cloud" size={17} /> Model provider</h3>
        <div className="choices">
          {onConnectTOne && <button className="primary" onClick={onConnectTOne}>Connect T-One…</button>}
          {button && <button className={onConnectTOne ? "" : "primary"} onClick={onAddModel}>{welcome.discoverModels ? "Connect a provider manually…" : "Add a model provider…"}</button>}
        </div>
      </section>}
      {welcome.discoverModels && <DiscoveredModels onEnabled={onModelEnabled} />}
      {welcome.command !== null && <details className="welcome-terminal" open={!button}>
        <summary>{button ? "Or add it in a terminal" : "In a terminal"}</summary>
        <pre className="command">{welcome.command}</pre>
      </details>}
    </section>
  )
}
