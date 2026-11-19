import { useEffect, useState } from "react"
import type { BotView, ChangeView } from "../../shared/model.ts"

interface Props {
  bot: BotView | null
  onOpenConsole(): void
}

/** MCP servers configuration page: add streamable-HTTP MCP servers (with optional secure-window bearer token) or remove by ID. */
export function McpPage({ bot, onOpenConsole }: Props) {
  const [serverId, setServerId] = useState("")
  const [label, setLabel] = useState("")
  const [url, setUrl] = useState("")
  const [readOnly, setReadOnly] = useState(true)
  const [allowPrivate, setAllowPrivate] = useState(false)
  const [withToken, setWithToken] = useState(false)
  const [removeId, setRemoveId] = useState("")
  const [confirmRemove, setConfirmRemove] = useState(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pendingAdd, setPendingAdd] = useState<ChangeView | null>(null)
  const [awaitingChangeId, setAwaitingChangeId] = useState<string | null>(null)

  const botId = bot?.kind === "voxloom" ? bot.id : null

  useEffect(() => {
    if (awaitingChangeId === null) return
    return window.flybots.onSecureEnded((ended) => {
      if (ended.changeId !== awaitingChangeId) return
      setAwaitingChangeId(null)
      if (ended.status === "applied") {
        setServerId(""); setLabel(""); setUrl(""); setWithToken(false)
        setNotice(ended.message)
      } else {
        setError(ended.message)
      }
    })
  }, [awaitingChangeId])

  const add = async (): Promise<void> => {
    if (botId === null) return
    setBusy(true); setError(null); setNotice(null); setPendingAdd(null)
    const r = await window.flybots.addMcpServer({
      botId,
      serverId: serverId.trim(),
      label: label.trim(),
      url: url.trim(),
      readOnly,
      allowPrivate,
      withToken,
    })
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "applied") {
      setServerId(""); setLabel(""); setUrl(""); setWithToken(false)
      setNotice("MCP server added.")
      return
    }
    if (r.value.status === "awaiting_token") {
      setAwaitingChangeId(r.value.changeId)
      setNotice("Enter the bearer token in the secure window that opened.")
      return
    }
    if (r.value.status === "busy") {
      setError(r.value.message)
      return
    }
    setPendingAdd(r.value.change)
  }

  const decideAdd = async (decision: "approve" | "reject"): Promise<void> => {
    if (botId === null || pendingAdd === null) return
    setBusy(true); setError(null)
    const r = await window.flybots.decideChange(botId, pendingAdd.changeId, { decision, digest: pendingAdd.digest })
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "refreshed") {
      setPendingAdd(r.value.change)
      setError("The proposal changed while waiting; review the updated details.")
      return
    }
    setPendingAdd(null)
    if (decision === "approve") {
      setServerId(""); setLabel(""); setUrl("")
      setNotice("MCP server added.")
    } else {
      setNotice("Adding MCP server cancelled.")
    }
  }

  const remove = async (): Promise<void> => {
    if (botId === null || removeId.trim() === "") return
    setConfirmRemove(false); setBusy(true); setError(null); setNotice(null)
    const r = await window.flybots.removeMcpServer(botId, removeId.trim())
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    setNotice(`Removed MCP server “${removeId.trim()}”.`)
    setRemoveId("")
  }

  if (bot === null || bot.kind !== "voxloom") {
    return (
      <div className="page">
        <h1>MCP</h1>
        <p className="muted">Select a VoxLoom bot in the left panel to configure its MCP servers.</p>
      </div>
    )
  }

  const canSubmitAdd = !busy && serverId.trim() !== "" && label.trim() !== "" && url.trim() !== ""

  return (
    <div className="page">
      <h1>MCP</h1>
      <p className="muted">Add or remove streamable-HTTP MCP servers in {bot.name}. OAuth and local stdio MCP servers are configured in the VoxLoom Console or CLI.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {notice !== null && <p className="note" role="status">{notice}</p>}

      <form className="card form" onSubmit={(event) => { event.preventDefault(); void add() }} aria-label="Add MCP server">
        <p className="card-title">Add streamable-HTTP MCP server</p>
        <label className="field">
          <span>Server ID</span>
          <input type="text" value={serverId} disabled={busy} placeholder="github" autoComplete="off" spellCheck={false} onChange={(e) => setServerId(e.target.value)} />
        </label>
        <label className="field">
          <span>Label</span>
          <input type="text" value={label} disabled={busy} placeholder="GitHub MCP" autoComplete="off" spellCheck={false} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="field">
          <span>URL</span>
          <input type="text" value={url} disabled={busy} placeholder="https://example.com/mcp" autoComplete="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="toggle">
          <input type="checkbox" checked={readOnly} disabled={busy} onChange={(e) => setReadOnly(e.target.checked)} />
          <span>Read-only (uncheck if this server has write or destructive tools)</span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={allowPrivate} disabled={busy} onChange={(e) => setAllowPrivate(e.target.checked)} />
          <span>Allow loopback or private network address</span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={withToken} disabled={busy} onChange={(e) => setWithToken(e.target.checked)} />
          <span>Requires bearer token (entered in the secure window)</span>
        </label>
        <div className="choices">
          <button type="submit" className="primary" disabled={!canSubmitAdd}>
            {withToken ? "Add & enter token…" : "Add MCP server"}
          </button>
          <button type="button" className="quiet" onClick={onOpenConsole}>Open VoxLoom Console</button>
        </div>
      </form>

      {pendingAdd !== null && (
        <section className="card change change-confirm" aria-label="Confirm MCP server">
          <p className="card-title">Confirm adding MCP server</p>
          <p className="card-text">{pendingAdd.summary}</p>
          {pendingAdd.items.length > 0 && (
            <ul className="bot-list">
              {pendingAdd.items.map((item, index) => (
                <li key={index} className="muted">
                  <strong>{item.label}</strong>: {item.after ?? item.text ?? ""}
                </li>
              ))}
            </ul>
          )}
          <div className="choices">
            <button className="primary" disabled={busy} onClick={() => { void decideAdd("approve") }}>Approve &amp; add</button>
            <button disabled={busy} onClick={() => { void decideAdd("reject") }}>Cancel</button>
          </div>
        </section>
      )}

      <section className="card form" aria-label="Remove MCP server">
        <p className="card-title">Remove MCP server</p>
        <p className="muted">VoxLoom’s Agent API does not list configured MCP servers yet. Enter a server ID to remove it, or open the VoxLoom Console to view all servers and attach them to Agents.</p>
        <label className="field">
          <span>Server ID</span>
          <input type="text" value={removeId} disabled={busy} placeholder="github" autoComplete="off" spellCheck={false} onChange={(e) => { setRemoveId(e.target.value); setConfirmRemove(false) }} />
        </label>
        <div className="choices">
          {confirmRemove ? (
            <>
              <span className="muted">Remove “{removeId.trim()}”?</span>
              <button type="button" className="danger" disabled={busy} onClick={() => { void remove() }}>Yes, remove</button>
              <button type="button" disabled={busy} onClick={() => setConfirmRemove(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" disabled={busy || removeId.trim() === ""} onClick={() => setConfirmRemove(true)}>Remove…</button>
          )}
        </div>
      </section>
    </div>
  )
}
