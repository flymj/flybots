// Paint-only QR surface for the A2A Share dialog: the main process encodes the `flybots.a2a.v1` connection
// into pixels (the key, pin and connection string never reach the renderer); this module only draws those
// pixels onto a canvas, so nothing is printed as text and no image URL is loaded (the chat window's CSP
// keeps `img-src 'none'` for everything but the main-process blob handles).
import type { A2aShareQrPixels } from "../../shared/model.ts"

export type ShareQrPixels = A2aShareQrPixels

/** The canvas surface `paintShareQr` needs, structurally typed so tests can supply a pixel-recording fake. */
export interface ShareQrCanvas {
  width: number
  height: number
  getContext(kind: "2d"): {
    createImageData(width: number, height: number): { width: number; height: number; data: Uint8ClampedArray }
    putImageData(image: { width: number; height: number; data: Uint8ClampedArray }, dx: number, dy: number): void
  } | null
}

/**
 * Draw already-encoded pixels onto the canvas at their exact size (no scaling, so the QR stays scannable).
 * Returns false (painting nothing) when the pixel matrix does not match `size` or the canvas has no 2d
 * context, so the dialog can fall back to its Copy/Save hint instead of showing an empty canvas.
 */
export function paintShareQr(canvas: ShareQrCanvas, pixels: ShareQrPixels): boolean {
  if (pixels.data.length !== pixels.size * pixels.size * 4) return false
  const context = canvas.getContext("2d")
  if (context === null) return false
  canvas.width = pixels.size
  canvas.height = pixels.size
  const image = context.createImageData(pixels.size, pixels.size)
  image.data.set(pixels.data)
  context.putImageData(image, 0, 0)
  return true
}