// New bot: a name, what it should do, and the Qoder account and environment it
// runs with. Creation goes through the gateway and opens the first conversation
// only after Qoder reads the new bot back. No Template/Identity jargon.
import { useState } from "react"
import { QcaModal } from "./AccountPanel.tsx"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"

export function NewBotDialog({ api, onClose }: { api: WorkspaceApi; onClose: () => void }) {
  const { state } = api
  const view = state.catalog.view
  const identities = view?.identities ?? []
  const environments = view?.environments ?? []
  const [name, setName] = useState("")
  const [purpose, setPurpose] = useState("")
  const [identityId, setIdentityId] = useState(() => identities[0]?.id ?? "")
  const [environmentId, setEnvironmentId] = useState(() => environments[0]?.id ?? "")
  const identity = identities.find(entry => entry.id === identityId) ?? identities[0]
  const environment = environments.find(entry => entry.id === environmentId) ?? environments[0]
  const busy = state.newBot.busy
  const ready = name.trim() !== "" && purpose.trim() !== "" && identity !== undefined && environment !== undefined
  const submit = () => {
    if (!ready || busy || !identity || !environment) return
    api.createBot({ name: name.trim(), purpose: purpose.trim(), identityId: identity.id, environmentId: environment.id })
  }
  return (
    <QcaModal label="New bot" busy={busy} onClose={onClose}>
      <h2>New bot</h2>
      <p className="qdialog-sub">
        Creates a bot in your {state.region === "global" ? "Global" : "China"} Qoder account and opens its first conversation.
      </p>
      {state.newBot.error !== undefined && <div role="alert">{state.newBot.error}</div>}
      {view && (identities.length === 0 || environments.length === 0) && (
        <div className="qnotice warn" role="alert">
          <div className="qnotice-body">Qoder listed no {identities.length === 0 ? "accounts" : "environments"} to run a bot with. Connect Qoder and refresh.</div>
          <button type="button" className="qbtn" onClick={api.refreshCatalog}>Refresh</button>
        </div>
      )}
      <form
        onSubmit={event => { event.preventDefault(); submit() }}
        style={{ display: "contents" }}
      >
        <label className="qfield">
          <span>Name</span>
          <input autoFocus value={name} maxLength={80} placeholder="e.g. Research Scout" onChange={event => setName(event.target.value)} />
        </label>
        <label className="qfield">
          <span>What should it do?</span>
          <textarea value={purpose} maxLength={512} placeholder="Describe the job this bot handles for you." onChange={event => setPurpose(event.target.value)} />
        </label>
        <label className="qfield">
          <span>Runs as</span>
          <select value={identity?.id ?? ""} onChange={event => setIdentityId(event.target.value)} disabled={identities.length === 0}>
            {identities.length === 0 && <option value="">No accounts listed</option>}
            {identities.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
        <label className="qfield">
          <span>Environment</span>
          <select value={environment?.id ?? ""} onChange={event => setEnvironmentId(event.target.value)} disabled={environments.length === 0}>
            {environments.length === 0 && <option value="">No environments listed</option>}
            {environments.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
        <div className="qdialog-actions">
          <button type="button" className="qbtn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="qbtn primary" disabled={!ready || busy}>{busy ? "Creating…" : "Create bot"}</button>
        </div>
      </form>
    </QcaModal>
  )
}