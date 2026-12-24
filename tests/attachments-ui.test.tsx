// Component and state tests for files and pictures in groups: staged chips with progress, the picture grid (1 to 4 and +N), file chips, removed placeholders,
// the lightbox, the timeline with attachments, the Files section of the members panel, the share approval in words. renderToStaticMarkup: what is drawn.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { blobUrl, type GroupAttachmentView, type GroupFilesView, type StagedView } from "../src/shared/attachments.ts"
import type { GroupDetailView, GroupEventView, GroupMemberView } from "../src/shared/groups.ts"
import { AttachmentList, FileChip, FileStrip, Lightbox, PictureGrid, StagedChips, type FileActions } from "../src/renderer/components/Attachments.tsx"
import { GroupFilesSection, usedFraction } from "../src/renderer/components/GroupFilesSection.tsx"
import { GroupComposer } from "../src/renderer/components/GroupComposer.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { emptyStaging, mayRemoveFile, pictureGrid, progressReducer, progressWords, saveAllKey, stagingReducer } from "../src/renderer/state/attachments.ts"
import { emptyTimeline, timelineReducer, type GroupTimeline as Timeline, type TimelineAction } from "../src/renderer/state/groups.ts"
import type { Staging } from "../src/renderer/hooks/use-staging.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const G = "G0000000000000000000000001"
const noop = () => undefined
const H = (n: number): string => `handle${String(n).padStart(16, "0")}`
const staged = (n: number, over: Partial<StagedView> = {}): StagedView => ({ handle: H(n), name: `file${n}.txt`, size: 2048, kind: "file", typeWords: "text file", private: false, ...over })
const picture = (n: number, over: Partial<GroupAttachmentView> = {}): GroupAttachmentView => ({ handle: H(n), thumbHandle: H(n + 100), name: `photo${n}.png`, mediaType: "image/png", typeWords: "PNG image", size: 90_000, kind: "image", width: 640, height: 480, ...over })
const doc = (n: number, over: Partial<GroupAttachmentView> = {}): GroupAttachmentView => ({ handle: H(n), name: "plan.pdf", mediaType: "application/pdf", typeWords: "PDF document", size: 1_500_000, kind: "file", ...over })
const actions = (over: Partial<FileActions> = {}): FileActions => ({ view: noop, save: noop, saveAll: noop, open: noop, remove: noop, busy: new Set(), ...over })
const draw = (element: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(element)

describe("the composer's files", () => {
  test("a chip shows the name, the type in words, the size and a way to remove it; a picture shows its preview through the protocol", () => {
    const html = draw(createElement(StagedChips, { staged: [staged(1), staged(2, { name: "cat.png", kind: "image", typeWords: "PNG image", previewHandle: H(77) })], progress: {}, onRemove: noop }))
    expect(html).toContain("file1.txt")
    expect(html).toContain("text file · 2 KB")
    expect(html).toContain('aria-label="Remove file1.txt"')
    expect(html).toContain(`src="${blobUrl(H(77))}"`)
    expect(html).toContain("2 files ready to send")
  })
  test("progress is a real progress bar with its words; a finished upload says Sent", () => {
    const part = draw(createElement(StagedChips, { staged: [staged(1)], progress: { [H(1)]: { sent: 1_048_576, total: 3_145_728 } }, onRemove: noop }))
    expect(part).toContain("<progress")
    expect(part).toContain('max="3145728"')
    expect(part).toContain('value="1048576"')
    expect(part).toContain("1 MB of 3 MB")
    const done = draw(createElement(StagedChips, { staged: [staged(1)], progress: { [H(1)]: { sent: 100, total: 100 } }, onRemove: noop }))
    expect(done).toContain("Sent")
    expect(done).not.toContain("<progress")
  })
  test("the private choice is offered in groups only, and a sending message cannot be changed", () => {
    const withPrivacy = draw(createElement(StagedChips, { staged: [staged(1, { private: true })], progress: {}, privacy: true, onRemove: noop, onPrivate: noop }))
    expect(withPrivacy).toContain("Agents must not learn from this file")
    expect(withPrivacy).toMatch(/type="checkbox"[^>]*checked/u)
    expect(draw(createElement(StagedChips, { staged: [staged(1)], progress: {}, onRemove: noop }))).not.toContain("must not learn")
    const locked = draw(createElement(StagedChips, { staged: [staged(1)], progress: {}, privacy: true, locked: true, onRemove: noop, onPrivate: noop }))
    expect(locked).toMatch(/class="staged-remove"[^>]*disabled/u)
  })
  test("nothing waiting draws nothing", () => { expect(draw(createElement(StagedChips, { staged: [], progress: {}, onRemove: noop }))).toBe("") })

  const members = [{ kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" }] as never
  const staging = (over: Partial<Staging> = {}): Staging => ({ staged: [], problems: [], busy: false, progress: {}, choose: async () => undefined, paste: async () => undefined, drop: async () => undefined, remove: noop, setPrivate: noop, dismissProblems: noop, submit: (_files, deliver) => deliver(), ...over })
  const composer = (over: Partial<Parameters<typeof GroupComposer>[0]> = {}) => draw(createElement(GroupComposer, { members, iconSeedOf: () => "x", enabled: true, reason: null, groupName: "Crew", onSend: async () => true, ...over }))
  test("the composer has an Attach button where files are accepted, and says why where they are not", () => {
    expect(composer({ staging: staging() })).toContain('aria-label="Attach files"')
    const without = composer({ attachReason: "This engine cannot take files in groups yet." })
    expect(without).not.toContain("Attach files")
    expect(without).toContain("cannot take files in groups yet")
  })
  test("Send is possible with files and no text; problems are listed with their reasons", () => {
    const html = composer({ staging: staging({ staged: [staged(1)], problems: ["big.bin is 120 MB; the largest file a group can allow is 100 MB."] }) })
    expect(html).toMatch(/class="primary"(?![^>]*disabled)[^>]*>Send/u)
    expect(html).toContain("big.bin is 120 MB")
    expect(html).toContain('role="alert"')
    expect(composer({ staging: staging() })).toMatch(/class="primary"[^>]*disabled[^>]*>Send/u)
  })
})

describe("pictures in a message", () => {
  test("one to four pictures fill a grid of that layout; each tile opens the picture and draws the thumbnail through the protocol", () => {
    for (const count of [1, 2, 3, 4]) {
      const html = draw(createElement(PictureGrid, { pictures: Array.from({ length: count }, (_, i) => picture(i + 1)), onView: noop }))
      expect(html).toContain(`layout-${count}`)
      expect(html.match(/class="picture-tile"/gu)).toHaveLength(count)
      expect(html).toContain(`src="${blobUrl(H(101))}"`)
      expect(html).not.toContain("picture-more")
    }
    expect(draw(createElement(PictureGrid, { pictures: [picture(1)], onView: noop }))).toContain("aspect-ratio:640 / 480")
  })
  test("more than four show four and +N on the last tile, and say so to a screen reader", () => {
    const html = draw(createElement(PictureGrid, { pictures: Array.from({ length: 7 }, (_, i) => picture(i + 1)), onView: noop }))
    expect(html.match(/class="picture-tile"/gu)).toHaveLength(4)
    expect(html).toContain("+3")
    expect(html).toContain("(and 3 more)")
    expect(html).toContain("has-more")
  })
  test("a picture without an inline thumbnail is drawn from the file itself", () => {
    const html = draw(createElement(PictureGrid, { pictures: [picture(1, { thumbHandle: undefined } as never)], onView: noop }))
    expect(html).toContain(`src="${blobUrl(H(1))}"`)
  })
  test("the grid arithmetic", () => {
    expect(pictureGrid(0)).toBeNull()
    expect(pictureGrid(1)).toEqual({ layout: 1, tiles: [0], more: 0 })
    expect(pictureGrid(4)).toEqual({ layout: 4, tiles: [0, 1, 2, 3], more: 0 })
    expect(pictureGrid(11)).toEqual({ layout: 4, tiles: [0, 1, 2, 3], more: 7 })
  })
  test("the lightbox is a modal dialog with the full picture, its details and ways out", () => {
    const html = draw(createElement(Lightbox, { picture: picture(1), onClose: noop, onSave: noop }))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain(`src="${blobUrl(H(1))}"`)
    expect(html).toContain("PNG image · 640×480 · 87.9 KB")
    expect(html).toContain("Save as…")
    expect(html).toContain("Close")
  })
})

describe("other files in a message", () => {
  test("several files are one strip with one ZIP of everything the message carries; a single file has no ZIP", () => {
    const three = draw(createElement(AttachmentList, { attachments: [picture(1), doc(2), doc(3), doc(4)], removed: (h) => h === H(4), mayRemove: false, actions: actions() }))
    expect(three.match(/class="file-strip"/gu)).toHaveLength(1)
    expect(three.match(/class="file-chip"/gu)).toHaveLength(2)
    expect(three).toContain("Save all 3 (ZIP)")
    expect(draw(createElement(AttachmentList, { attachments: [doc(2)], removed: () => false, mayRemove: false, actions: actions() }))).not.toContain("ZIP")
    expect(draw(createElement(AttachmentList, { attachments: [picture(1), picture(2)], removed: () => false, mayRemove: false, actions: actions() }))).toContain("Save all 2 (ZIP)")
  })
  test("many files fold, and the ZIP still has them all; while it is saved the button waits", () => {
    const files = Array.from({ length: 12 }, (_, i) => doc(i + 1))
    const html = draw(createElement(FileStrip, { files, all: files, mayRemove: false, actions: actions() }))
    expect(html.match(/class="file-chip"/gu)).toHaveLength(5)
    expect(html).toContain("+7 more")
    expect(html).toContain("Save all 12 (ZIP)")
    const six = files.slice(0, 6)
    expect(draw(createElement(FileStrip, { files: six, all: six, mayRemove: false, actions: actions() }))).not.toContain("more")
    const saving = draw(createElement(FileStrip, { files, all: files, mayRemove: false, actions: actions({ busy: new Set([saveAllKey(files.map((f) => f.handle))]) }) }))
    expect(saving).toMatch(/<button[^>]*disabled[^>]*>.*Saving ZIP…/u)
  })
  test("a chip: name, type in words, size, Save as and Open", () => {
    const html = draw(createElement(FileChip, { file: doc(5), actions: actions(), mayRemove: false }))
    expect(html).toContain("plan.pdf")
    expect(html).toContain("PDF document · 1.4 MB")
    expect(html).toContain("Save as…")
    expect(html).toContain('aria-label="Open plan.pdf, PDF document · 1.4 MB"')
    expect(html).not.toContain("Remove file")
    expect(html).not.toContain("<img")
  })
  test("Remove file is offered to those who may, asks first, and a file being worked on is locked", () => {
    expect(draw(createElement(FileChip, { file: doc(5), actions: actions(), mayRemove: true }))).toContain("Remove file")
    const busy = draw(createElement(FileChip, { file: doc(5), actions: actions({ busy: new Set([H(5)]) }), mayRemove: true }))
    expect(busy).toMatch(/<button[^>]*title="Save as…"[^>]*disabled/u)
  })
  test("a private file says so", () => {
    expect(draw(createElement(FileChip, { file: doc(5, { private: true }), actions: actions(), mayRemove: false }))).toContain("private")
  })
  test("pictures go to the grid, files to chips, removed ones leave a placeholder, and a message that lost a file this window never held says so", () => {
    const list = [picture(1), picture(2), doc(3), doc(4, { name: "old.zip" })]
    const html = draw(createElement(AttachmentList, { attachments: list, removed: (h) => h === H(2) || h === H(4), mayRemove: true, actions: actions() }))
    expect(html.match(/class="picture-tile"/gu)).toHaveLength(1)
    expect(html).toContain("plan.pdf")
    expect(html).toContain("File removed: photo2.png")
    expect(html).toContain("File removed: old.zip")
    const lost = draw(createElement(AttachmentList, { attachments: [doc(3)], removed: () => false, lostSome: true, mayRemove: false, actions: actions() }))
    expect(lost).toContain("A file was removed from this message.")
    expect(mayRemoveFile({ mine: false, admin: false })).toBe(false)
    expect(mayRemoveFile({ mine: false, admin: true })).toBe(true)
  })
})

describe("the timeline with files", () => {
  const detail = { groupId: G, members: [{ kind: "you", name: "You", handle: "You", role: "admin", via: [], own: true }, { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" }], routing: { policy: "mention_only" }, memory: NO_MEMORY_HEAD } as unknown as GroupDetailView
  let seq = 0
  const posted = (author: { kind: "you" } | { kind: "agent"; agent: typeof A1 }, text: string, attachments: GroupAttachmentView[]): GroupEventView => ({ seq: ++seq, at: 1_700_000_000_000 + seq, eventId: `evt-${seq}0000000`, type: "message.posted", author, text, mentions: [], attachments })
  const tl = (...actions: TimelineAction[]): Timeline => actions.reduce(timelineReducer, emptyTimeline)
  const render = (timeline: Timeline, files?: Parameters<typeof GroupTimeline>[0]["files"]) => draw(createElement(GroupTimeline, { timeline, detail, iconOf: () => "indigo-orbit" as const, actions: { retry: noop, dismiss: noop, loadEarlier: noop }, ...(files === undefined ? {} : { files }) }))
  const fileActions = (over = {}) => ({ ...actions(), canRemove: (author: { kind: string }) => author.kind === "you", progress: {}, ...over })

  test("my message with a picture and a file: the pictures as a grid on my side, the file as a chip", () => {
    const html = render(tl({ type: "events", events: [posted({ kind: "you" }, "look", [picture(1), picture(2), doc(3)])] }), fileActions())
    expect(html).toContain("group-you")
    expect(html).toContain("look")
    expect(html).toContain("picture-grid layout-2")
    expect(html).toContain("plan.pdf")
    expect(html).toContain("Remove file")
  })
  test("a message with only files has no empty bubble", () => {
    const html = render(tl({ type: "events", events: [posted({ kind: "you" }, "", [doc(3)])] }), fileActions())
    expect(html).not.toContain('class="bubble user"')
    expect(html).toContain("plan.pdf")
  })
  test("an Agent's shared file appears like any attachment, under its text, without a Remove for me unless I am an admin of the group's files", () => {
    const events = tl({ type: "events", events: [posted({ kind: "agent", agent: A1 }, "here are my notes", [doc(3, { name: "notes.txt", typeWords: "text file" })])] })
    const noRemove = render(events, fileActions({ canRemove: () => false }))
    expect(noRemove).toContain("Builder")
    expect(noRemove).toContain("here are my notes")
    expect(noRemove).toContain("notes.txt")
    expect(noRemove).not.toContain("Remove file")
    expect(render(events, fileActions())).not.toContain("Remove file") // canRemove says only my own posts
    expect(render(events, fileActions({ canRemove: () => true }))).toContain("Remove file")
  })
  test("the log's file.removed turns the file into a placeholder (by handle), and a removal this window has no handle for says the message lost a file", () => {
    const base = posted({ kind: "you" }, "doc", [doc(3), doc(4, { name: "other.txt" })])
    const removed: GroupEventView = { seq: ++seq, at: 1, eventId: `evt-${seq}0000000`, type: "file.removed", messageSeq: base.seq, handle: H(3) }
    const html = render(tl({ type: "events", events: [base, removed] }), fileActions())
    expect(html).toContain("File removed: plan.pdf")
    expect(html).toContain("other.txt")
    const unknown = render(tl({ type: "events", events: [posted({ kind: "you" }, "doc", [doc(7)]), { seq: ++seq, at: 1, eventId: `evt-${seq}0000000`, type: "file.removed", messageSeq: seq - 1 }] }), fileActions())
    expect(unknown).toContain("A file was removed from this message.")
  })
  test("a post that is being sent shows its files with their progress; a failed one keeps them for the retry", () => {
    const pending = tl({ type: "post_start", post: { eventId: "evt-pending-1", text: "", mentions: [], at: 1, status: "sending", files: [staged(1), staged(2, { name: "cat.png", kind: "image", typeWords: "PNG image", previewHandle: H(50) })] } })
    const html = render(pending, fileActions({ progress: { [H(1)]: { sent: 10, total: 100 } } }))
    expect(html).toContain("file1.txt")
    expect(html).toContain(`src="${blobUrl(H(50))}"`)
    expect(html).toContain("<progress")
    expect(html).not.toContain('class="bubble user"')
    expect(html).toContain("Sending…")
    const failed = tl({ type: "post_start", post: { eventId: "e1", text: "x", mentions: [], at: 1, status: "sending", files: [staged(1)] } }, { type: "post_failed", eventId: "e1", error: { code: "payload_too_large", message: "This file is 31.2 MB; this group allows 25 MB per file." } })
    expect(render(failed, fileActions())).toContain("This file is 31.2 MB; this group allows 25 MB per file.")
  })
})

describe("staging state", () => {
  test("results add, a repeat does not duplicate, remove and hand-over empty it", () => {
    let s = stagingReducer(emptyStaging, { type: "added", result: { staged: [staged(1), staged(2)], problems: ["c.txt: That file is empty."] } })
    expect(s.staged).toHaveLength(2)
    expect(s.problems).toEqual(["c.txt: That file is empty."])
    s = stagingReducer(s, { type: "added", result: { staged: [staged(2), staged(3)], problems: [] } })
    expect(s.staged.map((x) => x.handle)).toEqual([H(1), H(2), H(3)])
    s = stagingReducer(s, { type: "updated", view: staged(2, { private: true }) })
    expect(s.staged[1]!.private).toBe(true)
    s = stagingReducer(s, { type: "removed", handle: H(1) })
    expect(s.staged).toHaveLength(2)
    expect(stagingReducer(s, { type: "handed_over", handles: [H(2), H(3)], clearProblems: true })).toEqual({ staged: [], problems: [], busy: false })
  })
  test("progress is kept per file, bounded, never past the total", () => {
    let map = progressReducer({}, { handle: H(1), sent: 500, total: 100 })
    expect(map[H(1)]).toEqual({ sent: 100, total: 100 })
    expect(progressReducer(map, { handle: H(1), sent: 5, total: 0 })).toBe(map)
    for (let i = 0; i < 300; i += 1) map = progressReducer(map, { handle: H(i + 10), sent: 1, total: 2 })
    expect(Object.keys(map).length).toBeLessThanOrEqual(201)
    expect(progressWords({ sent: 0, total: 10 })).toBe("0 B of 10 B")
    expect(progressWords(undefined)).toBeNull()
  })
})

describe("the Files section of the members panel", () => {
  const files = (over: Partial<GroupFilesView> = {}): GroupFilesView => ({ supported: true, maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 ** 3, retention: "forever", usedBytes: 256 * 1024 * 1024, blobs: 12, ...over })
  const section = (f: GroupFilesView, admin: boolean, blocked: string | null = null) => draw(createElement(GroupFilesSection, { detail: { files: f } as GroupDetailView, admin, blocked, onChange: async () => null }))
  test("the limit per file, the quota with a usage bar, and the retention, with the usage in words", () => {
    const html = section(files(), true)
    expect(html).toContain('aria-label="Files"')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuenow="268435456"')
    expect(html).toContain("width:25%")
    expect(html).toContain("256 MB of 1 GB used by 12 files")
    expect(html).toMatch(/aria-label="Largest file"[^>]*>.*<option value="26214400" selected="">25 MB/su)
    expect(html).toContain("Keep files for as long as the group exists")
    expect(html).toContain("Delete files after 30 days")
    expect(html).not.toMatch(/<select[^>]*disabled/u)
    expect(html).not.toContain("Only a group admin")
  })
  test("a member who is not an admin reads them and cannot change them", () => {
    const html = section(files(), false)
    expect(html).toMatch(/<select[^>]*disabled/u)
    expect(html).toContain("Only a group admin can change these.")
  })
  test("when the home is away the limits wait for it, in the machine's words", () => {
    const html = section(files(), true, "Studio is away")
    expect(html).toMatch(/<select[^>]*disabled/u)
    expect(html).toContain("Studio is away. These limits wait for that machine.")
  })
  test("a nearly full group is marked, a value outside the choices is shown as it is, and the bar never passes full", () => {
    expect(section(files({ usedBytes: 0.95 * 1024 ** 3 }), true)).toContain("nearly-full")
    expect(section(files({ maxFileBytes: 7 * 1024 * 1024 }), true)).toContain('<option value="7340032" selected="">7 MB</option>')
    expect(usedFraction(5, 4)).toBe(1)
    expect(usedFraction(1, 0)).toBe(0)
  })
  test("an engine without group files says so in the words of the engine and offers nothing", () => {
    const html = section(files({ supported: false }), true)
    expect(html).toContain("cannot take files in groups")
    expect(html).not.toContain("<select")
  })
})

describe("an Agent's share approval", () => {
  const share = { approvalId: "ap1", consoleOnly: false, detail: { kind: "mcp_tool" as const, agentName: "Builder", server: "voxloom-group", tool: "share_file", args: "把文件「notes.txt」（text/plain，12288 字节）发到群「Release crew」，群里所有成员都能看到", level: "high" as const, reason: "external_send" as const, expiresAt: 1 } }
  test("reads in words: who wants to share which file, how big, with the group; no standing approval", () => {
    const html = draw(createElement(ApprovalCard, { run: { approvals: [share] }, busy: false, onNeedView: noop, onDecide: async () => ({ consoleOnly: false }), compact: true, noStanding: true, agentName: "Builder" }))
    expect(html).toContain("Builder wants to share notes.txt (12 KB) from its files with this group.")
    expect(html).not.toContain("voxloom-group")
    expect(html).not.toContain("share_file")
  })
  test("an approval of another tool keeps its generic line", () => {
    const other = { ...share, detail: { ...share.detail, server: "docs", tool: "search", args: "q" } }
    const html = draw(createElement(ApprovalCard, { run: { approvals: [other] }, busy: false, onNeedView: noop, onDecide: async () => ({ consoleOnly: false }), compact: true, noStanding: true, agentName: "Builder" }))
    expect(html).toContain("search")
  })
})
