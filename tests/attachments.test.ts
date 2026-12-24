// The attachment service against fakes: staging lifecycle and bounds, hashing, the thumbnail budget with an injected codec, the resumable upload (chunks,
// progress, offset_mismatch recovery, a partial upload picked up), the group's limits in words, run images, save, open with its confirmation, removal.
import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError, type GroupBlobDownload, type GroupBlobHead, type GroupBlobUploadResult } from "../vendor/voxloom-agent-client/src/index.ts"
import { Attachments, safeFileName, type AttachmentFiles, type AttachmentsOptions, type BlobEngine, type ImageCodec } from "../src/main/attachments.ts"
import { ATTACH_LIMITS, type UploadProgressView } from "../src/shared/attachments.ts"
import { cleanup, tempDir } from "./helpers.ts"
import { SVG, gif, jpeg, png, pngChunk, webp } from "./support/pictures.ts"

afterAll(cleanup)
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")
const GROUP = "g".repeat(26)
const SCOPE = `group:${GROUP}`

/** A fake engine's blob store with the engine's own rules: held / partial / absent, range puts, a hash check at the end. */
class FakeBlobs {
  readonly held = new Map<string, Uint8Array>()
  readonly partial = new Map<string, { received: number; chunks: Uint8Array[] }>()
  readonly puts: Array<{ start: number; length: number; total: number }> = []
  failMismatchOnce = false
  files = { maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 * 1024 * 1024, retention: "forever" as const }
  usedBytes = 0
  removed: Array<{ seq: number; sha: string }> = []
  downloads: Array<{ start: number; end?: number }> = []
  breakDownloadOnce = false
  backend = {
    getGroup: async () => ({ files: this.files, fileUsage: { usedBytes: this.usedBytes, blobs: 0 } }),
    headGroupBlob: async (_g: string, hash: string): Promise<GroupBlobHead> => this.held.has(hash) ? { state: "held", size: this.held.get(hash)!.length } : this.partial.has(hash) ? { state: "partial", received: this.partial.get(hash)!.received } : { state: "absent" },
    putGroupBlob: async (_g: string, hash: string, range: { bytes: Uint8Array; start: number; total: number }): Promise<GroupBlobUploadResult> => {
      this.puts.push({ start: range.start, length: range.bytes.length, total: range.total })
      const part = this.partial.get(hash) ?? { received: 0, chunks: [] }
      if (this.failMismatchOnce && range.start > 0) { this.failMismatchOnce = false; throw new AgentApiError("conflict", "wrong offset", 409, "offset_mismatch", { toolCode: "offset_mismatch", received: part.received }) }
      if (range.start !== part.received) throw new AgentApiError("conflict", "wrong offset", 409, "offset_mismatch", { toolCode: "offset_mismatch", received: part.received })
      part.chunks.push(new Uint8Array(range.bytes)); part.received += range.bytes.length
      this.partial.set(hash, part)
      if (part.received < range.total) return { sha256: hash, state: "partial", size: range.total, received: part.received }
      const whole = Buffer.concat(part.chunks)
      if (sha(whole) !== hash) { this.partial.delete(hash); throw new AgentApiError("invalid_request", "hash", 400, "hash_mismatch") }
      this.partial.delete(hash); this.held.set(hash, new Uint8Array(whole))
      return { sha256: hash, state: "complete", size: range.total }
    },
    getGroupBlob: async (_g: string, hash: string, range?: { start: number; end?: number }): Promise<GroupBlobDownload> => {
      const bytes = this.held.get(hash)
      if (bytes === undefined) throw new AgentApiError("not_found", "blob_unavailable", 404, "blob_unavailable")
      if (range === undefined) return { status: 200, bytes, mediaType: "application/octet-stream", size: bytes.length }
      this.downloads.push(range)
      if (this.breakDownloadOnce && range.start > 0) { this.breakDownloadOnce = false; throw new AgentApiError("unavailable", "connection reset", 0) }
      const end = Math.min(bytes.length - 1, range.end ?? bytes.length - 1)
      return { status: 206, bytes: bytes.subarray(range.start, end + 1), mediaType: "application/octet-stream", size: bytes.length, range: { start: range.start, end } }
    },
    removeGroupFile: async (_g: string, seq: number, hash: string) => { this.removed.push({ seq, sha: hash }); return { eventId: "e", state: "removed" as const, replayed: false } },
  }
}

/** A codec whose WebP size we control: `sizes[i]` bytes for the i-th attempt. */
function fakeCodec(sizes: number[], reencoded: Uint8Array | null = null) {
  const calls: Array<{ maxSide: number; quality: number }> = []
  const codec: ImageCodec = {
    webp: async (_bytes, options) => {
      calls.push(options)
      const size = sizes[calls.length - 1] ?? sizes.at(-1) ?? 0
      return size < 0 ? null : { bytes: webp(size), width: Math.min(options.maxSide, 100), height: Math.min(options.maxSide, 80) }
    },
    reencode: async () => reencoded,
  }
  return { codec, calls }
}

