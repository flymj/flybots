// Tiny hand-made pictures for the attachment tests: the parsers read containers, so none of them has to decode.
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0))

export function pngChunk(type: string, data: number[] = []): number[] { return [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0] }
/** A PNG of `width` x `height` with the given extra chunks before IDAT. */
export function png(extra: number[][] = [], size: [number, number] = [2, 3]): Uint8Array {
  return Uint8Array.from([0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a, ...pngChunk("IHDR", [...be32(size[0]), ...be32(size[1]), 8, 2, 0, 0, 0]), ...extra.flat(), ...pngChunk("IDAT", [1, 2, 3, 4]), ...pngChunk("IEND")])
}
/** A TIFF block with one IFD entry: the Exif orientation. */
export function tiff(orientation: number, little = true): number[] {
  const u16 = (n: number) => (little ? [n & 255, n >> 8] : [n >> 8, n & 255])
  const u32 = (n: number) => (little ? [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24] : be32(n))
  return [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)]
}
export function jpegSegment(marker: number, payload: number[]): number[] { return [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload] }
/** A JPEG: JFIF, optional Exif (with an orientation), a comment, an ICC profile, the frame header (size) and some scan bytes. */
export function jpeg(options: { exif?: number; comment?: boolean; xmp?: boolean; size?: [number, number] } = {}): Uint8Array {
  const [w, h] = options.size ?? [40, 30]
  return Uint8Array.from([
    0xff, 0xd8,
    ...jpegSegment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(options.exif === undefined ? [] : jpegSegment(0xe1, [...ascii("Exif\0\0"), ...tiff(options.exif)])),
    ...(options.xmp === true ? jpegSegment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>")) : []),
    ...jpegSegment(0xe2, [...ascii("ICC_PROFILE\0"), 1, 1, 9, 9]),
    ...(options.comment === true ? jpegSegment(0xfe, ascii("shot at 51.5N 0.1W")) : []),
    ...jpegSegment(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...jpegSegment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]),
    7, 7, 7, 7, 0xff, 0xd9,
  ])
}
export function gif(frames = 1): Uint8Array {
  const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]
  return Uint8Array.from([...ascii("GIF89a"), 1, 0, 1, 0, 0, 0, 0, ...Array.from({ length: frames }, () => frame).flat(), 0x3b])
}
/** A WebP with the given size of payload (a RIFF container; the parsers only read the header). */
export function webp(payload = 20): Uint8Array {
  const body = [...ascii("WEBP"), ...ascii("VP8 "), payload & 255, 0, 0, 0, ...Array.from({ length: payload }, () => 0)]
  return Uint8Array.from([...ascii("RIFF"), body.length & 255, (body.length >> 8) & 255, 0, 0, ...body])
}
export const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, index) => value === b[index])

/** Real, decodable tiny pictures (the engine reads their headers; a WebP thumbnail must be a real WebP container). */
export const PNG_1X1 = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"))
export const WEBP_1X1 = new Uint8Array(Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64"))
