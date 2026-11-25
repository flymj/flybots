// Files and pictures (phase G4) against a REAL `voxloom up` (the committed tree at the vendored commit), through the app's own core and handlers and the real
// attachment service, the real image-protocol handler and real files in a temp directory. Only the upstream model is the SCRIPTED local endpoint of
// tests/fake-model.ts; the native dialogs are stubs that answer as a person would; the image codec is a stub that returns a real 1x1 WebP (Electron's hidden window
// is not available here: it is covered by the headless Electron pass of scripts/e2e-smoke.mts).
//
// Real here: staging a PNG and a text file from files on disk (handles only to the page), posting them into a group with a caption (hash, thumbnail, resumable
// upload to the engine, post), `message.posted` carrying the ENGINE's sniffed type, size and dimensions, the picture fetched through the protocol handler (and a
// text file refused by it), Save as (ranges, hash check, atomic write), Open (native confirmation, the system's opener), the group's usage, Remove file and its
// `file.removed` event, a refusal with its numbers after the limits were lowered, and a run with a picture: refused in words by a text-only model, accepted once the
// catalog the Agent's runs are dispatched with declares `image_input` (the way ../voxloom/tests/agent-api-run-images.test.ts declares it).
// NOT real here: the renderer, Electron's dialogs and codec, two machines, a model that sees.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { serveBlob } from "../src/main/blob-handles.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import type { AttachmentFiles } from "../src/main/attachments.ts"
import type { StageResultView } from "../src/shared/attachments.ts"
import { blobUrl } from "../src/shared/attachments.ts"
import type { GroupDetailView, GroupEventView, GroupPostView, GroupStreamView } from "../src/shared/groups.ts"
import { CHANNELS, EVENT_GROUP } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, RunStartView, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { startFakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"
import { PNG_1X1, WEBP_1X1 } from "./support/pictures.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-group-files] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-group-files-key-0123456789"
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite(`group files against the real VoxLoom (${voxloomUnderTest(options)})`, () => {
  test("a picture and a text file are staged, sent into a group, shown with the engine's own reading of them, fetched through the protocol, saved, opened, removed; limits refuse with numbers; a run with a picture meets a text-only model (refused in words), then the same model declared vision-capable (accepted)", async () => {
    console.log(`[integration-group-files] running against ${voxloomUnderTest(options)}`)
    const model = startFakeModel({ selfName: "Alpha" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }

    // What a person would do in the native dialogs.
    const saveTo = join(dir, "saved-notes.txt")
    const confirmations: string[] = []
    const opened: string[] = []
    const files: AttachmentFiles = {
      chooseOpen: async () => [join(dir, "plan.txt")], chooseSave: async () => ({ path: saveTo, exists: false }), clipboardImage: async () => PNG_1X1,
      confirmOpen: async (c) => { confirmations.push(`${c.title} | ${c.message}`); return true }, openPath: async (path) => { opened.push(readFileSync(path, "utf8")); return "" },
    }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({
      sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop,
      attachmentFiles: files, attachmentsTempDir: join(dir, "open"),
      imageCodec: { webp: async () => ({ bytes: WEBP_1X1, width: 1, height: 1 }), reencode: async () => null },
    })
    const received: GroupStreamView[] = []
    const progress: number[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    core.attachments.onProgress((_owner, view) => progress.push(view.sent))
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const protocol = (url: string) => serveBlob({ url, method: "GET" }, { handles: core.attachments.handles, cache: core.attachments.cache, fetch: (ref) => core.attachments.fetchBlob(ref) })
    const plan = "Release plan\n".repeat(200)
    writeFileSync(join(dir, "plan.txt"), plan)
    writeFileSync(join(dir, "dot.png"), PNG_1X1)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const bots = ok<Array<{ capabilities: { groupFiles?: boolean; runImages?: boolean } }>>(await main(CHANNELS.botsList, {}))
      expect(bots[0]!.capabilities).toMatchObject({ groupFiles: true, runImages: true })

      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      ok(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")
      const alpha = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000041", name: "Alpha", skills: [] }))
      if (alpha.status !== "done") throw new Error(`Agent was not created: ${alpha.status}`)
      const A = { ownerAccountId: alpha.agent.ownerAccountId, agentId: alpha.agent.agentId }
      const group = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Release crew", agents: [A] }))
      const gid = group.groupId
      const scope = `group:${gid}`
      expect(group.files).toMatchObject({ supported: true, maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 ** 3, retention: "forever", usedBytes: 0 })
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: gid }))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 20_000, "the opened group")

      // ---- staging: a native dialog (the page gets handles and words), a drop of paths (the preload's job), a paste
      const chosen = ok<StageResultView>(await main(CHANNELS.attachChoose, { scope }))
      expect(chosen.staged).toHaveLength(1)
      expect(chosen.staged[0]).toMatchObject({ name: "plan.txt", size: plan.length, kind: "file", typeWords: "text file", private: false })
      const dropped = ok<StageResultView>(await main(CHANNELS.attachDrop, { scope, paths: [join(dir, "dot.png")] }))
      expect(dropped.staged[0]).toMatchObject({ name: "dot.png", kind: "image", typeWords: "PNG image" })
      expect(dropped.staged[0]!.previewHandle).toMatch(/^[A-Za-z0-9_-]{22}$/u)
      const pasted = ok<StageResultView>(await main(CHANNELS.attachPaste, { scope }))
      expect(pasted.staged[0]!.name).toMatch(/^pasted-image-/u)
      expect(JSON.stringify([chosen, dropped, pasted])).not.toContain(dir)
      const [textFile, picture, paste] = [chosen.staged[0]!, dropped.staged[0]!, pasted.staged[0]!]
      ok(await main(CHANNELS.attachRemove, { handle: paste.handle }))
      ok(await main(CHANNELS.attachPrivate, { handle: textFile.handle, private: true }))

      // ---- sending: hash, thumbnail, upload, post
      const posted = ok<GroupPostView>(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-g4-0001", text: "the plan and a dot", attachments: [textFile.handle, picture.handle] }))
      expect(posted.queued).toBe(false)
      expect(progress.at(-1)).toBeGreaterThan(0)
      await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "message.posted" && (m.event.attachments?.length ?? 0) === 2), 20_000, "the posted message with its files")
      const event = received.flatMap((m) => (m.type === "event" && m.event.type === "message.posted" ? [m.event] : [])).find((e) => (e.attachments?.length ?? 0) === 2)!
      const [filePart, picturePart] = [event.attachments!.find((a) => a.name === "plan.txt")!, event.attachments!.find((a) => a.name === "dot.png")!]
      // The ENGINE's reading of the bytes, not ours: type, size, dimensions.
      expect(filePart).toMatchObject({ mediaType: "text/plain", kind: "file", size: plan.length, private: true })
      expect(picturePart).toMatchObject({ mediaType: "image/png", kind: "image", width: 1, height: 1, size: PNG_1X1.length })
      expect(picturePart.thumbHandle).toMatch(/^[A-Za-z0-9_-]{22}$/u)
      expect(event.text).toBe("the plan and a dot")
      // No hash, path or origin reached the page.
      const wire = JSON.stringify(received)
      expect(wire).not.toMatch(/[a-f0-9]{64}/u)
      expect(wire).not.toContain(dir)
      expect(wire).not.toContain("127.0.0.1")
      // The sent files are no longer staged.
      expect(ok<unknown[]>(await main(CHANNELS.attachList, { scope }))).toEqual([])

      // ---- viewing: through the protocol handler, as the page's <img> would
      const full = await protocol(blobUrl(picturePart.handle))
      expect(full.status).toBe(200)
      expect(full.headers.get("content-type")).toBe("image/png")
      expect(full.headers.get("x-content-type-options")).toBe("nosniff")
      expect(Buffer.from(await full.arrayBuffer())).toEqual(Buffer.from(PNG_1X1))
      const thumb = await protocol(blobUrl(picturePart.thumbHandle!))
      expect(thumb.headers.get("content-type")).toBe("image/webp")
      expect((await protocol(blobUrl(filePart.handle))).status).toBe(415) // a text file is never drawn
      expect((await protocol("flybots-blob://" + "A".repeat(22))).status).toBe(404)

      // ---- Save as and Open
      expect(ok<{ status: string; name: string }>(await main(CHANNELS.attachSave, { handle: filePart.handle }))).toEqual({ status: "saved", name: "saved-notes.txt" })
      expect(readFileSync(saveTo, "utf8")).toBe(plan)
      expect(ok<{ status: string }>(await main(CHANNELS.attachOpen, { handle: filePart.handle })).status).toBe("opened")
      expect(confirmations).toEqual(["Open a file from a chat | Open “plan.txt” with the app your system uses for it?"])
      expect(opened).toEqual([plan])
      expect(existsSync(saveTo)).toBe(true)

      // ---- usage, then removal: the log's file.removed names the handle, the file stops being served
      const held = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid }))
      expect(held.files.usedBytes).toBe(plan.length + PNG_1X1.length)
      expect(held.files.blobs).toBe(2)
      const removed = ok<{ state: string; note: string }>(await main(CHANNELS.attachRemoveFile, { handle: filePart.handle }))
      expect(removed.state).toBe("removed")
      await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "file.removed"), 20_000, "the file.removed event")
      const gone = received.flatMap((m) => (m.type === "event" && m.event.type === "file.removed" ? [m.event] : [])).at(-1) as Extract<GroupEventView, { type: "file.removed" }>
      expect(gone).toMatchObject({ messageSeq: event.seq, handle: filePart.handle })
      expect(await main(CHANNELS.attachSave, { handle: filePart.handle })).toMatchObject({ ok: false, error: { message: "That file was removed from the group." } })
      const history = ok<{ events: GroupEventView[] }>(await main(CHANNELS.groupsHistory, { botId: "voxloom", groupId: gid }))
      expect(history.events.some((e) => e.type === "message.posted" && e.attachments?.length === 2)).toBe(true)
      expect(history.events.some((e) => e.type === "file.removed" && e.handle !== undefined)).toBe(true)

      // ---- a limit, lowered by an admin, refuses with the numbers
      const lowered = ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: gid, files: { maxFileBytes: 64 * 1024, retention: "90d" } }))
      expect(lowered.files).toMatchObject({ maxFileBytes: 64 * 1024, retention: "90d" })
      writeFileSync(join(dir, "big.bin"), new Uint8Array(100 * 1024).map((_, i) => i % 251))
      const [big] = ok<StageResultView>(await main(CHANNELS.attachDrop, { scope, paths: [join(dir, "big.bin")] })).staged
      const refused = await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-g4-0002", text: "", attachments: [big!.handle] })
      expect(refused).toMatchObject({ ok: false, error: { message: "This file is 100 KB; this group allows 64 KB per file. Send a smaller file, or ask a group admin to raise the limit in Members, Files." } })
      expect(ok<unknown[]>(await main(CHANNELS.attachList, { scope }))).toHaveLength(1) // still staged: the person can remove it
      ok(await main(CHANNELS.attachClear, { scope }))

      // ---- a picture in an ordinary conversation: this model takes text only, so the engine refuses and the sentence says what to do
      const conv = "6a0b0000-0000-4000-8000-0000000000c1"
      const [shot] = ok<StageResultView>(await main(CHANNELS.attachDrop, { scope: `run:${conv}`, paths: [join(dir, "dot.png")] })).staged
      const noVision = await main(CHANNELS.runsStart, { botId: "voxloom", agent: A, input: "what is this", conversation: conv, images: [shot!.handle] })
      expect(noVision).toMatchObject({ ok: false, error: { message: "This Agent's model cannot see images. Pick a model with vision, or send text." } })
      expect(ok<unknown[]>(await main(CHANNELS.attachList, { scope: `run:${conv}` }))).toHaveLength(1)
      // The same model declared vision-capable in the catalog its runs are dispatched with (the way VoxLoom's own tests declare it: `image_input`): the picture goes.
      const catalogs = ((): string[] => { const found: string[] = []; const walk = (folder: string, depth: number): void => { if (depth > 6) return; for (const entry of readdirSync(folder, { withFileTypes: true })) { const path = join(folder, entry.name); if (entry.isDirectory()) walk(path, depth + 1); else if (entry.name === "runtime-models.json") found.push(path) } }; walk(join(dir, "d"), 0); return found })()
      expect(catalogs.length).toBeGreaterThan(0)
      for (const file of catalogs) {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as { catalog: Record<string, { capabilities?: string[] }> }
        for (const entry of Object.values(parsed.catalog)) entry.capabilities = [...new Set([...(entry.capabilities ?? ["text_generation"]), "image_input"])]
        writeFileSync(file, JSON.stringify(parsed))
      }
      const [seen] = ok<StageResultView>(await main(CHANNELS.attachDrop, { scope: `run:${conv}`, paths: [join(dir, "dot.png")] })).staged
      const started = await main(CHANNELS.runsStart, { botId: "voxloom", agent: A, input: "what is this picture", conversation: conv, images: [seen!.handle] })
      const seenRun = ok<RunStartView>(started)
      expect(seenRun.images).toEqual([{ name: "dot.png", previewHandle: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }])
      expect(JSON.stringify(seenRun)).not.toContain("iVBOR") // the picture's bytes did not come back
      ok(await main(CHANNELS.runsCancel, { botId: "voxloom", runId: seenRun.runId }))
      // Text goes through for the same Agent, and the picture can be taken off.
      ok(await main(CHANNELS.attachRemove, { handle: shot!.handle }))
      ok<RunStartView>(await main(CHANNELS.runsStart, { botId: "voxloom", agent: A, input: "plain text", conversation: "6a0b0000-0000-4000-8000-0000000000c2" }))
    } finally { await core.stop() }
  }, 300_000)
})
