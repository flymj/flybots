import { useState } from "react"
import { Icon } from "../shared/Icon.tsx"
import { QcaModal } from "./AccountPanel.tsx"
import { BotTile } from "./BotList.tsx"
import { SessionList } from "./SessionList.tsx"
import { peerStatus, type A2aBot } from "./a2a-model.ts"
import { a2aBotView, type WorkspaceApi } from "./useQcaWorkspace.ts"

/** Camera and pasteboard access belong to the native adapters. The sheet only
 * receives a result and a display name, including when updating a moved peer. */
export function A2aImportDialog({ api, scan, paste, onClose }: {
  api: WorkspaceApi
  scan: boolean
  paste: boolean
  onClose: () => void
}) {
  const held = api.state.a2a?.import
  const peer = api.state.a2a?.bots.find(bot => bot.id === held?.botId)
  const busy = held?.busy === true
  const title = peer ? "Update connection" : "Import agent"
  return (
    <QcaModal label={title} busy={busy} onClose={onClose}>
      <h2>{title}</h2>
      <p className="qdialog-sub peer-instructions">
        {peer ? <>Ask the owner of <strong>{peer.name}</strong> for a fresh Share card if its address or key changed.</>
          : scan ? "Scan or paste an Aerie PM invitation or a Flybots Share card from someone you trust."
          : "Get the agent’s A2A Share card from someone you trust. No Qoder account is needed."}
      </p>
      <div className="peer-import" aria-busy={busy}>
        {scan && <button type="button" disabled={busy} aria-label="Scan QR" onClick={() => api.a2aImport?.("scan")}>
          <Icon name="scan" size={21} /><span>Scan QR<small>Point the camera at the agent’s QR code.</small></span>
        </button>}
        {paste && <button type="button" disabled={busy} aria-label="Paste connection" onClick={() => api.a2aImport?.("paste")}>
          <Icon name="copy" size={21} /><span>Paste connection<small>Copy the connection from the owner first.</small></span>
        </button>}
      </div>
      {busy && <div className="peer-status" role="status"><span className="spinner" aria-hidden="true" />Importing…</div>}
      {held?.error && <div className="qnotice bad" role="alert"><div className="qnotice-body">{held.error}</div></div>}
      <p className="qdialog-sub">Flybots stores the key securely on this device. A matching agent keeps its chats. A different agent is added separately.</p>
      <div className="qdialog-actions">
        <button type="button" className="qbtn quiet" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </QcaModal>
  )
}

/** Refresh reads the saved connection and reconciles the selected task. It
 * never repeats a submission, even when recovering a failed send. */
export function PeerActions({ api, bot }: { api: WorkspaceApi; bot: A2aBot }) {
  const { selectedSessionId, conversations } = api.state
  const entry = selectedSessionId ? conversations[selectedSessionId] : undefined
  const loading = api.state.a2a?.load === "loading" || entry?.load === "loading"
  const acting = !!(entry?.sending || entry?.cancelling)
  if (bot.kind === "account" && bot.state === "invalid") return <div className="peer-actions">
    <button type="button" className="qbtn" onClick={api.accountSignIn} disabled={api.state.a2a?.account?.busy}>Sign in again</button>
  </div>
  return <div className="peer-actions">
    {api.a2aRetry && <button type="button" className="qbtn" onClick={api.a2aRetry} disabled={loading || acting}>
      <Icon name="refresh" size={14} />{loading ? "Refreshing…" : bot.state === "ready" ? "Refresh" : "Retry"}
    </button>}
    {bot.kind === "a2a" && api.a2aImport && <button type="button" className="qbtn" disabled={acting}
      onClick={() => api.dispatch({ type: "a2aImport", open: true, botId: bot.id })}>
      {bot.state === "ready" ? "Update connection" : "Re-import"}
    </button>}
  </div>
}

export function A2aInspector({ api, bot, layout, onClose, onNewConversation }: {
  api: WorkspaceApi
  bot: A2aBot
  layout: "phone" | "tablet" | "desktop"
  onClose: () => void
  onNewConversation: () => void
}) {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const shared = bot.kind === "account"
  const view = api.state.a2a?.account?.view
  const refreshError = shared ? undefined : api.state.a2a?.error
  return (
    <aside className="inspector" aria-label={`About ${bot.name}`}>
      <div className="inspector-head">
        <BotTile bot={a2aBotView(bot)} size="large" />
        <div className="inspector-title">
          <h2 className="inspector-name">{bot.name}</h2>
          <span className="inspector-region">{shared ? "Flybots account" : "A2A · Shared agent"}</span>
        </div>
        {layout !== "desktop" && (
          <button type="button" className="icon-btn plain" aria-label="Close details" onClick={onClose}><Icon name="close" /></button>
        )}
      </div>
      {bot.description && <p className="inspector-desc">{bot.description}</p>}
      <div className="peer-connection">
        <div className="peer-status" role="status">
          <span className={bot.state === "ready" ? "qdot" : "qdot warn"} aria-hidden="true" />
          {peerStatus(bot)}
        </div>
        {refreshError ? <p role="alert">{refreshError}</p> : <p>{bot.state === "ready"
          ? shared ? "Your computers and this device share this agent and its chats. Change its settings in Flybots on a computer."
          : "Flybots looks for a changed address on the same local network. If refreshing fails, import a fresh Share card."
          : bot.problem || "Ask the owner for a fresh Share card, then re-import it here."}</p>}
        <PeerActions api={api} bot={bot} />
        <details>
          <summary tabIndex={0}>Connection details</summary>
          <dl>
            {bot.host && <><dt>Saved peer</dt><dd>{bot.host}</dd></>}
            {shared && view && view.state !== "signed_out" && <><dt>Server</dt><dd>{view.server}</dd><dt>Signed in as</dt><dd>{view.username}</dd></>}
            {bot.state === "ready" && bot.streaming && <><dt>Replies</dt><dd>Streaming supported</dd></>}
            <dt>Chat history</dt><dd>{shared ? "On the account server" : "On this device only"}</dd>
          </dl>
        </details>
      </div>
      <SessionList api={api} botId={bot.id} onNewConversation={onNewConversation} />
      {!shared && api.a2aRemove && <div className="inspector-note remove-peer">
        {confirmRemove ? <>
          <p role="alert">Remove {bot.name}, its saved key and all its chats from this device?</p>
          <div className="qdialog-actions">
            <button type="button" className="qbtn" onClick={() => setConfirmRemove(false)}>Cancel</button>
            <button type="button" className="qbtn danger" onClick={() => { setConfirmRemove(false); api.a2aRemove?.(bot.id) }}>Confirm removal</button>
          </div>
        </> : <button type="button" className="qbtn danger" onClick={() => setConfirmRemove(true)}>Remove agent</button>}
      </div>}
    </aside>
  )
}
