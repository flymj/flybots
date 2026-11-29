// The QCA account panel: credential health per region, native connect/disconnect
// and notification delivery. The PAT never appears here — Connect opens the
// platform's own secure entry. Also exports the shared modal scaffolding.
import { useEffect, useRef, type ReactNode } from "react"
import type { QcaGateway } from "./gateway.ts"
import { WorkspaceConnections } from "./QcaAgentSettings.tsx"
import type { QcaRegion } from "./model.ts"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The shared modal: focus moves inside on open, Tab cycles within, Escape and
 * the scrim close, and focus returns to whatever opened it. The trap installs
 * exactly once — parent re-renders, busy toggles and resizes never yank focus
 * back to the background or restart the trap.
 */
export function QcaModal({ label, busy, onClose, children }: {
  label: string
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
  return (
    <div className="qca-modal">
      <button type="button" className="scrim" aria-label="Close" tabIndex={-1} onClick={busy === true ? undefined : onClose} />
      <div className="qdialog" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  )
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

export function AccountPanel({ api, gateway, secureRevision, onClose }: { api: WorkspaceApi; gateway: QcaGateway; secureRevision: number; onClose: () => void }) {
  const { state, dispatch } = api
  const notifications = state.notifications
  const notificationOn = notifications?.state === "connected"
  const notificationBusy = state.notificationBusy || notifications?.state === "registering"
  return (
    <QcaModal label="QCA account" onClose={onClose}>
      <h2>QCA account</h2>
      <p className="qdialog-sub">Your Qoder token is entered in a secure window and kept by the system. It never appears in this app.</p>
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
                  onChange={() => dispatch({ type: "region", region })}
                />
                Use this region
              </label>
            </div>
            {connected
              ? <button type="button" className="qbtn" disabled={busy} onClick={() => api.disconnect(region)}>{busy ? "Working…" : "Disconnect"}</button>
              : <button type="button" className="qbtn primary" disabled={busy} onClick={() => api.connect(region)}>{busy ? "Opening…" : "Connect Qoder"}</button>}
          </div>
        )
      })}
      {state.credentials[state.region]?.state === "connected" && <>
        <hr className="account-divider" />
        <WorkspaceConnections key={state.region} catalog={state.catalog.view?.region === state.region ? state.catalog.view : undefined}
          gateway={gateway} secureRevision={secureRevision} />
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
  )
}