// The handlers of files and pictures with a real Attachments service over fakes: pictures go to the run as `images` (and only from the chat window), a model
// without vision is refused in words, the page's calls reach the service for ITS window only, and history names the pictures of a run again.
import { afterAll, describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { Attachments } from "../src/main/attachments.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { BundleService } from "../src/main/bundles.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { Result } from "../src/shared/model.ts"
import { cleanup, tempDir } from "./helpers.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"
import { jpeg, png, webp } from "./support/pictures.ts"

afterAll(cleanup)
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

function setup(options: { runImages?: boolean } = {}) {
  const dir = tempDir()
  const backend = new FakeBackend()
  backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, ...(options.runImages === false ? {} : { runImages: true }) } }
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const attachments = new Attachments({
    engine: { route: async (_g, hint) => hint, call: async (bot, fn) => await registry.call(bot, fn), features: async (bot) => { const f = await registry.features(bot); return { groupFiles: f.groupFiles, runImages: f.runImages } } },
    tempDir: join(dir, "open"), stripMetadata: () => true, codec: { webp: async () => ({ bytes: webp(30), width: 10, height: 10 }), reencode: async () => null },
    runImageNames: { get: (id) => store.read().runImageNames[id], set: (id, names) => { const current = store.read().runImageNames; store.update((raw) => { raw.runImageNames = { ...current, [id]: names } }) } },
  })
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, attachments, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined })
  const windowA = { send: () => true }, windowB = { send: () => true }
  const call = (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main", sink = windowA) => handlers[channel](payload, { sink, surface })
  const write = (name: string, bytes: Uint8Array): string => { const path = join(dir, name); writeFileSync(path, bytes); return path }
  return { backend, call, attachments, write, windowA, windowB, store }
}
const AGENT = { ownerAccountId: "o", agentId: "a" }
const SCOPE = "run:conv-1234567890"
const run = { botId: "voxloom", agent: AGENT, input: "what is this", conversation: "conv-1234567890" }

