import { useCallback, useEffect, useRef, useState } from "react"
import type { BotView, PeerConnectionsView, Result } from "../../shared/model.ts"

export function PeerConnections({ bots }: { bots: readonly BotView[] }) {
  const [view, setView] = useState<PeerConnectionsView | null>(null)
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState("")
  const [actionError, setActionError] = useState("")
  const generation = useRef(0)
  const pending = useRef(false)
  const reload = useCallback(async () => {
    const id = ++generation.current
    try {
      const result = await window.flybots.peerConnections()
      if (generation.current !== id) return
      if (result.ok) { setView(result.value); setReadError("") }
      else setReadError(result.error.message)
    } catch {
      if (generation.current === id) setReadError("Could not read collaboration connections. Refresh to try again.")
    }
  }, [])
  const catalogKey = bots.map(bot => bot.id).join("|")
  useEffect(() => {
    void reload()
    return () => { generation.current++ }
  }, [reload, catalogKey])
  const monitoring = view?.serverPairs.some(pair => pair.enabled)
  useEffect(() => {
    if (!monitoring) return
    const timer = setInterval(() => { if (!document.hidden) void reload() }, 5000)
    return () => clearInterval(timer)
  }, [reload, monitoring])

  async function change(call: () => Promise<Result<null>>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setActionError("")
    try {
      const result = await call()
      if (!result.ok) setActionError(result.error.message)
      await reload()
    } catch {
      setActionError("Could not change the connection. Refresh to check its current state and try again.")
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const name = (id: string) => {
    const bot = bots.find(row => row.id === id)
    if (!bot) return "Unavailable connection"
    return bot.server && bot.name !== bot.server ? `${bot.name} (${bot.server})` : bot.name
  }
  if (!readError && !view?.serverPairs.length) return null
  return <section className="card form" aria-label="Agent collaboration">
    <h3 className="card-title">Agent collaboration</h3>
    {readError && <p className="note warn" role="alert">{readError}</p>}
    {actionError && <p className="note warn" role="alert">{actionError}</p>}
    {view?.serverPairs.map(pair => {
      const label = `${name(pair.firstBotId)} ↔ ${name(pair.secondBotId)}`
      const state = { off: "Disconnected", connecting: "Connecting", ready: "Ready", failed: "Needs attention" }[pair.state]
      return <div className="field" key={pair.firstBotId + "|" + pair.secondBotId}>
        <strong>{label}</strong>
        <span role="status">{state}{pair.reason && ` · ${pair.reason}`}</span>
        <button type="button" disabled={busy} aria-label={`${pair.enabled ? "Disconnect" : "Connect"} ${label}`}
          onClick={() => void change(() => window.flybots.setServerPeerPair({ firstBotId: pair.firstBotId, secondBotId: pair.secondBotId, enabled: !pair.enabled }))}>
          {pair.enabled ? "Disconnect" : "Connect servers…"}
        </button>
      </div>
    })}
    <div><button type="button" className="quiet" onClick={() => void reload()}>Refresh connections</button></div>
  </section>
}
