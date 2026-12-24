// Files and images in groups and in ordinary conversations (design group-chat section 5, phase G4), Electron-free and injectable. The native dialogs, the
// clipboard image, the system's default app and the image codec are injected from main.ts; everything else (staging, hashing, thumbnails, the resumable
// upload, download and save, the open confirmation, removal) is here and tested with fakes.
//
// Rules this file keeps:
//  - The page names a file only by an opaque HANDLE this service minted for its window; it never holds a path, a hash or bytes. Paths come from a native
//    dialog, from the preload's `webUtils.getPathForFile` (a drop) or are made here (a pasted image); they never go back to the page.
//  - Staged files wait in memory (a pasted image) or on disk where they already are (a chosen file is read at send time, not copied). At most 10 per composer,
//    pasted bytes bounded, each expiring; dropped on send, remove, conversation switch (`clear`), window close or expiry.
//  - Sending hashes (streaming), removes location and camera data from JPEG and PNG pictures when the setting is on (container surgery, never pixels; a
//    rotated photo is re-encoded by the codec; GIF and WebP are left alone), makes the inline thumbnail (WebP within 48 KiB and 1,024 px, else none),
//    uploads in resumable ranges with progress, and hands back the references to post. Refusals come back in words with the engine's numbers.
//  - Save as writes a temporary file beside the target and links or renames it into place (never over a file the dialog did not confirm); Open asks a native
//    confirmation first, with a stronger warning for programs and scripts, and hands the file to the system only after a yes.
import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, mkdirSync, openSync, readdirSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs"
import { bestEffortFsync, publishWithoutOverwrite } from "./bundle-files.ts"
import { open, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { AgentApiError, type AgentBackend, type GroupAttachmentInput, type RunArtifact, type RunFile, type RunFileRef, type RunImage, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { RunArtifactView } from "../shared/model.ts"
import {
  ATTACH_LIMITS, ATTACH_SCOPE, EMPTY_FILE, GONE_BLOB, IMAGE_TYPES, NOT_A_FILE, NO_CLIPBOARD_IMAGE, NO_GROUP_FILES, NO_RUN_IMAGES, STAGED_GONE, STRIP_REFUSED, fileTooLargeText, formatBytes, isRisky, openConfirmation, quotaText, refusalText, saveAllTooLarge, SAVE_ALL_NAME, typeWords,
  type StageResultView, type StagedView, type UploadProgressView,
} from "../shared/attachments.ts"
import { crc32, uniqueNames, zipDirectory, zipLocalHeader, type ZipEntry } from "../shared/zip.ts"
import { isWebp, metadataOf, sniffImage, stripMetadata, isAnimated, type ImageType } from "./attachment-bytes.ts"
import { BlobCache, BlobHandles, cacheKey, type HandleEntry } from "./blob-handles.ts"

/** The image codec (an Electron adapter in main.ts: a hidden, sandboxed page decodes and encodes; `nativeImage` has no WebP encoder). */
export interface ImageCodec {
  /** Decodes `bytes`, scales it down so no side exceeds `maxSide` (never up), and encodes a WebP at `quality` (0 to 1). null: the image cannot be decoded or encoded here. */
  webp(bytes: Uint8Array, options: { maxSide: number; quality: number }): Promise<{ bytes: Uint8Array; width: number; height: number } | null>
  /** Decodes and encodes again as PNG or JPEG with its orientation applied and no metadata. null: cannot. */
  reencode(bytes: Uint8Array, type: "image/png" | "image/jpeg"): Promise<Uint8Array | null>
  /** Rasterizes an SVG into a PNG inside a network-blocked sandboxed window. null: invalid or unsupported SVG. */
  rasterizeSvg?(bytes: Uint8Array, options?: { maxSide?: number }): Promise<{ bytes: Uint8Array; width: number; height: number } | null>
}
export const noCodec: ImageCodec = { webp: async () => null, reencode: async () => null }

/** The native parts. All of them run in the main process on the user's own action. */
export interface AttachmentFiles {
  /** A native multi-select open dialog; null: cancelled. */
  chooseOpen(): Promise<string[] | null>
  /** A native save dialog; `exists`: the user confirmed replacing a file that is there. null: cancelled. */
  chooseSave(defaultName: string): Promise<{ path: string; exists: boolean } | null>
  /** The native confirmation before a file is opened by the system. */
  confirmOpen(confirmation: ReturnType<typeof openConfirmation>): Promise<boolean>
  /** Hands a file to the system's default app (Electron's `shell.openPath`): "" when it was opened, else the reason. */
  openPath(path: string): Promise<string>
  /** The clipboard's image as PNG bytes, read now; null when there is none. */
  clipboardImage(): Promise<Uint8Array | null>
}
export const noFiles: AttachmentFiles = { chooseOpen: async () => null, chooseSave: async () => null, confirmOpen: async () => false, openPath: async () => "No application is available.", clipboardImage: async () => null }

/** The engine side: which bot a group is read through now, and a call on its backend. */
export interface BlobEngine {
  route(groupId: string, hint: string): Promise<string>
  call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T>
  features(botId: string): Promise<{ groupFiles: boolean; runImages: boolean; runUploads?: boolean }>
}

export interface AttachmentsOptions {
  engine: BlobEngine
  files?: AttachmentFiles
  codec?: ImageCodec
  /** Remove location and camera data from JPEG and PNG pictures (the setting; on by default). */
  stripMetadata?: () => boolean
  /** A private directory for files handed to "Open". */
  tempDir: string
  handles?: BlobHandles
  cache?: BlobCache
  clock?: () => number
  newToken?: () => string
  /** The size of one upload range (default 2 MiB; the engine takes at most 8 MiB). */
  chunkBytes?: number
  /** At least this long between two progress events of one file (the last one is always sent). */
  progressMs?: number
  /** The names of the pictures sent with each run, kept across restarts (the engine does not return them). */
  runImageNames?: { get(runId: string): string[] | undefined; set(runId: string, names: string[]): void }
  log?: (message: string, error: unknown) => void
}

type Source = { path: string } | { bytes: Uint8Array }
interface Staged {
  handle: string
  owner: object
  scope: string
  name: string
  size: number
  type: ImageType | null
  source: Source
  previewHandle?: string
  private: boolean
  createdAt: number
}

/** The thumbnail attempts, from the best to the smallest: the first that fits 48 KiB and 1,024 px wins; none fitting means no thumbnail. */
const THUMB_ATTEMPTS: ReadonlyArray<{ maxSide: number; quality: number }> = [{ maxSide: 640, quality: 0.8 }, { maxSide: 480, quality: 0.7 }, { maxSide: 320, quality: 0.6 }, { maxSide: 200, quality: 0.5 }, { maxSide: 120, quality: 0.4 }]
const DEFAULT_FILES = { maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 * 1024 * 1024 }

const cleanName = (raw: string): string => {
  // eslint-disable-next-line no-control-regex
  const name = basename(raw.replace(/\\/gu, "/")).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/gu, "").trim().replace(/^\.+/u, "")
  return (name === "" ? "file" : name).slice(0, ATTACH_LIMITS.name)
}
/** A name safe to offer in a save dialog or to put in a temporary folder. */
export const safeFileName = (raw: string): string => cleanName(raw).replace(/[<>:"|?*]/gu, "_")

const bad = (message: string, code = "invalid_request"): AgentApiError => new AgentApiError(code, message, 0)

async function readRange(source: Source, start: number, end: number): Promise<Uint8Array> {
  if ("bytes" in source) return source.bytes.subarray(start, end)
  const file = await open(source.path, "r")
  try {
    const out = new Uint8Array(end - start)
    let got = 0
    while (got < out.length) { const { bytesRead } = await file.read(out, got, out.length - got, start + got); if (bytesRead === 0) break; got += bytesRead }
    return got === out.length ? out : out.subarray(0, got)
  } finally { await file.close() }
}

async function sha256Of(source: Source): Promise<string> {
  const hash = createHash("sha256")
  if ("bytes" in source) return hash.update(source.bytes).digest("hex")
  const file = await open(source.path, "r")
  try {
    const buffer = new Uint8Array(1024 * 1024)
    for (let position = 0; ;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
  } finally { await file.close() }
  return hash.digest("hex")
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")

const EXT_MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
function inferMediaType(name: string, sniffed: ImageType | null): string {
  if (sniffed !== null) return sniffed
  const dot = name.lastIndexOf(".")
  if (dot >= 0) {
    const found = EXT_MEDIA_TYPES[name.slice(dot).toLowerCase()]
    if (found !== undefined) return found
  }
  return "application/octet-stream"
}
const RUN_INLINE_FILE_LIMIT = 512 * 1024
const RUN_FILES_MAX_TOTAL = 64 * 1024 * 1024

const cancelledStaging = (): StageResultView => ({ staged: [], problems: [], cancelled: true })

/** What `prepare…` hands back: what to post, and the call that drops the staged files once the post is accepted. */
export interface PreparedGroupFiles { attachments: GroupAttachmentInput[]; consume(): void }
export interface PreparedRunImages {
  images: RunImage[]
  files: RunFile[]
  fileRefs: RunFileRef[]
  previews: Array<{ name: string; previewHandle?: string }>
  sentFiles: Array<{ name: string; mediaType: string; sizeBytes: number }>
  consume(): void
}

export class Attachments {
  readonly #o: AttachmentsOptions
  readonly handles: BlobHandles
  readonly cache: BlobCache
  readonly #staged = new Map<string, Staged>()
  // A navigation retires the document but reuses the same Electron window owner.
  readonly #pages = new WeakMap<object, symbol>()
  readonly #progress = new Set<(owner: object, view: UploadProgressView) => void>()
  readonly #now: () => number
  readonly #files: AttachmentFiles
  readonly #codec: ImageCodec
  /** The previews of the pictures sent with a run, for this session (their handles belong to the window that sent them). */
  readonly #sent = new Map<string, Array<{ name: string; previewHandle?: string }>>()

  constructor(options: AttachmentsOptions) {
    this.#o = options
    this.handles = options.handles ?? new BlobHandles()
    this.cache = options.cache ?? new BlobCache()
    this.#now = options.clock ?? Date.now
    this.#files = options.files ?? noFiles
    this.#codec = options.codec ?? noCodec
  }

  get stagedCount(): number { return this.#staged.size }
  /** Progress events (the main process sends them to the window that owns the file). */
  onProgress(listener: (owner: object, view: UploadProgressView) => void): () => void { this.#progress.add(listener); return () => { this.#progress.delete(listener) } }

  // ---------------------------------------------------------------- staging

  #token(): string { return this.#o.newToken?.() ?? randomBytes(16).toString("base64url") }
  #scope(scope: string): string {
    if (!ATTACH_SCOPE.test(scope)) throw bad("That is not a place files can be attached to.")
    return scope
  }

  #purge(): void {
    const now = this.#now()
    for (const item of [...this.#staged.values()]) if (now - item.createdAt > ATTACH_LIMITS.stagedTtlMs) this.#drop(item, true)
  }
  #drop(item: Staged, revokePreview: boolean): void {
    this.#staged.delete(item.handle)
    if (revokePreview && item.previewHandle !== undefined) this.handles.revoke(item.previewHandle)
  }
  #of(owner: object, scope?: string): Staged[] { this.#purge(); return [...this.#staged.values()].filter((item) => item.owner === owner && (scope === undefined || item.scope === scope)) }

  #capacityProblem(owner: object, scope: string, source: Source): string | null {
    const held = this.#of(owner)
    if (held.filter(item => item.scope === scope).length >= ATTACH_LIMITS.staged) {
      const limit = `Only ${ATTACH_LIMITS.staged} files can be attached to one message`
      return "path" in source ? `${limit}; ${cleanName(source.path)} was left out.` : `${limit}.`
    }
    if ("bytes" in source) {
      const bytes = held.reduce((sum, item) => sum + ("bytes" in item.source ? item.source.bytes.length : 0), source.bytes.length)
      if (bytes > ATTACH_LIMITS.pastedTotal) return "Too many pasted pictures are waiting. Send or remove some first."
    }
    return null
  }

  #view(item: Staged): StagedView {
    const mediaType = item.type ?? ""
    return { handle: item.handle, name: item.name, size: item.size, kind: item.type === null ? "file" : "image", typeWords: item.type === null ? typeWords("", item.name) : typeWords(mediaType, item.name), ...(item.previewHandle === undefined ? {} : { previewHandle: item.previewHandle }), private: item.private }
  }

  /** Staged files of one composer, newest last. */
  list(owner: object, scope: string): StagedView[] { return this.#of(owner, this.#scope(scope)).map((item) => this.#view(item)) }

  /** `Attach…`: the native dialog (several files), then each chosen file is staged. */
  async choose(owner: object, scope: string): Promise<StageResultView> {
    this.#scope(scope)
    const page = this.#pages.get(owner)
    const paths = await this.#files.chooseOpen()
    if (page !== this.#pages.get(owner) || paths === null || paths.length === 0) return cancelledStaging()
    return await this.stagePaths(owner, scope, paths)
  }

  /** Paths the preload resolved from dropped files (never from the page's own words). */
  async stagePaths(owner: object, scope: string, paths: readonly string[]): Promise<StageResultView> {
    this.#scope(scope)
    const page = this.#pages.get(owner)
    const staged: StagedView[] = []
    const problems: string[] = []
    for (const path of paths) {
      if (page !== this.#pages.get(owner)) return cancelledStaging()
      const name = cleanName(path)
      const source = { path }
      const limit = this.#capacityProblem(owner, scope, source)
      if (limit !== null) { problems.push(limit); continue }
      try {
        const info = await stat(path)
        if (!info.isFile()) { problems.push(`${name}: ${NOT_A_FILE}`); continue }
        if (info.size === 0) { problems.push(`${name}: ${EMPTY_FILE}`); continue }
        if (info.size > ATTACH_LIMITS.hardMaxBytes) { problems.push(`${name} is ${formatBytes(info.size)}; the largest file a group can allow is ${formatBytes(ATTACH_LIMITS.hardMaxBytes)}.`); continue }
        const head = await readRange({ path }, 0, Math.min(info.size, 4096))
        const type = sniffImage(head)
        if (scope.startsWith("run:") && type !== null && info.size > ATTACH_LIMITS.runImageBytes) { problems.push(`${name} is ${formatBytes(info.size)}; at most ${formatBytes(ATTACH_LIMITS.runImageBytes)} per picture can be sent to an Agent.`); continue }
        const result = await this.#add(owner, page, scope, name, info.size, type, source)
        if (result.cancelled) return result
        staged.push(...result.staged)
        problems.push(...result.problems)
      } catch (error) {
        problems.push(`${name} could not be read${(error as NodeJS.ErrnoException)?.code === "ENOENT" ? ": it no longer exists" : (error as NodeJS.ErrnoException)?.code === "EACCES" ? ": you do not have permission to read it" : ""}.`)
        this.#o.log?.("attach: stage failed", error)
      }
    }
    return page === this.#pages.get(owner) ? { staged, problems } : cancelledStaging()
  }

  /** The clipboard's image, read now (like quick ask's clipboard text) and kept here as a PNG. */
  async paste(owner: object, scope: string): Promise<StageResultView> {
    this.#scope(scope)
    const page = this.#pages.get(owner)
    const bytes = await this.#files.clipboardImage()
    if (page !== this.#pages.get(owner)) return cancelledStaging()
    if (bytes === null || bytes.length === 0 || sniffImage(bytes) === null) return { staged: [], problems: [NO_CLIPBOARD_IMAGE] }
    if (bytes.length > ATTACH_LIMITS.pastedBytes) return { staged: [], problems: [`The picture on the clipboard is ${formatBytes(bytes.length)}; at most ${formatBytes(ATTACH_LIMITS.pastedBytes)} can be pasted. Save it as a file and attach that.`] }
    if (scope.startsWith("run:") && bytes.length > ATTACH_LIMITS.runImageBytes) return { staged: [], problems: [`The picture on the clipboard is ${formatBytes(bytes.length)}; at most ${formatBytes(ATTACH_LIMITS.runImageBytes)} per picture can be sent to an Agent.`] }
    const limit = this.#capacityProblem(owner, scope, { bytes })
    if (limit !== null) return { staged: [], problems: [limit] }
    const at = new Date(this.#now())
    const pad = (n: number): string => String(n).padStart(2, "0")
    const name = `pasted-image-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}.png`
    const copy = new Uint8Array(bytes)
    const result = await this.#add(owner, page, scope, name, copy.length, sniffImage(copy), { bytes: copy })
    return page === this.#pages.get(owner) ? result : cancelledStaging()
  }

  async #add(owner: object, page: symbol | undefined, scope: string, name: string, size: number, type: ImageType | null, source: Source): Promise<StageResultView> {
    if (page !== this.#pages.get(owner)) return cancelledStaging()
    const handle = this.#token()
    const item: Staged = { handle, owner, scope, name, size, type, source, private: false, createdAt: this.#now() }
    let previewBytes: Uint8Array | null = null
    if (type !== null && size <= 16 * 1024 * 1024) {
      try {
        const bytes = "bytes" in source ? source.bytes : await readRange(source, 0, size)
        const preview = await this.#codec.webp(bytes, { maxSide: ATTACH_LIMITS.previewSide, quality: 0.7 })
        if (preview !== null && isWebp(preview.bytes, ATTACH_LIMITS.previewBytes * 2)) previewBytes = preview.bytes
      } catch (error) { this.#o.log?.("attach: preview failed", error) }
    }
    // Publish both handles together only while the document that asked is still alive.
    if (page !== this.#pages.get(owner)) return cancelledStaging()
    const limit = this.#capacityProblem(owner, scope, source)
    if (limit !== null) return { staged: [], problems: [limit] }
    if (previewBytes !== null) {
      const preview = this.handles.mintBytes(owner, `preview:${handle}`, previewBytes)
      if (preview !== null) item.previewHandle = preview
    }
    this.#staged.set(handle, item)
    return { staged: [this.#view(item)], problems: [] }
  }

  remove(owner: object, handle: string): void {
    const item = this.#staged.get(handle)
    if (item !== undefined && item.owner === owner) this.#drop(item, true)
  }
  setPrivate(owner: object, handle: string, value: boolean): StagedView {
    this.#purge()
    const item = this.#staged.get(handle)
    if (item === undefined || item.owner !== owner) throw bad(STAGED_GONE, "not_found")
    item.private = value
    return this.#view(item)
  }
  /** The conversation was switched or the message sent: everything staged for this composer goes. */
  clear(owner: object, scope: string): void { for (const item of this.#of(owner, scope)) this.#drop(item, true) }
  /** The window is gone (closed or reloaded): its staged files and every handle it held. */
  windowClosed(owner: object): void {
    this.#pages.set(owner, Symbol())
    for (const item of [...this.#staged.values()]) if (item.owner === owner) this.#staged.delete(item.handle)
    this.handles.revokeOwner(owner)
  }

  // ---------------------------------------------------------------- one picture, ready to send

  /** The bytes of a staged picture without its location and camera data when the setting says so (never for GIF or WebP; a rotated photo goes through the codec). */
  async #pictureBytes(item: Staged, limit: number): Promise<Uint8Array> {
    const size = "bytes" in item.source ? item.source.bytes.length : item.size
    if (size > limit) throw bad(`${item.name} is ${formatBytes(size)}; at most ${formatBytes(limit)} can be sent.`, "payload_too_large")
    const bytes = "bytes" in item.source ? item.source.bytes : await readRange(item.source, 0, size)
    const type = sniffImage(bytes)
    if (type === null) throw bad(`${item.name} is not a picture Flybots can send (PNG, JPEG, WebP or GIF).`)
    if (this.#o.stripMetadata?.() === false || (type !== "image/png" && type !== "image/jpeg") || isAnimated(bytes)) return bytes
    const found = metadataOf(bytes)
    if (!found.present) return bytes
    if (!found.rotated) return stripMetadata(bytes)
    const encoded = await this.#codec.reencode(bytes, type).catch(() => null)
    if (encoded === null || metadataOf(encoded).present) throw bad(STRIP_REFUSED(item.name), "unsupported")
    return encoded
  }

  /** The inline thumbnail: the best WebP that fits 48 KiB and 1,024 px, or null (the image is then sent without one). */
  async thumbnail(bytes: Uint8Array): Promise<Uint8Array | null> {
    if (bytes.length > 24 * 1024 * 1024) return null // too big to decode just for a preview: the picture goes without one
    for (const attempt of THUMB_ATTEMPTS) {
      try {
        const made = await this.#codec.webp(bytes, attempt)
        if (made !== null && isWebp(made.bytes, ATTACH_LIMITS.thumbBytes) && made.width <= ATTACH_LIMITS.thumbSide && made.height <= ATTACH_LIMITS.thumbSide) return made.bytes
      } catch (error) { this.#o.log?.("attach: thumbnail failed", error); return null }
    }
    return null
  }

  // ---------------------------------------------------------------- sending to a group

  /**
   * Gets the staged files of a group's composer ready to post: checked against the group's limits, hashed, thumbnailed, uploaded to the engine the post
   * goes through (the home, or the copy this app reads through). Nothing is posted here and nothing is dropped until `consume()`.
   */
  async prepareGroup(owner: object, input: { botId: string; groupId: string; handles: readonly string[] }): Promise<PreparedGroupFiles> {
    if (input.handles.length === 0) return { attachments: [], consume: () => undefined }
    if (input.handles.length > ATTACH_LIMITS.perMessage) throw bad(`At most ${ATTACH_LIMITS.perMessage} files can go in one message.`)
    this.#purge()
    const scope = `group:${input.groupId}`
    const items = input.handles.map((handle) => { const item = this.#staged.get(handle); if (item === undefined || item.owner !== owner || item.scope !== scope) throw bad(STAGED_GONE, "not_found"); return item })
    const bot = await this.#o.engine.route(input.groupId, input.botId)
    if (!(await this.#o.engine.features(bot)).groupFiles) throw new AgentApiError("unsupported", NO_GROUP_FILES, 0)
    const group = await this.#o.engine.call(bot, async (backend) => await backend.getGroup!(input.groupId))
    const maxFileBytes = group.files?.maxFileBytes ?? DEFAULT_FILES.maxFileBytes
    const quotaBytes = group.files?.quotaBytes ?? DEFAULT_FILES.quotaBytes
    const usedBytes = group.fileUsage?.usedBytes ?? 0
    // Pass one: every file is made ready and checked against the limits before anything is sent, so a refusal leaves nothing half done.
    const ready: Array<{ item: Staged; source: Source; size: number; sha256: string; thumb: Uint8Array | null }> = []
    let total = 0
    for (const item of items) {
      let source: Source = item.source
      let size = "bytes" in source ? source.bytes.length : item.size
      let thumb: Uint8Array | null = null
      if (item.type !== null) {
        const bytes = await this.#pictureBytes(item, ATTACH_LIMITS.hardMaxBytes)
        source = { bytes }
        size = bytes.length
        thumb = await this.thumbnail(bytes)
      }
      if (size > maxFileBytes) throw new AgentApiError("payload_too_large", fileTooLargeText(size, maxFileBytes), 0, "file_too_large", { size, maxFileBytes })
      total += size
      ready.push({ item, source, size, sha256: await sha256Of(source), thumb })
    }
    if (usedBytes + total > quotaBytes) throw new AgentApiError("payload_too_large", quotaText(total, usedBytes, quotaBytes), 0, "group_quota_exceeded", { size: total, usedBytes, quotaBytes })
    // Pass two: the uploads.
    for (const file of ready) await this.#upload(owner, bot, input.groupId, file.item.handle, file.source, file.sha256, file.size)
    return {
      attachments: ready.map((file): GroupAttachmentInput => ({ sha256: file.sha256, name: file.item.name, ...(file.thumb === null ? {} : { thumb: base64(file.thumb) }), ...(file.item.private ? { private: true } : {}) })),
      consume: () => { for (const file of ready) this.#drop(file.item, true) },
    }
  }

  async #upload(owner: object, bot: string, groupId: string, handle: string, source: Source, sha256: string, size: number): Promise<void> {
    const chunk = Math.min(8 * 1024 * 1024, Math.max(1, this.#o.chunkBytes ?? 2 * 1024 * 1024))
    const gap = this.#o.progressMs ?? 100
    let lastEmit = Number.NEGATIVE_INFINITY
    const emit = (sent: number): void => {
      const now = this.#now()
      if (sent < size && now - lastEmit < gap) return
      lastEmit = now
      for (const listener of this.#progress) listener(owner, { handle, sent, total: size })
    }
    try {
      await this.#o.engine.call(bot, async (backend) => {
        const head = await backend.headGroupBlob!(groupId, sha256)
        if (head.state === "held") { emit(size); return }
        let offset = head.state === "partial" ? Math.min(head.received ?? 0, size) : 0
        emit(offset)
        for (let puts = 0, limit = Math.ceil(size / chunk) + 8; ; puts += 1) {
          if (puts > limit) throw new AgentApiError("unavailable", "The engine kept asking for the same part of the file. Try sending it again.", 0)
          const end = Math.min(size, offset + chunk)
          const bytes = await readRange(source, offset, end)
          if (bytes.length !== end - offset) throw new AgentApiError("invalid_request", "The file changed while it was being sent. Try sending it again.", 0, "hash_mismatch")
          try {
            const result = await backend.putGroupBlob!(groupId, sha256, { bytes, start: offset, total: size })
            if (result.state === "complete") { emit(size); return }
            offset = typeof result.received === "number" && result.received >= 0 && result.received <= size ? result.received : end
            emit(offset)
          } catch (error) {
            // A wrong offset says where the engine is: go on from there.
            const received = error instanceof AgentApiError ? error.details?.received : undefined
            if (error instanceof AgentApiError && error.toolCode === "offset_mismatch" && typeof received === "number" && received >= 0 && received <= size) { offset = received; emit(offset); continue }
            throw error
          }
        }
      })
    } catch (error) { throw this.#worded(error) }
  }

  /** The engine's refusal in this app's words with its numbers; anything else is kept as it is. */
  #worded(error: unknown): unknown {
    if (!(error instanceof AgentApiError)) return error
    const text = refusalText({ code: error.code, toolCode: error.toolCode, details: error.details })
    return text === null ? error : new AgentApiError(error.code, text, error.status, error.toolCode, error.details)
  }
  /** For the post call: a refusal of the engine about the files, in words. */
  wordRefusal(error: unknown): unknown { return this.#worded(error) }

  // ---------------------------------------------------------------- images of an ordinary conversation

  /** Staged pictures and files of a conversation: pictures go as `images` (vision), other files (PDFs, documents, etc.) go via `POST /uploads` (`fileRefs`) or inline `files` fallback. */
  async prepareRunImages(owner: object, input: { botId: string; conversation: string; handles: readonly string[] }): Promise<PreparedRunImages> {
    if (input.handles.length === 0) return { images: [], files: [], fileRefs: [], previews: [], sentFiles: [], consume: () => undefined }
    if (input.handles.length > ATTACH_LIMITS.runImages) throw bad(`At most ${ATTACH_LIMITS.runImages} pictures or files can go in one message.`)
    this.#purge()
    const scope = `run:${input.conversation}`
    const items = input.handles.map((handle) => {
      const item = this.#staged.get(handle)
      if (item === undefined || item.owner !== owner || item.scope !== scope) throw bad(STAGED_GONE, "not_found")
      return item
    })
    const imageItems = items.filter((item) => item.type !== null)
    const fileItems = items.filter((item) => item.type === null)
    if (imageItems.length > ATTACH_LIMITS.runImages) throw bad(`At most ${ATTACH_LIMITS.runImages} pictures can go in one message.`)
    if (fileItems.length > ATTACH_LIMITS.runImages) throw bad(`At most ${ATTACH_LIMITS.runImages} files can go in one message.`)
    const features = await this.#o.engine.features(input.botId)
    if (imageItems.length > 0 && !features.runImages) throw new AgentApiError("unsupported", NO_RUN_IMAGES, 0)
    const images: RunImage[] = []
    let imageTotal = 0
    for (const item of imageItems) {
      const bytes = await this.#pictureBytes(item, ATTACH_LIMITS.runImageBytes)
      imageTotal += bytes.length
      if (imageTotal > ATTACH_LIMITS.runImagesTotal) throw bad(`These pictures add up to ${formatBytes(imageTotal)}; at most ${formatBytes(ATTACH_LIMITS.runImagesTotal)} can be sent in one message.`, "payload_too_large")
      images.push({ name: item.name, mediaType: sniffImage(bytes)!, contentBase64: base64(bytes) })
    }
    const files: RunFile[] = []
    const fileRefs: RunFileRef[] = []
    const sentFiles: Array<{ name: string; mediaType: string; sizeBytes: number }> = []
    let fileTotal = 0
    for (const item of fileItems) {
      const size = "bytes" in item.source ? item.source.bytes.length : item.size
      if (size > ATTACH_LIMITS.hardMaxBytes) throw bad(`${item.name} is ${formatBytes(size)}; at most ${formatBytes(ATTACH_LIMITS.hardMaxBytes)} can be attached.`, "payload_too_large")
      fileTotal += size
      if (fileTotal > RUN_FILES_MAX_TOTAL) throw bad(`These files add up to ${formatBytes(fileTotal)}; at most ${formatBytes(RUN_FILES_MAX_TOTAL)} can be sent in one message.`, "payload_too_large")
      const bytes = "bytes" in item.source ? item.source.bytes : await readRange(item.source, 0, size)
      const mediaType = inferMediaType(item.name, null)
      if (features.runUploads === true) {
        const uploaded = await this.#o.engine.call(input.botId, async (backend) => {
          if (backend.uploadFile === undefined) throw new AgentApiError("unsupported", "This VoxLoom cannot upload large files yet; update VoxLoom.", 0)
          return await backend.uploadFile({ name: item.name, mediaType, bytes })
        })
        fileRefs.push({ uploadId: uploaded.uploadId })
      } else if (bytes.length <= RUN_INLINE_FILE_LIMIT) {
        files.push({ name: item.name, mediaType, contentBase64: base64(bytes) })
      } else {
        throw new AgentApiError("payload_too_large", `${item.name} is ${formatBytes(bytes.length)}; attaching files larger than 512 KiB needs a newer VoxLoom (voxloom update).`, 413)
      }
      sentFiles.push({ name: item.name, mediaType, sizeBytes: bytes.length })
    }
    return {
      images,
      files,
      fileRefs,
      previews: imageItems.map((item) => ({ name: item.name, ...(item.previewHandle === undefined ? {} : { previewHandle: item.previewHandle }) })),
      sentFiles,
      // The previews stay (the bubble shows them for the session); only the staged files go.
      consume: () => { for (const item of items) this.#drop(item, false) },
    }
  }

  /** The pictures a run was started with: their previews for this session, their names for good. */
  rememberRunImages(runId: string, previews: ReadonlyArray<{ name: string; previewHandle?: string }>): void {
    if (previews.length === 0) return
    this.#sent.set(runId, previews.map((item) => ({ ...item })))
    while (this.#sent.size > 300) this.#sent.delete(this.#sent.keys().next().value!)
    this.#o.runImageNames?.set(runId, previews.map((item) => item.name))
  }
  /** What is known of the pictures of a run: a preview handle where this window still holds the picture, else the name alone. */
  recallRunImages(owner: object, runId: string): Array<{ name: string; previewHandle?: string }> | undefined {
    const known = this.#sent.get(runId)
    if (known !== undefined) return known.map((item) => ({ name: item.name, ...(item.previewHandle !== undefined && this.handles.getFor(owner, item.previewHandle) !== undefined ? { previewHandle: item.previewHandle } : {}) }))
    return this.#o.runImageNames?.get(runId)?.map((name) => ({ name }))
  }

  // ---------------------------------------------------------------- groups: download, save, open, remove

  #downloadable(owner: object, handle: string): Extract<HandleEntry, { kind: "blob" | "artifact" }> {
    const entry = this.handles.getFor(owner, handle)
    if (entry === undefined || (entry.kind !== "blob" && entry.kind !== "artifact")) throw new AgentApiError("not_found", GONE_BLOB, 404)
    if (entry.kind === "blob" && entry.removed === true) throw new AgentApiError("not_found", "That file was removed from the group.", 404)
    return entry
  }

  #blob(owner: object, handle: string): Extract<HandleEntry, { kind: "blob" }> {
    const entry = this.handles.getFor(owner, handle)
    if (entry === undefined || entry.kind !== "blob") throw new AgentApiError("not_found", GONE_BLOB, 404)
    if (entry.removed === true) throw new AgentApiError("not_found", "That file was removed from the group.", 404)
    return entry
  }

  /** The whole blob for the image protocol (the engine the group is read through now). */
  async fetchBlob(ref: { botId: string; groupId: string; sha256: string }): Promise<Uint8Array> {
    const bot = await this.#o.engine.route(ref.groupId, ref.botId)
    return (await this.#o.engine.call(bot, async (backend) => await backend.getGroupBlob!(ref.groupId, ref.sha256))).bytes
  }

  /** Raw bytes of a 1v1 run artifact (`GET /runs/:id/artifacts/:revisionId/content`). */
  async fetchArtifact(ref: { botId: string; runId: string; revisionId: string }): Promise<Uint8Array> {
    return (await this.#o.engine.call(ref.botId, async (backend) => {
      if (backend.getRunArtifactContent === undefined) throw new AgentApiError("unsupported", "This VoxLoom cannot serve run artifacts yet.", 404)
      return await backend.getRunArtifactContent(ref.runId, ref.revisionId)
    })).bytes
  }

  /** Rasterizes an SVG into PNG bytes inside the isolated codec sandbox. */
  async rasterizeSvg(bytes: Uint8Array): Promise<Uint8Array | null> {
    if (this.#codec.rasterizeSvg === undefined) return null
    const rendered = await this.#codec.rasterizeSvg(bytes, { maxSide: 1600 })
    return rendered?.bytes ?? null
  }

  /** Mints window-scoped handles for every published file artifact on a run view. */
  projectRunArtifacts(owner: object, botId: string, run: Pick<RunView, "taskId" | "artifacts">): RunArtifactView[] {
    const raw = Array.isArray(run.artifacts) ? run.artifacts : []
    const out: RunArtifactView[] = []
    for (const item of raw.slice(0, 64)) {
      if (typeof item !== "object" || item === null) continue
      const a = item as RunArtifact
      if (a.kind !== "file" || typeof a.revisionId !== "string" || typeof a.name !== "string" || typeof a.mediaType !== "string") continue
      const mediaType = a.mediaType.split(";")[0]!.trim().toLowerCase()
      const sizeBytes = typeof a.sizeBytes === "number" && Number.isFinite(a.sizeBytes) && a.sizeBytes >= 0 ? a.sizeBytes : 0
      const sha256 = typeof a.sha256 === "string" ? a.sha256 : ""
      const handle = this.handles.mintArtifact(owner, { botId, runId: run.taskId, revisionId: a.revisionId, name: a.name, size: sizeBytes, mediaType, sha256 })
      const kind: RunArtifactView["kind"] = IMAGE_TYPES.includes(mediaType) ? "image" : mediaType === "image/svg+xml" ? "svg" : "file"
      const src = typeof a.source === "object" && a.source !== null && !Array.isArray(a.source) ? a.source : undefined
      const source = src === undefined ? undefined : {
        ...(typeof src.kind === "string" ? { kind: src.kind } : {}),
        ...(typeof src.model === "string" ? { model: src.model } : {}),
        ...(typeof src.provider === "string" ? { provider: src.provider } : {}),
      }
      out.push({
        handle,
        artifactId: typeof a.artifactId === "string" ? a.artifactId : a.revisionId,
        revisionId: a.revisionId,
        name: a.name,
        ...(typeof a.description === "string" && a.description !== "" ? { description: a.description } : {}),
        mediaType,
        sizeBytes,
        kind,
        typeWords: kind === "svg" ? "SVG vector image" : typeWords(mediaType, a.name),
        ...(source !== undefined && Object.keys(source).length > 0 ? { source } : {}),
      })
    }
    return out
  }

  /** Downloads a group blob or run artifact into `temp` and verifies its sha256 when known. */
  async #download(entry: Extract<HandleEntry, { kind: "blob" | "artifact" }>, temp: string): Promise<void> {
    if (entry.kind === "artifact") {
      const bytes = await this.fetchArtifact(entry)
      const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
      try {
        for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at)
        bestEffortFsync(fd)
      } finally { closeSync(fd) }
      if (entry.sha256 !== "" && createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
        throw new AgentApiError("unavailable", "The downloaded file does not match its checksum. Try again.", 0)
      }
      return
    }
    const bot = await this.#o.engine.route(entry.groupId, entry.botId)
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    const hash = createHash("sha256")
    try {
      let offset = 0
      let size = entry.size
      let failures = 0
      const step = 4 * 1024 * 1024
      while (offset < size) {
        try {
          const part = await this.#o.engine.call(bot, async (backend) => await backend.getGroupBlob!(entry.groupId, entry.sha256, { start: offset, end: Math.min(size, offset + step) - 1 }))
          size = part.size
          // A server that ignored the range sent the whole blob: it is taken from the start.
          if (part.status === 200 && offset > 0) throw new AgentApiError("unavailable", "The engine did not honour the range.", 0)
          for (let at = 0; at < part.bytes.length;) at += writeSync(fd, part.bytes, at, part.bytes.length - at)
          hash.update(part.bytes)
          offset += part.bytes.length
          if (part.bytes.length === 0) throw new AgentApiError("unavailable", "The engine sent nothing.", 0)
          failures = 0
        } catch (error) {
          if (error instanceof AgentApiError && (error.status === 404 || error.status === 410)) throw error
          failures += 1
          if (failures > 3) throw error
        }
      }
      bestEffortFsync(fd)
    } finally { closeSync(fd) }
    if (hash.digest("hex") !== entry.sha256) throw new AgentApiError("unavailable", "The downloaded file does not match what the group holds (it may have been damaged on the way). Try again.", 0)
  }

  /** `Save as…`: a native save dialog, then the file is downloaded beside the chosen path and moved into place; never over a file the dialog did not confirm. */
  async save(owner: object, handle: string): Promise<{ status: "saved"; name: string } | { status: "cancelled" }> {
    const entry = this.#downloadable(owner, handle)
    return await this.#saveTo(safeFileName(entry.name), (temp) => this.#download(entry, temp))
  }

  /** `Save all`: one save dialog, then every file is downloaded, checked and packed into one ZIP there. One file that cannot be had fails the whole archive, by name: a ZIP never lacks a file silently. */
  async saveAll(owner: object, handles: readonly string[]): Promise<{ status: "saved"; name: string } | { status: "cancelled" }> {
    const entries = handles.map((handle) => this.#downloadable(owner, handle))
    if (entries.reduce((sum, entry) => sum + entry.size, 0) > ATTACH_LIMITS.saveAllBytes) throw bad(saveAllTooLarge(ATTACH_LIMITS.saveAllBytes), "payload_too_large")
    return await this.#saveTo(SAVE_ALL_NAME, (temp) => this.#pack(entries, temp))
  }

  async #pack(entries: ReadonlyArray<Extract<HandleEntry, { kind: "blob" | "artifact" }>>, temp: string): Promise<void> {
    const names = uniqueNames(entries.map((entry) => safeFileName(entry.name)))
    const at = new Date(this.#now())
    const packed: ZipEntry[] = []
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    const write = (bytes: Uint8Array, position: number): void => { for (let done = 0; done < bytes.length;) done += writeSync(fd, bytes, done, bytes.length - done, position + done) }
    try {
      let offset = 0
      for (const [index, entry] of entries.entries()) {
        const part = `${temp}.${index}`
        try {
          await this.#download(entry, part)
          const file: ZipEntry = { name: names[index]!, crc: 0, size: 0, offset, at }
          // The bytes first, then the header before them, which needs their checksum and size.
          const start = offset + zipLocalHeader(file).length
          const source = await open(part, "r")
          try {
            const buffer = new Uint8Array(1024 * 1024)
            for (;;) {
              const { bytesRead } = await source.read(buffer, 0, buffer.length, file.size)
              if (bytesRead === 0) break
              const piece = buffer.subarray(0, bytesRead)
              // The sizes the entries claim were checked before the dialog; these are the real ones.
              if (start + file.size + bytesRead > 2 * ATTACH_LIMITS.saveAllBytes) throw bad(saveAllTooLarge(ATTACH_LIMITS.saveAllBytes), "payload_too_large")
              file.crc = crc32(piece, file.crc)
              write(piece, start + file.size)
              file.size += bytesRead
            }
          } finally { await source.close() }
          write(zipLocalHeader(file), offset)
          packed.push(file)
          offset = start + file.size
        } catch (error) {
          const reason = this.#goneOr(error)
          if (!(reason instanceof AgentApiError)) throw reason
          throw new AgentApiError(reason.code, `${entry.name}: ${reason.message} No ZIP was saved; you can still save the other files one at a time.`, 0)
        } finally { rmSync(part, { force: true }) }
      }
      write(zipDirectory(packed, offset), offset)
      bestEffortFsync(fd)
    } finally { closeSync(fd) }
  }

  async #saveTo(defaultName: string, fill: (temp: string) => Promise<void>): Promise<{ status: "saved"; name: string } | { status: "cancelled" }> {
    const target = await this.#files.chooseSave(defaultName)
    if (target === null) return { status: "cancelled" }
    const temp = join(dirname(target.path), `.${basename(target.path)}.${randomBytes(6).toString("hex")}.part`)
    try {
      await fill(temp)
      if (target.exists) renameSync(temp, target.path)
      else publishWithoutOverwrite(temp, target.path)
    } catch (error) {
      try { unlinkSync(temp) } catch { /* not created, or already moved */ }
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw bad(`A file named ${basename(target.path)} appeared there while the file was downloading, so it was not replaced. Save again under another name.`, "conflict")
      throw this.#goneOr(error)
    }
    return { status: "saved", name: basename(target.path) }
  }

  #goneOr(error: unknown): unknown {
    if (error instanceof AgentApiError && (error.status === 404 || error.status === 410)) return new AgentApiError("not_found", refusalText({ code: error.toolCode ?? error.code }) ?? GONE_BLOB, error.status)
    return this.#worded(error)
  }

  /** `Open`: a copy in a private temporary folder, then a native confirmation naming the file (stronger for programs and scripts), then the system's default app. Never automatic. */
  async open(owner: object, handle: string): Promise<{ status: "opened"; name: string } | { status: "cancelled" }> {
    const entry = this.#downloadable(owner, handle)
    const folder = join(this.#o.tempDir, randomBytes(8).toString("hex"))
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const path = join(folder, safeFileName(entry.name))
    try {
      await this.#download(entry, path)
      const head = await readRange({ path }, 0, 512)
      const confirmation = openConfirmation({ name: entry.name, size: entry.size, typeWords: typeWords(entry.mediaType, entry.name), risky: isRisky(entry.name, head) })
      if (!(await this.#files.confirmOpen(confirmation))) { rmSync(folder, { recursive: true, force: true }); return { status: "cancelled" } }
      const problem = await this.#files.openPath(path)
      if (problem !== "") throw new AgentApiError("unavailable", `Your system could not open ${entry.name}${problem === "" ? "" : `: ${problem}`}. Use Save as… and open it yourself.`, 0)
      return { status: "opened", name: entry.name }
    } catch (error) {
      rmSync(folder, { recursive: true, force: true })
      throw this.#goneOr(error)
    }
  }

  /** Removes the folder of opened copies (at start and at quit). */
  cleanupTemp(): void {
    try { for (const name of readdirSync(this.#o.tempDir)) rmSync(join(this.#o.tempDir, name), { recursive: true, force: true }) } catch { /* nothing there */ }
  }

  /** `Remove file`: the poster, the owner of the poster Agent and an admin may; the engine decides. The log's `file.removed` is what every window then shows. */
  async removeFile(owner: object, handle: string): Promise<{ state: "removed" | "pending"; note: string }> {
    const entry = this.#blob(owner, handle)
    if (entry.messageSeq < 1) throw new AgentApiError("conflict", "This message is still waiting to be delivered to the group, so its file cannot be removed yet.", 409)
    const bot = await this.#o.engine.route(entry.groupId, entry.botId)
    const result = await this.#o.engine.call(bot, async (backend) => {
      if (backend.removeGroupFile === undefined) throw new AgentApiError("unsupported", NO_GROUP_FILES, 0)
      return await backend.removeGroupFile(entry.groupId, entry.messageSeq, entry.sha256)
    }).catch((error: unknown) => { throw this.#goneOr(error) })
    this.handles.markRemoved(entry.groupId, entry.sha256, entry.messageSeq)
    this.cache.delete(cacheKey(entry.groupId, entry.sha256))
    return { state: result.state, note: result.state === "pending" ? "The removal is waiting for the group's home; the file disappears when it is delivered." : "File removed. Other computers delete their copy when they next sync." }
  }
}

/** The image types the page may be shown (re-exported for the protocol and the tests). */
export { IMAGE_TYPES }
