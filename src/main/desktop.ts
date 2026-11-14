// What the IPC handlers need from the desktop shell (windows, tray, global shortcut). main.ts implements it with
// Electron; tests pass fakes. Everything is optional-safe: with no shell, the handlers that need one say so.
import type { OpenTarget, ShortcutStatus } from "../shared/model.ts"

export interface DesktopHooks {
  shortcut(): ShortcutStatus
  /** Registers (or, with null, removes) the global shortcut and returns the outcome; a refusal is `state: "failed"`. */
  applyShortcut(accelerator: string | null): ShortcutStatus
  hideQuick(): void
  resizeQuick(height: number): void
  /** Brings the main window forward. */
  showMain(): void
  /** Shows the main window on this conversation. */
  openInFlybots(target: OpenTarget): void
  /** A native confirmation that the page cannot click: used before the app is pointed at another binary. */
  confirmBinaryChange(path: string): Promise<boolean>
}

export const noDesktop: DesktopHooks = {
  shortcut: () => ({ accelerator: "", state: "off" }),
  applyShortcut: () => ({ accelerator: "", state: "off" }),
  hideQuick: () => undefined,
  resizeQuick: () => undefined,
  showMain: () => undefined,
  openInFlybots: () => undefined,
  confirmBinaryChange: async () => false,
}

/** Electron 45's clipboard is asynchronous. */
export interface ClipboardLike { readText(): Promise<string> }
