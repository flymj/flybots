// Qoder must read the Bot back before its first conversation can open.
import { useRef, useState } from "react"
import type { QcaEnvironmentView } from "../shared/qca-environment.ts"
import { QcaModal } from "./AccountPanel.tsx"
import { QcaModelFields, useQcaModelChoice } from "./QcaModelFields.tsx"
import type { QcaGateway } from "./gateway.ts"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"

export function NewBotDialog({ api, loadModels, onClose }: { api: WorkspaceApi; loadModels?: QcaGateway["botModels"]; onClose: () => void }) {
  const { state, createEnvironment } = api
  const selection = useQcaModelChoice(state.region, loadModels)
  const view = state.catalog.view
  const identities = view?.identities ?? []
  const [createdEnvironment, setCreatedEnvironment] = useState<QcaEnvironmentView>()
  const listedEnvironments = view?.environments ?? []
  const environments = createdEnvironment && !listedEnvironments.some(entry => entry.id === createdEnvironment.id)
    ? [...listedEnvironments, createdEnvironment] : listedEnvironments
  const [name, setName] = useState("")
  const [purpose, setPurpose] = useState("")
  const [identityId, setIdentityId] = useState(() => identities[0]?.id ?? "")
  const [environmentId, setEnvironmentId] = useState(() => environments[0]?.id ?? "")
  const [addingEnvironment, setAddingEnvironment] = useState(false)
  const [environmentName, setEnvironmentName] = useState("")
  const [git, setGit] = useState(false)
  const [cursorOrigin, setCursorOrigin] = useState(false)
  const [savingEnvironment, setSavingEnvironment] = useState(false)
  const environmentInFlight = useRef(false)
  const [environmentError, setEnvironmentError] = useState<string>()
  const identity = identities.find(entry => entry.id === identityId) ?? identities[0]
  const environment = environments.find(entry => entry.id === environmentId) ?? environments[0]
  const showEnvironmentEditor = createEnvironment !== undefined
    && (addingEnvironment || (view !== undefined && environments.length === 0))
  const busy = state.newBot.busy || savingEnvironment
  const ready = showEnvironmentEditor ? environmentName.trim() !== "" :
    name.trim() !== "" && purpose.trim() !== "" && identity !== undefined && environment !== undefined && !selection.invalidSelection

  const submit = async () => {
    if (!ready || busy || environmentInFlight.current) return
    if (showEnvironmentEditor && createEnvironment !== undefined) {
      environmentInFlight.current = true
      setSavingEnvironment(true)
      setEnvironmentError(undefined)
      try {
        const created = await createEnvironment({ name: environmentName.trim(), git: git || cursorOrigin, cursorOrigin })
        if (!created) return
        setCreatedEnvironment(created)
        setEnvironmentId(created.id)
        setAddingEnvironment(false)
        setEnvironmentName("")
        setGit(false)
        setCursorOrigin(false)
      } catch (error) {
        setEnvironmentError(error instanceof Error ? error.message : "Qoder could not confirm creation. Refresh the catalog and retry with the same choices.")
      } finally {
        environmentInFlight.current = false
        setSavingEnvironment(false)
      }
      return
    }
    if (identity && environment) {
      api.createBot({
        name: name.trim(), purpose: purpose.trim(), identityId: identity.id, environmentId: environment.id,
        ...(loadModels && selection.choice ? { startingModel: selection.choice } : {}),
      })
    }
  }

  return (
    <QcaModal label="New bot" busy={busy} onClose={onClose}>
      <h2>New bot</h2>
      <p className="qdialog-sub">
        Creates a bot in your {state.region === "global" ? "Global" : "China"} Qoder account and opens its first conversation.
      </p>
      {state.newBot.error !== undefined && <div role="alert">{state.newBot.error}</div>}
      {view && (identities.length === 0 || (createEnvironment === undefined && environments.length === 0)) && (
        <div className="qnotice warn" role="alert">
          <div className="qnotice-body">{identities.length === 0
            ? "Qoder listed no accounts to run a bot with. Check your Qoder connection and refresh."
            : "Qoder listed no environments. Create a cloud environment in Flybots on desktop, then refresh."}</div>
          <button type="button" className="qbtn" onClick={api.refreshCatalog} disabled={busy}>Refresh</button>
        </div>
      )}
      <form onSubmit={event => { event.preventDefault(); void submit() }} style={{ display: "contents" }}>
        <label className="qfield">
          <span>Name</span>
          <input autoFocus={!showEnvironmentEditor} value={name} maxLength={80} placeholder="e.g. Research Scout" disabled={busy} onChange={event => setName(event.target.value)} />
        </label>
        <label className="qfield">
          <span>What should it do?</span>
          <textarea value={purpose} maxLength={512} placeholder="Describe the job this bot handles for you." disabled={busy} onChange={event => setPurpose(event.target.value)} />
        </label>
        <label className="qfield">
          <span>Runs as</span>
          <select value={identity?.id ?? ""} onChange={event => setIdentityId(event.target.value)} disabled={busy || identities.length === 0}>
            {identities.length === 0 && <option value="">No accounts listed</option>}
            {identities.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
        {showEnvironmentEditor ? (
          <>
            <label className="qfield">
              <span>New cloud environment name</span>
              <input autoFocus value={environmentName} maxLength={80} disabled={busy} onChange={event => setEnvironmentName(event.target.value)} />
            </label>
            <fieldset className="qenvironment-tools" disabled={busy}>
              <legend>Preinstall tools for new sandboxes</legend>
              <div><label><input type="checkbox" checked={git || cursorOrigin} disabled={cursorOrigin} onChange={event => setGit(event.target.checked)} /> Git</label></div>
              <div><label><input type="checkbox" checked={cursorOrigin} onChange={event => setCursorOrigin(event.target.checked)} /> Cursor Origin CLI (includes Git)</label></div>
              {cursorOrigin && <p>Qoder runs Cursor’s installer during sandbox setup. Sign in to Origin separately for private repositories.</p>}
            </fieldset>
            <p className="qdialog-sub">Qoder manages cloud networking. For a custom network policy, ask your Qoder administrator which existing environment to select.</p>
            {environmentError && (
              <div className="qnotice warn" role="alert">
                <div className="qnotice-body">{environmentError}</div>
                <button type="button" className="qbtn" onClick={api.refreshCatalog} disabled={busy}>Refresh</button>
              </div>
            )}
            {environments.length > 0 && <button type="button" className="qbtn" disabled={busy} onClick={() => setAddingEnvironment(false)}>Choose an existing environment</button>}
          </>
        ) : (
          <>
            <label className="qfield">
              <span>Environment</span>
              <select autoFocus={createdEnvironment !== undefined} value={environment?.id ?? ""} onChange={event => setEnvironmentId(event.target.value)} disabled={busy || environments.length === 0}>
                {environments.length === 0 && <option value="">No environments listed</option>}
                {environments.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select>
            </label>
            {createEnvironment && <button type="button" className="qbtn" disabled={busy} onClick={() => setAddingEnvironment(true)}>New cloud environment</button>}
            {!createEnvironment && environments.length > 0 && <p className="qdialog-sub">Create additional cloud environments in Flybots on desktop, then refresh.</p>}
          </>
        )}
        {loadModels && !showEnvironmentEditor && (
          <>
            <QcaModelFields selection={selection} defaultLabel="Auto" busy={busy} />
            <p className="qdialog-sub">Sets the template’s starting model for this Bot’s conversations.</p>
          </>
        )}
        <div className="qdialog-actions">
          <button type="button" className="qbtn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="qbtn primary" disabled={!ready || busy}>
            {busy ? "Creating…" : showEnvironmentEditor ? "Create environment" : "Create bot"}
          </button>
        </div>
      </form>
    </QcaModal>
  )
}
