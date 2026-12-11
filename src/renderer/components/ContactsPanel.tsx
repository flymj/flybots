import { useEffect, useState, type ReactNode } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import {
  CONTACT_DAILY_RUNS_MAX, CONTACT_NOTE, CONTACT_NOTE_MAX,
  type ContactCardOutcome, type ContactCardRow, type ContactGrantsView, type ContactGroupInviteRowView,
  type ContactPeerAgentView, type ContactPreviewView, type ContactRowView, type ContactsView,
} from "../../shared/contacts.ts"
import { INVITE_EXPIRIES, type InviteExpiry } from "../../shared/group-people.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView } from "../../shared/model.ts"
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
  onChat?: ((contactId: string) => void) | undefined
  expandedContactId?: string | null | undefined
  onToggleContact?: ((contactId: string) => void) | undefined
  renderContactDetail?: ((row: ContactRowView) => ReactNode) | undefined
  groupInvites?: readonly ContactGroupInviteRowView[] | undefined
  localAgents?: readonly AgentView[] | undefined
  onAcceptGroupInvite?: ((inviteId: string, agents: AgentTarget[], asHumanOnly: boolean) => void) | undefined
  onDeclineGroupInvite?: ((inviteId: string) => void) | undefined
}

/** Incoming C4 group invitation row with local Agent selection (or "Just me"). */
function PendingGroupInviteRow({
  invite, localAgents, busy, onAccept, onDecline,
}: {
  invite: ContactGroupInviteRowView
  localAgents: readonly AgentView[]
  busy: boolean
  onAccept(inviteId: string, agents: AgentTarget[], asHumanOnly: boolean): void
  onDecline(inviteId: string): void
}) {
  const owned = localAgents.filter((a) => a.owned && a.enabled && a.kind !== "a2a")
  const [selected, setSelected] = useState<string[]>([])
  const toggle = (ref: string): void => {
    setSelected((cur) => (cur.includes(ref) ? cur.filter((r) => r !== ref) : [...cur, ref]))
  }
  const accept = (): void => {
    const picked = owned
      .filter((a) => selected.includes(a.ref))
      .map((a) => ({ ownerAccountId: a.ownerAccountId, agentId: a.agentId }))
    onAccept(invite.inviteId, picked, picked.length === 0)
  }
  return (
    <li className="contact-invite-card" data-state={invite.state}>
      <div className="member-row">
        <span className="member-name">
          <strong>{invite.groupName}</strong>
          <span className="muted"> · from {invite.contactName} (<code>{invite.contactFingerprint}</code>)</span>
          {invite.kind === "dm" && <span className="chip">1:1</span>}
          {invite.note !== null && <span className="muted"> — “{invite.note}”</span>}
        </span>
        <button type="button" className="primary" disabled={busy} onClick={accept}>
          {selected.length > 0 ? `Join (${selected.length} Agent${selected.length === 1 ? "" : "s"})` : "Join"}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={() => onDecline(invite.inviteId)}>Decline</button>
      </div>
      {owned.length > 0 && invite.kind === "group" && (
        <div className="contact-invite-agents">
          <span className="muted">Bring your Agents (leave unchecked for “Just me”):</span>
          {owned.map((a) => (
            <label key={a.ref} className="network-inline-toggle">
              <input type="checkbox" checked={selected.includes(a.ref)} disabled={busy} onChange={() => toggle(a.ref)} />
              <span>{a.name}</span>
            </label>
          ))}
        </div>
      )}
    </li>
  )
}

