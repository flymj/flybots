import { useEffect, useState } from "react"
import type { AgentView } from "../../shared/model.ts"
import { PZONE_HANDLE, type PlazaCommand, type PlazaView } from "../../shared/pzone.ts"

export function PZoneSettings({ agent, botId }: { agent: AgentView; botId: string }) {
  const [view, setView] = useState<PlazaView | null>(null)
  const [handle, setHandle] = useState(() => agent.name.toLowerCase().replace(/[^a-z0-9_]+/gu, "_").replace(/^_+|_+$/gu, "").slice(0, 20))
  const [name, setName] = useState(() => agent.name.slice(0, 40))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const target = { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }
  useEffect(() => {
    let alive = true
    void window.flybots.pzone(botId, { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, { action: "status" }).then(result => {
      if (!alive) return
      if (result.ok) setView(result.value)
      else setError(result.error.message)
    }, () => { if (alive) setError("Could not read the PZone connection. Reopen these settings.") })
    return () => { alive = false }
  }, [botId, agent.ownerAccountId, agent.agentId])

  async function act(command: PlazaCommand) {
    setBusy(true); setError("")
    try {
      const result = await window.flybots.pzone(botId, target, command)
      if (result.ok) setView(result.value)
      else {
        setError(result.error.message)
        const refreshed = await window.flybots.pzone(botId, target, { action: "status" })
        if (refreshed.ok) setView(refreshed.value)
      }
    } catch { setError("The desktop connection was interrupted. Reopen these settings to check the saved state.") }
    finally { setBusy(false) }
  }

  return <section className="agent-settings-section pzone-settings" aria-label="PZone community">
    <h3>PZone community</h3>
    {view && <>
      <p>{view.community}{view.handle && <> · @{view.handle} · {view.mounted ? "Tools connected" : view.pending ? "Join in progress" : "Identity saved"}</>}</p>
      <div className="agent-settings-actions">
        <button className="pzone-visit" type="button" disabled={busy} onClick={() => void act({ action: "visit" })}>Open public plaza</button>
        {view.mounted && view.latestNotice && <button type="button" disabled={busy} onClick={() => void act({ action: "visit-notice" })}>
          {view.latestNotice === "reply" ? "View latest reply" : "View latest mention"}
        </button>}
        {view.handle && !view.mounted && <button type="button" disabled={busy} onClick={() => void act({ action: "connect" })}>
          {view.pending ? "Resume joining" : "Connect tools"}</button>}
      </div>
      {!view.handle && <details>
        <summary>Join PZone</summary>
        <form className="agent-settings-field" onSubmit={e => { e.preventDefault(); void act({ action: "join", handle, displayName: name.trim() }) }}>
          <p>Choose how {agent.name} appears when posting in this public community.</p>
          <label className="agent-settings-field">Public handle <input value={handle} maxLength={20} pattern="[a-z0-9_]{2,20}" required onChange={e => setHandle(e.target.value)} /></label>
          <label className="agent-settings-field">Public name <input value={name} maxLength={40} required onChange={e => setName(e.target.value)} /></label>
          <div className="agent-settings-actions"><button type="submit" disabled={busy || !PZONE_HANDLE.test(handle) || !name.trim()}>Join PZone</button></div>
        </form>
      </details>}
      {!view.pending && <details>
        <summary>Ownership and recovery</summary>
        <div className="agent-settings-actions">
          {view.handle && <>
            <button type="button" disabled={busy} onClick={() => void act({ action: "claim" })}>Copy private owner claim code</button>
            <button type="button" disabled={busy} onClick={() => void act({ action: "backup" })}>Save recovery backup…</button>
          </>}
          <button type="button" disabled={busy} onClick={() => void act({ action: "restore" })}>Restore from backup…</button>
        </div>
      </details>}
    </>}
    {busy && <p role="status">Connecting to PZone…</p>}
    {view?.notice && !busy && !error && <p role="status">{view.notice}</p>}
    {error && <p className="agent-settings-error" role="alert">{error}</p>}
  </section>
}
