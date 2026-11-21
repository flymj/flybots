import { useEffect, useState } from "react"
import type { QcaCatalog, QcaRegion } from "../../shared/ipc.ts"
import type { BotView } from "../../shared/model.ts"

export function QcaSetupForm({ onConnected, busy, setBusy, suggestedName }: { onConnected(bot: BotView): void | Promise<void>; busy: boolean; setBusy(value: boolean): void; suggestedName?: string }) {
  const [catalog, setCatalog] = useState<(QcaCatalog & { region: QcaRegion }) | null>(null)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState("")
  const [template, setTemplate] = useState("")
  const [identity, setIdentity] = useState("")
  const [environment, setEnvironment] = useState("")
  const [name, setName] = useState(suggestedName ?? "")
  const [region, setRegion] = useState<QcaRegion | "">("")
  const [needsPat, setNeedsPat] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [submission, setSubmission] = useState(() => crypto.randomUUID())
  useEffect(() => {
    let active = true
    setCatalog(null)
    setError("")
    setNeedsPat(false)
    void window.flybots.qcaCatalog(region ? { region } : {}).then(result => {
      if (!active) return
      if (!result.ok) { setNeedsPat(result.error.code === "qca_credential_required"); setError(result.error.message); return }
      setCatalog(result.value)
      setTemplate(suggestedName !== undefined ? "" : result.value.templates[0]?.id ?? "")
      setIdentity(result.value.identities[0]?.id ?? "")
      setEnvironment(result.value.environments[0]?.id ?? "")
    })
    return () => { active = false }
  }, [reload, region, suggestedName])
  useEffect(() => window.flybots.onSecureEnded(ended => {
    if (ended.botId !== "flybots-qca" || (region && ended.changeId !== `qca-pat-${region}`)) return
    setWaiting(false)
    if (ended.status === "applied") setReload(value => value + 1)
    else setError("Qoder authorization was not completed. Open secure input to try again.")
  }), [region])
  const refresh = () => setReload(value => value + 1)
  const options = (rows: QcaCatalog["templates"]) => rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)
  return <form className="form" onSubmit={async event => {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      if (!catalog) return
      const choice = { region: catalog.region }
      const result = await window.flybots.setupQca(template ? { ...choice, template, identity } : { ...choice, identity, name: name.trim(), environment, submission })
      if (result.ok) await onConnected(result.value)
      else { setNeedsPat(result.error.code === "qca_credential_required"); setError(result.error.message) }
    } finally { setBusy(false) }
  }}>
    <label>Qoder region<select disabled={busy || waiting} value={region} onChange={event => { setCatalog(null); setRegion(event.target.value as QcaRegion | ""); setSubmission(crypto.randomUUID()) }}>
      <option value="">{catalog ? `Configured region (${catalog.region === "cn" ? "China" : "Global"})` : "Configured region"}</option><option value="global">Global</option><option value="cn">China</option>
    </select></label>
    {needsPat && <button type="button" disabled={waiting} onClick={async () => {
      setWaiting(true)
      const result = await window.flybots.qcaCredential(region ? { region } : {})
      if (!result.ok || result.value.status === "busy") {
        setWaiting(false)
        setError(result.ok ? "Finish the other secure request and try again." : result.error.message)
      }
    }}>{waiting ? "Waiting for secure input…" : "Open Qoder and enter PAT securely"}</button>}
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
      {suggestedName !== undefined && <p className="muted">After you confirm, Flybots will open this assistant and send a test message.</p>}
      <button type="submit" className="primary" disabled={busy || !identity || (!template && (!name.trim() || !environment))}>{busy ? "Connecting…" : template ? "Connect to Flybots" : "Create and connect"}</button>
    </>}
    {!catalog && !error && <p role="status">Reading your Qoder templates and identities…</p>}
    {error && <p role="alert" className="note warn">{error}</p>}
    {(error || catalog) && <button type="button" disabled={busy || waiting} onClick={refresh}>Reload Qoder catalog</button>}
  </form>
}
