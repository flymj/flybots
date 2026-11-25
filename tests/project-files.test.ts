// What the page is shown of a group's files: whitelisted and bounded, handles of ONE window, no hash anywhere, and a removal that names the handle.
import { describe, expect, test } from "bun:test"
import type { GroupEvent } from "../vendor/voxloom-agent-client/src/index.ts"
import { BlobHandles } from "../src/main/blob-handles.ts"
import { toGroupEventView } from "../src/main/project.ts"
import { localizeEvent, toGroupFilesView, toRawAttachments } from "../src/main/project-files.ts"
import { ATTACH_LIMITS, shareApprovalText, typeWords } from "../src/shared/attachments.ts"
import { png, webp } from "./support/pictures.ts"

const GROUP = "g".repeat(26)
const SHA = "ab".repeat(32)
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")
const posted = (attachments: unknown, seq = 5): GroupEvent => ({ groupId: GROUP, seq, eventId: `evt-${seq}0000000`, at: 1, type: "message.posted", author: { kind: "human", accountId: "me" }, body: { text: "see", mentions: [], attachments } } as unknown as GroupEvent)
const att = (over: Record<string, unknown> = {}) => ({ sha256: SHA, name: "photo.png", mediaType: "image/png", size: 123, kind: "image", width: 640, height: 480, thumb: b64(webp(30)), ...over })

describe("the projection of an attachment", () => {
  test("keeps the whitelisted fields, in words and bounds", () => {
    const [a] = toRawAttachments([att({ private: true, extra: "x", name: "a‮bc\n.png" })])
    expect(a).toMatchObject({ sha256: SHA, name: "a bc .png", mediaType: "image/png", size: 123, kind: "image", width: 640, height: 480, private: true })
    expect(a).not.toHaveProperty("extra")
    expect(a!.thumb).toBeInstanceOf(Uint8Array)
  })
  test("only the four picture types are pictures, whatever the engine called the kind", () => {
    for (const mediaType of ["image/svg+xml", "text/html", "text/plain", "application/pdf", "image/bmp"]) expect(toRawAttachments([att({ mediaType, kind: "image" })])[0]).toMatchObject({ kind: "file" })
    const [svg] = toRawAttachments([att({ mediaType: "image/svg+xml" })])
    expect(svg).not.toHaveProperty("thumb")
    expect(svg).not.toHaveProperty("width")
  })
  test("a thumbnail that is not a WebP of at most 48 KiB is dropped, the attachment stays", () => {
    for (const thumb of [b64(png()), "not base64!!", b64(webp(ATTACH_LIMITS.thumbBytes + 10)), "", 5, "A".repeat(100_000)]) expect(toRawAttachments([att({ thumb })])[0]).not.toHaveProperty("thumb")
    expect(toRawAttachments([att({ thumb: "x" })])).toHaveLength(1)
  })
  test("a bad hash or a non-list is dropped; at most 10 per message", () => {
    expect(toRawAttachments([att({ sha256: "../../etc/passwd" }), att({ sha256: "A".repeat(64) }), null, 5, "x"])).toEqual([])
    expect(toRawAttachments("x")).toEqual([])
    expect(toRawAttachments(Array.from({ length: 30 }, () => att()))).toHaveLength(10)
    expect(toRawAttachments([att({ size: -1, mediaType: "x", name: "" })])[0]).toMatchObject({ size: 0, mediaType: "application/octet-stream", name: "file" })
  })
})