function setup(options: { blobs?: FakeBlobs; codec?: ImageCodec; strip?: boolean; files?: Partial<AttachmentFiles>; chunkBytes?: number; groupFiles?: boolean; runImages?: boolean } = {}) {
  const dir = tempDir()
  const blobs = options.blobs ?? new FakeBlobs()
  const owner = {}
  const confirmations: Array<{ message: string; detail: string; title: string; button: string }> = []
  const opened: string[] = []
  const files: AttachmentFiles = {
    chooseOpen: async () => null, chooseSave: async () => null, clipboardImage: async () => null,
    confirmOpen: async (c) => { confirmations.push(c); return true }, openPath: async (path) => { opened.push(path); return "" },
    ...options.files,
  }
  const engine: BlobEngine = {
    route: async (_g, hint) => hint,
    call: async (_bot, fn) => await fn(blobs.backend as never),
    features: async () => ({ groupFiles: options.groupFiles ?? true, runImages: options.runImages ?? true }),
  }
  let n = 0
  const opts: AttachmentsOptions = { engine, files, tempDir: join(dir, "open"), clock: () => 1_000_000 + n, newToken: () => `tok${String(++n).padStart(20, "0")}`, ...(options.codec === undefined ? {} : { codec: options.codec }), stripMetadata: () => options.strip ?? true, ...(options.chunkBytes === undefined ? {} : { chunkBytes: options.chunkBytes }), progressMs: 0 }
  const service = new Attachments(opts)
  const write = (name: string, bytes: Uint8Array | string): string => { const path = join(dir, name); mkdirSync(dir, { recursive: true }); writeFileSync(path, bytes); return path }
  return { dir, blobs, owner, service, files, confirmations, opened, write, now: { advance: (ms: number) => { n += 0; opts.clock = () => 1_000_000 + ms } } }
}

const latin = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1")

