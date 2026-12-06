import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { MarketplaceApplyView, MarketplaceEntryView, MarketplaceSearchView } from "../shared/marketplace.ts"

export interface MarketplaceSettings {
  search(query: string, refresh: boolean): Promise<MarketplaceSearchView>
  apply(revision: string, packageId: string, entryId: string, enable: boolean, importIntoQca?: boolean): Promise<MarketplaceApplyView>
}

export function MarketplaceSkills({ market, onChanged, autoLoad = true }: { market: MarketplaceSettings; onChanged(): void | Promise<void>; autoLoad?: boolean }) {
  const [query, setQuery] = useState("")
  const [view, setView] = useState<MarketplaceSearchView | null>(null)
  const [searchedQuery, setSearchedQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const current = useRef(0)
  const pending = useRef(false)
  const loadedOnce = useRef(false)
  useLayoutEffect(() => () => { current.current++ }, [])

  useEffect(() => {
    if (!autoLoad || loadedOnce.current) return
    loadedOnce.current = true
    void search(false)
  }, [autoLoad])

  async function search(refresh: boolean) {
    if (pending.current) return
    const request = ++current.current
    pending.current = true
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await market.search(query, refresh)
      if (current.current !== request) return
      setView(result)
      setSearchedQuery(query)
    } catch (failure) {
      if (current.current === request) setError(failure instanceof Error ? failure.message : "Could not search Vivarium. Try refreshing the marketplace.")
    } finally {
      if (current.current === request) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  async function apply(entry: MarketplaceEntryView) {
    if (pending.current || view === null) return
    const request = ++current.current
    pending.current = true
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await market.apply(view.revision, entry.packageId, entry.entryId, entry.action !== "Update package", entry.action === "Import to Qoder and enable")
      if (current.current === request) setMessage(result.message)
    } catch (failure) {
      if (current.current === request) setError(failure instanceof Error ? failure.message : "Could not confirm the marketplace change. Refresh the Agent before retrying.")
    }
    if (current.current !== request) return
    try {
      const next = await market.search(searchedQuery, false)
      if (current.current !== request) return
      setView(next)
      await onChanged()
    } catch {
      if (current.current === request) setError(previous => previous ?? "Could not confirm the refreshed Agent state. Refresh before trying another change.")
    } finally {
      if (current.current === request) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  return <div aria-busy={busy || undefined}>
    <h5>Vivarium marketplace</h5>
    <form onSubmit={event => { event.preventDefault(); void search(false) }}>
      <label className="agent-settings-field">
        <span>Search marketplace skills</span>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={200} />
      </label>
      <div className="agent-settings-actions">
        <button type="submit" disabled={busy}>Search</button>
        <button type="button" disabled={busy} onClick={() => { void search(true) }}>Refresh marketplace</button>
      </div>
    </form>
    {busy && <p role="status">Checking Vivarium and the selected target…</p>}
    {error && <p role="alert" className="agent-settings-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {view?.syncWarning && <p role="status">{view.syncWarning}</p>}
    {view?.targetWarning && <p role="status">{view.targetWarning}</p>}
    {view && <p>Vivarium revision <code>{view.revision.slice(0, 12)}</code>{view.readAt && ` · Loaded ${new Date(view.readAt).toLocaleString()}`}</p>}
    {view?.entries.length === 0 && <p>No matching Skills. Try a different name or task.</p>}
    {view && view.entries.length > 0 && <ul className="agent-settings-items">
      {view.entries.map(entry => <li key={entry.packageId + "/" + entry.entryId}>
        <strong>{entry.entryId}</strong>
        <span>{entry.packageId} · Marketplace version {entry.version}</span>
        <span>{entry.installed === false ? "Version absent from target" : entry.installedVersion === undefined ? "Target version unconfirmed" : `Target installed version ${entry.installedVersion}`}</span>
        {entry.enabled !== undefined && <span>{entry.enabled ? "Enabled for this Agent" : "Disabled for this Agent"}</span>}
        {entry.upstreamRevision && <span>Upstream <code>{entry.upstreamRevision.slice(0, 12)}</code></span>}
        {entry.packageEntries && <details><summary>Skills in this package ({entry.packageEntries.length})</summary>
          <p>{entry.packageEntries.join(", ")}</p>
        </details>}
        {entry.description && <p>{entry.description}</p>}
        {entry.components && entry.components.length > 1 && <p>Package components {entry.components.join(", ")}</p>}
        {entry.reason && <p>{entry.reason}</p>}
        {entry.action && <div className="agent-settings-actions">
          <button type="button" disabled={busy || searchedQuery !== query} onClick={() => { void apply(entry) }}>{entry.action}</button>
        </div>}
      </li>)}
    </ul>}
  </div>
}
