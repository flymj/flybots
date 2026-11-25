// What the main process knows about the bytes of an image, without decoding it: its type (from the magic bytes, never from a name), whether it
// carries location or camera data, and a lossless removal of that data. Pure and Node-free (Uint8Array only), so tests use plain bytes.
//
// Metadata removal is done on the container, not by re-encoding: a JPEG loses its APPn (except JFIF, ICC and Adobe) and comment segments and a PNG its
// text, time and Exif chunks, and every pixel stays exactly as it was. Only a photo whose Exif orientation is not "upright" cannot lose that Exif
// untouched (the picture would show sideways); that case, and only that, goes through the image codec, which bakes the rotation in.

export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif"

const startsWith = (bytes: Uint8Array, at: number, text: string): boolean => { for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false; return true }

/** The image type of the leading bytes, or null (SVG, HTML, text and everything else are not images here). */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && startsWith(bytes, 1, "PNG\r\n") && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png"
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 12 && startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return "image/webp"
  if (bytes.length >= 6 && (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a"))) return "image/gif"
  return null
}

/** A WebP in the shape the engine takes as a thumbnail: a RIFF/WEBP container within the byte budget. */
export function isWebp(bytes: Uint8Array, maxBytes: number): boolean {
  return bytes.length > 12 && bytes.length <= maxBytes && sniffImage(bytes) === "image/webp"
}

/** The pixel size of a PNG, JPEG, GIF or WebP, or null. Used to bound a thumbnail and to describe a staged picture. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  switch (sniffImage(bytes)) {
    case "image/png": return bytes.length >= 24 ? { width: view.getUint32(16), height: view.getUint32(20) } : null
    case "image/gif": return bytes.length >= 10 ? { width: view.getUint16(6, true), height: view.getUint16(8, true) } : null
    case "image/jpeg": {
      let at = 2
      while (at + 9 < bytes.length) {
        if (bytes[at] !== 0xff) { at += 1; continue }
        const marker = bytes[at + 1]!
        if (marker === 0xff) { at += 1; continue }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
        const length = view.getUint16(at + 2)
        if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
        at += 2 + length
      }
      return null
    }
    case "image/webp": {
      if (bytes.length < 30) return null
      if (startsWith(bytes, 12, "VP8X")) return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) }
      if (startsWith(bytes, 12, "VP8L")) { const b = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24); return { width: 1 + (b & 0x3fff), height: 1 + ((b >>> 14) & 0x3fff) } }
      if (startsWith(bytes, 12, "VP8 ")) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
      return null
    }
    default: return null
  }
}

/** True when a GIF or WebP holds more than one frame, or a PNG is an APNG: such a file is never re-encoded (that would keep one frame). */
export function isAnimated(bytes: Uint8Array): boolean {
  const type = sniffImage(bytes)
  if (type === "image/gif") {
    // Count image descriptors (0x2C) by walking the blocks is long; two "NETSCAPE2.0" loops or more than one graphic control extension is enough.
    let frames = 0
    for (let i = 13; i + 1 < bytes.length && frames < 2; i += 1) if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) frames += 1
    return frames > 1
  }
  if (type === "image/png") return chunks(bytes).some((chunk) => chunk.type === "acTL")
  if (type === "image/webp") {
    for (let at = 12; at + 8 <= bytes.length;) {
      const kind = String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!)
      if (kind === "ANIM" || kind === "ANMF") return true
      at += 8 + (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at + 4, true) + 1 & ~1)
    }
  }
  return false
}

// ---------------------------------------------------------------- PNG

interface PngChunk { type: string; start: number; end: number; data: [number, number] }
function chunks(bytes: Uint8Array): PngChunk[] {
  const out: PngChunk[] = []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at)
    const end = at + 12 + length
    if (end > bytes.length) break
    out.push({ type: String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!), start: at, end, data: [at + 8, at + 8 + length] })
    at = end
  }
  return out
}
const PNG_DROP = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"])

// ---------------------------------------------------------------- JPEG