describe("staging", () => {
  test("a chosen file becomes a handle with a name, size, kind and type in words; the page gets no path", async () => {
    const t = setup({ files: { chooseOpen: async () => [t.write("notes.txt", "hello"), t.write("photo.png", png())] } })
    const result = await t.service.choose(t.owner, SCOPE)
    expect(result.problems).toEqual([])
    expect(result.staged.map((s) => [s.name, s.size, s.kind, s.typeWords])).toEqual([["notes.txt", 5, "file", "text file"], ["photo.png", png().length, "image", "PNG image"]])
    expect(JSON.stringify(result)).not.toContain(t.dir)
    expect(t.service.list(t.owner, SCOPE)).toHaveLength(2)
    expect(t.service.list({}, SCOPE)).toHaveLength(0) // another window sees nothing
  })
  test("cancelling the dialog stages nothing", async () => {
    const t = setup()
    expect(await t.service.choose(t.owner, SCOPE)).toEqual({ staged: [], problems: [], cancelled: true })
  })
  test("closing a page retires its open dialog and clipboard read but the replacement page can attach", async () => {
    const dialog = Promise.withResolvers<string[]>()
    const clipboard = Promise.withResolvers<Uint8Array>()
    const t = setup({ files: { chooseOpen: () => dialog.promise, clipboardImage: () => clipboard.promise }, codec: fakeCodec([200]).codec })
    const choose = t.service.choose(t.owner, SCOPE)
    const paste = t.service.paste(t.owner, SCOPE)
    t.service.windowClosed(t.owner)
    const fresh = await t.service.stagePaths(t.owner, SCOPE, [t.write("fresh.txt", "new page")])
    dialog.resolve([t.write("old.txt", "old page")])
    clipboard.resolve(png())
    for (const result of await Promise.all([choose, paste])) {
      expect(result).toEqual({ staged: [], problems: [], cancelled: true })
    }
    expect(t.service.list(t.owner, SCOPE)).toEqual(fresh.staged)
    expect(t.service.handles.size).toBe(0)
  })
  test("a dropped picture finishing its preview after window close cannot create a handle", async () => {
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const t = setup({ codec: {
      webp: async () => { started.resolve(); await finish.promise; return { bytes: webp(200), width: 16, height: 16 } },
      reencode: async () => null,
    } })
    const drop = t.service.stagePaths(t.owner, SCOPE, [t.write("photo.png", png()), t.write("second.txt", "old page")])
    await started.promise
    t.service.windowClosed(t.owner)
    finish.resolve()
    expect(await drop).toEqual({ staged: [], problems: [], cancelled: true })
    expect(t.service.stagedCount).toBe(0)
    expect(t.service.handles.size).toBe(0)
  })
  test("the type is what the bytes are: a text file called photo.png is a file, an SVG is a file", async () => {
    const t = setup()
    const r = await t.service.stagePaths(t.owner, SCOPE, [t.write("photo.png", "just text"), t.write("logo.svg", SVG)])
    expect(r.staged.map((s) => s.kind)).toEqual(["file", "file"])
  })
  test("empty files, folders, missing files and files over the engine's bound are refused with their reason", async () => {
    const t = setup()
    const r = await t.service.stagePaths(t.owner, SCOPE, [t.write("empty.txt", ""), t.dir, join(t.dir, "gone.txt")])
    expect(r.staged).toEqual([])
    expect(r.problems.join("\n")).toContain("empty.txt: That file is empty")
    expect(r.problems.join("\n")).toContain("not a file Flybots can send")
    expect(r.problems.join("\n")).toContain("gone.txt could not be read: it no longer exists")
  })
  test("at most 10 files per composer; the 11th is named", async () => {
    const t = setup()
    const paths = Array.from({ length: 11 }, (_, i) => t.write(`f${i}.txt`, `x${i}`))
    const r = await t.service.stagePaths(t.owner, SCOPE, paths)
    expect(r.staged).toHaveLength(ATTACH_LIMITS.staged)
    expect(r.problems).toEqual(["Only 10 files can be attached to one message; f10.txt was left out."])
  })
  test("overlapping pastes can claim the last slot only once", async () => {
    const t = setup({ files: { clipboardImage: async () => png() }, codec: fakeCodec([200]).codec })
    await t.service.stagePaths(t.owner, SCOPE, Array.from({ length: ATTACH_LIMITS.staged - 1 }, (_, i) => t.write(`f${i}.txt`, "x")))
    const results = await Promise.all([t.service.paste(t.owner, SCOPE), t.service.paste(t.owner, SCOPE)])
    expect(results.flatMap(result => result.staged)).toHaveLength(1)
    expect(results.flatMap(result => result.problems)).toEqual(["Only 10 files can be attached to one message."])
    expect(t.service.stagedCount).toBe(ATTACH_LIMITS.staged)
    expect(t.service.handles.size).toBe(1)
  })
  test("a pasted image is read from the clipboard when asked, kept in memory as a PNG, and named by the time", async () => {
    let reads = 0
    const t = setup({ files: { clipboardImage: async () => { reads += 1; return png() } } })
    expect(reads).toBe(0)
    const r = await t.service.paste(t.owner, SCOPE)
    expect(reads).toBe(1)
    expect(r.staged[0]).toMatchObject({ kind: "image", typeWords: "PNG image" })
    expect(r.staged[0]!.name).toMatch(/^pasted-image-\d{8}-\d{6}\.png$/u)
  })
  test("no image on the clipboard says so; a huge one is refused with its size", async () => {
    const none = setup()
    expect((await none.service.paste(none.owner, SCOPE)).problems).toEqual(["The clipboard holds no image. Copy a picture, then paste again."])
    const big = new Uint8Array(ATTACH_LIMITS.pastedBytes + 1); big.set(png())
    const huge = setup({ files: { clipboardImage: async () => big } })
    expect((await huge.service.paste(huge.owner, SCOPE)).problems[0]).toContain("at most 32 MB can be pasted")
  })
  test("remove, clear, window close and expiry each drop the staged files", async () => {
    const t = setup()
    const [a, b, c] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("a.txt", "a"), t.write("b.txt", "b"), t.write("c.txt", "c")])).staged
    t.service.remove(t.owner, a!.handle)
    t.service.remove({}, b!.handle) // someone else's window cannot remove it
    expect(t.service.list(t.owner, SCOPE).map((s) => s.name)).toEqual(["b.txt", "c.txt"])
    t.service.clear(t.owner, SCOPE)
    expect(t.service.list(t.owner, SCOPE)).toEqual([])
    await t.service.stagePaths(t.owner, SCOPE, [t.write("d.txt", "d")])
    t.service.windowClosed(t.owner)
    expect(t.service.stagedCount).toBe(0)
    expect(c).toBeDefined()
  })
  test("a staged file expires", async () => {
    let now = 0
    const dir = tempDir()
    const service = new Attachments({ engine: setup().files as never, tempDir: dir, clock: () => now })
    writeFileSync(join(dir, "x.txt"), "x")
    const owner = {}
    await service.stagePaths(owner, SCOPE, [join(dir, "x.txt")])
    expect(service.list(owner, SCOPE)).toHaveLength(1)
    now = ATTACH_LIMITS.stagedTtlMs + 1
    expect(service.list(owner, SCOPE)).toHaveLength(0)
  })
  test("a scope that is not a group or a conversation is refused; a conversation accepts both pictures and files", async () => {
    const t = setup()
    await expect(t.service.choose(t.owner, "../../etc")).rejects.toThrow("not a place files can be attached to")
    const r = await t.service.stagePaths(t.owner, "run:conv-12345678", [t.write("a.txt", "a"), t.write("p.png", png())])
    expect(r.staged.map((s) => s.name)).toEqual(["a.txt", "p.png"])
    expect(r.staged.map((s) => s.kind)).toEqual(["file", "image"])
    expect(r.problems).toEqual([])
  })
  test("the private flag is per file", async () => {
    const t = setup()
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("a.txt", "a")])).staged
    expect(t.service.setPrivate(t.owner, a!.handle, true).private).toBe(true)
    expect(() => t.service.setPrivate({}, a!.handle, false)).toThrow("no longer waiting")
  })
})

