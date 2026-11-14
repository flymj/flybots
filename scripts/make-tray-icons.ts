// Generates the tray glyphs in assets/ (no artwork is downloaded): a small robot head, drawn as signed-distance shapes
// and written as PNG with node:zlib. `tray-*.png` are black on transparent (macOS template images: the system tints
// them); `tray-light-*.png` are the same glyph in white for the dark panels of Linux and Windows. Deterministic, so
// tests/tray-icons.test.ts can check the committed files equal what this produces.  Run: bun scripts/make-tray-icons.ts
import { deflateSync } from "node:zlib"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const SAMPLES = 4

/** Coverage (0..1) of the glyph at a point in the unit square. */
function glyph(x: number, y: number): number {
  const roundedBox = (cx: number, cy: number, hw: number, hh: number, r: number): number => {
    const qx = Math.abs(x - cx) - (hw - r)
    const qy = Math.abs(y - cy) - (hh - r)
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
  }
  const disc = (cx: number, cy: number, r: number): number => Math.hypot(x - cx, y - cy) - r
  const head = roundedBox(0.5, 0.58, 0.38, 0.27, 0.12) // signed distance: negative inside
  const ring = Math.abs(head + 0.045) - 0.045 // an outline 0.09 thick
  const eyes = Math.min(disc(0.36, 0.58, 0.065), disc(0.64, 0.58, 0.065))
  const stem = roundedBox(0.5, 0.2, 0.025, 0.07, 0.02)
  const tip = disc(0.5, 0.1, 0.05)
  return Math.min(ring, eyes, stem, tip) < 0 ? 1 : 0
}

function pixels(size: number, white: boolean): Uint8Array {
  const rgba = new Uint8Array(size * size * 4)
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let covered = 0
      for (let sy = 0; sy < SAMPLES; sy += 1) for (let sx = 0; sx < SAMPLES; sx += 1) covered += glyph((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size)
      const at = (py * size + px) * 4
      const value = white ? 255 : 0
      rgba[at] = value; rgba[at + 1] = value; rgba[at + 2] = value
      rgba[at + 3] = Math.round((covered / (SAMPLES * SAMPLES)) * 255)
    }
  }
  return rgba
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (bytes: Uint8Array): number => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

export function png(size: number, white: boolean): Uint8Array {
  const rgba = pixels(size, white)
  const raw = new Uint8Array(size * (size * 4 + 1))
  for (let y = 0; y < size; y += 1) { raw[y * (size * 4 + 1)] = 0; raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1) }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, size); view.setUint32(4, size)
  header[8] = 8; header[9] = 6 // 8 bits, RGBA
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

export const ICONS: ReadonlyArray<{ name: string; size: number; white: boolean }> = [
  { name: "tray-16.png", size: 16, white: false }, { name: "tray-32.png", size: 32, white: false },
  { name: "tray-light-16.png", size: 16, white: true }, { name: "tray-light-32.png", size: 32, white: true },
]

if (import.meta.main) {
  const dir = resolve(import.meta.dir, "..", "assets")
  mkdirSync(dir, { recursive: true })
  for (const icon of ICONS) writeFileSync(join(dir, icon.name), png(icon.size, icon.white))
  console.log(`wrote ${ICONS.length} tray icons to assets/`)
}
