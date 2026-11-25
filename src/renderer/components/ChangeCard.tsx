import { engineWords } from "../../shared/engine-words.ts"
import type { ApprovalDecision, ChangeItemView, PlacementView, StandingScopeView } from "../../shared/model.ts"
import type { PlaceChoice } from "../../shared/ipc.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"
import { canAskAgain } from "../state/onboarding.ts"
import { cardKind, formatExpiry, NEEDS_INPUT_SECURE_TEXT, NEEDS_INPUT_TEXT, placementChoice, placementSentence, settledState, settledText, standingOffer, type ChangeEntry, type PlacementChoice } from "../state/changes.ts"

export interface ChangeCardOAuthUi {
  byServer: Readonly<Record<string, McpOAuthEntry>>
  onAuthorize(serverId: string): void
  onCheckStatus(serverId: string): void
}

export interface ChangeCardActions {
  /** `where` (only with `approve`, only on a proposal that names a machine): create it on that machine ("there") or on the machine it was proposed on ("here"). */
  decide(entry: ChangeEntry, decision: ApprovalDecision, where?: PlaceChoice): void
  /** The proposing Agent's name, where the card knows it (the conversation's Agent); absent in the inbox. */
  agentName?: string | undefined
  undo(entry: ChangeEntry): void
  dismissNotice(entry: ChangeEntry): void
  /** Opens the secure-input window for a Change that needs a value. Absent where the server cannot take one in Flybots (then the card only explains). */
  openSecure?(entry: ChangeEntry): void
  /** Chat only: sends the one fixed "propose your instructions again" message. Absent where there is no conversation to send it in (the inbox). */
  askAgain?(entry: ChangeEntry): void
  /** Whether the conversation can take a message now (no run in progress). */
  canAskAgain?: boolean
  /** OAuth loopback handoff when this Change added/targets an OAuth MCP server. */
  oauth?: ChangeCardOAuthUi | undefined
}

function OAuthActionBar({ serverId, oauth }: { serverId: string; oauth: ChangeCardOAuthUi }) {
  const entry = oauth.byServer[serverId]
  const status = entry?.status?.status
  const configured = entry?.status?.configured === true
  const busy = entry?.busy === true
  return (
    <div className="choices">
      {(status === "completed" || configured) ? (
        <>
          <span className="chip">OAuth authorized</span>
          <button type="button" className="quiet" disabled={busy} onClick={() => oauth.onAuthorize(serverId)}>
            {busy ? "Opening…" : "Re-authorize…"}
          </button>
        </>
      ) : status === "pending" ? (
        <>
          <span className="chip">Waiting for browser sign-in…</span>
          <button type="button" disabled={busy} onClick={() => oauth.onAuthorize(serverId)}>
            {busy ? "Opening…" : "Open browser again"}
          </button>
          <button type="button" className="quiet" onClick={() => oauth.onCheckStatus(serverId)}>Check status</button>
        </>
      ) : (
        <>
          {(status === "expired" || status === "failed") && (
            <span className="chip chip-bad">{status === "expired" ? "OAuth expired" : "OAuth failed"}</span>
          )}
          <button type="button" className="primary" disabled={busy} onClick={() => oauth.onAuthorize(serverId)}>
            {busy ? "Opening browser…" : "Authorize in browser…"}
          </button>
        </>
      )}
      {entry?.error != null && <p className="note warn" role="alert">{entry.error}</p>}
    </div>
  )
}

const ACTION_WORD: Record<ChangeItemView["action"], string> = { set: "Set", add: "Add", change: "Change", remove: "Remove" }

/** Exactly what "always" would cover, and where it is undone (design D5). Shown before the owner chooses the third action. */
export function StandingScopeLine({ scope }: { scope: StandingScopeView }) {
  return (
    <p className="muted standing-scope">
      Always allow <code>{scope.toolClass}</code> ({scope.label}) for {scope.agentName ?? scope.agentId} only. Revoke any time in Settings → Standing approvals.
    </p>
  )
}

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

/**
 * The buttons of a proposal that names a machine (`agentPlacement`). `there`: "Create on <machine>" is the primary action and "Create here
 * instead" the secondary; `unknown`: no such machine, so "Create here instead" is the one way forward besides Reject. The caller adds Reject.
 */
export function PlacementButtons({ choice, busy, decide }: { choice: PlacementChoice; busy: boolean; decide(where: PlaceChoice): void }) {
  const here = <button key="here" className={choice.kind === "unknown" ? "primary" : "quiet"} disabled={busy} onClick={() => decide("here")}>Create here instead</button>
  return choice.kind === "there"
    ? <><button key="there" className="primary" disabled={busy} onClick={() => decide("there")}>{busy ? "Creating…" : `Create on ${choice.machine}`}</button>{here}</>
    : here
}

