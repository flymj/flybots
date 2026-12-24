// The IPC surface of files and pictures: strict validators, the chat window's channel lists, and the handlers' refusals of the other windows.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ATTACH_LIMITS } from "../src/shared/attachments.ts"
import { CHANNELS, CHANNEL_SURFACES, EVENT_ATTACH_PROGRESS, EVENT_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"

const GROUP = "g".repeat(26)
const HANDLE = "AbCdEfGhIjKlMnOpQrStUv"
const parse = <C extends keyof typeof parsers>(channel: C, raw: unknown): unknown => parsers[channel](raw)
const rejects = (channel: keyof typeof parsers, raw: unknown): void => { expect(() => parsers[channel](raw)).toThrow(IpcValidationError) }

describe("file channels", () => {
  test("every one is the chat window's alone: quick ask and the secure window have none", () => {
    const channels = [CHANNELS.attachChoose, CHANNELS.attachPaste, CHANNELS.attachDrop, CHANNELS.attachRemove, CHANNELS.attachList, CHANNELS.attachPrivate, CHANNELS.attachClear, CHANNELS.attachSave, CHANNELS.attachSaveAll, CHANNELS.attachOpen, CHANNELS.attachRemoveFile]
    for (const channel of channels) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
    expect(EVENT_SURFACES[EVENT_ATTACH_PROGRESS]).toEqual(["main"])
    // The pre-existing channels that now carry file handles are still served to the same windows; quick ask's runs.start gets no pictures (checked in the handler).
    expect(CHANNEL_SURFACES[CHANNELS.groupsPost]).toEqual(["main"])
  })
  test("a scope is a group or an ordinary conversation, nothing else", () => {
    expect(parse(CHANNELS.attachChoose, { scope: `group:${GROUP}` })).toEqual({ scope: `group:${GROUP}` })
    expect(parse(CHANNELS.attachPaste, { scope: "run:qa-1234567890" })).toEqual({ scope: "run:qa-1234567890" })
    for (const scope of ["", "group:short", `group:${GROUP}/../x`, "run:", "/etc/passwd", "file:///x", `group:${GROUP}\n`, 7, null]) rejects(CHANNELS.attachChoose, { scope })
    rejects(CHANNELS.attachChoose, { scope: `group:${GROUP}`, path: "/etc/passwd" })
    rejects(CHANNELS.attachChoose, undefined)
  })
  test("a handle is an opaque token: a path, a hash or an extra field is refused", () => {
    expect(parse(CHANNELS.attachRemove, { handle: HANDLE })).toEqual({ handle: HANDLE })
    for (const handle of ["", "short", "/etc/passwd", "../../x", `${HANDLE}/x`, "a".repeat(65), `${HANDLE} `, 5, undefined]) for (const channel of [CHANNELS.attachRemove, CHANNELS.attachSave, CHANNELS.attachOpen, CHANNELS.attachRemoveFile]) rejects(channel, { handle })
    rejects(CHANNELS.attachSave, { handle: HANDLE, path: "/tmp/x" })
    rejects(CHANNELS.attachOpen, { handle: HANDLE, name: "x.exe" })
    expect(parse(CHANNELS.attachPrivate, { handle: HANDLE, private: true })).toEqual({ handle: HANDLE, private: true })
    rejects(CHANNELS.attachPrivate, { handle: HANDLE, private: "yes" })
  })
  test("saving all names 1 to 64 different handles and nothing else", () => {
    const many = (n: number): string[] => Array.from({ length: n }, (_, i) => `${HANDLE.slice(0, 20)}${String(i).padStart(2, "0")}`)
    expect(parse(CHANNELS.attachSaveAll, { handles: many(64) })).toEqual({ handles: many(64) })
    for (const handles of [[], many(65), [HANDLE, HANDLE], ["/etc/passwd"], HANDLE, undefined]) rejects(CHANNELS.attachSaveAll, { handles })
    rejects(CHANNELS.attachSaveAll, { handles: [HANDLE], path: "/tmp/x.zip" })
  })
  test("dropped paths are absolute single lines, at most ten", () => {
    expect(parse(CHANNELS.attachDrop, { scope: `group:${GROUP}`, paths: ["/home/me/a.txt", "C:\\Users\\me\\b.png", "\\\\server\\share\\c"] })).toMatchObject({ paths: ["/home/me/a.txt", "C:\\Users\\me\\b.png", "\\\\server\\share\\c"] })
    for (const paths of [[], ["relative/a.txt"], ["../a"], ["/a\nb"], ["/a\u0000b"], [5], "/a", Array.from({ length: ATTACH_LIMITS.staged + 1 }, () => "/a"), ["x".repeat(5000)]]) rejects(CHANNELS.attachDrop, { scope: `group:${GROUP}`, paths })
  })
})

describe("posting with files and running with pictures", () => {
  const base = { botId: "voxloom", groupId: GROUP, eventId: "evt-12345678" }
  test("handles ride along, an empty message needs a file, hashes and paths are refused", () => {
    expect(parse(CHANNELS.groupsPost, { ...base, text: "look", attachments: [HANDLE] })).toMatchObject({ attachments: [HANDLE] })
    expect(parse(CHANNELS.groupsPost, { ...base, text: "", attachments: [HANDLE] })).toMatchObject({ text: "", attachments: [HANDLE] })
    rejects(CHANNELS.groupsPost, { ...base, text: "" })
    rejects(CHANNELS.groupsPost, { ...base, text: "", attachments: [] })
    rejects(CHANNELS.groupsPost, { ...base, text: "x", attachments: ["a".repeat(64)].map(() => "/etc/passwd") })
    rejects(CHANNELS.groupsPost, { ...base, text: "x", attachments: [HANDLE, HANDLE] })
    rejects(CHANNELS.groupsPost, { ...base, text: "x", attachments: Array.from({ length: 11 }, (_, i) => `${HANDLE.slice(0, 20)}${String(i).padStart(2, "0")}`) })
    rejects(CHANNELS.groupsPost, { ...base, text: "x", attachments: [{ path: "/etc/passwd" }] })
    rejects(CHANNELS.groupsPost, { ...base, text: "x", bytes: "AAAA" })
  })
  test("runs.start takes at most eight picture handles", () => {
    const run = { botId: "b", agent: { ownerAccountId: "o", agentId: "a" }, input: "what is this", conversation: "conv-1234" }
    expect(parse(CHANNELS.runsStart, { ...run, images: [HANDLE] })).toMatchObject({ images: [HANDLE] })
    rejects(CHANNELS.runsStart, { ...run, images: Array.from({ length: 9 }, (_, i) => `${HANDLE.slice(0, 20)}${String(i).padStart(2, "0")}`) })
    rejects(CHANNELS.runsStart, { ...run, images: [{ name: "a.png", contentBase64: "AAAA" }] })
    rejects(CHANNELS.runsStart, { ...run, images: "x" })
    expect(parse(CHANNELS.runsStart, { ...run, images: [] })).not.toHaveProperty("images")
  })
  test("a group's file limits stay in the engine's bounds", () => {
    const update = { botId: "voxloom", groupId: GROUP }
    expect(parse(CHANNELS.groupsUpdate, { ...update, files: { maxFileBytes: 50 * 1024 * 1024, quotaBytes: 2 * 1024 ** 3, retention: "90d" } })).toMatchObject({ files: { retention: "90d" } })
    for (const files of [{}, { maxFileBytes: 1 }, { maxFileBytes: 200 * 1024 * 1024 }, { quotaBytes: 11 * 1024 ** 3 }, { quotaBytes: 1.5 }, { retention: "1y" }, { maxFileBytes: "big" }, { extra: 1 }]) rejects(CHANNELS.groupsUpdate, { ...update, files })
  })
  test("the setting that removes location and camera data is a boolean", () => {
    expect(parse(CHANNELS.settingsUpdate, { stripImageMetadata: false })).toEqual({ stripImageMetadata: false })
    rejects(CHANNELS.settingsUpdate, { stripImageMetadata: "no" })
  })
})

describe("what the page is given", () => {
  const preload = readFileSync(join(import.meta.dir, "..", "src", "preload", "preload.ts"), "utf8")
  test("the preload resolves a dropped file's path itself and never hands one back, and exposes no ipcRenderer", () => {
    expect(preload).toContain("webUtils.getPathForFile")
    expect(preload).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer/u)
    expect(preload).toMatch(/exposeInMainWorld\("flybots", api\)/u)
    // the progress listener lets a handle and two whole numbers through, nothing else
    expect(preload).toContain("ATTACHMENT_HANDLE.test(r.handle)")
    expect(preload).toContain("Number.isSafeInteger(r.sent)")
  })
})