interface Segment { marker: number; start: number; end: number }
/** The marker segments of a JPEG up to its scan data. `scan` is where the entropy-coded data starts. */
function jpegSegments(bytes: Uint8Array): { segments: Segment[]; scan: number } | null {
  if (sniffImage(bytes) !== "image/jpeg") return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const segments: Segment[] = []
  let at = 2
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]!
    if (marker === 0xff) { at += 1; continue }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { segments.push({ marker, start: at, end: at + 2 }); at += 2; continue }
    const length = view.getUint16(at + 2)
    if (length < 2 || at + 2 + length > bytes.length) return null
    segments.push({ marker, start: at, end: at + 2 + length })
    at += 2 + length
    if (marker === 0xda) return { segments, scan: at }
  }
  return null
}
/** APPn and COM segments that are metadata. JFIF (APP0), the ICC colour profile (APP2) and Adobe's colour flag (APP14) stay: they change how the pixels are read. */
const jpegDrops = (marker: number): boolean => marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2 && marker !== 0xee)

/** The Exif orientation (1 to 8) inside a TIFF block, or null when there is none. */
function tiffOrientation(bytes: Uint8Array, start: number, end: number): number | null {
  if (end - start < 14) return null
  const little = bytes[start] === 0x49 && bytes[start + 1] === 0x49
  if (!little && !(bytes[start] === 0x4d && bytes[start + 1] === 0x4d)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, end - start)
  if (view.getUint16(2, little) !== 42) return null
  const ifd = view.getUint32(4, little)
  if (ifd + 2 > view.byteLength) return null
  const count = view.getUint16(ifd, little)
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > view.byteLength) return null
    if (view.getUint16(entry, little) === 0x0112) { const value = view.getUint16(entry + 8, little); return value >= 1 && value <= 8 ? value : null }
  }
  return null
}

export type MetadataState =
  | { present: false }
  /** `rotated`: the Exif orientation is not upright, so removing the Exif alone would turn the picture. */
  | { present: true; rotated: boolean }

/** Whether a PNG or JPEG carries data this app strips (Exif and other APPn, XMP, IPTC, comments, text chunks, time). Anything else: not present. */
export function metadataOf(bytes: Uint8Array): MetadataState {
  const type = sniffImage(bytes)
  if (type === "image/png") {
    const found = chunks(bytes).filter((chunk) => PNG_DROP.has(chunk.type))
    if (found.length === 0) return { present: false }
    const exif = found.find((chunk) => chunk.type === "eXIf")
    const orientation = exif === undefined ? null : tiffOrientation(bytes, exif.data[0], exif.data[1])
    return { present: true, rotated: orientation !== null && orientation !== 1 }
  }
  if (type === "image/jpeg") {
    const parsed = jpegSegments(bytes)
    if (parsed === null) return { present: false }
    const found = parsed.segments.filter((segment) => jpegDrops(segment.marker))
    if (found.length === 0) return { present: false }
    let orientation: number | null = null
    for (const segment of found) if (segment.marker === 0xe1 && startsWith(bytes, segment.start + 4, "Exif\0\0")) orientation = tiffOrientation(bytes, segment.start + 10, segment.end) ?? orientation
    return { present: true, rotated: orientation !== null && orientation !== 1 }
  }
  return { present: false }
}

/** The same picture without its metadata: only containers are rewritten, never pixels. Anything that is not a PNG or JPEG, or an APNG, is returned as it is. */
export function stripMetadata(bytes: Uint8Array): Uint8Array {
  const type = sniffImage(bytes)
  if (type === "image/png") {
    const list = chunks(bytes)
    if (list.some((chunk) => chunk.type === "acTL") || !list.some((chunk) => PNG_DROP.has(chunk.type))) return bytes
    const kept = list.filter((chunk) => !PNG_DROP.has(chunk.type))
    const out = new Uint8Array(8 + kept.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0))
    out.set(bytes.subarray(0, 8), 0)
    let at = 8
    for (const chunk of kept) { out.set(bytes.subarray(chunk.start, chunk.end), at); at += chunk.end - chunk.start }
    return out
  }
  if (type === "image/jpeg") {
    const parsed = jpegSegments(bytes)
    if (parsed === null || !parsed.segments.some((segment) => jpegDrops(segment.marker))) return bytes
    const kept = parsed.segments.filter((segment) => !jpegDrops(segment.marker))
    const head = kept.reduce((sum, segment) => sum + (segment.end - segment.start), 0)
    const out = new Uint8Array(2 + head + (bytes.length - parsed.scan))
    out.set(bytes.subarray(0, 2), 0) // the start-of-image marker
    let at = 2
    for (const segment of kept) { out.set(bytes.subarray(segment.start, segment.end), at); at += segment.end - segment.start }
    out.set(bytes.subarray(parsed.scan), at)
    return out
  }
  return bytes
}