describe("sending to a group", () => {
  test("a file is hashed, uploaded and returned as a reference with its name; consume() drops it", async () => {
    const t = setup()
    const bytes = new TextEncoder().encode("the plan")
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("plan.txt", bytes)])).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(prepared.attachments).toEqual([{ sha256: sha(bytes), name: "plan.txt" }])
    expect(t.blobs.held.get(sha(bytes))).toEqual(bytes)
    expect(t.service.list(t.owner, SCOPE)).toHaveLength(1) // not dropped until the post is accepted
    prepared.consume()
    expect(t.service.list(t.owner, SCOPE)).toHaveLength(0)
  })
  test("the private flag goes with the reference", async () => {
    const t = setup()
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("secret.txt", "s")])).staged
    t.service.setPrivate(t.owner, a!.handle, true)
    expect((await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })).attachments[0]).toMatchObject({ private: true })
  })
  test("a large file goes in ranges, in order, with coalesced progress ending at the total", async () => {
    const t = setup({ chunkBytes: 1000 })
    const bytes = new Uint8Array(3500).map((_, i) => i % 251)
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("big.bin", bytes)])).staged
    const events: UploadProgressView[] = []
    t.service.onProgress((_o, view) => events.push(view))
    await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(t.blobs.puts).toEqual([{ start: 0, length: 1000, total: 3500 }, { start: 1000, length: 1000, total: 3500 }, { start: 2000, length: 1000, total: 3500 }, { start: 3000, length: 500, total: 3500 }])
    expect(events.map((e) => e.sent)).toEqual([0, 1000, 2000, 3000, 3500])
    expect(events.every((e) => e.handle === a!.handle && e.total === 3500)).toBe(true)
  })
  test("progress is coalesced: updates closer than the interval are dropped, the last one is not", async () => {
    const dir = tempDir()
    const blobs = new FakeBlobs()
    let now = 0
    const owner = {}
    const service = new Attachments({ engine: { route: async (_g, h) => h, call: async (_b, fn) => await fn(blobs.backend as never), features: async () => ({ groupFiles: true, runImages: true }) }, tempDir: dir, chunkBytes: 100, progressMs: 100, clock: () => (now += 1) })
    writeFileSync(join(dir, "a.bin"), new Uint8Array(1000).map((_, i) => i))
    const [a] = (await service.stagePaths(owner, SCOPE, [join(dir, "a.bin")])).staged
    const events: number[] = []
    service.onProgress((_o, v) => events.push(v.sent))
    await service.prepareGroup(owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(events.at(-1)).toBe(1000)
    expect(events.length).toBeLessThan(4)
  })
  test("an earlier partial upload is continued from where the engine stopped", async () => {
    const t = setup({ chunkBytes: 1000 })
    const bytes = new Uint8Array(2500).map((_, i) => (i * 7) % 256)
    t.blobs.partial.set(sha(bytes), { received: 1000, chunks: [bytes.slice(0, 1000)] })
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("again.bin", bytes)])).staged
    await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(t.blobs.puts.map((p) => p.start)).toEqual([1000, 2000])
    expect(t.blobs.held.has(sha(bytes))).toBe(true)
  })
  test("a blob the engine already holds is not sent again", async () => {
    const t = setup()
    const bytes = new TextEncoder().encode("same")
    t.blobs.held.set(sha(bytes), bytes)
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("same.txt", bytes)])).staged
    await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(t.blobs.puts).toEqual([])
  })
  test("offset_mismatch tells where the engine is: the upload goes on from there", async () => {
    const t = setup({ chunkBytes: 1000 })
    t.blobs.failMismatchOnce = true
    const bytes = new Uint8Array(3000).map((_, i) => (i * 13) % 256)
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("m.bin", bytes)])).staged
    await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(t.blobs.held.get(sha(bytes))).toEqual(bytes)
    expect(t.blobs.puts.map((p) => p.start)).toEqual([0, 1000, 1000, 2000])
  })
  test("a file over the group's limit is refused before anything is sent, with both numbers", async () => {
    const t = setup()
    t.blobs.files.maxFileBytes = 1000
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("big.bin", new Uint8Array(2048))])).staged
    const error = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] }).catch((e) => e)
    expect(error).toBeInstanceOf(AgentApiError)
    expect(error.message).toBe("This file is 2 KB; this group allows 1000 B per file. Send a smaller file, or ask a group admin to raise the limit in Members, Files.")
    expect(t.blobs.puts).toEqual([])
  })
  test("the sentence for a file over the usual 25 MB reads with its numbers", async () => {
    const { fileTooLargeText } = await import("../src/shared/attachments.ts")
    expect(fileTooLargeText(32_716_800, 26_214_400)).toContain("This file is 31.2 MB; this group allows 25 MB per file.")
  })
  test("the group's quota is checked against what it holds", async () => {
    const t = setup()
    t.blobs.files.quotaBytes = 5000; t.blobs.usedBytes = 4000
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("q.bin", new Uint8Array(2000).map((_, i) => i % 255))])).staged
    const error = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] }).catch((e) => e)
    expect(error.message).toContain("This group holds 3.9 KB of 4.9 KB of files; adding 2.0 KB would go over.")
  })
  test("an engine's own refusal on upload is turned into words with its numbers", async () => {
    const t = setup()
    t.blobs.backend.putGroupBlob = async () => { throw new AgentApiError("payload_too_large", "x", 413, "file_too_large", { toolCode: "file_too_large", size: 31_200_000, maxFileBytes: 26_214_400 }) }
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("n.txt", "n")])).staged
    const error = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] }).catch((e) => e)
    expect(error.message).toStartWith("This file is 29.8 MB; this group allows 25 MB per file.")
  })
  test("a staged file that is gone, another group's file and an engine without group files are each refused in words", async () => {
    const t = setup()
    await expect(t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: ["x".repeat(22)] })).rejects.toThrow("no longer waiting")
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("n.txt", "n")])).staged
    await expect(t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: "h".repeat(26), handles: [a!.handle] })).rejects.toThrow("no longer waiting")
    const old = setup({ groupFiles: false })
    const [b] = (await old.service.stagePaths(old.owner, SCOPE, [old.write("n.txt", "n")])).staged
    await expect(old.service.prepareGroup(old.owner, { botId: "voxloom", groupId: GROUP, handles: [b!.handle] })).rejects.toThrow("cannot take files in groups")
  })
})

