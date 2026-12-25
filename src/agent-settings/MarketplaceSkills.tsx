import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { MarketplaceApplyView, MarketplaceEntryView, MarketplaceSearchView } from "../shared/marketplace.ts"
import type { MarketplaceWords } from "./marketplace-words.ts"

export interface MarketplaceSettings {
  search(query: string, refresh: boolean): Promise<MarketplaceSearchView>
  apply(revision: string, packageId: string, entryId: string, enable: boolean, importIntoQca?: boolean): Promise<MarketplaceApplyView>
}

const ENGLISH: MarketplaceWords = {
  title: "Vivarium marketplace", search: "Search marketplace skills", submit: "Search", refresh: "Refresh marketplace",
  busy: "Checking Vivarium and the selected target…",
  searchFailed: "Could not search Vivarium. Try refreshing the marketplace.",
  applyFailed: "Could not confirm the marketplace change. Refresh the Agent before retrying.",
  refreshFailed: "Could not confirm the refreshed Agent state. Refresh before trying another change.",
  none: "No matching Skills. Try a different name or task.",
  report: (text) => text,
  read: (revision, at) => `Vivarium revision ${revision}${at === undefined ? "" : ` · Loaded ${new Date(at).toLocaleString()}`}`,
  about: (entry) => [
    `${entry.packageId} · Marketplace version ${entry.version}`,
    entry.installed === false ? "Version absent from target" : entry.installedVersion === undefined ? "Target version unconfirmed" : `Target installed version ${entry.installedVersion}`,
    ...(entry.enabled === undefined ? [] : [entry.enabled ? "Enabled for this Agent" : "Disabled for this Agent"]),
    ...(entry.upstreamRevision === undefined ? [] : [`Upstream ${entry.upstreamRevision.slice(0, 12)}`]),
  ],
  inPackage: (count) => `Skills in this package (${count})`,
  components: (names) => `Package components ${names.join(", ")}`,
  separator: ", ",
  action: (action) => action,
}

export function MarketplaceSkills({ market, onChanged, autoLoad = true, words = ENGLISH }: { words?: MarketplaceWords; market: MarketplaceSettings; onChanged(): void | Promise<void>; autoLoad?: boolean }) {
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
      if (current.current === request) setError(failure instanceof Error ? failure.message : words.searchFailed)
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
      if (current.current === request) setMessage(words.report(result.message))
    } catch (failure) {
      if (current.current === request) setError(failure instanceof Error ? failure.message : words.applyFailed)
    }
    if (current.current !== request) return
    try {
      const next = await market.search(searchedQuery, false)
      if (current.current !== request) return
      setView(next)
      await onChanged()
    } catch {
      if (current.current === request) setError(previous => previous ?? words.refreshFailed)
    } finally {
      if (current.current === request) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  return <div className="marketplace" aria-busy={busy || undefined}>
    {words.title !== undefined && <h5>{words.title}</h5>}
    <form onSubmit={event => { event.preventDefault(); void search(false) }}>
      <label className="agent-settings-field">
        <span>{words.search}</span>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={200} />
      </label>
      <div className="agent-settings-actions">
        <button type="submit" disabled={busy}>{words.submit}</button>
        <button type="button" disabled={busy} onClick={() => { void search(true) }}>{words.refresh}</button>
      </div>
    </form>
    {busy && <p role="status">{words.busy}</p>}
    {error && <p role="alert" className="agent-settings-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {view?.syncWarning && <p role="status">{words.report(view.syncWarning)}</p>}
    {view?.targetWarning && <p role="status">{words.report(view.targetWarning)}</p>}
    {view && <p className="marketplace-revision">{words.read(view.revision.slice(0, 12), view.readAt)}</p>}
    {view?.entries.length === 0 && <p>{words.none}</p>}
    {view && view.entries.length > 0 && <ul className="agent-settings-items">
      {view.entries.map(entry => <li key={entry.packageId + "/" + entry.entryId}>
        <strong>{entry.entryId}</strong>
        {words.about(entry).map(line => <span key={line}>{line}</span>)}
        {entry.packageEntries && <details><summary>{words.inPackage(entry.packageEntries.length)}</summary>
          <p>{entry.packageEntries.join(words.separator)}</p>
        </details>}
        {entry.description && <p>{entry.description}</p>}
        {entry.components && entry.components.length > 1 && <p>{words.components(entry.components)}</p>}
        {entry.reason && <p>{words.report(entry.reason)}</p>}
        {entry.action && <div className="agent-settings-actions">
          <button type="button" disabled={busy || searchedQuery !== query} onClick={() => { void apply(entry) }}>{words.action(entry.action)}</button>
        </div>}
      </li>)}
    </ul>}
  </div>
}
