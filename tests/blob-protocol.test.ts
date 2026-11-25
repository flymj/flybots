// The `flybots-blob` protocol's handler as a function of the request: only handles this process minted, only pictures as the bytes sniff, nosniff,
// nothing that is a path, revoked with its window, SVG and HTML never served.
import { describe, expect, test } from "bun:test"
import { BlobCache, BlobHandles, serveBlob, type ServeDeps } from "../src/main/blob-handles.ts"
import { ATTACH_LIMITS } from "../src/shared/attachments.ts"
import { SVG, gif, jpeg, png, webp } from "./support/pictures.ts"

const GROUP = "g".repeat(26)
const ref = (over: Partial<Parameters<BlobHandles["mintBlob"]>[1]> = {}) => ({ botId: "voxloom", groupId: GROUP, sha256: "a".repeat(64), name: "p.png", size: 100, mediaType: "image/png", messageSeq: 3, ...over })
function setup(blob: Uint8Array | Error = png()) {
  const handles = new BlobHandles()
  const cache = new BlobCache()
  const fetched: string[] = []
  const deps: ServeDeps = { handles, cache, fetch: async (r) => { fetched.push(r.sha256); if (blob instanceof Error) throw blob; return blob } }
  const get = (url: string, method = "GET") => serveBlob({ url, method }, deps)
  return { handles, cache, fetched, deps, get }
}

