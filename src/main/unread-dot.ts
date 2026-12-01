// Paints the small "unread" dot onto a raw bitmap, without Electron, so it is testable and needs no extra image assets.
//
// Channel order: Electron's `nativeImage.toBitmap()` / `createFromBitmap()` use Skia's native 32-bit order, which on every
// desktop build Chromium ships for little-endian CPUs (all of Flybots' targets) is B, G, R, A per pixel, with alpha
// premultiplied. The default here is therefore "bgra"; "rgba" exists for callers holding PNG-decoded data. The dot is
// opaque, so premultiplication does not change what is written.

export interface UnreadDotOptions {
  /** Byte order of the buffer's pixels. Electron bitmaps are "bgra". */
  order?: "bgra" | "rgba"
  /** Fill colour of the dot. */
  color?: readonly [r: number, g: number, b: number]
  /** Radius in pixels; defaults to a quarter of the shorter side (at least 2). */
  radius?: number
}

export const UNREAD_RED: readonly [number, number, number] = [0xe5, 0x39, 0x35]

/**
 * A copy of `bitmap` with a filled, anti-alias-free circle in the top-right corner (touching neither edge). The input is
 * not changed. A buffer whose length is not `width * height * 4` is refused.
 */
export function withUnreadDot(bitmap: Uint8Array, width: number, height: number, opts: UnreadDotOptions = {}): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("withUnreadDot: width and height must be positive whole numbers")
  if (bitmap.length !== width * height * 4) throw new Error("withUnreadDot: the buffer is not width * height * 4 bytes")
  const out = Uint8Array.from(bitmap)
  const radius = opts.radius ?? Math.max(2, Math.floor(Math.min(width, height) / 4))
  const [r, g, b] = opts.color ?? UNREAD_RED
  const first = opts.order === "rgba" ? [r, g, b] : [b, g, r]
  const cx = width - radius - 1
  const cy = radius
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx
      const dy = y - cy
      if (dx * dx + dy * dy > radius * radius) continue
      const at = (y * width + x) * 4
      out[at] = first[0]!
      out[at + 1] = first[1]!
      out[at + 2] = first[2]!
      out[at + 3] = 255
    }
  }
  return out
}