describe("pictures in an ordinary run", () => {
  test("staged pictures are sent as the run's images with the type their bytes are; the page gets previews and names, never bytes", async () => {
    const t = setup()
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.jpg", jpeg({ exif: 1, comment: true })), t.write("b.png", png())] }))
    const result = ok<{ images: Array<{ name: string }> }>(await t.call(CHANNELS.runsStart, { ...run, images: staged.staged.map((s) => s.handle) }))
    expect(t.backend.starts.at(-1)!.images!.map((i) => [i.name, i.mediaType])).toEqual([["a.jpg", "image/jpeg"], ["b.png", "image/png"]])
    expect(Buffer.from(t.backend.starts.at(-1)!.images![0]!.contentBase64, "base64").toString("latin1")).not.toContain("51.5N")
    expect(result.images.map((i) => i.name)).toEqual(["a.jpg", "b.png"])
    expect(JSON.stringify(result)).not.toContain("contentBase64")
    // sent and consumed
    expect(ok<unknown[]>(await t.call(CHANNELS.attachList, { scope: SCOPE }))).toEqual([])
  })
  test("only the chat window may send pictures; quick ask is refused and nothing is sent", async () => {
    const t = setup()
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png())] }))
    expect(await t.call(CHANNELS.runsStart, { ...run, images: [staged.staged[0]!.handle] }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(await t.call(CHANNELS.attachChoose, { scope: SCOPE }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(await t.call(CHANNELS.attachSave, { handle: "a".repeat(22) }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(t.backend.starts).toEqual([])
  })
  test("another window's staged picture is not found", async () => {
    const t = setup()
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png())] }))
    expect(await t.call(CHANNELS.runsStart, { ...run, images: [staged.staged[0]!.handle] }, "main", t.windowB)).toMatchObject({ ok: false, error: { code: "not_found", message: expect.stringContaining("no longer waiting") } })
    expect(ok<unknown[]>(await t.call(CHANNELS.attachList, { scope: SCOPE }, "main", t.windowB))).toEqual([])
  })
  test("a model that cannot see images is refused in words, and the picture stays staged for a retry", async () => {
    const t = setup()
    t.backend.failures.startRun = [new AgentApiError("invalid_request", "This Agent's model does not take images.", 400, "model_no_vision")]
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png())] }))
    const refused = await t.call(CHANNELS.runsStart, { ...run, images: [staged.staged[0]!.handle] })
    expect(refused).toMatchObject({ ok: false, error: { message: "This Agent's model cannot see images. Pick a model with vision, or send text." } })
    expect(ok<unknown[]>(await t.call(CHANNELS.attachList, { scope: SCOPE }))).toHaveLength(1)
  })
  test("an engine without run images says so", async () => {
    const t = setup({ runImages: false })
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png())] }))
    expect(await t.call(CHANNELS.runsStart, { ...run, images: [staged.staged[0]!.handle] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("cannot take images in a conversation") } })
    expect(t.backend.starts).toEqual([])
  })
  test("history names the pictures of a run again: a preview for the window that sent them, only the name for another or after a restart", async () => {
    const t = setup()
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png())] }))
    await t.call(CHANNELS.runsStart, { ...run, images: [staged.staged[0]!.handle] })
    const runId = t.backend.run.taskId
    t.backend.history = { conversation: { id: "conv-1234567890", agent: AGENT }, runs: [{ input: "what is this", run: t.backend.run } as never] }
    const sameWindow = ok<Array<{ images?: Array<{ name: string; previewHandle?: string }> }>>(await t.call(CHANNELS.conversationsRuns, { botId: "voxloom", conversationId: "conv-1234567890" }))
    expect(sameWindow[0]!.images).toEqual([{ name: "a.png", previewHandle: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }])
    const other = ok<Array<{ images?: Array<{ name: string; previewHandle?: string }> }>>(await t.call(CHANNELS.conversationsRuns, { botId: "voxloom", conversationId: "conv-1234567890" }, "main", t.windowB))
    expect(other[0]!.images).toEqual([{ name: "a.png" }])
    expect(t.store.read().runImageNames[runId]).toEqual(["a.png"])
    t.attachments.windowClosed(t.windowA)
    const reloaded = ok<Array<{ images?: Array<{ name: string; previewHandle?: string }> }>>(await t.call(CHANNELS.conversationsRuns, { botId: "voxloom", conversationId: "conv-1234567890" }))
    expect(reloaded[0]!.images).toEqual([{ name: "a.png" }])
  })
})

describe("the page's calls about staged files", () => {
  test("the private flag, remove and clear act on this window's files only", async () => {
    const t = setup()
    const staged = ok<{ staged: Array<{ handle: string }> }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: [t.write("a.png", png()), t.write("b.png", png())] }))
    const [a, b] = staged.staged
    expect(ok<{ private: boolean }>(await t.call(CHANNELS.attachPrivate, { handle: a!.handle, private: true })).private).toBe(true)
    expect(await t.call(CHANNELS.attachPrivate, { handle: a!.handle, private: false }, "main", t.windowB)).toMatchObject({ ok: false, error: { code: "not_found" } })
    ok(await t.call(CHANNELS.attachRemove, { handle: a!.handle }, "main", t.windowB))
    expect(ok<unknown[]>(await t.call(CHANNELS.attachList, { scope: SCOPE }))).toHaveLength(2)
    ok(await t.call(CHANNELS.attachRemove, { handle: a!.handle }))
    expect(ok<Array<{ handle: string }>>(await t.call(CHANNELS.attachList, { scope: SCOPE })).map((s) => s.handle)).toEqual([b!.handle])
    ok(await t.call(CHANNELS.attachClear, { scope: SCOPE }))
    expect(ok<unknown[]>(await t.call(CHANNELS.attachList, { scope: SCOPE }))).toEqual([])
  })
  test("a dropped path that is not a regular file, or a missing one, is a problem in words, not an error", async () => {
    const t = setup()
    const result = ok<{ staged: unknown[]; problems: string[] }>(await t.call(CHANNELS.attachDrop, { scope: SCOPE, paths: ["/", "/nonexistent/x.png"] }))
    expect(result.staged).toEqual([])
    expect(result.problems).toHaveLength(2)
  })
})