describe("images: thumbnails and metadata", () => {
  test("the thumbnail is the best WebP that fits 48 KiB: bigger attempts are tried down to one that fits", async () => {
    const { codec, calls } = fakeCodec([90_000, 60_000, 30_000]) // the sizes of the 1st, 2nd and 3rd WebP asked for
    const t = setup({ codec })
    const image = png([], [2000, 1500])
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("p.png", image)])).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    const thumb = Buffer.from(prepared.attachments[0]!.thumb!, "base64")
    expect(thumb.length).toBeLessThanOrEqual(49_152)
    expect(thumb.subarray(0, 4).toString()).toBe("RIFF")
    expect(calls.map((c) => c.maxSide)).toEqual([256, 640, 480]) // the preview of the chip first, then the thumbnail: 640 px was too big, 480 fit
    expect(calls.every((c) => c.maxSide <= ATTACH_LIMITS.thumbSide)).toBe(true)
  })
  test("an image whose thumbnail cannot be made within the budget is sent without one", async () => {
    const { codec } = fakeCodec([200_000])
    const t = setup({ codec })
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("p.png", png())])).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(prepared.attachments[0]!.thumb).toBeUndefined()
    expect(t.blobs.held.size).toBe(1)
    const none = setup({ codec: fakeCodec([-1]).codec })
    const [b] = (await none.service.stagePaths(none.owner, SCOPE, [none.write("p.png", png())])).staged
    expect((await none.service.prepareGroup(none.owner, { botId: "voxloom", groupId: GROUP, handles: [b!.handle] })).attachments[0]!.thumb).toBeUndefined()
  })
  test("a thumbnail that is not a WebP is never forwarded", async () => {
    const codec: ImageCodec = { webp: async () => ({ bytes: png(), width: 10, height: 10 }), reencode: async () => null }
    const t = setup({ codec })
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("p.png", png())])).staged
    expect((await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })).attachments[0]!.thumb).toBeUndefined()
  })
  test("location and camera data is removed from a JPEG before it is hashed and sent; the hash is of what was sent", async () => {
    const t = setup()
    const original = jpeg({ exif: 1, comment: true })
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("photo.jpg", original)])).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    const sent = t.blobs.held.get(prepared.attachments[0]!.sha256)!
    expect(latin(sent)).not.toContain("51.5N")
    expect(sent.length).toBeLessThan(original.length)
    expect(sha(sent)).toBe(prepared.attachments[0]!.sha256)
  })
  test("with the setting off the picture is sent exactly as it is", async () => {
    const t = setup({ strip: false })
    const original = jpeg({ exif: 1, comment: true })
    const [a] = (await t.service.stagePaths(t.owner, SCOPE, [t.write("photo.jpg", original)])).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })
    expect(prepared.attachments[0]!.sha256).toBe(sha(original))
  })
  test("a rotated photo goes through the codec (the rotation is baked in); without a codec it is refused, never sent with its metadata", async () => {
    const baked = jpeg()
    const withCodec = setup({ codec: fakeCodec([100], baked).codec })
    const [a] = (await withCodec.service.stagePaths(withCodec.owner, SCOPE, [withCodec.write("turned.jpg", jpeg({ exif: 6 }))])).staged
    expect((await withCodec.service.prepareGroup(withCodec.owner, { botId: "voxloom", groupId: GROUP, handles: [a!.handle] })).attachments[0]!.sha256).toBe(sha(baked))
    const without = setup()
    const [b] = (await without.service.stagePaths(without.owner, SCOPE, [without.write("turned.jpg", jpeg({ exif: 6 }))])).staged
    const error = await without.service.prepareGroup(without.owner, { botId: "voxloom", groupId: GROUP, handles: [b!.handle] }).catch((e) => e)
    expect(error.message).toContain("Could not remove location and camera data from turned.jpg")
    expect(without.blobs.held.size).toBe(0)
  })
  test("GIF and WebP, and files that are not pictures, are never rewritten", async () => {
    const t = setup()
    const items = [gif(3), webp(), new TextEncoder().encode("PNG? no.")]
    const staged = (await t.service.stagePaths(t.owner, SCOPE, items.map((bytes, i) => t.write(`f${i}`, bytes)))).staged
    const prepared = await t.service.prepareGroup(t.owner, { botId: "voxloom", groupId: GROUP, handles: staged.map((s) => s.handle) })
    expect(prepared.attachments.map((x) => x.sha256)).toEqual(items.map(sha))
  })
})

