// The `flybots-blob` image protocol's side in the main process (design group-chat section 5, "Viewing"; AGENTS.md "Files never pass through the page"). Electron-free:
// main.ts registers the scheme and passes each request to `serveBlob`.
//
//  - A HANDLE is an unguessable token (128 random bits) minted by this process for ONE window when it projects an attachment (or stages a picture). It maps to
//    either a group blob (bot, group, hash, name, size, type, message) or to a few bytes held here (an inline thumbnail, a staged picture's preview). The page
//    never sees a path, a hash or an origin: only the handle, which means nothing to any other window.
//  - A handle is revoked when its window closes, and a blob handle is useless after the file was removed (the cache is emptied and the engine refuses).
//  - `serveBlob` serves GET and HEAD for exactly `flybots-blob://<handle>` (no path, no query: nothing is a path), only for png, jpeg, webp and gif as the BYTES
//    sniff (never the name, the event's word or the engine's header), `nosniff`, and never SVG, HTML or any other type. It cannot be used to read anything else.
import { randomBytes } from "node:crypto"
import { ATTACHMENT_HANDLE, ATTACH_LIMITS, BLOB_SCHEME, IMAGE_TYPES } from "../shared/attachments.ts"
import { sniffImage } from "./attachment-bytes.ts"

export interface BlobRef { botId: string; groupId: string; sha256: string; name: string; size: number; mediaType: string; messageSeq: number }
export interface ArtifactRef { botId: string; runId: string; revisionId: string; name: string; size: number; mediaType: string; sha256: string }
export type HandleEntry =
  | ({ kind: "blob"; owner: object; removed?: true } & BlobRef)
  | ({ kind: "artifact"; owner: object } & ArtifactRef)
  | { kind: "bytes"; owner: object; bytes: Uint8Array; mediaType: string }

export interface BlobHandlesOptions {
  newToken?: () => string
  /** Bytes (thumbnails, previews) one window may have held at once; the oldest go first. */
  maxBytesPerOwner?: number
  /** Handles one window may hold; the oldest go first. */
  maxPerOwner?: number
}

export class BlobHandles {
  readonly #entries = new Map<string, HandleEntry>()
  readonly #byKey = new Map<object, Map<string, string>>()
  readonly #order = new Map<object, string[]>()
  readonly #newToken: () => string
  readonly #maxBytes: number
  readonly #maxPer: number

  constructor(options: BlobHandlesOptions = {}) {
    this.#newToken = options.newToken ?? (() => randomBytes(16).toString("base64url"))
    this.#maxBytes = options.maxBytesPerOwner ?? 64 * 1024 * 1024
    this.#maxPer = options.maxPerOwner ?? 20_000
  }

