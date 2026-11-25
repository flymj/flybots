import { useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import { INVITE_EXPIRIES, type InvitationView, type InviteExpiry, type InviteOutcome } from "../../shared/group-people.ts"
import { Modal } from "./BundleDialogs.tsx"

const STATE_WORDS: Record<InvitationView["state"], string> = { open: "open", used: "used", declined: "declined", revoked: "revoked", expired: "expired" }

interface ViewProps {
  outcome: InviteOutcome | null
  invitations: InvitationView[] | null
  expiry: InviteExpiry
  note: string
  busy: boolean
  feedback: { tone: "ok" | "warn"; text: string } | null
  onExpiry(days: InviteExpiry): void
  onNote(note: string): void
  onCreate(): void
  onCopy(): void
  onRevoke(invitationId: string): void
  onClose(): void
}

/** The invitation dialog: the choice of expiry, the code's handle (a fingerprint, never the code) with Copy, and the open invitations with Revoke. */
export function InviteDialogView({ outcome, invitations, expiry, note, busy, feedback, onExpiry, onNote, onCreate, onCopy, onRevoke, onClose }: ViewProps) {
  return (
    <Modal title="Invite someone" busy={busy} onClose={onClose}>
      {outcome?.status === "no_public_origin" ? (
        <p className="note warn" role="alert">{outcome.reason}</p>
      ) : outcome?.status === "ready" ? (
        <>
          <p>The invitation is ready. Press Copy and send it to the person in a private message. Anyone who has it can use it once, until <strong>{new Date(outcome.expiresAt).toLocaleString()}</strong>.</p>
          <p className="muted">Its fingerprint, to recognise it by: <code>{outcome.fingerprint}</code>. Flybots does not show the code itself.</p>
          <div className="choices"><button type="button" className="primary" disabled={busy} onClick={onCopy}>Copy the invitation</button></div>
        </>
      ) : (
        <>
          <label className="field">
            <span>Valid for</span>
            <select aria-label="Valid for" value={expiry} disabled={busy} onChange={(event) => onExpiry(Number(event.target.value) as InviteExpiry)}>
              {INVITE_EXPIRIES.map((item) => <option key={item.days} value={item.days}>{item.label}</option>)}
            </select>
          </label>
          <label className="field"><span>A note for them (optional)</span><input value={note} maxLength={200} disabled={busy} onChange={(event) => onNote(event.target.value)} /></label>
          <div className="choices"><button type="button" className="primary" disabled={busy} onClick={onCreate}>Create the invitation</button></div>
        </>
      )}
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <h3 className="card-title">Invitations</h3>
      {invitations === null ? <p className="muted" role="status">Reading the invitations…</p> : invitations.length === 0 ? <p className="muted">There are no invitations.</p> : (
        <ul className="member-list">
          {invitations.map((item) => (
            <li key={item.invitationId} className="member-row" data-state={item.state}>
              <span className="member-name">{STATE_WORDS[item.state]}{item.byYou ? " · by you" : ""} · until {new Date(item.expiresAt).toLocaleDateString()}{item.note !== null && <span className="muted"> — “{item.note}”</span>}</span>
              {item.state === "open" && <button type="button" className="quiet" disabled={busy} aria-label="Revoke invitation" onClick={() => onRevoke(item.invitationId)}>Revoke</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="choices"><button type="button" disabled={busy} onClick={onClose}>Close</button></div>
    </Modal>
  )
}

interface Props { botId: string; groupId: string; onClose(): void }

export function InviteDialog({ botId, groupId, onClose }: Props) {
  const [outcome, setOutcome] = useState<InviteOutcome | null>(null)
  const [invitations, setInvitations] = useState<InvitationView[] | null>(null)
  const [expiry, setExpiry] = useState<InviteExpiry>(7)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const readList = async (): Promise<void> => {
    const result = await window.flybots.groupInvitations(botId, groupId)
    if (result.ok) { setInvitations(result.value.invitations); if (!result.value.supported && result.value.reason !== null) setFeedback({ tone: "warn", text: result.value.reason }) }
    else setFeedback({ tone: "warn", text: engineWords(result.error.message) })
  }
  useEffect(() => { void readList() }, [])
  // The code is dropped in the main process when the dialog closes.
  const close = (): void => { if (outcome?.status === "ready") void window.flybots.discardGroupInvite(outcome.handle); onClose() }
  return (
    <InviteDialogView outcome={outcome} invitations={invitations} expiry={expiry} note={note} busy={busy} feedback={feedback} onExpiry={setExpiry} onNote={setNote} onClose={close}
      onCreate={() => { void (async () => { setBusy(true); setFeedback(null); const r = await window.flybots.inviteToGroup(botId, groupId, { expiresInDays: expiry, ...(note.trim() === "" ? {} : { note: note.trim() }) }); setBusy(false); if (r.ok) { setOutcome(r.value); await readList() } else setFeedback({ tone: "warn", text: engineWords(r.error.message) }) })() }}
      onCopy={() => { if (outcome?.status !== "ready") return; void (async () => { setBusy(true); const r = await window.flybots.copyGroupInvite(outcome.handle); setBusy(false); setFeedback(r.ok ? { tone: "ok", text: "Invitation copied to the clipboard." } : { tone: "warn", text: engineWords(r.error.message) }) })() }}
      onRevoke={(id) => { void (async () => { setBusy(true); const r = await window.flybots.revokeGroupInvitation(botId, groupId, id); setBusy(false); if (r.ok) setInvitations(r.value.invitations); else setFeedback({ tone: "warn", text: engineWords(r.error.message) }) })() }} />
  )
}