describe("images of an ordinary conversation", () => {
  const RUN = "run:conv-1234567890"
  test("pictures become base64 images of the right type, previews stay for the bubble, location data is removed", async () => {
    const { codec } = fakeCodec([200])
    const t = setup({ codec })
    const staged = (await t.service.stagePaths(t.owner, RUN, [t.write("a.jpg", jpeg({ exif: 1, comment: true })), t.write("b.png", png())])).staged
    const prepared = await t.service.prepareRunImages(t.owner, { botId: "voxloom", conversation: "conv-1234567890", handles: staged.map((s) => s.handle) })
    expect(prepared.images.map((i) => [i.name, i.mediaType])).toEqual([["a.jpg", "image/jpeg"], ["b.png", "image/png"]])
    expect(Buffer.from(prepared.images[0]!.contentBase64, "base64").toString("latin1")).not.toContain("51.5N")
    expect(prepared.previews.every((p) => p.previewHandle !== undefined)).toBe(true)
    prepared.consume()
    expect(t.service.list(t.owner, RUN)).toEqual([])
    expect(t.service.handles.getFor(t.owner, prepared.previews[0]!.previewHandle!)).toBeDefined() // the bubble's picture stays for the session
  })
  test("an engine without run images, too many pictures and a picture over 8 MB are refused in words", async () => {
    const old = setup({ runImages: false })
    const [a] = (await old.service.stagePaths(old.owner, RUN, [old.write("a.png", png())])).staged
    await expect(old.service.prepareRunImages(old.owner, { botId: "voxloom", conversation: "conv-1234567890", handles: [a!.handle] })).rejects.toThrow("cannot take images in a conversation")
    const t = setup()
    await expect(t.service.prepareRunImages(t.owner, { botId: "voxloom", conversation: "conv-1234567890", handles: Array.from({ length: 9 }, () => "x".repeat(22)) })).rejects.toThrow("At most 8 pictures")
    const huge = new Uint8Array(ATTACH_LIMITS.runImageBytes + 1); huge.set(png())
    const r = await t.service.stagePaths(t.owner, RUN, [t.write("huge.png", huge)])
    expect(r.problems[0]).toContain("at most 8 MB per picture")
  })
})

