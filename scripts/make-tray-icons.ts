// Generates the icons in assets/ from the embedded artwork (scripts/icon-data.ts): the application
// icons at the sizes electron-builder reads (`icons/NxN.png`), a `.icns` container assembled from
// those PNGs plus the small ARGB slots for macOS, and the monochrome tray glyphs (`tray-*.png`,
// tinted by the OS on macOS; `tray-light-*.png` for dark panels on Linux/Windows). Deterministic, so
// the tests in tests/shell.test.ts and tests/packaging.test.ts can assert committed files equal
// generated output. To update the app artwork, see scripts/icons/render.cjs; then re-run:
// bun scripts/make-tray-icons.ts
import { createHash } from "node:crypto"
import { deflateSync } from "node:zlib"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { APP_ICON_PNG, MAC_SMALL, TRAY_ALPHA } from "./icon-data.ts"

const decode = (base64: string): Uint8Array => Uint8Array.from(Buffer.from(base64, "base64"))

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

/** Sizes of the Linux icon set (electron-builder reads `icons/<n>x<n>.png`). */
export const APP_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512, 1024] as const

/** Full-color application icon at the requested size, as a PNG. */
export function appPng(size: number): Uint8Array {
  const data = APP_ICON_PNG[size]
  if (!data) throw new Error(`no embedded app icon for size ${size}`)
  return decode(data)
}

/** The macOS icon: an icns container with the small 1x ARGB slots (ic04/ic05), their 2x PNGs
 * (ic11/ic12) and the PNG sizes (ic07 128, ic13/ic08 256, ic14/ic09 512, ic10 1024). */
export function icns(): Uint8Array {
  const entries: Array<[string, Uint8Array]> = [
    ["ic04", decode(MAC_SMALL.ic04)], ["ic11", decode(MAC_SMALL.ic11)],
    ["ic05", decode(MAC_SMALL.ic05)], ["ic12", decode(MAC_SMALL.ic12)],
    ["ic07", appPng(128)], ["ic13", appPng(256)], ["ic08", appPng(256)],
    ["ic14", appPng(512)], ["ic09", appPng(512)], ["ic10", appPng(1024)],
  ]
  const bodies = entries.map(([type, data]) => {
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

/** The superseded Fly Family Icons v1 container (shipped through 0.2.4). Packaging must never ship it again. */
export const LEGACY_V1_ICNS_SHA256 = "e578757577ffab3813a097a8819eb41d7d3161d00dbfb17994842f0f6087b14a"

/** Anti-regression gate: the file must be exactly the current generator's icns, never the legacy v1 one. */
export function assertAppIcon(path: string): void {
  const bytes = readFileSync(path)
  const sha = createHash("sha256").update(bytes).digest("hex")
  if (sha === LEGACY_V1_ICNS_SHA256) throw new Error(`${path} is the superseded Fly Family Icons v1 icon (${sha}); regenerate with \`bun scripts/make-tray-icons.ts\``)
  if (Buffer.compare(bytes, Buffer.from(icns())) !== 0) throw new Error(`${path} does not match the current artwork in scripts/icon-data.ts (${sha}); regenerate with \`bun scripts/make-tray-icons.ts\``)
}

export const ICONS: ReadonlyArray<{ name: string; size: number; white: boolean }> = [
  { name: "tray-16.png", size: 16, white: false }, { name: "tray-32.png", size: 32, white: false },
  { name: "tray-light-16.png", size: 16, white: true }, { name: "tray-light-32.png", size: 32, white: true },
]

/** Monochrome tray glyph PNG: pure black/white RGB with the embedded glyph alpha mask. */
export function png(size: number, white: boolean): Uint8Array {
  const name = white ? `tray-light-${size}` : `tray-${size}`
  const mask = TRAY_ALPHA[name]
  if (!mask) throw new Error(`no embedded tray glyph for ${name}`)
  const alpha = decode(mask)
  const rgba = new Uint8Array(size * size * 4)
  const color = white ? 255 : 0
  for (let i = 0; i < size * size; i += 1) {
    const at = i * 4
    rgba[at] = color; rgba[at + 1] = color; rgba[at + 2] = color
    rgba[at + 3] = alpha[i]!
  }
  return encodePng(size, rgba)
}

if (import.meta.main) {
  const dir = resolve(import.meta.dir, "..", "assets")
  mkdirSync(dir, { recursive: true })
  for (const icon of ICONS) writeFileSync(join(dir, icon.name), png(icon.size, icon.white))
  mkdirSync(join(dir, "icons"), { recursive: true })
  for (const size of APP_ICON_SIZES) writeFileSync(join(dir, "icons", `${size}x${size}.png`), appPng(size))
  writeFileSync(join(dir, "icon.icns"), icns())
  console.log(`wrote ${ICONS.length} tray icons, ${APP_ICON_SIZES.length} app icon sizes and icon.icns to assets/`)
}