describe("the image protocol", () => {
  test("serves a picture by handle, as the type its bytes are, with nosniff and no caching", async () => {
    for (const [bytes, type] of [[png(), "image/png"], [jpeg(), "image/jpeg"], [gif(), "image/gif"], [webp(), "image/webp"]] as const) {
      const t = setup(bytes)
      const handle = t.handles.mintBlob({}, ref())
      const response = await t.get(`flybots-blob://${handle}`)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe(type)
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      expect(response.headers.get("cache-control")).toBe("private, no-store")
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'")
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(bytes))
    }
  })
  test("the type comes from the bytes: an engine that calls an SVG a PNG gets a refusal, not an SVG", async () => {
    const t = setup(SVG)
    const handle = t.handles.mintBlob({}, ref({ mediaType: "image/png" }))
    const response = await t.get(`flybots-blob://${handle}`)
    expect(response.status).toBe(415)
    expect(response.headers.get("content-type")).toStartWith("text/plain")
    expect(await response.text()).not.toContain("<svg")
  })
  test("an attachment whose event says it is not a picture is never fetched for display", async () => {
    const t = setup(png())
    for (const mediaType of ["image/svg+xml", "text/html", "application/pdf", "text/plain", "application/octet-stream"]) {
      const handle = t.handles.mintBlob({}, ref({ mediaType, sha256: mediaType.length.toString(16).padStart(64, "b") }))
      expect((await t.get(`flybots-blob://${handle}`)).status).toBe(415)
    }
    expect(t.fetched).toEqual([])
  })
  test("only handles it minted: unknown, guessed, malformed and path-like URLs are 404 and fetch nothing", async () => {
    const t = setup()
    const handle = t.handles.mintBlob({}, ref())
    for (const url of [
      "flybots-blob://" + "A".repeat(22), "flybots-blob://short", "flybots-blob://", "flybots-blob:///etc/passwd", "flybots-blob://../../etc/passwd",
      `flybots-blob://${handle}/../x`, `flybots-blob://${handle}/extra`, `flybots-blob://${handle}?x=1`, `flybots-blob://${handle}#frag`, `flybots-blob://${handle}%2f..`,
      `file:///etc/passwd`, `https://example.com/x.png`, `flybots-blob://user@${handle}`, `FLYBOTS-BLOB://${handle}x`,
    ]) expect((await t.get(url)).status).toBe(404)
    expect(t.fetched).toEqual([])
    expect((await t.get(`flybots-blob://${handle}`)).status).toBe(200)
  })
  test("only reading: POST, PUT and DELETE are refused; HEAD answers without a body", async () => {
    const t = setup()
    const handle = t.handles.mintBlob({}, ref())
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) expect((await t.get(`flybots-blob://${handle}`, method)).status).toBe(405)
    const head = await t.get(`flybots-blob://${handle}`, "HEAD")
    expect(head.status).toBe(200)
    expect(await head.text()).toBe("")
  })
  test("a window's handles stop working when it closes, and another window's handle never worked", async () => {
    const t = setup()
    const a = {}, b = {}
    const ha = t.handles.mintBlob(a, ref())
    const hb = t.handles.mintBlob(b, ref())
    expect(ha).not.toBe(hb) // unguessable and per window, even for the same attachment
    expect(t.handles.getFor(a, hb)).toBeUndefined()
    t.handles.revokeOwner(a)
    expect((await t.get(`flybots-blob://${ha}`)).status).toBe(404)
    expect((await t.get(`flybots-blob://${hb}`)).status).toBe(200)
  })
  test("the same attachment is the same handle for one window (no growth on every projection)", () => {
    const t = setup()
    const a = {}
    expect(t.handles.mintBlob(a, ref())).toBe(t.handles.mintBlob(a, ref()))
    expect(t.handles.mintBlob(a, ref({ messageSeq: 4 }))).not.toBe(t.handles.mintBlob(a, ref()))
    expect(t.handles.size).toBe(2)
  })
  test("handles are 128 random bits of URL-safe characters", () => {
    const handles = new BlobHandles()
    const seen = new Set(Array.from({ length: 200 }, (_, i) => handles.mintBlob({}, ref({ messageSeq: i + 1 }))))
    expect(seen.size).toBe(200)
    for (const h of seen) expect(h).toMatch(/^[A-Za-z0-9_-]{22}$/u)
  })
  test("a removed file stops serving, even from the cache", async () => {
    const t = setup()
    const handle = t.handles.mintBlob({}, ref())
    expect((await t.get(`flybots-blob://${handle}`)).status).toBe(200)
    t.handles.markRemoved(GROUP, "a".repeat(64), 3)
    expect((await t.get(`flybots-blob://${handle}`)).status).toBe(410)
  })
  test("a fetched picture is cached; a picture over the viewing bound is not fetched", async () => {
    const t = setup()
    const handle = t.handles.mintBlob({}, ref())
    await t.get(`flybots-blob://${handle}`); await t.get(`flybots-blob://${handle}`)
    expect(t.fetched).toEqual(["a".repeat(64)])
    const big = t.handles.mintBlob({}, ref({ sha256: "c".repeat(64), size: ATTACH_LIMITS.viewBytes + 1 }))
    expect((await t.get(`flybots-blob://${big}`)).status).toBe(413)
    expect(t.fetched).toEqual(["a".repeat(64)])
  })
  test("a file the engine no longer has, or cannot reach, is a quiet failure, not a hang", async () => {
    const gone = setup(Object.assign(new Error("x"), { status: 410 }))
    expect((await gone.get(`flybots-blob://${gone.handles.mintBlob({}, ref())}`)).status).toBe(410)
    const down = setup(new Error("down"))
    expect((await down.get(`flybots-blob://${down.handles.mintBlob({}, ref())}`)).status).toBe(502)
  })
  test("bytes held here (thumbnails, previews) are served only if they are pictures", async () => {
    const t = setup()
    const owner = {}
    expect(t.handles.mintBytes(owner, "a", SVG)).toBeNull()
    expect(t.handles.mintBytes(owner, "b", new TextEncoder().encode("<html>"))).toBeNull()
    const thumb = t.handles.mintBytes(owner, "t", webp())!
    const response = await t.get(`flybots-blob://${thumb}`)
    expect(response.headers.get("content-type")).toBe("image/webp")
    expect(t.fetched).toEqual([])
  })
  test("the byte budget of a window drops its oldest thumbnails first", async () => {
    const handles = new BlobHandles({ maxBytesPerOwner: 130 })
    const owner = {}
    const first = handles.mintBytes(owner, "1", webp(40))!
    const second = handles.mintBytes(owner, "2", webp(40))!
    const third = handles.mintBytes(owner, "3", webp(40))!
    expect(handles.get(first)).toBeUndefined()
    expect(handles.get(second)).toBeDefined()
    expect(handles.get(third)).toBeDefined()
  })
  test("the cache is bounded in bytes and forgets the least recently used", () => {
    const cache = new BlobCache(100)
    cache.set("a", new Uint8Array(60)); cache.set("b", new Uint8Array(30)); cache.get("a"); cache.set("c", new Uint8Array(30))
    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("a")).toBeDefined()
    cache.set("huge", new Uint8Array(101))
    expect(cache.get("huge")).toBeUndefined()
    expect(cache.bytes).toBeLessThanOrEqual(100)
  })
})
