import { createHash } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BundleService, IMPORT_TTL_MS, toPlanView, type BundleFiles } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import type { Clock } from "../src/main/sidecar.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import type { BundleConfirmOutcome, BundleExportOutcome, BundlePreviewOutcome, Result } from "../src/shared/model.ts"
import { secureDeps, CONFIRM_A, CONFIRM_B, FakeA2aBackend, FakeBackend, FakeBot, fakePlan } from "./fakes.ts"

class FakeFiles implements BundleFiles {
  save: { path: string; exists: boolean } | null = { path: "/home/u/out.vxagent", exists: false }
  open: string | null = "/home/u/in.vxagent"
  files = new Map<string, Uint8Array>()
  suggested: string[] = []
  writes: Array<{ path: string; bytes: Uint8Array; overwrite: boolean }> = []
  writeError: NodeJS.ErrnoException | null = null
  async chooseSavePath(defaultName: string) { this.suggested.push(defaultName); return this.save }
  async chooseOpenPath() { return this.open }
  read(path: string, maxBytes: number) {
    const bytes = this.files.get(path)
    if (bytes === undefined) return { ok: false as const, reason: "unreadable" as const }
    return bytes.length > maxBytes ? { ok: false as const, reason: "too_large" as const, size: bytes.length } : { ok: true as const, bytes }
  }
  write(path: string, bytes: Uint8Array, options: { overwrite: boolean }) { if (this.writeError !== null) throw this.writeError; this.writes.push({ path, bytes, overwrite: options.overwrite }) }
}

class FakeClock implements Clock {
  t = 0
  timers = new Map<number, { at: number; run: () => void }>()
  #id = 0
  now() { return this.t }
  setTimeout(run: () => void, ms: number) { const id = ++this.#id; this.timers.set(id, { at: this.t + ms, run }); return id }
  clearTimeout(handle: unknown) { this.timers.delete(handle as number) }
  advance(ms: number) { this.t += ms; for (const [id, timer] of [...this.timers]) if (timer.at <= this.t) { this.timers.delete(id); timer.run() } }
}

const BUNDLE = new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9, 9])

function setup(options: { maxBytes?: number; backend?: FakeBackend } = {}) {
  const backend = options.backend ?? new FakeBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend), new FakeBot("peer", new FakeA2aBackend())])
  const files = new FakeFiles()
  files.files.set("/home/u/in.vxagent", BUNDLE)
  const clock = new FakeClock()
  let counter = 0
  const bundles = new BundleService({ registry, files, clock, maxBytes: options.maxBytes ?? 1024, newHandle: () => `${(++counter).toString(16).padStart(32, "0")}` })
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const handlers = createHandlers({
    ...secureDeps(registry),
    sidecar: { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never,
    keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never,
    registry, runs, bundles, store, clipboard: { readText: async () => "" }, appVersion: "0", openExternal: () => undefined,
    bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }),
    settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }),
  })
  const call = <T>(channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink: { send: () => true }, surface }) as Promise<Result<T>>
  return { backend, files, clock, bundles, call }
}

const exportPayload = { botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, memory: "agent", knowledge: "describe" }