describe("saving, opening and removing a file of a group", () => {
  function withBlob(options: Parameters<typeof setup>[0] = {}, content: Uint8Array = new TextEncoder().encode("0123456789".repeat(1000)), name = "notes.txt", mediaType = "text/plain") {
    const t = setup(options)
    const hash = sha(content)
    t.blobs.held.set(hash, content)
    const handle = t.service.handles.mintBlob(t.owner, { botId: "voxloom", groupId: GROUP, sha256: hash, name, size: content.length, mediaType, messageSeq: 7 })
    return { ...t, handle, content, hash }
  }
  test("Save as downloads in ranges, checks the hash and writes the file atomically where the dialog said", async () => {
    const t = withBlob({ files: { chooseSave: async () => ({ path: join(target(), "saved.txt"), exists: false }) } })
    function target() { return t?.dir ?? "" }
    const out = await t.service.save(t.owner, t.handle)
    expect(out).toEqual({ status: "saved", name: "saved.txt" })
    expect(readFileSync(join(t.dir, "saved.txt"))).toEqual(Buffer.from(t.content))
    expect(readdirSync(t.dir).filter((n) => n.endsWith(".part"))).toEqual([])
    expect(t.blobs.downloads[0]).toEqual({ start: 0, end: 4 * 1024 * 1024 - 1 > t.content.length ? t.content.length - 1 : 4 * 1024 * 1024 - 1 })
  })
  test("a long file is fetched in several ranges and a broken piece is retried from where it stopped", async () => {
    const big = new Uint8Array(9 * 1024 * 1024).map((_, i) => (i * 31) % 256)
    const t = withBlob({ files: { chooseSave: async () => ({ path: join(t0(), "big.bin"), exists: false }) } }, big, "big.bin", "application/octet-stream")
    function t0() { return t.dir }
    t.blobs.breakDownloadOnce = true
    await t.service.save(t.owner, t.handle)
    expect(sha(readFileSync(join(t.dir, "big.bin")))).toBe(sha(big))
    expect(t.blobs.downloads.map((d) => d.start)).toEqual([0, 4 * 1024 * 1024, 4 * 1024 * 1024, 8 * 1024 * 1024])
  })
  test("Save as never replaces a file the dialog did not confirm; a confirmed replace does", async () => {
    const t = withBlob({ files: { chooseSave: async () => ({ path: join(t0(), "x.txt"), exists: false }) } })
    function t0() { return t.dir }
    writeFileSync(join(t.dir, "x.txt"), "mine")
    const error = await t.service.save(t.owner, t.handle).catch((e) => e)
    expect(error.message).toContain("appeared there")
    expect(readFileSync(join(t.dir, "x.txt"), "utf8")).toBe("mine")
    const ok = withBlob({ files: { chooseSave: async () => ({ path: join(t1(), "x.txt"), exists: true }) } })
    function t1() { return ok.dir }
    writeFileSync(join(ok.dir, "x.txt"), "old")
    await ok.service.save(ok.owner, ok.handle)
    expect(readFileSync(join(ok.dir, "x.txt"))).toEqual(Buffer.from(ok.content))
  })
  test("cancelling the dialog downloads nothing; a damaged download is refused and leaves nothing", async () => {
    const t = withBlob()
    expect(await t.service.save(t.owner, t.handle)).toEqual({ status: "cancelled" })
    expect(t.blobs.downloads).toEqual([])
    const bad = withBlob({ files: { chooseSave: async () => ({ path: join(t1(), "y.txt"), exists: false }) } })
    function t1() { return bad.dir }
    const original = bad.blobs.backend.getGroupBlob
    bad.blobs.backend.getGroupBlob = async (g, h, r) => { const d = await original(g, h, r); return { ...d, bytes: new Uint8Array(d.bytes).map((b) => b ^ 1) } }
    const error = await bad.service.save(bad.owner, bad.handle).catch((e) => e)
    expect(error.message).toContain("does not match")
    expect(existsSync(join(bad.dir, "y.txt"))).toBe(false)
    expect(readdirSync(bad.dir).filter((n) => n.includes(".part"))).toEqual([])
  })
  test("Save all packs every file into one ZIP that opens, with names that do not collide", async () => {
    const t = withBlob({ files: { chooseSave: async (name) => { offered = name; return { path: join(t0(), "all.zip"), exists: false } } } })
    let offered = ""
    function t0() { return t.dir }
    const add = (name: string, content: Uint8Array): string => { t.blobs.held.set(sha(content), content); return t.service.handles.mintBlob(t.owner, { botId: "voxloom", groupId: GROUP, sha256: sha(content), name, size: content.length, mediaType: "text/plain", messageSeq: 8 }) }
    const big = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => (i * 31) % 256)
    const handles = [t.handle, add("Notes.txt", new TextEncoder().encode("second")), add("../../报告.bin", big)]
    expect(await t.service.saveAll(t.owner, handles)).toEqual({ status: "saved", name: "all.zip" })
    expect(offered).toBe("attachments.zip")
    // Read back by another implementation, which checks every checksum.
    const script = "import sys,zipfile,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nfor i in z.infolist(): print(ascii(i.filename),hashlib.sha256(z.read(i)).hexdigest())"
    const read = Bun.spawnSync(["python3", "-I", "-c", script, join(t.dir, "all.zip")])
    expect(read.stderr.toString()).toBe("")
    expect(read.stdout.toString().trim().split("\n")).toEqual([`'notes.txt' ${t.hash}`, `'Notes (2).txt' ${sha(new TextEncoder().encode("second"))}`, `'\\u62a5\\u544a.bin' ${sha(big)}`])
    expect(readdirSync(t.dir).filter((n) => n.includes(".part"))).toEqual([])
  })
  test("Save all: one missing file fails the ZIP by name and leaves nothing; a cancel, another window and too much at once save nothing", async () => {
    const t = withBlob({ files: { chooseSave: async () => ({ path: join(t0(), "all.zip"), exists: false }) } })
    function t0() { return t.dir }
    const gone = t.service.handles.mintBlob(t.owner, { botId: "voxloom", groupId: GROUP, sha256: "b".repeat(64), name: "gone.txt", size: 5, mediaType: "text/plain", messageSeq: 9 })
    const error = await t.service.saveAll(t.owner, [t.handle, gone]).catch((e) => e)
    expect(error.message).toContain("gone.txt: That file is no longer held by the group's home")
    expect(error.message).toContain("No ZIP was saved")
    expect(readdirSync(t.dir).filter((n) => n.includes("all.zip"))).toEqual([])
    await expect(t.service.saveAll({}, [t.handle])).rejects.toThrow("no longer available")
    const huge = t.service.handles.mintBlob(t.owner, { botId: "voxloom", groupId: GROUP, sha256: "c".repeat(64), name: "huge.bin", size: ATTACH_LIMITS.saveAllBytes, mediaType: "text/plain", messageSeq: 9 })
    await expect(t.service.saveAll(t.owner, [t.handle, huge])).rejects.toThrow("too much for one ZIP")
    const cancelled = withBlob()
    expect(await cancelled.service.saveAll(cancelled.owner, [cancelled.handle])).toEqual({ status: "cancelled" })
    expect(cancelled.blobs.downloads).toEqual([])
  })
  test("a file the group no longer holds is said so", async () => {
    const t = withBlob({ files: { chooseSave: async () => ({ path: join(t0(), "z.txt"), exists: false }) } })
    function t0() { return t.dir }
    t.blobs.held.clear()
    const error = await t.service.save(t.owner, t.handle).catch((e) => e)
    expect(error.message).toBe("That file is no longer held by the group's home, so it cannot be fetched.")
  })
  test("another window's handle, or a handle that is not a file of a group, is refused", async () => {
    const t = withBlob()
    await expect(t.service.save({}, t.handle)).rejects.toThrow("no longer available")
    const preview = t.service.handles.mintBytes(t.owner, "k", png())!
    await expect(t.service.save(t.owner, preview)).rejects.toThrow("no longer available")
  })
  test("Open asks a native confirmation naming the file before the system opens it", async () => {
    const t = withBlob()
    const out = await t.service.open(t.owner, t.handle)
    expect(out).toEqual({ status: "opened", name: "notes.txt" })
    expect(t.confirmations[0]).toMatchObject({ message: "Open “notes.txt” with the app your system uses for it?", button: "Open" })
    expect(t.confirmations[0]!.detail).toContain("notes.txt (text file, 9.8 KB)")
    expect(t.opened).toHaveLength(1)
    expect(t.opened[0]!.startsWith(join(t.dir, "open"))).toBe(true)
    expect(readFileSync(t.opened[0]!)).toEqual(Buffer.from(t.content))
    t.service.cleanupTemp()
    expect(readdirSync(join(t.dir, "open"))).toEqual([])
  })
  test("a declined confirmation opens nothing and leaves no copy behind", async () => {
    const t = withBlob({ files: { confirmOpen: async () => false } })
    expect(await t.service.open(t.owner, t.handle)).toEqual({ status: "cancelled" })
    expect(t.opened).toEqual([])
    expect(readdirSync(join(t.dir, "open"))).toEqual([])
  })
  test("a program or script gets the stronger warning, by its name and by its first bytes, whatever it is called", async () => {
    const byName = withBlob({}, new TextEncoder().encode("echo hi"), "setup.bat", "text/plain")
    await byName.service.open(byName.owner, byName.handle)
    expect(byName.confirmations[0]).toMatchObject({ title: "Open a file that can run code", button: "Open anyway" })
    expect(byName.confirmations[0]!.detail).toContain("can run programs or scripts")
    const elf = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 9, 9])
    const disguised = withBlob({}, elf, "holiday.jpg", "application/octet-stream")
    await disguised.service.open(disguised.owner, disguised.handle)
    expect(disguised.confirmations[0]!.title).toBe("Open a file that can run code")
    const script = withBlob({}, new TextEncoder().encode("#!/bin/sh\nrm -rf x"), "readme.txt", "text/plain")
    await script.service.open(script.owner, script.handle)
    expect(script.confirmations[0]!.button).toBe("Open anyway")
  })
  test("when the system cannot open it the reason is given and the copy is removed", async () => {
    const t = withBlob({ files: { openPath: async () => "no application" } })
    const error = await t.service.open(t.owner, t.handle).catch((e) => e)
    expect(error.message).toContain("could not open notes.txt")
    expect(readdirSync(join(t.dir, "open"))).toEqual([])
  })
  test("Remove file asks the engine for the message's attachment, marks the handle removed and empties the cache", async () => {
    const t = withBlob()
    t.service.cache.set(`${GROUP}/${t.hash}`, t.content)
    const out = await t.service.removeFile(t.owner, t.handle)
    expect(out.state).toBe("removed")
    expect(out.note).toContain("Other computers delete their copy")
    expect(t.blobs.removed).toEqual([{ seq: 7, sha: t.hash }])
    expect(t.service.cache.get(`${GROUP}/${t.hash}`)).toBeUndefined()
    await expect(t.service.save(t.owner, t.handle)).rejects.toThrow("was removed")
  })
  test("a message still waiting for its home cannot have its file removed yet", async () => {
    const t = setup()
    const handle = t.service.handles.mintBlob(t.owner, { botId: "voxloom", groupId: GROUP, sha256: "a".repeat(64), name: "q.txt", size: 1, mediaType: "text/plain", messageSeq: 0 })
    await expect(t.service.removeFile(t.owner, handle)).rejects.toThrow("still waiting to be delivered")
  })
})

test("names are made safe to show and to save", () => {
  expect(safeFileName("../../etc/passwd")).toBe("passwd")
  expect(safeFileName("a‮txt.exe")).toBe("atxt.exe")
  expect(safeFileName("...hidden")).toBe("hidden")
  expect(safeFileName('we"ird:name?.txt')).toBe("we_ird_name_.txt")
  expect(safeFileName("")).toBe("file")
  expect(safeFileName("x".repeat(400)).length).toBe(255)
  void pngChunk
})
