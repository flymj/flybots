import { useEffect, useState } from "react"
import type { QcaCatalog } from "../../shared/ipc.ts"
import type { BotView } from "../../shared/model.ts"

export function QcaSetupForm({ onConnected, busy, setBusy }: { onConnected(bot: BotView): void; busy: boolean; setBusy(value: boolean): void }) {
  const [catalog, setCatalog] = useState<QcaCatalog | null>(null)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState("")
  const [template, setTemplate] = useState("")
  const [identity, setIdentity] = useState("")
  const [environment, setEnvironment] = useState("")
  const [name, setName] = useState("")
  const [submission, setSubmission] = useState(() => crypto.randomUUID())
  useEffect(() => {
    let active = true
    setCatalog(null)
    setError("")
    void window.flybots.qcaCatalog().then(result => {
      if (!active) return
      if (!result.ok) { setError(result.error.message); return }
      setCatalog(result.value)
      setTemplate(result.value.templates[0]?.id ?? "")
      setIdentity(result.value.identities[0]?.id ?? "")
      setEnvironment(result.value.environments[0]?.id ?? "")
    })
    return () => { active = false }
  }, [reload])
  const refresh = () => { setSubmission(crypto.randomUUID()); setReload(value => value + 1) }
  const options = (rows: QcaCatalog["templates"]) => rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)
  return <form className="form" onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      const result = await window.flybots.setupQca(template ? { template, identity } : { identity, name: name.trim(), environment, submission })
      if (result.ok) onConnected(result.value)
      else setError(result.error.message)
    } finally { setBusy(false) }
  }}>
    {catalog && <>
      <label>Qoder template<select disabled={busy} value={template} onChange={event => setTemplate(event.target.value)}>
        {options(catalog.templates)}<option value="">Create a new cloud agent…</option>
      </select></label>
      <label>Run as<select disabled={busy} value={identity} onChange={event => setIdentity(event.target.value)}>{options(catalog.identities)}</select></label>
      {!identity && <p className="note warn">Enable a runtime identity in Qoder and reload.</p>}
      {!template && <>
        <label>Agent name<input disabled={busy} maxLength={80} value={name} onChange={event => { setName(event.target.value); setSubmission(crypto.randomUUID()) }} /></label>
        <label>Cloud environment<select disabled={busy} value={environment} onChange={event => { setEnvironment(event.target.value); setSubmission(crypto.randomUUID()) }}>{options(catalog.environments)}</select></label>
        {!environment && <p className="note warn">Create an environment in Qoder and reload.</p>}
        <p className="muted">Creates a Qoder Forward template using the auto model and enables authenticated A2A access.</p>
      </>}
      <button type="submit" className="primary" disabled={busy || !identity || (!template && (!name.trim() || !environment))}>{busy ? "Connecting…" : template ? "Connect to Flybots" : "Create and connect"}</button>
    </>}
    {!catalog && !error && <p role="status">Reading your Qoder templates and identities…</p>}
    {error && <p role="alert" className="note warn">{error}</p>}
    {(error || catalog) && <button type="button" disabled={busy} onClick={refresh}>Reload Qoder catalog</button>}
  </form>
}