describe("bundle export", () => {
  test("options reach the server; the save dialog is offered the server's file name; the file is written without overwriting; the page learns name, size and checksum only", async () => {
    const { backend, files, call } = setup()
    const result = await call<BundleExportOutcome>(CHANNELS.bundlesExport, exportPayload)
    expect(backend.exported).toEqual([{ agent: { ownerAccountId: "o", agentId: "a" }, options: { memory: "agent", knowledge: "describe" } }])
    expect(files.suggested).toEqual(["My Agent.vxagent"])
    expect(files.writes).toEqual([{ path: "/home/u/out.vxagent", bytes: backend.bundleBytes, overwrite: false }])
    const sha = createHash("sha256").update(backend.bundleBytes).digest("hex")
    expect(result).toEqual({ ok: true, value: { saved: true, fileName: "out.vxagent", size: backend.bundleBytes.length, sha256: sha } })
    expect(JSON.stringify(result)).not.toContain("/home/u")
  })

  test("a file the dialog asked to replace is replaced; one that was not confirmed never is", async () => {
    const { files, call } = setup()
    files.save = { path: "/home/u/old.vxagent", exists: true }
    await call(CHANNELS.bundlesExport, exportPayload)
    expect(files.writes[0]).toMatchObject({ path: "/home/u/old.vxagent", overwrite: true })
    files.save = { path: "/home/u/new.vxagent", exists: false }
    await call(CHANNELS.bundlesExport, exportPayload)
    expect(files.writes[1]).toMatchObject({ overwrite: false })
    // A file that appeared after the dialog closed makes the exclusive write fail: nothing is replaced, and it is said in words.
    files.writeError = Object.assign(new Error("exists"), { code: "EEXIST" })
    const raced = await call<never>(CHANNELS.bundlesExport, exportPayload)
    expect(raced).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect((raced as { error: { message: string } }).error.message).toContain("nothing was overwritten")
  })

  test("cancelling the save dialog saves nothing; a failing write is reported without the path", async () => {
    const { files, call } = setup()
    files.save = null
    expect(await call(CHANNELS.bundlesExport, exportPayload)).toEqual({ ok: true, value: { saved: false } })
    expect(files.writes).toEqual([])
    files.save = { path: "/secret/dir/x.vxagent", exists: false }
    files.writeError = Object.assign(new Error("EACCES: /secret/dir"), { code: "EACCES" })
    const failed = await call<never>(CHANNELS.bundlesExport, exportPayload)
    expect(failed).toMatchObject({ ok: false, error: { code: "unavailable" } })
    expect(JSON.stringify(failed)).not.toContain("/secret")
  })

  test("a usage key and a non-owner come back as {code, message}, and the save dialog is never opened", async () => {
    const { backend, files, call } = setup()
    backend.failures.exportBundle = [new AgentApiError("scope_required", "This operation requires a management-preset credential.", 403), new AgentApiError("not_found", "Agent not found.", 404)]
    expect(await call(CHANNELS.bundlesExport, exportPayload)).toEqual({ ok: false, error: { code: "scope_required", message: "This operation requires a management-preset credential." } })
    expect(await call(CHANNELS.bundlesExport, exportPayload)).toEqual({ ok: false, error: { code: "not_found", message: "Agent not found." } })
    expect(files.suggested).toEqual([])
  })

  test("a download that does not match its checksum is not saved", async () => {
    const { backend, files, call } = setup()
    const real = backend.exportBundle.bind(backend)
    backend.exportBundle = async (agent, options) => ({ ...(await real(agent, options)), sha256: "0".repeat(64) })
    expect(await call(CHANNELS.bundlesExport, exportPayload)).toMatchObject({ ok: false, error: { code: "internal_error" } })
    expect(files.writes).toEqual([])
  })

  test("a server without bundles (revision 2) and an A2A bot both say so in words", async () => {
    const { backend, call } = setup()
    backend.meta = async () => ({ backend: "agent-api", product: "voxloom", version: "1", api: { agent: { major: 1, revision: 2 } }, capabilities: {} })
    expect(await call(CHANNELS.bundlesExport, exportPayload)).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await call(CHANNELS.bundlesExport, { ...exportPayload, botId: "peer" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
  })

  test("the default save name is safe whatever the server sends", async () => {
    const { backend, files, call } = setup()
    backend.bundleFilename = "../../etc/passwd\u0000.txt"
    await call(CHANNELS.bundlesExport, exportPayload)
    expect(files.suggested[0]).toBe("passwd_.txt.vxagent")
  })
})

describe("bundle import", () => {
  const preview = async (s: ReturnType<typeof setup>) => {
    const result = await s.call<BundlePreviewOutcome>(CHANNELS.bundlesImportPreview, { botId: "voxloom" })
    expect(result.ok).toBe(true)
    return (result as { value: Extract<BundlePreviewOutcome, { status: "ready" }> }).value
  }

  test("the plan reaches the page without the bytes or the path; the bytes wait in the main process under the handle", async () => {
    const s = setup()
    const ready = await preview(s)
    expect(ready).toMatchObject({ status: "ready", fileName: "in.vxagent", size: BUNDLE.length, plan: { agentName: "Research helper", confirm: CONFIRM_A, memory: { records: 3, agent: 2, person: 1 }, integrity: "sha256-pinned, unsigned" } })
    expect(s.backend.previews).toEqual([BUNDLE])
    expect(s.bundles.pendingHandle).toBe(ready.handle)
    const json = JSON.stringify(ready)
    expect(json).not.toContain("/home/u")
    expect(json).not.toContain('"bytes"')
    expect(ready.plan.mcpServers[0]).toMatchObject({ credentialState: "credential_missing", readOnly: true })
    expect(ready.plan.warnings).toEqual([{ code: "model_substituted", detail: "requested=big-model" }])
  })

  test("a file over the limit is refused with its size before anything is sent", async () => {
    const s = setup({ maxBytes: 4 })
    const result = await s.call<never>(CHANNELS.bundlesImportPreview, { botId: "voxloom" })
    expect(result).toMatchObject({ ok: false, error: { code: "payload_too_large" } })
    expect((result as { error: { message: string } }).error.message).toContain("at most")
    expect(s.backend.previews).toEqual([])
    expect(s.bundles.pendingHandle).toBeNull()
  })

  test("something that is not a zip, an unreadable file and a cancelled dialog", async () => {
    const s = setup()
    s.files.files.set("/home/u/in.vxagent", new Uint8Array([1, 2, 3, 4, 5]))
    expect(await s.call(CHANNELS.bundlesImportPreview, { botId: "voxloom" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    s.files.open = "/home/u/missing.vxagent"
    expect(await s.call(CHANNELS.bundlesImportPreview, { botId: "voxloom" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    s.files.open = null
    expect(await s.call(CHANNELS.bundlesImportPreview, { botId: "voxloom" })).toEqual({ ok: true, value: { status: "cancelled" } })
    expect(s.backend.previews).toEqual([])
  })

  test("confirm sends the handle's file with the plan's digest and returns what was created; the handle is then gone", async () => {
    const s = setup()
    const ready = await preview(s)
    const done = await s.call<BundleConfirmOutcome>(CHANNELS.bundlesImportConfirm, { handle: ready.handle, confirm: CONFIRM_A })
    expect(s.backend.imports).toHaveLength(1)
    expect(s.backend.imports[0]).toMatchObject({ bytes: BUNDLE, options: { confirm: CONFIRM_A } })
    expect(done).toMatchObject({ ok: true, value: { status: "imported", result: { agent: { ref: "o/new", name: "Imported" }, skills: 1, mcpServersWithoutCredential: ["m"] } } })
    expect(s.bundles.pendingHandle).toBeNull()
    expect(await s.call(CHANNELS.bundlesImportConfirm, { handle: ready.handle, confirm: CONFIRM_A })).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(s.backend.imports).toHaveLength(1)
  })

  test("the handle expires after ten minutes and its bytes are dropped", async () => {
    const s = setup()
    const ready = await preview(s)
    s.clock.advance(IMPORT_TTL_MS - 1)
    expect(s.bundles.pendingHandle).toBe(ready.handle)
    s.clock.advance(1)
    expect(s.bundles.pendingHandle).toBeNull()
    const late = await s.call<never>(CHANNELS.bundlesImportConfirm, { handle: ready.handle, confirm: CONFIRM_A })
    expect(late).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect((late as { error: { message: string } }).error.message).toContain("10 minutes")
    expect(s.backend.imports).toEqual([])
  })

  test("cancel drops the handle, is idempotent and ignores handles that are not pending", async () => {
    const s = setup()
    const ready = await preview(s)
    expect(await s.call(CHANNELS.bundlesImportCancel, { handle: "f".repeat(32) })).toEqual({ ok: true, value: null })
    expect(s.bundles.pendingHandle).toBe(ready.handle)
    expect(await s.call(CHANNELS.bundlesImportCancel, { handle: ready.handle })).toEqual({ ok: true, value: null })
    expect(await s.call(CHANNELS.bundlesImportCancel, { handle: ready.handle })).toEqual({ ok: true, value: null })
    expect(s.bundles.pendingHandle).toBeNull()
    expect(s.clock.timers.size).toBe(0)
    expect(await s.call(CHANNELS.bundlesImportConfirm, { handle: ready.handle, confirm: CONFIRM_A })).toMatchObject({ ok: false, error: { code: "not_found" } })
  })

  test("a second preview replaces the first: only one file is ever held", async () => {
    const s = setup()
    const first = await preview(s)
    const second = await preview(s)
    expect(second.handle).not.toBe(first.handle)
    expect(await s.call(CHANNELS.bundlesImportConfirm, { handle: first.handle, confirm: CONFIRM_A })).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(s.bundles.pendingHandle).toBe(second.handle)
  })

  test("confirmation_mismatch re-runs the preview and returns the new plan under a new handle; nothing was imported", async () => {
    const s = setup()
    const first = await preview(s)
    s.backend.failures.importBundle = [new AgentApiError("confirmation_mismatch", "confirm does not match the previewed plan.", 409)]
    s.backend.plan = fakePlan({ confirm: CONFIRM_B, model: { requested: "big-model", effective: "other-default", resolution: "substituted", backup: null } })
    const again = await s.call<BundleConfirmOutcome>(CHANNELS.bundlesImportConfirm, { handle: first.handle, confirm: CONFIRM_A })
    expect(again).toMatchObject({ ok: true, value: { status: "plan_changed", plan: { confirm: CONFIRM_B, model: { effective: "other-default" } } } })
    const next = (again as { value: Extract<BundleConfirmOutcome, { status: "plan_changed" }> }).value
    expect(next.handle).not.toBe(first.handle)
    expect(s.backend.calls.filter((call) => call === "importBundle")).toHaveLength(1) // the one refused attempt
    expect(s.backend.imports).toEqual([])
    expect(s.backend.previews).toHaveLength(2)
    expect(await s.call(CHANNELS.bundlesImportConfirm, { handle: first.handle, confirm: CONFIRM_A })).toMatchObject({ ok: false, error: { code: "not_found" } })
    const done = await s.call<BundleConfirmOutcome>(CHANNELS.bundlesImportConfirm, { handle: next.handle, confirm: CONFIRM_B })
    expect(done).toMatchObject({ ok: true, value: { status: "imported" } })
    expect(s.backend.imports).toHaveLength(1)
    expect(s.backend.imports[0]).toMatchObject({ options: { confirm: CONFIRM_B } })
  })

  test("a digest the page echoes that is not the held plan's is not sent: the plan is shown again", async () => {
    const s = setup()
    const first = await preview(s)
    const result = await s.call<BundleConfirmOutcome>(CHANNELS.bundlesImportConfirm, { handle: first.handle, confirm: CONFIRM_B })
    expect(result).toMatchObject({ ok: true, value: { status: "plan_changed", plan: { confirm: CONFIRM_A } } })
    expect(s.backend.imports).toEqual([])
  })

  test("other failures of confirm come back as {code, message} and use the handle up", async () => {
    const s = setup()
    const ready = await preview(s)
    s.backend.failures.importBundle = [new AgentApiError("scope_required", "This operation requires a management-preset credential.", 403)]
    expect(await s.call(CHANNELS.bundlesImportConfirm, { handle: ready.handle, confirm: CONFIRM_A })).toMatchObject({ ok: false, error: { code: "scope_required" } })
    expect(s.bundles.pendingHandle).toBeNull()
  })

  test("a plan without a usable digest cannot be confirmed, so it is refused at preview", () => {
    expect(() => toPlanView(fakePlan({ confirm: "not-a-digest" }))).toThrow(AgentApiError)
  })

  test("text in the plan is bounded before it reaches the page", () => {
    const view = toPlanView(fakePlan({ agent: { displayName: "x".repeat(5000) }, skills: Array.from({ length: 500 }, (_, i) => ({ name: `s${i}`, digest: "d" })), warnings: [{ code: "w", detail: "y".repeat(5000), nested: { a: 1 } }] }))
    expect(view.agentName).toHaveLength(200)
    expect(view.skills).toHaveLength(200)
    expect(view.warnings[0]!.detail.length).toBeLessThanOrEqual(400)
  })
})

describe("bundle channels", () => {
  test("they belong to the main window only", () => {
    for (const channel of [CHANNELS.bundlesExport, CHANNELS.bundlesImportPreview, CHANNELS.bundlesImportConfirm, CHANNELS.bundlesImportCancel]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  })

  test("the quick-ask window is refused every one of them, before any dialog opens", async () => {
    const s = setup()
    for (const [channel, payload] of [[CHANNELS.bundlesExport, exportPayload], [CHANNELS.bundlesImportPreview, { botId: "voxloom" }], [CHANNELS.bundlesImportConfirm, { handle: "a".repeat(32), confirm: CONFIRM_A }], [CHANNELS.bundlesImportCancel, { handle: "a".repeat(32) }]] as const) {
      expect(await s.call(channel, payload, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
    expect(s.files.suggested).toEqual([])
    expect(s.backend.calls).toEqual([])
  })

  test("validators accept the documented shapes and reject everything else", () => {
    expect(parsers[CHANNELS.bundlesExport]({ ...exportPayload })).toMatchObject({ memory: "agent", knowledge: "describe" })
    expect(parsers[CHANNELS.bundlesImportConfirm]({ handle: "a".repeat(32), confirm: CONFIRM_A })).toEqual({ handle: "a".repeat(32), confirm: CONFIRM_A })
    const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }
    reject(CHANNELS.bundlesExport, { ...exportPayload, memory: "everything" })
    reject(CHANNELS.bundlesExport, { ...exportPayload, knowledge: "full" })
    reject(CHANNELS.bundlesExport, { ...exportPayload, path: "/etc/passwd" }) // the page cannot name a path
    reject(CHANNELS.bundlesExport, { ...exportPayload, agent: { ownerAccountId: "o", agentId: "../x" } })
    reject(CHANNELS.bundlesImportPreview, { botId: "voxloom", path: "/etc/passwd" })
    reject(CHANNELS.bundlesImportPreview, undefined)
    reject(CHANNELS.bundlesImportConfirm, { handle: "short", confirm: CONFIRM_A })
    reject(CHANNELS.bundlesImportConfirm, { handle: "a".repeat(32), confirm: "xyz" })
    reject(CHANNELS.bundlesImportConfirm, { handle: "a".repeat(32), confirm: CONFIRM_A, bytes: "AAAA" })
    reject(CHANNELS.bundlesImportCancel, { handle: "A".repeat(32) })
  })

  test("the Agents list marks the Agents the signed-in account owns", async () => {
    const s = setup()
    s.backend.agents = async () => [
      { ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1, name: "Mine", access: "owner", serviceProfile: "p", kind: "k", enabled: true, callable: { submitTask: true, getTask: true, update: true } },
      { ref: "x/b", ownerAccountId: "x", agentId: "b", revision: 1, name: "Shared", access: "shared", serviceProfile: "p", kind: "k", enabled: true, callable: { submitTask: true, getTask: true, update: true } },
    ]
    const list = await s.call<Array<{ name: string; owned: boolean }>>(CHANNELS.agentsList, { botId: "voxloom" })
    expect((list as { value: Array<{ name: string; owned: boolean }> }).value.map((agent) => [agent.name, agent.owned])).toEqual([["Mine", true], ["Shared", false]])
  })
})