/** The contacts card: requests to answer, contacts (with 1-click Chat & C2 drawer), C4 group invitations, requests sent, and ended. */
export function ContactsListView({
  view, busy, feedback, onShare, onAdd, onSync, onAccept, onDecline, onRemove,
  onChat, expandedContactId = null, onToggleContact, renderContactDetail,
  groupInvites = [], localAgents = [], onAcceptGroupInvite, onDeclineGroupInvite,
}: ListProps) {
  const rows = view?.contacts ?? []
  const requests = rows.filter((row) => row.state === "pending_in")
  const active = rows.filter((row) => row.state === "active")
  const sent = rows.filter((row) => row.state === "pending_out")
  const ended = rows.filter((row) => row.state === "declined" || row.state === "removed")
  const incomingInvites = groupInvites.filter((inv) => inv.direction === "in" && inv.state === "pending")
  const outgoingInvites = groupInvites.filter((inv) => inv.direction === "out" && inv.state === "pending")
  const fingerprint = (row: ContactRowView) => <span className="muted"> · computer <code>{row.fingerprint}</code></span>
  const relayLabel = view?.relay === undefined
    ? null
    : view.relay.connected
      ? "P2P Relay connected"
      : view.relay.configured
        ? "P2P Relay reconnecting"
        : "Direct LAN only"
  return (
    <section className="card" aria-label="Contacts">
      <div className="network-global-head">
        <p className="card-title">Contacts</p>
        {relayLabel !== null && (
          <span className={`chip${view?.relay?.connected ? " network-chip-active" : ""}`}>{relayLabel}</span>
        )}
      </div>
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
          {incomingInvites.length > 0 && onAcceptGroupInvite !== undefined && onDeclineGroupInvite !== undefined && (
            <>
              <h3 className="card-title">Group invitations from contacts</h3>
              <ul className="member-list" aria-label="Group invitations from contacts">
                {incomingInvites.map((inv) => (
                  <PendingGroupInviteRow
                    key={inv.inviteId}
                    invite={inv}
                    localAgents={localAgents}
                    busy={busy}
                    onAccept={onAcceptGroupInvite}
                    onDecline={onDeclineGroupInvite}
                  />
                ))}
              </ul>
            </>
          )}
          <h3 className="card-title">Your contacts</h3>
          {active.length === 0 ? <p className="muted">No contacts yet.</p> : (
            <ul className="member-list" aria-label="Active contacts">
              {active.map((row) => {
                const expanded = expandedContactId === row.contactId
                return (
                  <li key={row.contactId} className="contact-active-item" data-state={row.state}>
                    <div className="member-row">
                      <span className="member-name">{row.name}{fingerprint(row)}</span>
                      {onChat !== undefined && (
                        <button type="button" className="primary" disabled={busy} aria-label={`Chat with ${row.name}`} onClick={() => onChat(row.contactId)}>
                          Chat
                        </button>
                      )}
                      {onToggleContact !== undefined && (
                        <button type="button" disabled={busy} aria-expanded={expanded} onClick={() => onToggleContact(row.contactId)}>
                          {expanded ? "Hide Agents" : "Agents & permissions"}
                        </button>
                      )}
                      <button type="button" className="quiet" disabled={busy} aria-label={`Remove ${row.name}`} onClick={() => onRemove(row.contactId)}>Remove</button>
                    </div>
                    {expanded && renderContactDetail?.(row)}
                  </li>
                )
              })}
            </ul>
          )}
          {outgoingInvites.length > 0 && (
            <>
              <h3 className="card-title">Group invitations you sent</h3>
              <ul className="member-list" aria-label="Group invitations you sent">
                {outgoingInvites.map((inv) => (
                  <li key={inv.inviteId} className="member-row" data-state={inv.state}>
                    <span className="member-name">
                      Invited <strong>{inv.contactName}</strong> to “{inv.groupName}”
                      <span className="muted"> · waiting for them</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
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

/** C2 expandable detail panel per active contact: manage what you share with them + inspect/call Agents they shared with you. */
export function ContactC2Panel({
  contact, localAgents,
}: {
  contact: ContactRowView
  localAgents: readonly AgentView[]
}) {
  const owned = localAgents.filter((a) => a.owned && a.enabled && a.kind !== "a2a")
  const [grants, setGrants] = useState<ContactGrantsView | null>(null)
  const [allowGroupInvites, setAllowGroupInvites] = useState(true)
  const [grantedMap, setGrantedMap] = useState<Record<string, { enabled: boolean; dailyRuns: string; usedToday: number }>>({})
  const [grantsBusy, setGrantsBusy] = useState(false)
  const [grantsNote, setGrantsNote] = useState<Feedback>(null)

  const [peerAgents, setPeerAgents] = useState<ContactPeerAgentView[] | null>(null)
  const [peerBusy, setPeerBusy] = useState(false)
  const [peerNote, setPeerNote] = useState<Feedback>(null)

  const [askingAgentId, setAskingAgentId] = useState<string | null>(null)
  const [askInput, setAskInput] = useState("")
  const [askBusy, setAskBusy] = useState(false)
  const [askConvByAgent, setAskConvByAgent] = useState<Record<string, string>>({})
  const [askHistoryByAgent, setAskHistoryByAgent] = useState<Record<string, Array<{ role: "you" | "agent"; text: string }>>>({})

  const syncGrantForm = (view: ContactGrantsView): void => {
    setGrants(view)
    setAllowGroupInvites(view.allowGroupInvites)
    const next: Record<string, { enabled: boolean; dailyRuns: string; usedToday: number }> = {}
    for (const row of view.agents) {
      next[row.agentId] = {
        enabled: true,
        dailyRuns: row.dailyRuns === null ? "" : String(row.dailyRuns),
        usedToday: row.usedToday,
      }
    }
    setGrantedMap(next)
  }

  const loadGrants = async (): Promise<void> => {
    setGrantsBusy(true)
    const r = await window.flybots.contactGrants(contact.contactId)
    setGrantsBusy(false)
    if (r.ok) { syncGrantForm(r.value); setGrantsNote(null) }
    else setGrantsNote({ tone: "warn", text: engineWords(r.error.message) })
  }

  const loadPeerAgents = async (): Promise<void> => {
    setPeerBusy(true)
    setPeerNote(null)
    const r = await window.flybots.contactPeerAgents(contact.contactId)
    setPeerBusy(false)
    if (r.ok) setPeerAgents(r.value)
    else setPeerNote({ tone: "warn", text: engineWords(r.error.message) })
  }

  useEffect(() => {
    void loadGrants()
    void loadPeerAgents()
  }, [contact.contactId])

  const saveGrants = async (): Promise<void> => {
    const entries: Array<{ agentId: string; dailyRuns: number | null }> = []
    for (const [agentId, entry] of Object.entries(grantedMap)) {
      if (!entry.enabled) continue
      const trimmed = entry.dailyRuns.trim()
      if (trimmed === "") {
        entries.push({ agentId, dailyRuns: null })
      } else {
        const parsed = Number(trimmed)
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > CONTACT_DAILY_RUNS_MAX) {
          setGrantsNote({ tone: "warn", text: `Daily run limit for ${agentId} must be 0..${CONTACT_DAILY_RUNS_MAX} or empty.` })
          return
        }
        entries.push({ agentId, dailyRuns: parsed })
      }
    }
    setGrantsBusy(true); setGrantsNote(null)
    const r = await window.flybots.setContactGrants(contact.contactId, { allowGroupInvites, agents: entries })
    setGrantsBusy(false)
    if (r.ok) {
      syncGrantForm(r.value)
      setGrantsNote({ tone: "ok", text: "Saved permissions for this contact." })
    } else {
      setGrantsNote({ tone: "warn", text: engineWords(r.error.message) })
    }
  }

  const sendAsk = async (agentId: string): Promise<void> => {
    const text = askInput.trim()
    if (text === "") return
    setAskBusy(true); setPeerNote(null)
    setAskInput("")
    setAskHistoryByAgent((cur) => ({
      ...cur,
      [agentId]: [...(cur[agentId] ?? []), { role: "you", text }],
    }))
    const convId = askConvByAgent[agentId]
    const r = await window.flybots.askContactPeerAgent(contact.contactId, agentId, {
      message: text,
      ...(convId === undefined ? {} : { conversationId: convId }),
    })
    setAskBusy(false)
    if (!r.ok) {
      setPeerNote({ tone: "warn", text: engineWords(r.error.message) })
      return
    }
    setAskConvByAgent((cur) => ({ ...cur, [agentId]: r.value.conversationId }))
    const replyText = r.value.answer || r.value.question || `(status: ${r.value.status})`
    setAskHistoryByAgent((cur) => ({
      ...cur,
      [agentId]: [...(cur[agentId] ?? []), { role: "agent", text: replyText }],
    }))
    void loadPeerAgents()
  }

  return (
    <div className="contact-c2-panel" aria-label={`Agents and permissions for ${contact.name}`}>
      <div className="contact-c2-section">
        <div className="network-global-head">
          <strong>What you share with {contact.name}</strong>
          <button type="button" className="primary network-row-btn" disabled={grantsBusy || grants === null} onClick={() => { void saveGrants() }}>
            {grantsBusy ? "Saving…" : "Save permissions"}
          </button>
        </div>
        <label className="network-inline-toggle">
          <input type="checkbox" checked={allowGroupInvites} disabled={grantsBusy} onChange={(e) => setAllowGroupInvites(e.target.checked)} />
          <span>Allow {contact.name} to invite me to groups and start 1:1 chats</span>
        </label>
        {owned.length === 0 ? (
          <p className="muted">No enabled local Agents to share.</p>
        ) : (
          <ul className="member-list" aria-label={`Share local Agents with ${contact.name}`}>
            {owned.map((a) => {
              const entry = grantedMap[a.agentId] ?? { enabled: false, dailyRuns: "", usedToday: 0 }
              return (
                <li key={a.agentId} className="member-row">
                  <label className="network-inline-toggle member-name">
                    <input
                      type="checkbox"
                      checked={entry.enabled}
                      disabled={grantsBusy}
                      onChange={(e) => setGrantedMap((cur) => ({
                        ...cur,
                        [a.agentId]: { ...entry, enabled: e.target.checked },
                      }))}
                    />
                    <span>{a.name}</span>
                    {entry.usedToday > 0 && <span className="muted"> · used today: {entry.usedToday}</span>}
                  </label>
                  {entry.enabled && (
                    <input
                      type="number"
                      className="network-port-input"
                      aria-label={`Daily run limit for ${a.name}`}
                      min={0}
                      max={CONTACT_DAILY_RUNS_MAX}
                      placeholder="Unlimited"
                      value={entry.dailyRuns}
                      disabled={grantsBusy}
                      onChange={(e) => setGrantedMap((cur) => ({
                        ...cur,
                        [a.agentId]: { ...entry, dailyRuns: e.target.value },
                      }))}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {grantsNote !== null && <p className={`network-inline-note ${grantsNote.tone === "warn" ? "warn" : ""}`} role={grantsNote.tone === "warn" ? "alert" : "status"}>{grantsNote.text}</p>}
      </div>

      <div className="contact-c2-section">
        <div className="network-global-head">
          <strong>Agents {contact.name} shared with you</strong>
          <button type="button" className="network-row-btn" disabled={peerBusy} onClick={() => { void loadPeerAgents() }}>
            {peerBusy ? "Checking…" : "Refresh"}
          </button>
        </div>
        {peerNote !== null && <p className={`network-inline-note ${peerNote.tone === "warn" ? "warn" : ""}`} role="alert">{peerNote.text}</p>}
        {peerAgents === null && peerBusy && <p className="muted">Asking {contact.name}'s computer…</p>}
        {peerAgents !== null && peerAgents.length === 0 && (
          <p className="muted">{contact.name} has not shared any Agents with you yet.</p>
        )}
        {peerAgents !== null && peerAgents.length > 0 && (
          <ul className="member-list" aria-label={`Agents shared by ${contact.name}`}>
            {peerAgents.map((agent) => {
              const budgetText = agent.dailyRuns === null
                ? "Unlimited"
                : `${agent.remainingToday ?? Math.max(0, agent.dailyRuns - agent.usedToday)}/${agent.dailyRuns} left today`
              const open = askingAgentId === agent.agentId
              const history = askHistoryByAgent[agent.agentId] ?? []
              return (
                <li key={agent.agentId} className="contact-peer-agent">
                  <div className="member-row">
                    <span className="member-name">
                      <strong>{agent.name}</strong>
                      {agent.description !== "" && <span className="muted"> — {agent.description}</span>}
                      <span className="chip">{budgetText}</span>
                    </span>
                    <button type="button" className="network-row-btn" onClick={() => setAskingAgentId(open ? null : agent.agentId)}>
                      {open ? "Close" : "Ask"}
                    </button>
                  </div>
                  {open && (
                    <div className="contact-peer-ask">
                      {history.length > 0 && (
                        <div className="contact-peer-history">
                          {history.map((turn, idx) => (
                            <p key={idx} className={turn.role === "you" ? "muted" : ""}>
                              <strong>{turn.role === "you" ? "You" : agent.name}:</strong> {turn.text}
                            </p>
                          ))}
                        </div>
                      )}
                      <form className="network-inline-row" onSubmit={(e) => { e.preventDefault(); void sendAsk(agent.agentId) }}>
                        <input
                          type="text"
                          className="contact-ask-input"
                          aria-label={`Ask ${agent.name}`}
                          placeholder={`Message ${agent.name} over signed contact link…`}
                          value={askInput}
                          disabled={askBusy}
                          onChange={(e) => setAskInput(e.target.value)}
                        />
                        <button type="submit" className="primary" disabled={askBusy || askInput.trim() === ""}>
                          {askBusy ? "Sending…" : "Send"}
                        </button>
                        {history.length > 0 && (
                          <button type="button" className="quiet" disabled={askBusy} onClick={() => {
                            setAskConvByAgent((cur) => { const next = { ...cur }; delete next[agent.agentId]; return next })
                            setAskHistoryByAgent((cur) => ({ ...cur, [agent.agentId]: [] }))
                          }}>New thread</button>
                        )}
                      </form>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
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

interface ContactsPanelProps {
  agents?: readonly AgentView[] | undefined
  onOpenGroup?: ((botId: string, groupId: string) => void) | undefined
}

/** Network → Contacts: reads contacts + C4 group invites, handles 1-click DM, C2 grants/peer Agents, and contact card dialogs. */
export function ContactsPanel({ agents = [], onOpenGroup }: ContactsPanelProps = {}) {
  const [view, setView] = useState<ContactsView | null>(null)
  const [groupInvites, setGroupInvites] = useState<ContactGroupInviteRowView[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [dialog, setDialog] = useState<"share" | "add" | null>(null)
  const apply = (result: Awaited<ReturnType<typeof window.flybots.listContacts>>): void => {
    if (result.ok) setView(result.value)
    else setFeedback({ tone: "warn", text: engineWords(result.error.message) })
  }
  const readInvites = async (): Promise<void> => {
    const r = await window.flybots.contactGroupInvites()
    if (r.ok && r.value.supported) setGroupInvites(r.value.invites)
  }
  const read = async (): Promise<void> => {
    apply(await window.flybots.listContacts())
    await readInvites()
  }
  useEffect(() => {
    void read()
    return window.flybots.onAccountChanged((hint) => {
      if (hint.kind === "contacts" || hint.kind === "groups" || hint.kind === "reset") void read()
    })
  }, [])
  const act = (run: () => Promise<Awaited<ReturnType<typeof window.flybots.listContacts>>>, done?: string): void => {
    void (async () => {
      setBusy(true); setFeedback(null)
      const result = await run()
      setBusy(false)
      apply(result)
      await readInvites()
      if (result.ok && done !== undefined) setFeedback({ tone: "ok", text: done })
    })()
  }
  return (
    <>
      <ContactsListView
        view={view}
        busy={busy}
        feedback={feedback}
        groupInvites={groupInvites}
        localAgents={agents}
        expandedContactId={expandedId}
        onToggleContact={(id) => setExpandedId((cur) => (cur === id ? null : id))}
        renderContactDetail={(row) => <ContactC2Panel contact={row} localAgents={agents} />}
        onChat={(contactId) => {
          void (async () => {
            setBusy(true); setFeedback(null)
            const r = await window.flybots.openContactChat(contactId)
            setBusy(false)
            if (!r.ok) { setFeedback({ tone: "warn", text: engineWords(r.error.message) }); return }
            if (r.value.pending) {
              setFeedback({ tone: "ok", text: "1:1 chat opened. Their computer is offline right now — they will join automatically when it reconnects." })
            }
            onOpenGroup?.(r.value.botId, r.value.groupId)
          })()
        }}
        onAcceptGroupInvite={(inviteId, selectedAgents, asHumanOnly) => {
          void (async () => {
            setBusy(true); setFeedback(null)
            const r = await window.flybots.acceptContactGroupInvite(inviteId, { agents: selectedAgents, asHumanOnly })
            setBusy(false)
            if (!r.ok) { setFeedback({ tone: "warn", text: engineWords(r.error.message) }); return }
            await readInvites()
            onOpenGroup?.(r.value.botId, r.value.groupId)
          })()
        }}
        onDeclineGroupInvite={(inviteId) => {
          void (async () => {
            setBusy(true); setFeedback(null)
            const r = await window.flybots.declineContactGroupInvite(inviteId)
            setBusy(false)
            if (r.ok) setGroupInvites(r.value.invites)
            else setFeedback({ tone: "warn", text: engineWords(r.error.message) })
          })()
        }}
        onShare={() => setDialog("share")}
        onAdd={() => setDialog("add")}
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
            if (expandedId === id) setExpandedId(null)
            setView(result.value)
          })()
        }}
      />
      {dialog === "share" && <ShareCardDialog onClose={() => setDialog(null)} />}
      {dialog === "add" && <AddContactDialog onClose={() => setDialog(null)} onAdded={(next, message) => { setView(next); setFeedback({ tone: "ok", text: message }) }} />}
    </>
  )
}
