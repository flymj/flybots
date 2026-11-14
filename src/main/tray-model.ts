// What the tray shows, as pure functions of the app's state (the Electron `Tray` and `Menu` are built from this in
// main.ts), and the rule for what closing the main window does.
import { describeStatus } from "../renderer/state/status-text.ts"
import type { AppStatus } from "../shared/model.ts"

export type TrayAction = "show" | "quick" | "about" | "quit"
export type TrayItem = { kind: "action"; action: TrayAction; label: string; enabled: boolean } | { kind: "info"; label: string } | { kind: "separator" }

export function trayMenuModel(status: AppStatus | null): TrayItem[] {
  const shortcut = status?.shortcut
  const hint = shortcut !== undefined && shortcut.state === "registered" ? ` (${shortcut.accelerator})` : ""
  return [
    { kind: "action", action: "show", label: "Show Flybots", enabled: true },
    { kind: "action", action: "quick", label: `Quick ask${hint}`, enabled: true },
    { kind: "separator" },
    { kind: "info", label: describeStatus(status).text },
    { kind: "separator" },
    { kind: "action", action: "about", label: "About Flybots", enabled: true },
    { kind: "action", action: "quit", label: "Quit Flybots", enabled: true },
  ]
}

/** One line for the tray tooltip. It is also how the app tells the user that closing the window keeps it running. */
export const trayTooltip = (status: AppStatus | null): string => `Flybots keeps running here after the window is closed (Quit in this menu exits). ${describeStatus(status).text}`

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
