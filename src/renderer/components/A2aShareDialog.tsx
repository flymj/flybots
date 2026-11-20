import { useState } from "react"
import type { A2aPublishOutcome } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"

export type A2aShareMetadata = Extract<A2aPublishOutcome, { status: "ready" }>

interface Props {
  share: A2aShareMetadata | null
  onClose(): void
}

/**
 * Hardened A2A export modal: displays only non-secret connection metadata and asks the main process to
 * copy the serialized `flybots.a2a.v1` connection or write a private `0600` `.a2a.json` file.
 */
export function A2aShareDialog({ share, onClose }: Props) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  if (share === null) return null

  const copyConnection = async (): Promise<void> => {
    setBusy(true); setFeedback(null)
    const r = await window.flybots.copyA2aShare(share.handle)
    setBusy(false)
    if (r.ok) setFeedback({ tone: "ok", text: "Connection copied to clipboard." })
    else setFeedback({ tone: "warn", text: r.error.message })
  }

  const saveFile = async (): Promise<void> => {
    setBusy(true); setFeedback(null)
    const r = await window.flybots.saveA2aShareFile(share.handle)
    setBusy(false)
    if (!r.ok) { setFeedback({ tone: "warn", text: r.error.message }); return }
    if (r.value.saved) setFeedback({ tone: "ok", text: `Saved ${r.value.fileName}.` })
  }

  const close = (): void => {
    setFeedback(null)
    void window.flybots.cancelA2aShare(share.handle)
    onClose()
  }

  return (
    <Modal title={`Share “${share.agentName}” over A2A`} busy={busy} onClose={close}>
      <p className="muted">Give this connection to someone you trust so they can invoke this Agent while your VoxLoom is reachable.</p>
      <dl className="cap-row">
        <div><strong>Provider origin:</strong> <code>{share.origin}</code></div>
        <div><strong>Certificate fingerprint:</strong> <code>{share.pinFingerprint}</code></div>
        <div><strong>Expires:</strong> {new Date(share.expiresAt).toLocaleString()}</div>
      </dl>
      <p className="muted">The access key stays in Flybots’ main process and is written only when you copy or save the connection file. You can revoke active invites in Network settings.</p>
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <div className="choices">
        <button type="button" className="primary" disabled={busy} onClick={() => { void copyConnection() }}>Copy connection</button>
        <button type="button" disabled={busy} onClick={() => { void saveFile() }}>Save .a2a.json file…</button>
        <button type="button" disabled={busy} onClick={close}>Close</button>
      </div>
    </Modal>
  )
}
