import { useEffect, useRef, useState } from "react"
import type { A2aPublishOutcome } from "../../shared/model.ts"
import { paintShareQr, type ShareQrPixels } from "../state/a2a-share-qr.ts"
import { Modal } from "./BundleDialogs.tsx"

export type A2aShareMetadata = Extract<A2aPublishOutcome, { status: "ready" }>

interface Props {
  share: A2aShareMetadata | null
  onClose(): void
}

/**
 * Hardened A2A export modal: displays only non-secret connection metadata, paints the QR pixels the main
 * process encoded from the `flybots.a2a.v1` connection (the renderer never holds the connection string),
 * and asks the main process to copy that same connection or write a private `0600` `.a2a.json` file.
 */
export function A2aShareDialog({ share, onClose }: Props) {
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState("")
  const [savedLabel, setSavedLabel] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const qrPixels = share?.qrPixels ?? null
  const qrRef = useRef<HTMLCanvasElement>(null)
  // Remember which pixel object failed to paint (no 2d context, mismatched data length); a new qrPixels
  // object remounts the canvas and gets a fresh paint attempt.
  const [failedPixels, setFailedPixels] = useState<ShareQrPixels | null>(null)
  useEffect(() => {
    setLabel("")
    setSavedLabel(null)
    setFeedback(null)
  }, [share?.handle])
  useEffect(() => {
    if (qrRef.current !== null && qrPixels !== null && !paintShareQr(qrRef.current, qrPixels)) setFailedPixels(qrPixels)
  }, [qrPixels])
  const qrAvailable = qrPixels !== null && failedPixels !== qrPixels

  if (share === null) return null

  const saveLabel = async (): Promise<void> => {
    if (share.tokenId === undefined) return
    const next = label.trim()
    setBusy(true); setFeedback(null)
    const r = await window.flybots.updateA2aInvite("voxloom", share.tokenId, { label: next === "" ? null : next })
    setBusy(false)
    if (r.ok) {
      setSavedLabel(r.value.label)
      setFeedback({ tone: "ok", text: r.value.label === null ? "Caller label cleared." : `Labeled this invite “${r.value.label}”.` })
    } else {
      setFeedback({ tone: "warn", text: r.error.message })
    }
  }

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
      {share.tokenId !== undefined && (
        <div className="choices" style={{ alignItems: "center" }}>
          <input
            type="text"
            aria-label="Caller label (optional)"
            maxLength={64}
            placeholder="Caller label (e.g. QwenWork)"
            value={label}
            disabled={busy}
            onChange={(event) => setLabel(event.target.value)}
          />
          <button type="button" disabled={busy || label.trim() === (savedLabel ?? "")} onClick={() => { void saveLabel() }}>
            Save label
          </button>
        </div>
      )}
      <p className="muted">The access key stays in Flybots’ main process and travels only inside the connection you copy, save, or show as a QR. You can label, configure auto-wake, or revoke active invites in Network settings.</p>
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "flex-start" }}>
        <div className="choices" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <button type="button" className="primary" disabled={busy} onClick={() => { void copyConnection() }}>Copy connection</button>
          <button type="button" disabled={busy} onClick={() => { void saveFile() }}>Save .a2a.json file…</button>
          <button type="button" disabled={busy} onClick={close}>Close</button>
        </div>
        {qrAvailable ? (
          <div>
            <canvas ref={qrRef} role="img" aria-label="Connection QR code" style={{ display: "block", background: "#fff" }} />
            <p className="muted">Scan with Flybots on the other device to import this connection.</p>
          </div>
        ) : (
          <p className="note warn" role="status">The QR code is not available for this connection. Use Copy connection or Save .a2a.json file… to hand it over instead.</p>
        )}
      </div>
    </Modal>
  )
}
