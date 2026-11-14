// Generates the icons in assets/ (no artwork is downloaded): a small robot head, drawn as signed-distance shapes and
// written as PNG with node:zlib. The tray glyphs are `tray-*.png`; the application icon is the same glyph in white on a
// rounded green square, as PNGs for Linux (`icons/NxN.png`) and a `.icns` for macOS (PNG entries in the icns container,
// which needs no external tool). `tray-*.png` are black on transparent (macOS template images: the system tints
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

export function png(size: number, white: boolean): Uint8Array { return encodePng(size, pixels(size, white)) }

function encodePng(size: number, rgba: Uint8Array): Uint8Array {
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

// ---------------------------------------------------------------- application icon

const ACCENT = [0x2f, 0x6f, 0x5e] as const // the app's --accent
/** The glyph is drawn at 60% of the icon and centred on its own middle, so the head sits in the middle of the square. */
const GLYPH_SCALE = 0.6

/** RGBA (not premultiplied) of the application icon: a rounded square with the white glyph in it. */
function appPixels(size: number): Uint8Array {
  const rgba = new Uint8Array(size * size * 4)
  const samples = size >= 512 ? 3 : SAMPLES
  const total = samples * samples
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let inside = 0
      let white = 0
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = (px + (sx + 0.5) / samples) / size
          const y = (py + (sy + 0.5) / samples) / size
          const qx = Math.abs(x - 0.5) - (0.41 - 0.19)
          const qy = Math.abs(y - 0.5) - (0.41 - 0.19)
          if (Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.19 >= 0) continue
          inside += 1
          if (glyph(0.5 + (x - 0.5) / GLYPH_SCALE, 0.45 + (y - 0.5) / GLYPH_SCALE) > 0) white += 1
        }
      }
      const at = (py * size + px) * 4
      if (inside === 0) continue
      for (let c = 0; c < 3; c += 1) rgba[at + c] = Math.round((ACCENT[c]! * (inside - white) + 255 * white) / inside)
      rgba[at + 3] = Math.round((inside / total) * 255)
    }
  }
  return rgba
}

export const appPng = (size: number): Uint8Array => encodePng(size, appPixels(size))

/** Sizes of the Linux icon set (electron-builder reads `icons/<n>x<n>.png`). */
export const APP_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512, 1024] as const

/** The macOS icon: an icns container whose entries are PNGs (ic07 128, ic08 256, ic09 512, ic10 1024, icp5 32, icp6 64). */
export function icns(): Uint8Array {
  const entries: Array<[string, number]> = [["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024]]
  const bodies = entries.map(([type, size]) => {
    const data = appPng(size)
    const out = new Uint8Array(8 + data.length)
    for (let i = 0; i < 4; i += 1) out[i] = type.charCodeAt(i)
    new DataView(out.buffer).setUint32(4, out.length)
    out.set(data, 8)
    return out
  })
  const out = new Uint8Array(8 + bodies.reduce((total, body) => total + body.length, 0))
  for (let i = 0; i < 4; i += 1) out[i] = "icns".charCodeAt(i)
  new DataView(out.buffer).setUint32(4, out.length)
  let offset = 8
  for (const body of bodies) { out.set(body, offset); offset += body.length }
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
  mkdirSync(join(dir, "icons"), { recursive: true })
  for (const size of APP_ICON_SIZES) writeFileSync(join(dir, "icons", `${size}x${size}.png`), appPng(size))
  writeFileSync(join(dir, "icon.icns"), icns())
  console.log(`wrote ${ICONS.length} tray icons, ${APP_ICON_SIZES.length} app icon sizes and icon.icns to assets/`)
}
