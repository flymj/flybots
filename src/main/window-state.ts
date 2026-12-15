// Pure window-state helpers for the Electron main process (tested without Electron).
// Keeps fullscreen and maximized states intact when switching pages or focusing an already-visible window.

export interface WindowStateTarget {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  isFocused(): boolean
  isFullScreen(): boolean
  isSimpleFullScreen?(): boolean
  restore(): void
  show(): void
  focus(): void
  setFullScreen(flag: boolean): void
  setSimpleFullScreen?(flag: boolean): void
}

export type FullscreenMode = "none" | "native" | "simple"

export function currentFullscreenMode(
  win: Pick<WindowStateTarget, "isDestroyed" | "isFullScreen" | "isSimpleFullScreen"> | null,
  platform: NodeJS.Platform = process.platform,
): FullscreenMode {
  if (win === null || win.isDestroyed()) return "none"
  if (win.isFullScreen()) return "native"
  if (platform === "darwin" && win.isSimpleFullScreen?.() === true) return "simple"
  return "none"
}

export function isWindowFullscreen(
  win: Pick<WindowStateTarget, "isDestroyed" | "isFullScreen" | "isSimpleFullScreen"> | null,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return currentFullscreenMode(win, platform) !== "none"
}

export function exitWindowFullscreen(
  win: Pick<WindowStateTarget, "isDestroyed" | "isFullScreen" | "isSimpleFullScreen" | "setFullScreen" | "setSimpleFullScreen"> | null,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (win === null || win.isDestroyed()) return false
  let changed = false
  if (platform === "darwin" && win.isSimpleFullScreen?.() === true) {
    win.setSimpleFullScreen?.(false)
    changed = true
  }
  if (win.isFullScreen()) {
    win.setFullScreen(false)
    changed = true
  }
  return changed
}

/**
 * Brings an existing window forward without calling `show()` when it is already visible.
 * In Electron's Views implementation (Linux/Windows), `win.show()` invokes `Show(GetRestoredState())`,
 * which can exit fullscreen (for example when maximized before entering fullscreen) or perturb WM state.
 */
export function revealWindow(win: WindowStateTarget, platform: NodeJS.Platform = process.platform): void {
  if (win.isDestroyed()) return
  const mode = currentFullscreenMode(win, platform)
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  if (!win.isFocused()) win.focus()
  if (mode === "native" && !win.isFullScreen()) win.setFullScreen(true)
  else if (mode === "simple" && platform === "darwin" && win.isSimpleFullScreen?.() !== true) win.setSimpleFullScreen?.(true)
}

/**
 * Guards fullscreen state across main-frame page switches (`qca.html` <-> `index.html`).
 * Restores fullscreen if the OS / window manager drops it during navigation, unless the user explicitly exited.
 */
export class FullscreenGuard {
  private pending: FullscreenMode = "none"
  private readonly platform: NodeJS.Platform

  constructor(platform: NodeJS.Platform = process.platform) {
    this.platform = platform
  }

  beforePageSwitch(win: Pick<WindowStateTarget, "isDestroyed" | "isFullScreen" | "isSimpleFullScreen"> | null): FullscreenMode {
    const mode = currentFullscreenMode(win, this.platform)
    if (mode !== "none") this.pending = mode
    return mode
  }

  clear(): void {
    this.pending = "none"
  }

  afterPageSwitch(win: Pick<WindowStateTarget, "isDestroyed" | "isFullScreen" | "isSimpleFullScreen" | "setFullScreen" | "setSimpleFullScreen"> | null): boolean {
    const expected = this.pending
    this.pending = "none"
    if (expected === "none" || win === null || win.isDestroyed()) return false
    if (expected === "native" && !win.isFullScreen()) {
      win.setFullScreen(true)
      return true
    }
    if (expected === "simple" && this.platform === "darwin" && win.isSimpleFullScreen?.() !== true) {
      win.setSimpleFullScreen?.(true)
      return true
    }
    return false
  }

  get guarding(): boolean {
    return this.pending !== "none"
  }
}
