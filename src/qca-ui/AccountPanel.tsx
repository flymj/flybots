// The QCA account panel: credential health per region, native connect/disconnect
// and notification delivery. The PAT never appears here — Connect opens the
// platform's own secure entry. Also exports the shared modal scaffolding.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { QcaGateway } from "./gateway.ts"
import { WorkspaceConnections } from "./QcaAgentSettings.tsx"
import type { QcaRegion } from "./model.ts"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"
import type { VoiceClient, VoiceStatus } from "./voice-client.ts"

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The shared modal: focus moves inside on open, Tab cycles within, Escape and
 * the scrim close, and focus returns to whatever opened it. The trap installs
 * exactly once — parent re-renders, busy toggles and resizes never yank focus
 * back to the background or restart the trap.
 */
export function QcaModal({ label, drawer = false, busy, onClose, children }: {
  label: string
  drawer?: boolean
  busy?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const busyRef = useRef(busy)
  busyRef.current = busy
  useEffect(() => {
    const dialog = dialogRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = (): HTMLElement[] => dialog === null ? [] :
      Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element => element.getClientRects().length > 0)
    // Initial focus lands inside the dialog (the first control, or the dialog
    // itself when nothing is focusable yet).
    const initial = focusables()[0] ?? dialog
    initial?.focus()
    const onKey = (event: KeyboardEvent) => {
      // Only the top layer handles Escape/Tab when the inspector opens a sheet.
      if (event.isComposing || event.keyCode === 229 || Array.from(document.querySelectorAll('[aria-modal="true"]')).at(-1) !== dialog) return
      if (event.key === "Escape") {
        if (busyRef.current === true) return
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key !== "Tab" || dialog === null) return
      const items = focusables()
      if (items.length === 0) { event.preventDefault(); dialog.focus(); return }
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement
      const inside = active instanceof HTMLElement && dialog.contains(active)
      if (event.shiftKey) {
        if (!inside || active === first || active === dialog) { event.preventDefault(); last.focus() }
      } else if (!inside || active === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener("keydown", onKey, true)
    return () => { document.removeEventListener("keydown", onKey, true); previous?.focus() }
    // Intentionally mount-only: refs carry the changing onClose/busy values.
  }, [])
  const layer = (
    <div className={drawer ? "inspector-drawer" : "qca-modal"}>
      <button type="button" className="scrim" aria-label="Close" tabIndex={-1} onClick={busy === true ? undefined : onClose} />
      <div className={drawer ? "drawer-body" : "qdialog"} ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  )
  // Keep nested sheets out of scrolling composers and message bubbles. They
  // still inherit the workspace theme and the current visual viewport.
  const host = typeof document !== "undefined" && document.querySelector(".qca")
  return host ? createPortal(layer, host) : layer
}

const REGIONS: { region: QcaRegion; name: string }[] = [
  { region: "global", name: "Global" },
  { region: "cn", name: "China" },
]

function credentialText(api: WorkspaceApi, region: QcaRegion): { label: string; dot: string } {
  const credential = api.state.credentials[region]
  if (!credential) return { label: "Checking…", dot: "qdot" }
  switch (credential.state) {
    case "connected": return { label: "Connected", dot: "qdot ok" }
    case "missing": return { label: "Not connected yet", dot: "qdot warn" }
    case "invalid": return { label: credential.detail ?? "Qoder refused the saved token. Connect again.", dot: "qdot bad" }
    default: return { label: credential.detail ?? "Secure storage is unavailable on this device.", dot: "qdot bad" }
  }
}

function notificationText(api: WorkspaceApi): string {
  const notifications = api.state.notifications
  if (!notifications) return "Checking…"
  switch (notifications.state) {
    case "connected": return "On. This device gets a nudge when a bot needs you — never the message text."
    case "registering": return "Turning on…"
    case "denied": return "Notifications are blocked for Flybots in the system settings."
    case "unavailable": return notifications.detail ?? "Notifications are not set up on this device yet."
    default: return notifications.detail ?? "Turning notifications on failed. Try again."
  }
}

/** The account that the person's computers and this device share. Address and password are typed in the platform's own sheet. */
function FlybotsAccount({ api }: { api: WorkspaceApi }) {
  const held = api.state.a2a?.account
  const view = held?.view
  const [leaving, setLeaving] = useState(false)
  const signedIn = view?.state === "signed_in"
  const text = view === undefined ? (held?.load === "error" ? "The account could not be read." : "Checking…")
    : view.state === "signed_out" ? "Sign in to see the agents and chats on your computer."
    : view.state === "expired" ? `${view.username} · your sign-in on this device has ended`
    : `${view.username} · ${view.server}`
  const problem = held?.error ?? view?.problem
  return <>
    <div className="account-row">
      <span className={signedIn && !problem ? "qdot ok" : view?.state === "expired" || problem ? "qdot bad" : "qdot"} aria-hidden="true" />
      <div className="account-body">
        <div className="account-name">Flybots</div>
        <div className="account-state">{text}</div>
        {problem && <div className="account-state" role="alert">{problem}</div>}
      </div>
      {view && !signedIn && <button type="button" className="qbtn primary" disabled={held?.busy} onClick={api.accountSignIn}>
        {held?.busy ? "Opening…" : view.state === "expired" ? "Sign in again" : "Sign in"}</button>}
      {!view && held?.load === "error" && <button type="button" className="qbtn" onClick={api.accountRefresh}>Retry</button>}
      {view && view.state !== "signed_out" && <button type="button" className="qbtn" disabled={held?.busy} onClick={() => setLeaving(true)}>
        {held?.busy ? "Working…" : "Sign out"}</button>}
    </div>
    <hr className="account-divider" />
    {leaving && <QcaModal label="Sign out of Flybots" onClose={() => setLeaving(false)}>
      <h2>Sign out of Flybots?</h2>
      <p className="qdialog-sub">This device forgets the sign-in, the account’s chats and unsent drafts for them. Everything stays on the server.</p>
      <div className="qdialog-actions">
        <button type="button" className="qbtn" onClick={() => setLeaving(false)}>Cancel</button>
        <button type="button" className="qbtn danger" onClick={() => { setLeaving(false); api.accountSignOut?.() }}>Sign out</button>
      </div>
    </QcaModal>}
  </>
}

export function AccountPanel({ api, gateway, voice, secureRevision, onClose }: { api: WorkspaceApi; gateway: QcaGateway; voice?: VoiceClient | undefined; secureRevision: number; onClose: () => void }) {
  const { state, dispatch } = api
  const [pending, setPending] = useState<{ action: "disconnect" | "switch"; region: QcaRegion; name: string }>()
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null)
  useEffect(() => {
    if (!voice) return
    let active = true
    void voice.status().then(next => { if (active) setVoiceStatus(next) }, () => { if (active) setVoiceStatus({ configured: false, label: "实时语音" }) })
    return () => { active = false }
  }, [voice])
  const select = (region: QcaRegion, name: string) => {
    if (Object.values(state.conversations).some(entry => entry.attachments?.length || entry.pickingAttachment)) {
      setPending({ action: "switch", region, name })
    } else dispatch({ type: "region", region })
  }
  const notifications = state.notifications
  const notificationOn = notifications?.state === "connected"
  const notificationBusy = state.notificationBusy || notifications?.state === "registering"
  return (
    <>
    <QcaModal label={api.accountSignIn ? "Accounts" : "QCA account"} onClose={onClose}>
      <h2>{api.accountSignIn ? "Accounts" : "QCA account"}</h2>
      {api.accountSignIn && <FlybotsAccount api={api} />}
      <p className="qdialog-sub">{api.accountSignIn && <strong>Qoder cloud bots. </strong>}Choose the region where you created your bots. Your device stores the token securely.</p>
      {REGIONS.map(({ region, name }) => {
        const text = credentialText(api, region)
        const credential = state.credentials[region]
        const busy = state.credentialBusy === region
        const connected = credential?.state === "connected"
        return (
          <div className="account-row" key={region}>
            <span className={text.dot} aria-hidden="true" />
            <div className="account-body">
              <div className="account-name">{name}</div>
              <div className="account-state">{text.label}</div>
              <label className="account-use">
                <input
                  type="radio" name="qca-region" checked={state.region === region}
                  onChange={() => select(region, name)}
                />
                Use this region
              </label>
            </div>
            {connected
              ? <button type="button" className="qbtn" disabled={busy} onClick={() => setPending({ action: "disconnect", region, name })}>{busy ? "Working…" : "Disconnect"}</button>
              : <button type="button" className="qbtn primary" disabled={busy} onClick={() => api.connect(region)}>{busy ? "Opening…" : "Connect Qoder"}</button>}
          </div>
        )
      })}
      {state.credentials[state.region]?.state === "connected" && <>
        <hr className="account-divider" />
        <WorkspaceConnections key={state.region} catalog={state.catalog.view?.region === state.region ? state.catalog.view : undefined}
          gateway={gateway} secureRevision={secureRevision} />
      </>}
      {voice && <>
        <hr className="account-divider" />
        <div className="account-row">
          <span className={voiceStatus?.configured ? "qdot ok" : "qdot"} aria-hidden="true" />
          <div className="account-body">
            <div className="account-name">Realtime voice</div>
            <div className="account-state">
              {voiceStatus === null ? "Checking…" : voiceStatus.configured ? voiceStatus.label : "Not configured — set up 阿里云百炼 or OpenAI"}
            </div>
          </div>
          <button type="button" className="qbtn" onClick={() => {
            void voice.configure().then(next => setVoiceStatus(next), () => {})
          }}>{voiceStatus?.configured ? "Configure" : "Set up"}</button>
        </div>
      </>}
      <hr className="account-divider" />
      <div className="account-row">
        <span className={notificationOn ? "qdot ok" : notifications?.state === "failed" || notifications?.state === "denied" ? "qdot bad" : "qdot"} aria-hidden="true" />
        <div className="account-body">
          <div className="account-name">Notifications</div>
          <div className="account-state">{notificationText(api)}</div>
        </div>
        {notificationOn
          ? <button type="button" className="qbtn" disabled={notificationBusy} onClick={api.unregisterNotifications}>Turn off</button>
          : (
            <button
              type="button" className="qbtn" disabled={notificationBusy || notifications?.state === "unavailable"}
              onClick={api.registerNotifications}
            >{notificationBusy ? "Working…" : "Turn on"}</button>
          )}
      </div>
      <div className="qdialog-actions">
        <button type="button" className="qbtn primary" onClick={onClose}>Done</button>
      </div>
    </QcaModal>
    {pending && <QcaModal label="Confirm account change" onClose={() => setPending(undefined)}>
      <h2>{pending.action === "switch" ? `Switch to ${pending.name}?` : `Disconnect Qoder (${pending.name})?`}</h2>
      <p className="qdialog-sub">{pending.action === "switch"
        ? "Switching removes pending attachments. Your text drafts stay in this window until you disconnect or close it."
        : "This removes the saved token, unsent drafts and pending attachments for this region from this device."}</p>
      <div className="qdialog-actions">
        <button type="button" className="qbtn" onClick={() => setPending(undefined)}>Cancel</button>
        <button type="button" className="qbtn danger" onClick={() => {
          setPending(undefined)
          if (pending.action === "switch") dispatch({ type: "region", region: pending.region })
          else api.disconnect(pending.region)
        }}>{pending.action === "switch" ? "Switch region" : "Confirm disconnect"}</button>
      </div>
    </QcaModal>}
    </>
  )
}