describe("one window's view of a message", () => {
  const view = (event: GroupEvent) => toGroupEventView(event, "me")!
  test("each attachment gets this window's handle and a thumbnail handle; no hash reaches the page", () => {
    const handles = new BlobHandles()
    const win = {}
    const shown = localizeEvent(handles, win, { botId: "voxloom", groupId: GROUP }, view(posted([att(), att({ sha256: "cd".repeat(32), name: "notes.txt", mediaType: "text/plain", kind: "file", thumb: undefined })])))
    if (shown.type !== "message.posted") throw new Error("not a message")
    expect(shown.attachments).toHaveLength(2)
    expect(shown.attachments![0]).toMatchObject({ name: "photo.png", typeWords: "PNG image", kind: "image", width: 640, size: 123 })
    expect(shown.attachments![0]!.handle).toMatch(/^[A-Za-z0-9_-]{22}$/u)
    expect(shown.attachments![0]!.thumbHandle).toMatch(/^[A-Za-z0-9_-]{22}$/u)
    expect(shown.attachments![1]!.thumbHandle).toBeUndefined()
    const wire = JSON.stringify(shown)
    expect(wire).not.toContain(SHA)
    expect(wire).not.toContain("cd".repeat(32))
    expect(wire).not.toContain(b64(webp(30)))
    // the handle resolves, for this window only, to the blob it names
    expect(handles.getFor(win, shown.attachments![0]!.handle)).toMatchObject({ kind: "blob", groupId: GROUP, sha256: SHA, messageSeq: 5 })
    expect(handles.getFor({}, shown.attachments![0]!.handle)).toBeUndefined()
  })
  test("another window is shown other handles for the same message; the same window gets the same ones again", () => {
    const handles = new BlobHandles()
    const event = view(posted([att()]))
    const handlesOf = (win: object) => { const s = localizeEvent(handles, win, { botId: "voxloom", groupId: GROUP }, event); return s.type === "message.posted" ? s.attachments![0]!.handle : "" }
    const a = {}, b = {}
    expect(handlesOf(a)).toBe(handlesOf(a))
    expect(handlesOf(a)).not.toBe(handlesOf(b))
  })
  test("without localizing, attachments are lost rather than leaked: nothing of them survives a structured clone", () => {
    const raw = view(posted([att()]))
    const wire = structuredClone(raw)
    expect(JSON.stringify(wire)).not.toContain(SHA)
    expect(wire).not.toHaveProperty("attachments")
    expect(Object.keys(raw)).not.toContain("_files")
  })
  test("a removal names the attachment's handle when this window holds it, and stops its handles serving everywhere", () => {
    const handles = new BlobHandles()
    const a = {}, b = {}
    const mine = localizeEvent(handles, a, { botId: "voxloom", groupId: GROUP }, view(posted([att()])))
    const theirs = localizeEvent(handles, b, { botId: "voxloom", groupId: GROUP }, view(posted([att()])))
    const removal = view({ groupId: GROUP, seq: 9, eventId: "evt-90000000", at: 2, type: "file.removed", author: { kind: "human", accountId: "me" }, body: { sha256: SHA, messageSeq: 5 } } as unknown as GroupEvent)
    expect(removal).toMatchObject({ type: "file.removed", messageSeq: 5 })
    const shownA = localizeEvent(handles, a, { botId: "voxloom", groupId: GROUP }, removal)
    const shownB = localizeEvent(handles, b, { botId: "voxloom", groupId: GROUP }, removal)
    expect(shownA).toMatchObject({ handle: mine.type === "message.posted" ? mine.attachments![0]!.handle : "?" })
    expect(shownB).toMatchObject({ handle: theirs.type === "message.posted" ? theirs.attachments![0]!.handle : "?" })
    expect(JSON.stringify(shownA)).not.toContain(SHA)
    const entry = handles.getFor(a, (shownA as { handle: string }).handle)
    expect(entry).toMatchObject({ removed: true })
    // a window that never saw the message is told the message lost a file, without a handle
    const stranger = localizeEvent(handles, {}, { botId: "voxloom", groupId: GROUP }, removal)
    expect(stranger).toEqual({ seq: 9, at: 2, eventId: "evt-90000000", type: "file.removed", messageSeq: 5 })
  })
  test("a removal of a malformed hash or without a message is only a place in the order", () => {
    expect(view({ groupId: GROUP, seq: 9, eventId: "evt-90000000", at: 2, type: "file.removed", author: {}, body: { sha256: "x", messageSeq: 5 } } as unknown as GroupEvent).type).toBe("other")
    expect(view({ groupId: GROUP, seq: 9, eventId: "evt-90000000", at: 2, type: "file.removed", author: {}, body: { sha256: SHA, messageSeq: 0 } } as unknown as GroupEvent).type).toBe("other")
  })
})

describe("a group's files and words", () => {
  test("the limits and usage come from the engine, bounded; an engine without them is unsupported", () => {
    expect(toGroupFilesView({ files: { maxFileBytes: 1000, quotaBytes: 5000, retention: "30d" }, fileUsage: { usedBytes: 40, blobs: 2 } } as never)).toEqual({ supported: true, maxFileBytes: 1000, quotaBytes: 5000, retention: "30d", usedBytes: 40, blobs: 2 })
    expect(toGroupFilesView({ files: { maxFileBytes: "x", quotaBytes: -1, retention: "forever-ish" } } as never)).toMatchObject({ supported: true, maxFileBytes: 25 * 1024 * 1024, retention: "forever", usedBytes: 0 })
    expect(toGroupFilesView({} as never).supported).toBe(false)
  })
  test("types in words come from the sniffed type; the name only adds to plain bytes", () => {
    expect(typeWords("image/png", "x.txt")).toBe("PNG image")
    expect(typeWords("application/pdf", "report")).toBe("PDF document")
    expect(typeWords("text/plain", "notes.md")).toBe("Markdown text")
    expect(typeWords("application/octet-stream", "data.bin")).toBe("BIN file")
    expect(typeWords("application/octet-stream", "noext")).toBe("file")
  })
  test("an Agent's share approval reads in words: who, which file, how big, the group", () => {
    const summary = "把文件「notes.txt」（text/plain，12288 字节）发到群「Release crew」，群里所有成员都能看到"
    expect(shareApprovalText("Builder", summary)).toEqual({ headline: "Builder wants to share notes.txt (12 KB) from its files with this group.", group: "Release crew" })
    expect(shareApprovalText("", summary)!.headline).toStartWith("The Agent wants to share")
    expect(shareApprovalText("Builder", "runs a tool")).toBeNull()
  })
})
