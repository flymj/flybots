// What the tray shows, as pure functions of the app's state (the Electron `Tray` and `Menu` are built from this in
// main.ts), and the rule for what closing the main window does.
import { describeStatus } from "../renderer/state/status-text.ts"
import type { AppStatus } from "../shared/model.ts"

export type TrayAction = "show" | "quick" | "about" | "quit"
export type TrayItem = { kind: "action"; action: TrayAction; label: string; enabled: boolean } | { kind: "info"; label: string } | { kind: "separator" }

export function trayMenuModel(status: AppStatus | null, unread = 0): TrayItem[] {
  const shortcut = status?.shortcut
  const hint = shortcut !== undefined && shortcut.state === "registered" ? ` (${shortcut.accelerator})` : ""
  return [
    { kind: "action", action: "show", label: unread > 0 ? `Show Flybots (${unreadText(unread)})` : "Show Flybots", enabled: true },
    { kind: "action", action: "quick", label: `Quick ask${hint}`, enabled: true },
    { kind: "separator" },
    { kind: "info", label: describeStatus(status).text },
    { kind: "separator" },
    { kind: "action", action: "about", label: "About Flybots", enabled: true },
    { kind: "action", action: "quit", label: "Quit Flybots", enabled: true },
  ]
}

/** One line for the tray tooltip. It is also how the app tells the user that closing the window keeps it running. */
export const trayTooltip = (status: AppStatus | null, unread = 0): string => `Flybots keeps running here after the window is closed (Quit in this menu exits). ${describeStatus(status).text}${unread > 0 ? ` ${unreadText(unread)}` : ""}`

// ---------------------------------------------------------------- unread hint

/** "3 unread" (the tooltip / menu words), or "" for none. */
export const unreadText = (count: number): string => (count > 0 ? `${count} unread` : "")

/** The badge text: "" for none, "1" to "99", then "99+". */
export const badgeLabel = (count: number): string => (count <= 0 ? "" : count > 99 ? "99+" : String(count))

export interface UnreadHint {
  /** Badge text ("" clears it). */
  label: string
  /** Tooltip / menu words ("" for none). */
  text: string
  /** The number for launchers that take one (`app.setBadgeCount`). */
  badgeCount: number
  /** macOS dock tile text; the other platforms use the count or an overlay. */
  dockBadge: string
  /** Windows taskbar overlay dot while there is something unread. */
  overlay: boolean
  /** Tray icon variant with a dot (never on macOS, where a template icon cannot carry a colour). */
  trayDot: boolean
  /** Text next to the macOS tray icon (`tray.setTitle`); "" elsewhere. */
  trayTitle: string
  /** Ask the OS for attention (flash the taskbar button / bounce the dock): only when the count grew and the window is not in front. */
  attention: boolean
}

/** What to show for `count` on `platform`. `previous` is the count last shown; the window state decides whether growth is worth an attention request. */
export function unreadHint(count: number, platform: NodeJS.Platform, previous = 0, window: { focused: boolean; visible: boolean } = { focused: false, visible: false }): UnreadHint {
  const n = Number.isSafeInteger(count) && count > 0 ? count : 0
  const label = badgeLabel(n)
  const mac = platform === "darwin"
  return {
    label, text: unreadText(n), badgeCount: n,
    dockBadge: mac ? label : "",
    overlay: platform === "win32" && n > 0,
    trayDot: !mac && n > 0,
    trayTitle: mac ? label : "",
    attention: n > previous && (!window.focused || !window.visible),
  }
}

export type CloseDecision = "allow" | "hide" | "quit"

/**
 * What the main window's close button does. While the app is quitting the window just closes. With a tray the window
 * hides and the app keeps running (the quick-ask shortcut stays available). Without one (a session that cannot show a
 * tray) closing the window quits, as it did before the tray existed.
 */
export function closeDecision(state: { trayAvailable: boolean; quitting: boolean }): CloseDecision {
  if (state.quitting) return "allow"
  return state.trayAvailable ? "hide" : "quit"
}
