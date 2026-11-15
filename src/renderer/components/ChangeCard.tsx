import type { ChangeItemView } from "../../shared/model.ts"
import { canAskAgain } from "../state/onboarding.ts"
import { cardKind, formatExpiry, NEEDS_INPUT_SECURE_TEXT, NEEDS_INPUT_TEXT, settledState, settledText, type ChangeEntry } from "../state/changes.ts"

export interface ChangeCardActions {
  decide(entry: ChangeEntry, decision: "approve" | "reject"): void
  undo(entry: ChangeEntry): void
  dismissNotice(entry: ChangeEntry): void
  /** Opens the secure-input window for a Change that needs a value. Absent where the server cannot take one in Flybots (then the card only explains). */
  openSecure?(entry: ChangeEntry): void
  /** Chat only: sends the one fixed "propose your instructions again" message. Absent where there is no conversation to send it in (the inbox). */
  askAgain?(entry: ChangeEntry): void
  /** Whether the conversation can take a message now (no run in progress). */
  canAskAgain?: boolean
}

const ACTION_WORD: Record<ChangeItemView["action"], string> = { set: "Set", add: "Add", change: "Change", remove: "Remove" }

/** One item: what it is, and its before and after. Everything is text (React escapes it); the full value is shown where the server sent one. */
function Item({ item }: { item: ChangeItemView }) {
  const full = item.text !== undefined && item.text !== item.after
  return (
    <li className="change-item">
      <span className="change-label">{ACTION_WORD[item.action]} {item.label}</span>
      {item.before !== "" && <div className="change-before"><span className="muted">Before: </span>{item.before}</div>}
      {item.after !== "" && <div className="change-after"><span className="muted">After: </span>{full ? item.text : item.after}</div>}
    </li>
  )
}

/** The items of a Change, shown as text (the secure-input window shows the same ones). */
export function ChangeItems({ items }: { items: readonly ChangeItemView[] }) {
  return items.length === 0 ? null : <ul className="change-items">{items.map((item, index) => <Item key={index} item={item} />)}</ul>
}

/**
 * A configuration Change, drawn by the app from the server's structured fields (design D9): an Agent's message text can
 * say anything, so nothing here comes from it. Four looks: receipt, confirm, needs input, settled.
 */
export function ChangeCard({ entry, now, actions }: { entry: ChangeEntry; now: number; actions: ChangeCardActions }) {
  const { change, busy, notice } = entry
  const kind = cardKind(change, now)
  const from = change.origin === "model" ? "Proposed by the Agent" : "Started from Flybots"
  const title = kind === "receipt" ? "Applied" : kind === "confirm" ? "Needs your approval" : kind === "needs_input" ? "Needs input" : null
  const settled = kind === "settled" ? settledText(settledState(change, now)) : null
  return (
    <div className={`card change change-${kind}`} role="group" aria-label={`Change: ${change.summary}`} data-change-id={change.changeId} data-change-kind={kind}>
      <p className="card-title">{settled !== null ? settled.title : title}<span className="chip">{from}</span></p>
      <p className="card-text">{change.summary}</p>
      <ChangeItems items={change.items} />
      {notice !== null && (
        <p className={`note warn`} role="alert">{notice.text} <button className="quiet" onClick={() => actions.dismissNotice(entry)}>Dismiss</button></p>
      )}
      {kind === "confirm" && (
        <>
          <p className="muted">{formatExpiry(change.expiresAt, now)}</p>
          <div className="choices">
            <button className="primary" disabled={busy !== null} onClick={() => actions.decide(entry, "approve")}>{busy === "approve" ? "Approving…" : "Approve"}</button>
            <button disabled={busy !== null} onClick={() => actions.decide(entry, "reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
          </div>
        </>
      )}
      {kind === "needs_input" && (
        <>
          <p className="card-text">{actions.openSecure === undefined ? NEEDS_INPUT_TEXT : NEEDS_INPUT_SECURE_TEXT}</p>
          <p className="muted">{formatExpiry(change.expiresAt, now)}</p>
          <div className="choices">
            {actions.openSecure !== undefined && <button className="primary" disabled={busy !== null} onClick={() => actions.openSecure!(entry)}>Enter in secure window…</button>}
            <button disabled={busy !== null} onClick={() => actions.decide(entry, "reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
          </div>
        </>
      )}
      {kind === "receipt" && (
        <>
          {change.outcome !== null && <p className="muted">{change.outcome}</p>}
          {change.undoable
            ? <div className="choices"><button disabled={busy !== null} onClick={() => actions.undo(entry)}>{busy === "undo" ? "Undoing…" : "Undo"}</button></div>
            : <p className="muted">This change cannot be undone from here.</p>}
        </>
      )}
      {settled !== null && (
        <>
          <p className="muted">{settled.next}</p>
          {actions.askAgain !== undefined && canAskAgain(change, now) && (
            <div className="choices"><button disabled={actions.canAskAgain === false} title={actions.canAskAgain === false ? "Wait for the current answer to finish." : undefined} onClick={() => actions.askAgain!(entry)}>Ask again</button></div>
          )}
          {change.outcome !== null && <p className="muted">VoxLoom says: {change.outcome}</p>}
          {change.failureCode !== undefined && <p className="muted">Reason: {change.failureCode}</p>}
        </>
      )}
    </div>
  )
}