/** The sentence a proposal that names a machine carries on its card. */
export function PlacementLine({ placement, agentName }: { placement: PlacementView | undefined; agentName?: string | undefined }) {
  const choice = placementChoice(placement)
  return choice === null ? null : <p className="card-text" data-testid="placement-line">{placementSentence(choice, agentName)}</p>
}

/** The items of a Change, shown as text (the secure-input window shows the same ones). */
export function ChangeItems({ items }: { items: readonly ChangeItemView[] }) {
  return items.length === 0 ? null : <ul className="change-items">{items.map((item, index) => <Item key={index} item={item} />)}</ul>
}

/**
 * A configuration Change that asks the reader something, drawn by the app from the server's structured fields (design D9):
 * an Agent's message text can say anything, so nothing here comes from it. Only the two kinds that wait for the reader are
 * cards — confirm and needs input. Applied and settled Changes are drawn by `ChangeTrace` instead.
 */
export function ChangeCard({ entry, now, actions, compact = false }: { entry: ChangeEntry; now: number; actions: ChangeCardActions; /** In the dock above the composer: one line and the buttons, the rest behind "Details". */ compact?: boolean }) {
  const { change, busy, notice } = entry
  const kind = cardKind(change, now)
  const from = change.origin === "model" ? "Proposed by the Agent" : "Started from Flybots"
  const title = kind === "receipt" ? "Applied" : kind === "confirm" ? "Needs your approval" : kind === "needs_input" ? "Needs input" : null
  const settled = kind === "settled" ? settledText(settledState(change, now)) : null
  const choice = kind === "confirm" ? placementChoice(change.placement) : null
  // A proposal that names a machine is not "always allowed": each one is a decision about where an Agent lives.
  const standing = kind === "confirm" && choice === null ? standingOffer(change) : null
  const noticeLine = notice !== null && (
    <p className={notice.kind === "standing" || notice.kind === "placed" ? "note" : "note warn"} role={notice.kind === "standing" || notice.kind === "placed" ? "status" : "alert"}>{notice.text} <button className="quiet" onClick={() => actions.dismissNotice(entry)}>Dismiss</button></p>
  )
  if (compact && (kind === "confirm" || kind === "needs_input")) {
    const expiry = formatExpiry(change.expiresAt, now)
    return (
      <div className={`ask change-${kind}`} role="group" aria-label={`Change: ${change.summary}`} data-change-id={change.changeId} data-change-kind={kind}>
        <div className="ask-line">
          <span className="ask-title">{title}</span>
          <span className="ask-summary" title={change.summary}>{change.summary}</span>
          <span className="ask-actions">
            {kind === "confirm" && choice === null && <button className="primary" disabled={busy !== null} onClick={() => actions.decide(entry, "approve")}>{busy === "approve" ? "Approving…" : "Approve"}</button>}
            {kind === "confirm" && choice !== null && <PlacementButtons choice={choice} busy={busy !== null} decide={(where) => actions.decide(entry, "approve", where)} />}
            {kind === "needs_input" && actions.openSecure !== undefined && <button className="primary" disabled={busy !== null} onClick={() => actions.openSecure!(entry)}>Enter in secure window…</button>}
            <button disabled={busy !== null} onClick={() => actions.decide(entry, "reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
            {standing !== null && <button className="quiet" disabled={busy !== null} title={`批准并以后同类自动批准 · Always allow ${standing.toolClass} (${standing.label}) for ${standing.agentName ?? standing.agentId} only. Revoke any time in Settings → Standing approvals.`} onClick={() => actions.decide(entry, "approve_always")}>{busy === "approve_always" ? "Approving…" : "Always allow"}</button>}
          </span>
        </div>
        {choice !== null && <PlacementLine placement={change.placement} agentName={actions.agentName} />}
        {noticeLine}
        <details className="ask-details">
          <summary>Details<span className="muted"> · {from}{expiry === "" ? "" : ` · ${expiry}`}</span></summary>
          <ChangeItems items={change.items} />
          {kind === "needs_input" && <p className="card-text">{actions.openSecure === undefined ? engineWords(NEEDS_INPUT_TEXT) : NEEDS_INPUT_SECURE_TEXT}</p>}
          {kind === "needs_input" && change.fields.length > 0 && <p className="muted">Requested fields: {change.fields.map((field) => field.kind === "file" ? `${field.label} (a file)` : field.label).join(", ")}</p>}
          {standing !== null && <StandingScopeLine scope={standing} />}
        </details>
      </div>
    )
  }
  return (
    <div className={`card change change-${kind}`} role="group" aria-label={`Change: ${change.summary}`} data-change-id={change.changeId} data-change-kind={kind}>
      <p className="card-title">{settled !== null ? settled.title : title}<span className="chip">{from}</span></p>
      <p className="card-text">{change.summary}</p>
      {choice !== null && <PlacementLine placement={change.placement} agentName={actions.agentName} />}
      <ChangeItems items={change.items} />
      {noticeLine}
      {kind === "confirm" && (
        <>
          <p className="muted">{formatExpiry(change.expiresAt, now)}</p>
          {standing !== null && <StandingScopeLine scope={standing} />}
          <div className="choices">
            {choice === null
              ? <button className="primary" disabled={busy !== null} onClick={() => actions.decide(entry, "approve")}>{busy === "approve" ? "Approving…" : "Approve"}</button>
              : <PlacementButtons choice={choice} busy={busy !== null} decide={(where) => actions.decide(entry, "approve", where)} />}
            <button disabled={busy !== null} onClick={() => actions.decide(entry, "reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
            {standing !== null && (
              <button disabled={busy !== null} title="批准并以后同类自动批准" onClick={() => actions.decide(entry, "approve_always")}>{busy === "approve_always" ? "Approving…" : "Approve & always allow this kind"}</button>
            )}
          </div>
        </>
      )}
      {kind === "needs_input" && (
        <>
          <p className="card-text">{actions.openSecure === undefined ? engineWords(NEEDS_INPUT_TEXT) : NEEDS_INPUT_SECURE_TEXT}</p>
          {change.fields.length > 0 && <p className="muted">Requested fields: {change.fields.map((field) => field.kind === "file" ? `${field.label} (a file)` : field.label).join(", ")}</p>}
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
          {change.oauthServerId !== undefined && actions.oauth !== undefined && (
            <OAuthActionBar serverId={change.oauthServerId} oauth={actions.oauth} />
          )}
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

/**
 * A Change that asks nothing: applied, or settled by the server or by an earlier answer. It reads as one small line at the
 * right of the conversation, like the trace of a call to another Agent, so the answer itself keeps the room. It is drawn from
 * the same structured fields as the card, and keeps the actions that still mean something here (Undo, Ask again).
 */
export function ChangeTrace({ entry, now, actions }: { entry: ChangeEntry; now: number; actions: ChangeCardActions }) {
  const { change, busy, notice } = entry
  const kind = cardKind(change, now)
  const state = settledState(change, now)
  const word = kind === "receipt" ? "Applied" : settledText(state).title
  const details = kind === "receipt"
    ? change.outcome === null ? [] : [change.outcome]
    : [settledText(state).next, ...(change.outcome === null ? [] : [`VoxLoom says: ${change.outcome}`]), ...(change.failureCode === undefined ? [] : [`Reason: ${change.failureCode}`])]
  const undoable = kind === "receipt" && change.undoable
  const askable = kind === "settled" && actions.askAgain !== undefined && canAskAgain(change, now)
  return (
    <div className={`change-trace change-trace-${kind}`} role="group" aria-label={`Change: ${change.summary}`} data-change-id={change.changeId} data-change-kind={kind} data-change-state={kind === "receipt" ? "applied" : state}>
      <span className="change-trace-dot" aria-hidden="true" />
      <span className="change-trace-word">{word}</span>
      <span className="change-trace-summary">{change.summary}</span>
      {undoable && <button className="quiet" disabled={busy !== null} onClick={() => actions.undo(entry)}>{busy === "undo" ? "Undoing…" : "Undo"}</button>}
      {kind === "receipt" && change.oauthServerId !== undefined && actions.oauth !== undefined && (
        <OAuthActionBar serverId={change.oauthServerId} oauth={actions.oauth} />
      )}
      {askable && <button className="quiet" disabled={actions.canAskAgain === false} title={actions.canAskAgain === false ? "Wait for the current answer to finish." : undefined} onClick={() => actions.askAgain!(entry)}>Ask again</button>}
      {details.map((line, index) => <span className="change-trace-detail" key={index}>{line}</span>)}
      {notice !== null && <span className={notice.kind === "standing" || notice.kind === "placed" ? "change-trace-detail" : "change-trace-detail warn"} role={notice.kind === "standing" || notice.kind === "placed" ? "status" : "alert"}>{notice.text} <button className="quiet" onClick={() => actions.dismissNotice(entry)}>Dismiss</button></span>}
    </div>
  )
}