  get size(): number { return this.#entries.size }

  /** The handle of one attachment of a posted message (the same attachment of the same message is the same handle for the same window). */
  mintBlob(owner: object, ref: BlobRef): string {
    return this.#mint(owner, `blob\u0001${ref.groupId}\u0001${ref.messageSeq}\u0001${ref.sha256}`, { kind: "blob", owner, ...ref })
  }

  /** The handle of one output artifact produced by a 1v1 run (the same revision is the same handle for the same window). */
  mintArtifact(owner: object, ref: ArtifactRef): string {
    return this.#mint(owner, `artifact\u0001${ref.botId}\u0001${ref.runId}\u0001${ref.revisionId}`, { kind: "artifact", owner, ...ref })
  }

  /** The handle of some image bytes held here; null when they are not a PNG, JPEG, WebP or GIF (nothing else is ever served). `key` makes a repeat the same handle. */
  mintBytes(owner: object, key: string, bytes: Uint8Array): string | null {
    const mediaType = sniffImage(bytes)
    if (mediaType === null) return null
    return this.#mint(owner, `bytes\u0001${key}`, { kind: "bytes", owner, bytes, mediaType })
  }

  #mint(owner: object, key: string, entry: HandleEntry): string {
    let keys = this.#byKey.get(owner)
    if (keys === undefined) { keys = new Map(); this.#byKey.set(owner, keys); this.#order.set(owner, []) }
    const known = keys.get(key)
    if (known !== undefined && this.#entries.has(known)) return known
    const handle = this.#newToken()
    this.#entries.set(handle, entry)
    keys.set(key, handle)
    const order = this.#order.get(owner)!
    order.push(handle)
    this.#trim(owner)
    return handle
  }

  #trim(owner: object): void {
    const order = this.#order.get(owner)!
    let bytes = 0
    for (const handle of order) { const entry = this.#entries.get(handle); if (entry?.kind === "bytes") bytes += entry.bytes.length }
    while (order.length > this.#maxPer || bytes > this.#maxBytes) {
      // The oldest handle goes; when only the byte budget is over, the oldest holder of bytes goes.
      const index = order.length > this.#maxPer ? 0 : order.findIndex((handle) => this.#entries.get(handle)?.kind === "bytes")
      if (index < 0) break
      const [handle] = order.splice(index, 1)
      const entry = this.#entries.get(handle!)
      if (entry?.kind === "bytes") bytes -= entry.bytes.length
      this.revoke(handle!, false)
    }
  }

  get(handle: string): HandleEntry | undefined { return ATTACHMENT_HANDLE.test(handle) ? this.#entries.get(handle) : undefined }
  /** The entry, only when this window owns it. */
  getFor(owner: object, handle: string): HandleEntry | undefined { const entry = this.get(handle); return entry !== undefined && entry.owner === owner ? entry : undefined }

  revoke(handle: string, fromOrder = true): void {
    const entry = this.#entries.get(handle)
    if (entry === undefined) return
    this.#entries.delete(handle)
    const keys = this.#byKey.get(entry.owner)
    if (keys !== undefined) for (const [key, value] of keys) if (value === handle) { keys.delete(key); break }
    if (fromOrder) { const order = this.#order.get(entry.owner); const at = order?.indexOf(handle) ?? -1; if (at >= 0) order!.splice(at, 1) }
  }

  /** The window is gone: every handle it held stops working. */
  revokeOwner(owner: object): void {
    for (const handle of this.#order.get(owner) ?? []) this.#entries.delete(handle)
    this.#byKey.delete(owner)
    this.#order.delete(owner)
  }

  /** The handle this window already holds for an attachment of a message, if any (it is never minted here). */
  findBlob(owner: object, groupId: string, messageSeq: number, sha256: string): string | undefined {
    const handle = this.#byKey.get(owner)?.get(`blob\u0001${groupId}\u0001${messageSeq}\u0001${sha256}`)
    return handle !== undefined && this.#entries.has(handle) ? handle : undefined
  }

  /** A file was removed: its handles (every window's) stop serving, and the entry says so. Idempotent. */
  markRemoved(groupId: string, sha256: string, messageSeq?: number): number {
    let count = 0
    for (const entry of this.#entries.values()) if (entry.kind === "blob" && entry.groupId === groupId && entry.sha256 === sha256 && (messageSeq === undefined || entry.messageSeq === messageSeq)) { entry.removed = true; count += 1 }
    return count
  }
}

/** A small least-recently-used cache of fetched blobs, bounded in bytes. In memory: a removed or closed window leaves nothing on disk. */
export class BlobCache {
  readonly #items = new Map<string, Uint8Array>()
  #bytes = 0
  constructor(readonly maxBytes: number = 64 * 1024 * 1024) {}
  get bytes(): number { return this.#bytes }
  get(key: string): Uint8Array | undefined {
    const hit = this.#items.get(key)
    if (hit === undefined) return undefined
    this.#items.delete(key); this.#items.set(key, hit)
    return hit
  }
  set(key: string, bytes: Uint8Array): void {
    if (bytes.length > this.maxBytes) return
    this.delete(key)
    this.#items.set(key, bytes)
    this.#bytes += bytes.length
    for (const [oldest, value] of this.#items) { if (this.#bytes <= this.maxBytes) break; this.#items.delete(oldest); this.#bytes -= value.length }
  }
  delete(key: string): void { const had = this.#items.get(key); if (had !== undefined) { this.#items.delete(key); this.#bytes -= had.length } }
  /** A removed file leaves the cache whatever group copy asked for it. */
  deleteBlob(groupId: string, sha256: string): void { this.delete(cacheKey(groupId, sha256)) }
}
export const cacheKey = (groupId: string, sha256: string): string => `${groupId}/${sha256}`

export interface ServeDeps {
  handles: BlobHandles
  cache: BlobCache
  /** The whole blob, through the engine the group is read through now (the main process routes). Throws the engine's refusal. */
  fetch(ref: Pick<BlobRef, "botId" | "groupId" | "sha256">): Promise<Uint8Array>
  /** Raw bytes of a 1v1 run artifact (`GET /runs/:id/artifacts/:revisionId/content`). */
  fetchArtifact?(ref: Pick<ArtifactRef, "botId" | "runId" | "revisionId">): Promise<Uint8Array>
  /** Safe offscreen sandbox rasterization of `image/svg+xml` into PNG bytes (never serves raw SVG). */
  rasterizeSvg?(bytes: Uint8Array): Promise<Uint8Array | null>
}

const isSvgType = (mediaType: string): boolean => mediaType.split(";")[0]!.trim().toLowerCase() === "image/svg+xml"
const artifactCacheKey = (botId: string, runId: string, revisionId: string): string => `artifact:${botId}/${runId}/${revisionId}`

const URL_RE = new RegExp(`^${BLOB_SCHEME}://([A-Za-z0-9_-]{22,64})/?$`, "u")
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
}
const refuse = (status: number, text: string): Response => new Response(text, { status, headers: { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" } })

/** The handler of the `flybots-blob` scheme: a function of the request, so tests need no Electron. */
export async function serveBlob(request: { url: string; method: string }, deps: ServeDeps): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return refuse(405, "Only reading is allowed.")
  const match = URL_RE.exec(request.url)
  if (match === null) return refuse(404, "Not found.")
  const entry = deps.handles.get(match[1]!)
  if (entry === undefined) return refuse(404, "Not found.")
  let bytes: Uint8Array
  if (entry.kind === "bytes") bytes = entry.bytes
  else if (entry.kind === "artifact") {
    const svg = isSvgType(entry.mediaType)
    if (!IMAGE_TYPES.includes(entry.mediaType) && !(svg && deps.rasterizeSvg !== undefined)) return refuse(415, "Only pictures are shown here. Use Save as for other files.")
    if (entry.size > ATTACH_LIMITS.viewBytes) return refuse(413, "This picture is too large to show here. Use Save as.")
    if (deps.fetchArtifact === undefined) return refuse(502, "Run artifacts cannot be fetched here.")
    const key = artifactCacheKey(entry.botId, entry.runId, entry.revisionId)
    const cached = deps.cache.get(key)
    if (cached !== undefined) bytes = cached
    else {
      let raw: Uint8Array
      try { raw = await deps.fetchArtifact(entry) } catch (error) {
        const status = (error as { status?: unknown } | null)?.status
        return refuse(status === 404 || status === 410 ? 410 : 502, "The picture could not be fetched.")
      }
      if (svg) {
        const raster = await deps.rasterizeSvg!(raw).catch(() => null)
        if (raster === null) return refuse(415, "This SVG could not be rendered safely. Use Save as to inspect it.")
        bytes = raster
      } else {
        bytes = raw
      }
      if (sniffImage(bytes) !== null && bytes.length <= ATTACH_LIMITS.viewBytes) deps.cache.set(key, bytes)
    }
  } else {
    if (entry.removed === true) return refuse(410, "This file was removed.")
    const svg = isSvgType(entry.mediaType)
    if (!IMAGE_TYPES.includes(entry.mediaType) && !(svg && deps.rasterizeSvg !== undefined)) return refuse(415, "Only pictures are shown here. Use Save as for other files.")
    if (entry.size > ATTACH_LIMITS.viewBytes) return refuse(413, "This picture is too large to show here. Use Save as.")
    const key = cacheKey(entry.groupId, entry.sha256)
    const cached = deps.cache.get(key)
    if (cached !== undefined) bytes = cached
    else {
      let raw: Uint8Array
      try { raw = await deps.fetch(entry) } catch (error) {
        const status = (error as { status?: unknown } | null)?.status
        return refuse(status === 404 || status === 410 ? 410 : 502, "The picture could not be fetched.")
      }
      if (svg) {
        const raster = await deps.rasterizeSvg!(raw).catch(() => null)
        if (raster === null) return refuse(415, "This SVG could not be rendered safely. Use Save as to inspect it.")
        bytes = raster
      } else {
        bytes = raw
      }
      if (sniffImage(bytes) !== null && bytes.length <= ATTACH_LIMITS.viewBytes) deps.cache.set(key, bytes)
    }
  }
  // The type is what the bytes are. A file that is not one of the four formats is never sent to the page, whatever it was called.
  const type = sniffImage(bytes)
  if (type === null) return refuse(415, "Only pictures are shown here. Use Save as for other files.")
  return new Response(request.method === "HEAD" ? null : (bytes as unknown as ArrayBuffer), { status: 200, headers: { ...SECURITY_HEADERS, "content-type": type, "content-length": String(bytes.length) } })
}
