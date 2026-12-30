import { useEffect, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { ContactRowView } from "../../shared/contacts.ts"
import { INVITE_EXPIRIES, type InvitationView, type InviteExpiry, type InviteOutcome } from "../../shared/group-people.ts"
import { Modal } from "./BundleDialogs.tsx"

const STATE_WORDS: Record<InvitationView["state"], string> = { open: "可使用", used: "已使用", declined: "已拒绝", revoked: "已撤回", expired: "已过期" }

interface ViewProps {
  outcome: InviteOutcome | null
  invitations: InvitationView[] | null
  contacts?: readonly ContactRowView[] | undefined
  invitedContacts?: ReadonlySet<string> | undefined
  expiry: InviteExpiry
  note: string
  busy: boolean
  feedback: { tone: "ok" | "warn"; text: string } | null
  onExpiry(days: InviteExpiry): void
  onNote(note: string): void
  onCreate(rotate?: boolean): void
  onCopy(): void
  onRevoke(invitationId: string): void
  onInviteContact?: ((contactId: string) => void) | undefined
  onClose(): void
}

/** The invitation dialog: 1-click reusable Team Card, plus 1-click invite from active Contacts (C4). */
export function InviteDialogView({
  outcome, invitations, contacts = [], invitedContacts, busy, feedback,
  onCreate, onCopy, onRevoke, onInviteContact, onClose,
}: ViewProps) {
  const activeContacts = contacts.filter((row) => row.state === "active")
  return (
    <Modal title="团队名片与邀请" busy={busy} onClose={onClose}>
      <h3 className="card-title">团队名片（可多人重复加入）</h3>
      {outcome?.status === "no_public_origin" ? (
        <p className="note warn" role="alert">{outcome.reason}</p>
      ) : (
        <>
          <p className="muted">一张团队名片可以发给所有人，加入后会自动进入同一个团队群聊。重置后旧名片立即失效。</p>
          <div className="choices">
            {outcome?.status === "ready" ? (
              <button type="button" className="primary" disabled={busy} onClick={onCopy}>复制团队名片</button>
            ) : (
              <button type="button" className="primary" disabled={busy} onClick={() => onCreate(false)}>复制团队名片</button>
            )}
            <button type="button" disabled={busy} onClick={() => onCreate(true)}>重置团队名片</button>
          </div>
          {outcome?.status === "ready" && <p className="muted">指纹：<code>{outcome.fingerprint}</code> · 有效期至 {new Date(outcome.expiresAt).toLocaleDateString()}</p>}
        </>
      )}
      {activeContacts.length > 0 && onInviteContact !== undefined && (
        <section aria-label="邀请好友">
          <h3 className="card-title">拉好友进群</h3>
          <ul className="member-list">
            {activeContacts.map((contact) => {
              const sent = invitedContacts?.has(contact.contactId) === true
              return (
                <li key={contact.contactId} className="member-row">
                  <span className="member-name">{contact.name}</span>
                  <button type="button" className={sent ? "quiet" : "primary"} disabled={busy || sent} onClick={() => onInviteContact(contact.contactId)}>
                    {sent ? "已邀请" : "拉进群"}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {feedback !== null && <p className={`note ${feedback.tone === "warn" ? "warn" : ""}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>}
      <h3 className="card-title">已发出的名片</h3>
      {invitations === null ? <p className="muted" role="status">正在读取…</p> : invitations.length === 0 ? <p className="muted">还没有团队名片。</p> : (
        <ul className="member-list">
          {invitations.map((item) => (
            <li key={item.invitationId} className="member-row" data-state={item.state}>
              <span className="member-name">{item.reusable ? "可重复" : "一次性"} · {STATE_WORDS[item.state]}{item.useCount !== undefined ? ` · 已加入 ${item.useCount} 人` : ""}{item.byYou ? " · 我发的" : ""} · {new Date(item.expiresAt).toLocaleDateString()} 到期{item.note !== null && <span className="muted"> — “{item.note}”</span>}</span>
              {item.state === "open" && <button type="button" className="quiet" disabled={busy} aria-label="撤回名片" onClick={() => onRevoke(item.invitationId)}>撤回</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="choices"><button type="button" disabled={busy} onClick={onClose}>关闭</button></div>
    </Modal>
  )
}

interface Props { botId: string; groupId: string; onClose(): void }

export function InviteDialog({ botId, groupId, onClose }: Props) {
  const [outcome, setOutcome] = useState<InviteOutcome | null>(null)
  const [invitations, setInvitations] = useState<InvitationView[] | null>(null)
  const [contacts, setContacts] = useState<ContactRowView[]>([])
  const [invitedContacts, setInvitedContacts] = useState<Set<string>>(() => new Set())
  const [expiry, setExpiry] = useState<InviteExpiry>(7)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const readList = async (): Promise<void> => {
    const result = await window.flybots.groupInvitations(botId, groupId)
    if (result.ok) { setInvitations(result.value.invitations); if (!result.value.supported && result.value.reason !== null) setFeedback({ tone: "warn", text: result.value.reason }) }
    else setFeedback({ tone: "warn", text: engineWords(result.error.message) })
  }
  useEffect(() => {
    void readList()
    void window.flybots.listContacts().then((r) => {
      if (r.ok && r.value.supported) setContacts(r.value.contacts)
    })
  }, [])
  // The code is dropped in the main process when the dialog closes.
  const close = (): void => { if (outcome?.status === "ready") void window.flybots.discardGroupInvite(outcome.handle); onClose() }
  return (
    <InviteDialogView
      outcome={outcome}
      invitations={invitations}
      contacts={contacts}
      invitedContacts={invitedContacts}
      expiry={expiry}
      note={note}
      busy={busy}
      feedback={feedback}
      onExpiry={setExpiry}
      onNote={setNote}
      onClose={close}
      onInviteContact={(contactId) => {
        void (async () => {
          setBusy(true); setFeedback(null)
          const r = await window.flybots.inviteContactToGroup(contactId, { groupId, expiresInDays: expiry, ...(note.trim() === "" ? {} : { note: note.trim() }) })
          setBusy(false)
          if (r.ok) {
            setInvitedContacts((cur) => new Set([...cur, contactId]))
            setFeedback({ tone: "ok", text: r.value.state === "accepted" ? `${r.value.contactName} 已进群。` : `已邀请 ${r.value.contactName}，对方在「联系人」里接受后就会进群。` })
            await readList()
          } else {
            setFeedback({ tone: "warn", text: engineWords(r.error.message) })
          }
        })()
      }}
      onCreate={(rotate) => {
        void (async () => {
          setBusy(true); setFeedback(null)
          const r = await window.flybots.inviteToGroup(botId, groupId, { reusable: true, ...(rotate ? { rotate: true } : {}), ...(note.trim() === "" ? {} : { note: note.trim() }) })
          if (!r.ok) { setBusy(false); setFeedback({ tone: "warn", text: engineWords(r.error.message) }); return }
          setOutcome(r.value)
          if (r.value.status === "ready") {
            const copied = await window.flybots.copyGroupInvite(r.value.handle)
            setFeedback(copied.ok ? { tone: "ok", text: rotate ? "已重置并复制新的团队名片。" : "团队名片已复制，发送给对方即可加入群聊。" } : { tone: "warn", text: engineWords(copied.error.message) })
          }
          setBusy(false)
          await readList()
        })()
      }}
      onCopy={() => { if (outcome?.status !== "ready") return; void (async () => { setBusy(true); const r = await window.flybots.copyGroupInvite(outcome.handle); setBusy(false); setFeedback(r.ok ? { tone: "ok", text: "邀请码已复制。" } : { tone: "warn", text: engineWords(r.error.message) }) })() }}
      onRevoke={(id) => { void (async () => { setBusy(true); const r = await window.flybots.revokeGroupInvitation(botId, groupId, id); setBusy(false); if (r.ok) setInvitations(r.value.invitations); else setFeedback({ tone: "warn", text: engineWords(r.error.message) }) })() }}
    />
  )
}
