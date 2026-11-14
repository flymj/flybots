// Placement and size of the quick-ask window: pure geometry, so it is tested without a display.
export interface Rect { x: number; y: number; width: number; height: number }

export const QUICK_WIDTH = 640
export const QUICK_MIN_HEIGHT = 96
export const QUICK_MAX_HEIGHT = 560

/** The tallest the window may grow on this display: the cap, and never more than 70% of the work area. */
export const quickMaxHeight = (workArea: Rect): number => Math.max(QUICK_MIN_HEIGHT, Math.min(QUICK_MAX_HEIGHT, Math.floor(workArea.height * 0.7)))
export const clampQuickHeight = (height: number, workArea: Rect): number => Math.min(quickMaxHeight(workArea), Math.max(QUICK_MIN_HEIGHT, Math.round(height)))

/** Horizontally centred on the display's work area, near its top (about a tenth of the way down). */
export function quickBounds(workArea: Rect, height: number): Rect {
  const width = Math.min(QUICK_WIDTH, workArea.width)
  return { x: Math.round(workArea.x + (workArea.width - width) / 2), y: Math.round(workArea.y + workArea.height * 0.1), width, height: clampQuickHeight(height, workArea) }
}
