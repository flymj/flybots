import { describe, expect, test } from "bun:test"
import { imageSize, isAnimated, isWebp, metadataOf, sniffImage, stripMetadata } from "../src/main/attachment-bytes.ts"
import { SVG, equal, gif, jpeg, png, pngChunk, tiff, webp } from "./support/pictures.ts"

const latin = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1")

describe("what bytes are", () => {
  test("a picture is what its magic bytes say, never what it is called; SVG and text are not pictures", () => {
    expect(sniffImage(png())).toBe("image/png")
    expect(sniffImage(jpeg())).toBe("image/jpeg")
    expect(sniffImage(gif())).toBe("image/gif")
    expect(sniffImage(webp())).toBe("image/webp")
    expect(sniffImage(SVG)).toBeNull()
    expect(sniffImage(new TextEncoder().encode("<html><img src=x onerror=alert(1)>"))).toBeNull()
    expect(sniffImage(new Uint8Array(0))).toBeNull()
    expect(sniffImage(Uint8Array.from([0xff, 0xd8]))).toBeNull()
  })
  test("the size of a picture is read from its header", () => {
    expect(imageSize(png([], [640, 480]))).toEqual({ width: 640, height: 480 })
    expect(imageSize(jpeg({ size: [1200, 800] }))).toEqual({ width: 1200, height: 800 })
    expect(imageSize(gif())).toEqual({ width: 1, height: 1 })
  })
  test("a thumbnail must be a WebP within its budget", () => {
    expect(isWebp(webp(), 49_152)).toBe(true)
    expect(isWebp(webp(200), 100)).toBe(false)
    expect(isWebp(png(), 49_152)).toBe(false)
  })
  test("animated pictures are recognised", () => {
    expect(isAnimated(gif(1))).toBe(false)
    expect(isAnimated(gif(3))).toBe(true)
    expect(isAnimated(png([pngChunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0])]))).toBe(true)
    expect(isAnimated(png())).toBe(false)
  })
})

describe("removing location and camera data", () => {
  test("a JPEG loses Exif, XMP and comments and keeps JFIF, the colour profile and every pixel byte", () => {
    const original = jpeg({ exif: 1, comment: true, xmp: true })
    expect(metadataOf(original)).toEqual({ present: true, rotated: false })
    const clean = stripMetadata(original)
    expect(clean.length).toBeLessThan(original.length)
    expect(metadataOf(clean)).toEqual({ present: false })
    expect(sniffImage(clean)).toBe("image/jpeg")
    expect(imageSize(clean)).toEqual(imageSize(original))
    // The scan data and the end marker are untouched.
    expect(Array.from(clean.slice(-6))).toEqual(Array.from(original.slice(-6)))
    const text = latin(clean)
    expect(text).toContain("JFIF")
    expect(text).toContain("ICC_PROFILE")
    expect(text).not.toContain("Exif")
    expect(text).not.toContain("51.5N")
    expect(text).not.toContain("xmpmeta")
  })
  test("a photo that is turned by its Exif is told apart: dropping the Exif alone would show it sideways", () => {
    expect(metadataOf(jpeg({ exif: 6 }))).toEqual({ present: true, rotated: true })
    expect(metadataOf(jpeg({ exif: 1 }))).toEqual({ present: true, rotated: false })
  })
  test("a picture with no metadata is returned as it is (the very same bytes)", () => {
    const clean = jpeg()
    expect(metadataOf(clean)).toEqual({ present: false })
    expect(stripMetadata(clean)).toBe(clean)
  })
  test("a PNG loses text, time and Exif chunks and keeps the rest", () => {
    const original = png([pngChunk("tEXt", [...new TextEncoder().encode("GPS\0 51.5N")]), pngChunk("tIME", [0, 0, 0, 0, 0, 0, 0]), pngChunk("eXIf", tiff(1)), pngChunk("pHYs", [0, 0, 0, 1, 0, 0, 0, 1, 1]), pngChunk("iCCP", [1, 2, 3])])
    expect(metadataOf(original)).toEqual({ present: true, rotated: false })
    const clean = stripMetadata(original)
    expect(metadataOf(clean)).toEqual({ present: false })
    const text = latin(clean)
    expect(text).toContain("pHYs")
    expect(text).toContain("iCCP")
    expect(text).toContain("IDAT")
    expect(text).not.toContain("tEXt")
    expect(imageSize(clean)).toEqual(imageSize(original))
    expect(metadataOf(png([pngChunk("eXIf", tiff(8, false))]))).toEqual({ present: true, rotated: true })
  })
  test("an animated PNG, a GIF and a WebP are never touched", () => {
    const apng = png([pngChunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]), pngChunk("tEXt", [65, 0, 66])])
    expect(stripMetadata(apng)).toBe(apng)
    for (const other of [gif(3), webp()]) { expect(metadataOf(other)).toEqual({ present: false }); expect(equal(stripMetadata(other), other)).toBe(true) }
  })
  test("a damaged file is not rewritten", () => {
    const cut = jpeg({ exif: 1 }).slice(0, 30)
    expect(stripMetadata(cut)).toBe(cut)
    expect(metadataOf(Uint8Array.from([0xff, 0xd8, 0xff]))).toEqual({ present: false })
  })
})
