import { useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import { CONTACT_NOTE, CONTACT_NOTE_MAX, type ContactCardOutcome, type ContactCardRow, type ContactPreviewView, type ContactRowView, type ContactsView } from "../../shared/contacts.ts"
import { INVITE_EXPIRIES, type InviteExpiry } from "../../shared/group-people.ts"
import { Modal } from "./BundleDialogs.tsx"

type Feedback = { tone: "ok" | "warn"; text: string } | null
const CARD_STATE_WORDS: Record<ContactCardRow["state"], string> = { open: "open", used: "used", revoked: "taken back", expired: "expired" }

function endedWords(row: ContactRowView): string {
  if (row.state === "declined") return row.endedBy === "you" ? "You declined their request." : "They declined your request."
  return row.endedBy === "you" ? "You removed this contact." : "They removed this contact."
}

interface ListProps {
  view: ContactsView | null
  busy: boolean
  feedback: Feedback
  onShare(): void
  onAdd(): void
  onSync(): void
  onAccept(contactId: string): void
  onDecline(contactId: string): void
  onRemove(contactId: string): void
}

/** The contacts card: requests to answer, contacts, requests you sent, and the ones that ended. Names and fingerprints only. */
export function ContactsListView({ view, busy, feedback, onShare, onAdd, onSync, onAccept, onDecline, onRemove }: ListProps) {
  const rows = view?.contacts ?? []
  const requests = rows.filter((row) => row.state === "pending_in")
  const active = rows.filter((row) => row.state === "active")
  const sent = rows.filter((row) => row.state === "pending_out")
  const ended = rows.filter((row) => row.state === "declined" || row.state === "removed")
  const fingerprint = (row: ContactRowView) => <span className="muted"> · computer <code>{row.fingerprint}</code></span>
  return (
    <section className="card" aria-label="Contacts">
      <p className="card-title">Contacts</p>
      <p className="muted">People on other computers. Hand someone your contact card, or add someone with theirs. {CONTACT_NOTE}</p>
      {view === null && feedback === null && <p className="muted" role="status">Reading contacts…</p>}
      {view !== null && !view.supported && view.reason !== null && <p className="muted">{view.reason}</p>}
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      {view?.supported === true && (
        <>
          {view.yourFingerprint !== null && <p className="muted">Your computer's fingerprint: <code>{view.yourFingerprint}</code>. Read it to someone who adds you, so they can check it is you.</p>}
          <div className="choices">
            <button type="button" className="primary" disabled={busy} onClick={onShare}>Share my contact card…</button>
            <button type="button" disabled={busy} onClick={onAdd}>Add a contact…</button>
            <button type="button" className="quiet" disabled={busy} onClick={onSync}>Check now</button>
          </div>
          {requests.length > 0 && (
            <>
              <h3 className="card-title">Waiting for your answer</h3>
              <p className="muted">Before you accept, ask the person to read you their computer's fingerprint and compare it with the one here.</p>
              <ul className="member-list" aria-label="Contact requests">
                {requests.map((row) => (
                  <li key={row.contactId} className="member-row" data-state={row.state}>
                    <span className="member-name">{row.name}{fingerprint(row)}{row.note !== null && <span className="muted"> — used your card “{row.note}”</span>}</span>
                    <button type="button" className="primary" disabled={busy} onClick={() => onAccept(row.contactId)}>Accept</button>
                    <button type="button" className="quiet" disabled={busy} onClick={() => onDecline(row.contactId)}>Decline</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3 className="card-title">Your contacts</h3>
          {active.length === 0 ? <p className="muted">No contacts yet.</p> : (
            <ul className="member-list" aria-label="Contacts">
              {active.map((row) => (
                <li key={row.contactId} className="member-row" data-state={row.state}>
                  <span className="member-name">{row.name}{fingerprint(row)}</span>
                  <button type="button" className="quiet" disabled={busy} aria-label={`Remove ${row.name}`} onClick={() => onRemove(row.contactId)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
          {sent.length > 0 && (
            <>
              <h3 className="card-title">Requests you sent</h3>
              <ul className="member-list" aria-label="Requests you sent">
                {sent.map((row) => (
                  <li key={row.contactId} className="member-row" data-state={row.state}>
                    <span className="member-name">{row.name}{fingerprint(row)}<span className="muted"> · waiting for them to accept</span></span>
                    <button type="button" className="quiet" disabled={busy} aria-label={`Withdraw the request to ${row.name}`} onClick={() => onRemove(row.contactId)}>Withdraw</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {rows.some((row) => row.noticePending) && <p className="muted">Some changes are not delivered yet: the other computer is offline. Flybots keeps trying.</p>}
          {ended.length > 0 && (
            <details>
              <summary className="muted">Ended ({ended.length})</summary>
              <ul className="member-list" aria-label="Ended contacts">
                {ended.map((row) => <li key={row.contactId} className="member-row" data-state={row.state}><span className="member-name">{row.name} <span className="muted">· {endedWords(row)}</span></span></li>)}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  )
}

interface ShareProps {
  outcome: ContactCardOutcome | null
  cards: ContactCardRow[] | null
  expiry: InviteExpiry
  note: string
  busy: boolean
  feedback: Feedback
  onExpiry(days: InviteExpiry): void
  onNote(note: string): void
  onCreate(): void
  onCopy(): void
  onRevoke(inviteId: string): void
  onClose(): void
}

/** Your contact card: made on this computer's VoxLoom, shown by its fingerprint, copied by the main process. The card itself never reaches this page. */
export function ShareCardDialogView({ outcome, cards, expiry, note, busy, feedback, onExpiry, onNote, onCreate, onCopy, onRevoke, onClose }: ShareProps) {
  return (
    <Modal title="Share my contact card" busy={busy} onClose={onClose}>
      {outcome?.status === "no_public_origin" ? (
        <p className="note warn" role="alert">{outcome.reason}</p>
      ) : outcome?.status === "ready" ? (
        <>
          <p>Your card is ready. Press Copy and send it to one person in a private message. It works once, until <strong>{new Date(outcome.expiresAt).toLocaleString()}</strong>.</p>
          <p className="muted">Flybots does not show the card itself.{outcome.yourFingerprint !== null && <> When they add you, they see your computer's fingerprint: <code>{outcome.yourFingerprint}</code>. Read it to them so they can check.</>}</p>
          <div className="choices"><button type="button" className="primary" disabled={busy} onClick={onCopy}>Copy my contact card</button></div>
        </>
      ) : (
        <>
          <label className="field">
            <span>Valid for</span>
            <select aria-label="Valid for" value={expiry} disabled={busy} onChange={(event) => onExpiry(Number(event.target.value) as InviteExpiry)}>
              {INVITE_EXPIRIES.map((item) => <option key={item.days} value={item.days}>{item.label}</option>)}
            </select>
          </label>
          <label className="field"><span>A note for them (optional)</span><input value={note} maxLength={CONTACT_NOTE_MAX} disabled={busy} onChange={(event) => onNote(event.target.value)} /></label>
          <div className="choices"><button type="button" className="primary" disabled={busy} onClick={onCreate}>Make my contact card</button></div>
        </>
      )}
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <h3 className="card-title">Your cards</h3>
      {cards === null ? <p className="muted" role="status">Reading your cards…</p> : cards.length === 0 ? <p className="muted">You have not handed out a card yet.</p> : (
        <ul className="member-list">
          {cards.map((card) => (
            <li key={card.inviteId} className="member-row" data-state={card.state}>
              <span className="member-name">{CARD_STATE_WORDS[card.state]} · until {new Date(card.expiresAt).toLocaleDateString()}{card.note !== null && <span className="muted"> — “{card.note}”</span>}</span>
              {card.state === "open" && <button type="button" className="quiet" disabled={busy} aria-label="Take this card back" onClick={() => onRevoke(card.inviteId)}>Take back</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="choices"><button type="button" disabled={busy} onClick={onClose}>Close</button></div>
    </Modal>
  )
}

interface AddProps {
  preview: ContactPreviewView | null
  text: string
  trustPrivate: boolean
  busy: boolean
  feedback: Feedback
  onText(text: string): void
  onPaste(): void
  onRead(): void
  onTrustPrivate(value: boolean): void
  onConnect(): void
  onClose(): void
}

/** Someone else's card: this computer's VoxLoom reads it (nothing is sent), then you send the request. */
export function AddContactDialogView({ preview, text, trustPrivate, busy, feedback, onText, onPaste, onRead, onTrustPrivate, onConnect, onClose }: AddProps) {
  return (
    <Modal title="Add a contact" busy={busy} onClose={onClose}>
      {preview === null ? (
        <>
          <p>Copy the contact card the person sent you, then press the button. Or paste it into the field.</p>
          <div className="choices"><button type="button" className="primary" disabled={busy} onClick={onPaste}>Read the card from the clipboard</button></div>
          <label className="field"><span>Contact card</span><input value={text} disabled={busy} placeholder="vxc1_…" onChange={(event) => onText(event.target.value)} /></label>
          <div className="choices"><button type="button" disabled={busy || text.trim() === ""} onClick={onRead}>Read this card</button></div>
        </>
      ) : (
        <>
          <p>This card is from <strong>{preview.name}</strong>.{preview.note !== null && <> Their note: “{preview.note}”.</>}</p>
          <p className="muted">Their computer's fingerprint: <code>{preview.fingerprint}</code>. Ask them to read theirs to you (in Network, Contacts) and check that it is the same.</p>
          {preview.existing !== null && <p className="note">{preview.existing.state === "active" ? `${preview.name} is already one of your contacts.` : preview.existing.state === "pending_in" ? `${preview.name} already asked you: sending this accepts their request.` : `You already sent ${preview.name} a request.`}</p>}
          {preview.privateAddress && (
            <label className="toggle">
              <input type="checkbox" checked={trustPrivate} disabled={busy} onChange={(event) => onTrustPrivate(event.target.checked)} />
              <span>The card's address is on a private network (an office or home network). I know whose computer that is.</span>
            </label>
          )}
          <div className="choices">
            <button type="button" className="primary" disabled={busy || (preview.privateAddress && !trustPrivate) || preview.existing?.state === "active" || preview.existing?.state === "pending_out"} onClick={onConnect}>
              {preview.existing?.state === "pending_in" ? "Accept their request" : "Send the request"}
            </button>
          </div>
        </>
      )}
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <div className="choices"><button type="button" disabled={busy} onClick={onClose}>Close</button></div>
    </Modal>
  )
}

function ShareCardDialog({ onClose }: { onClose(): void }) {
  const [outcome, setOutcome] = useState<ContactCardOutcome | null>(null)
  const [cards, setCards] = useState<ContactCardRow[] | null>(null)
  const [expiry, setExpiry] = useState<InviteExpiry>(7)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const readCards = async (): Promise<void> => {
    const result = await window.flybots.contactCards()
    if (result.ok) { setCards(result.value.cards); if (!result.value.supported && result.value.reason !== null) setFeedback({ tone: "warn", text: result.value.reason }) }
    else setFeedback({ tone: "warn", text: engineWords(result.error.message) })
  }
  useEffect(() => { void readCards() }, [])
  // The card is dropped in the main process when the dialog closes.
  const close = (): void => { if (outcome?.status === "ready") void window.flybots.discardContactCard(outcome.handle); onClose() }
  return (
    <ShareCardDialogView outcome={outcome} cards={cards} expiry={expiry} note={note} busy={busy} feedback={feedback} onExpiry={setExpiry} onNote={setNote} onClose={close}
      onCreate={() => { void (async () => { setBusy(true); setFeedback(null); const r = await window.flybots.createContactCard({ expiresInDays: expiry, ...(note.trim() === "" ? {} : { note: note.trim() }) }); setBusy(false); if (r.ok) { setOutcome(r.value); await readCards() } else setFeedback({ tone: "warn", text: engineWords(r.error.message) }) })() }}
      onCopy={() => { if (outcome?.status !== "ready") return; void (async () => { setBusy(true); const r = await window.flybots.copyContactCard(outcome.handle); setBusy(false); setFeedback(r.ok ? { tone: "ok", text: "Your contact card is on the clipboard." } : { tone: "warn", text: engineWords(r.error.message) }) })() }}
      onRevoke={(id) => { void (async () => { setBusy(true); const r = await window.flybots.revokeContactCard(id); setBusy(false); if (r.ok) setCards(r.value.cards); else setFeedback({ tone: "warn", text: engineWords(r.error.message) }) })() }} />
  )
}

function AddContactDialog({ onClose, onAdded }: { onClose(): void; onAdded(view: ContactsView, message: string): void }) {
  const [preview, setPreview] = useState<ContactPreviewView | null>(null)
  const [text, setText] = useState("")
  const [trustPrivate, setTrustPrivate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const read = (source: { mode: "clipboard" } | { mode: "text"; code: string }): void => {
    void (async () => {
      setBusy(true); setFeedback(null)
      const r = await window.flybots.previewContactCard(source)
      setBusy(false)
      if (!r.ok) { setFeedback({ tone: "warn", text: engineWords(r.error.message) }); return }
      if (r.value.status === "empty") { setFeedback({ tone: "warn", text: r.value.reason }); return }
      setPreview(r.value.preview); setTrustPrivate(false)
    })()
  }
  // A card read for a preview is dropped in the main process when the dialog closes without sending.
  const close = (): void => { if (preview !== null) void window.flybots.discardContactCard(preview.handle); onClose() }
  return (
    <AddContactDialogView preview={preview} text={text} trustPrivate={trustPrivate} busy={busy} feedback={feedback} onText={setText} onTrustPrivate={setTrustPrivate} onClose={close}
      onPaste={() => read({ mode: "clipboard" })}
      onRead={() => read({ mode: "text", code: text })}
      onConnect={() => {
        if (preview === null) return
        void (async () => {
          setBusy(true); setFeedback(null)
          const r = await window.flybots.connectContact(preview.handle, preview.privateAddress && trustPrivate)
          setBusy(false)
          if (r.ok) {
            // Both people asked: sending accepted their waiting request, so they are contacts already.
            onAdded(r.value, preview.existing?.state === "pending_in" ? `Accepted. You and ${preview.name} are now contacts.` : "Request sent. You become contacts when they accept.")
            onClose()
            return
          }
          setFeedback({ tone: "warn", text: engineWords(r.error.message) })
          if (r.error.code !== "unavailable") setPreview(null)
        })()
      }} />
  )
}

/** Network → Contacts: reads the list, follows `contacts` hints, and opens the two dialogs. */
export function ContactsPanel() {
  const [view, setView] = useState<ContactsView | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [dialog, setDialog] = useState<"share" | "add" | null>(null)
  const apply = (result: Awaited<ReturnType<typeof window.flybots.listContacts>>): void => {
    if (result.ok) setView(result.value)
    else setFeedback({ tone: "warn", text: engineWords(result.error.message) })
  }
  const read = async (): Promise<void> => { apply(await window.flybots.listContacts()) }
  useEffect(() => {
    void read()
    return window.flybots.onAccountChanged((hint) => { if (hint.kind === "contacts" || hint.kind === "reset") void read() })
  }, [])
  const act = (run: () => Promise<Awaited<ReturnType<typeof window.flybots.listContacts>>>, done?: string): void => {
    void (async () => {
      setBusy(true); setFeedback(null)
      const result = await run()
      setBusy(false)
      apply(result)
      if (result.ok && done !== undefined) setFeedback({ tone: "ok", text: done })
    })()
  }
  return (
    <>
      <ContactsListView view={view} busy={busy} feedback={feedback}
        onShare={() => setDialog("share")} onAdd={() => setDialog("add")}
        onSync={() => act(() => window.flybots.syncContacts())}
        onAccept={(id) => act(() => window.flybots.acceptContact(id), "Accepted. You are now contacts.")}
        onDecline={(id) => act(() => window.flybots.declineContact(id))}
        onRemove={(id) => {
          void (async () => {
            setBusy(true); setFeedback(null)
            const result = await window.flybots.removeContact(id)
            setBusy(false)
            if (!result.ok) { setFeedback({ tone: "warn", text: engineWords(result.error.message) }); return }
            if ("cancelled" in result.value) return
            setView(result.value)
          })()
        }} />
      {dialog === "share" && <ShareCardDialog onClose={() => setDialog(null)} />}
      {dialog === "add" && <AddContactDialog onClose={() => setDialog(null)} onAdded={(next, message) => { setView(next); setFeedback({ tone: "ok", text: message }) }} />}
    </>
  )
}
