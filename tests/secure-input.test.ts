// F5: the secure-input window and Add a model. Validators and per-window channel lists, the two reducers, machine-field handling of the
// model spec, the handlers with fakes at the SDK boundary, and the CANARY: a distinctive secret submitted through the handlers appears in
// no reply, no settings file, no emitted event, no captured log or console output and no thrown error message.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type ChangeInfo, type ChangeTool } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { BundleService } from "../src/main/bundles.ts"
import { specFields } from "../src/main/model-setup.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { scrub } from "../src/main/secure-input.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers, SECRET_VALUE_MAX, type InvokeChannel, type Surface } from "../src/shared/ipc.ts"
import type { ChangeView, ModelFieldSpec, SecureRequestView } from "../src/shared/model.ts"
import { addModelReducer, canAdd, listEntries, valuesOf, type AddModelState } from "../src/renderer/state/add-model.ts"
import { canSubmit, initialSecure, safeError, secureReducer, type SecureState } from "../src/renderer/state/secure-input.ts"
import { cardKind } from "../src/renderer/state/changes.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import { problemOf, newAgentReducer } from "../src/renderer/state/new-agent.ts"
import { changeInfo, FakeBot, FakeCreationBackend, fakeSidecar, secureDeps } from "./fakes.ts"

const SECRET = "sk-CANARY-7f3a9c1e-do-not-leak"
const SECURE: Surface = "secure"
const value = <T>(r: unknown): T => { const x = r as { ok: boolean; value: T; error?: unknown }; if (!x.ok) throw new Error(`not ok: ${JSON.stringify(x.error)}`); return x.value }
const failure = (r: unknown): { code: string; message: string } => { const x = r as { ok: boolean; error: { code: string; message: string } }; if (x.ok) throw new Error("expected failure"); return x.error }

const KEY_FIELD = { name: "apiKey", label: "API key", secret: true as const }
const modelChange = (partial: Partial<ChangeInfo> = {}): ChangeInfo => changeInfo({
  changeId: "m1", origin: "app", runId: undefined as never, tool: "add_model_provider", summary: "Add model provider Local", digest: "dm1",
  items: [{ key: "provider", field: "provider", label: "Provider", action: "change", before: "-", after: "Local" }, { key: "apiKey", field: "apiKey", label: "API key", action: "change", before: "-", after: "typed when you approve" }],
  fields: [KEY_FIELD], expiresAt: Date.now() + 600_000, ...partial,
})
const TOOL: ChangeTool = {
  name: "add_model_provider", description: "d", area: "models", scope: "operator", tier: "confirm", undo: "confirm", fields: [KEY_FIELD],
  inputSchema: { type: "object", additionalProperties: false, required: ["providerId", "label", "baseUrl", "models"], properties: {
    providerId: { type: "string", maxLength: 128, description: "Short id" }, label: { type: "string", maxLength: 200 }, baseUrl: { type: "string", maxLength: 2000 },
    apiFormat: { type: "string", enum: ["openai", "anthropic"] }, models: { type: "array", maxItems: 32, items: { type: "string" } },
  } },
}

class ModelBackend extends FakeCreationBackend {
  tools: ChangeTool[] = [TOOL]
  created2: Array<Record<string, unknown>> = []
  invalid: string | null = null
  async listChangeTools(): Promise<ChangeTool[]> { this.calls.push("listChangeTools"); return this.tools }
  override async createChange(input: { tool: string; args?: Record<string, unknown> }) {
    if (input.tool !== "add_model_provider") return super.createChange(input)
    this.created2.push(input.args ?? {})
    if (this.invalid !== null) throw new AgentApiError("invalid_request", this.invalid, 400, "invalid_arguments")
    return { change: this.add(modelChange()) }
  }
}

function setup(backend: ModelBackend = new ModelBackend(), sidecarOptions: Parameters<typeof fakeSidecar>[0] = {}, opts: { logs?: string[]; files?: NonNullable<Parameters<typeof secureDeps>[2]>["files"]; clock?: NonNullable<Parameters<typeof secureDeps>[2]>["clock"] } = {}) {
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const sidecar = fakeSidecar(sidecarOptions)
  const deps = secureDeps(registry, sidecar, { log: (message, error) => { opts.logs?.push(`${message} ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`) }, ...(opts.files === undefined ? {} : { files: opts.files }), ...(opts.clock === undefined ? {} : { clock: opts.clock }) })
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const handlers = createHandlers({
    ...deps, sidecar: sidecar as never, keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never, registry, runs,
    bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }), settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }),
    bundles: new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } }),
    store, clipboard: { readText: async () => "" }, appVersion: "0", openExternal: () => undefined, ...(opts.logs === undefined ? {} : { log: (m: string, e: unknown) => { opts.logs!.push(`${m} ${e instanceof Error ? e.message : String(e)}`) } }),
  })
  const call = (channel: InvokeChannel, payload?: unknown, surface: Surface = "main") => handlers[channel](payload, { sink: { send: () => true }, surface })
  return { backend, registry, handlers, call, store, ...deps }
}
const ADD = { botId: "voxloom", values: { providerId: "local", label: "Local", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"] } }

describe("validators and per-window channel lists", () => {
  test("the secure-input channels are served to the secure window only; the others cannot reach them", () => {
    for (const channel of [CHANNELS.secureRequest, CHANNELS.secureSubmit, CHANNELS.secureCancel, CHANNELS.secureChooseFile, CHANNELS.secureClearFile]) expect(CHANNEL_SURFACES[channel]).toEqual(["secure"])
    for (const channel of [CHANNELS.modelsSpec, CHANNELS.modelsAdd, CHANNELS.secureOpen]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
    // The secure window gets nothing else, and no other channel is served to it.
    const served = (Object.values(CHANNELS) as InvokeChannel[]).filter((channel) => CHANNEL_SURFACES[channel].includes("secure"))
    expect(served.sort()).toEqual([CHANNELS.secureCancel, CHANNELS.secureChooseFile, CHANNELS.secureClearFile, CHANNELS.secureRequest, CHANNELS.secureSubmit].sort())
    for (const channel of served) { expect(CHANNEL_SURFACES[channel]).not.toContain("main"); expect(CHANNEL_SURFACES[channel]).not.toContain("quick") }
  })
  test("the handlers refuse the secure channels from the chat and quick-ask windows, and the chat channels from the secure window", async () => {
    const s = setup()
    const id = "a".repeat(32)
    for (const surface of ["main", "quick"] as Surface[]) {
      for (const [channel, payload] of [[CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }], [CHANNELS.secureRequest, undefined], [CHANNELS.secureCancel, { requestId: id }], [CHANNELS.secureChooseFile, { requestId: id, field: "file:key" }], [CHANNELS.secureClearFile, { requestId: id, field: "file:key" }]] as const) {
        expect(failure(await s.call(channel, payload, surface)).code).toBe("not_granted")
      }
    }
    expect(failure(await s.call(CHANNELS.modelsAdd, ADD, "quick")).code).toBe("not_granted")
    expect(failure(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "m1" }, "quick")).code).toBe("not_granted")
    for (const channel of [CHANNELS.appStatus, CHANNELS.changesList, CHANNELS.changesDecide, CHANNELS.agentsCreate, CHANNELS.modelsAdd, CHANNELS.settingsGet]) {
      expect(failure(await s.call(channel, undefined, SECURE)).code).toBe("not_granted")
    }
  })
  test("secure.submit validates ids and values, and its errors never contain a value", () => {
    const id = "b".repeat(32)
    expect(parsers[CHANNELS.secureSubmit]({ requestId: id, values: { apiKey: SECRET } })).toEqual({ requestId: id, values: { apiKey: SECRET } })
    for (const bad of [{ requestId: "x", values: { apiKey: SECRET } }, { requestId: id, values: { apiKey: "" } }, { requestId: id, values: { apiKey: "   " } }, { requestId: id, values: { apiKey: 5 } }, { requestId: id, values: { "bad name": SECRET } }, { requestId: id, values: { apiKey: SECRET.repeat(SECRET_VALUE_MAX) } }, { requestId: id, values: { apiKey: SECRET }, extra: 1 }]) {
      let message = ""
      try { parsers[CHANNELS.secureSubmit](bad) } catch (error) { expect(error).toBeInstanceOf(IpcValidationError); message = (error as Error).message }
      expect(message).not.toBe("")
      expect(message).not.toContain(SECRET)
    }
  })
  test("models.add takes only bounded text and lists; a tool name is not a field of it", () => {
    expect(parsers[CHANNELS.modelsAdd](ADD)).toEqual(ADD)
    expect(() => parsers[CHANNELS.modelsAdd]({ ...ADD, tool: "add_model_provider" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.modelsAdd]({ botId: "voxloom", values: { models: [1] } })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.modelsAdd]({ botId: "voxloom", values: { "x y": "a" } })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.secureOpen]({ botId: "voxloom" })).toThrow(IpcValidationError)
  })
})

describe("the secure-input reducer", () => {
  const request = (id = "r1"): SecureRequestView => ({ requestId: id, summary: "s", items: [], fields: [{ name: "apiKey", label: "Key", secret: true }], expiresAt: 10_000 })
  const reduce = (actions: Parameters<typeof secureReducer>[1][], from: SecureState = initialSecure) => actions.reduce(secureReducer, from)
  const typed = (): SecureState => reduce([{ type: "loaded", request: request() }, { type: "edit", name: "apiKey", value: SECRET }])
  test("open, type, submit; an empty value cannot be submitted", () => {
    const opened = reduce([{ type: "loaded", request: request() }])
    expect(opened.phase === "form" && canSubmit(opened)).toBe(false)
    expect(secureReducer(opened, { type: "submit" })).toBe(opened)
    const sub = secureReducer(typed(), { type: "submit" })
    expect(sub.phase).toBe("submitting")
  })
  test("done, cancel, expiry and a settled Change all empty the inputs", () => {
    const submitting = secureReducer(typed(), { type: "submit" })
    for (const end of [secureReducer(submitting, { type: "submitted", outcome: { status: "done" } }), secureReducer(typed(), { type: "cancel" }), secureReducer(typed(), { type: "tick", now: 10_000 }), secureReducer(submitting, { type: "submitted", outcome: { status: "not_applied", state: "failed", message: "no" } }), secureReducer(submitting, { type: "submitted", outcome: { status: "expired", message: "x" } })]) {
      expect(end.phase).toBe("finished")
      expect(JSON.stringify(end)).not.toContain(SECRET)
    }
  })
  test("a failed submit shows the reason without echoing the value and lets the user retry", () => {
    const submitting = secureReducer(typed(), { type: "submit" })
    const failed = secureReducer(submitting, { type: "submit_failed", error: { code: "unavailable", message: `server said ${SECRET} is bad` } })
    expect(failed.phase).toBe("form")
    if (failed.phase !== "form") throw new Error("form expected")
    expect(failed.error).not.toContain(SECRET)
    expect(failed.error).toContain("unavailable")
    expect(canSubmit(failed)).toBe(true)
    expect(secureReducer(failed, { type: "submit" }).phase).toBe("submitting")
  })
  test("a changed Change shows what it is now and keeps what was typed; a new request never inherits values", () => {
    const submitting = secureReducer(typed(), { type: "submit" })
    const changed = secureReducer(submitting, { type: "submitted", outcome: { status: "changed", request: { ...request(), summary: "new" } } })
    expect(changed.phase === "form" && changed.request.summary === "new" && changed.values.apiKey === SECRET && changed.notice !== null).toBe(true)
    const other = secureReducer(typed(), { type: "loaded", request: request("r2") })
    expect(other.phase === "form" && other.values.apiKey === "").toBe(true)
    const same = typed()
    expect(secureReducer(same, { type: "loaded", request: request() })).toBe(same) // brought forward again: typing is kept
    expect(secureReducer(same, { type: "loaded", request: null }).phase).toBe("none")
  })
})

describe("the Add a model dialog reducer and spec", () => {
  const fields: ModelFieldSpec[] = specFields(TOOL)
  const ready = (): AddModelState => [{ type: "open", botId: "voxloom", origin: "status" }, { type: "spec_loaded", outcome: { status: "ready", fields, secretLabel: "API key" } }].reduce((s, a) => addModelReducer(s, a as never), null as AddModelState)
  test("the form is built from the server's schema: kinds, required, enum, in schema order", () => {
    expect(fields.map((f) => [f.name, f.kind, f.required])).toEqual([["providerId", "text", true], ["label", "text", true], ["baseUrl", "text", true], ["apiFormat", "choice", false], ["models", "list", true]])
    expect(fields[3]!.choices).toEqual(["openai", "anthropic"])
    expect(listEntries("a, b\n c,,")).toEqual(["a", "b", "c"])
  })
  test("open, fill, submit, server validation inline, then awaiting the key, then done or cancelled", () => {
    let s = ready()
    expect(canAdd(s!)).toBe(false)
    for (const [name, v] of [["providerId", "local"], ["label", "Local"], ["baseUrl", "http://x/v1"], ["models", "m1, m2"]] as const) s = addModelReducer(s, { type: "edit", name, value: v })
    expect(canAdd(s!)).toBe(true)
    expect(valuesOf(s!)).toMatchObject({ providerId: "local", models: ["m1", "m2"] })
    s = addModelReducer(s, { type: "submit" })
    expect(s!.phase).toBe("creating")
    s = addModelReducer(s, { type: "submitted", outcome: { status: "invalid", message: "providerId must be ..." } })
    expect(s).toMatchObject({ phase: "form", serverError: "providerId must be ..." })
    s = addModelReducer(addModelReducer(s, { type: "submit" }), { type: "submitted", outcome: { status: "awaiting_key", changeId: "m1" } })
    expect(s!.phase).toBe("awaiting_key")
    const other = addModelReducer(s, { type: "secure_ended", ended: { botId: "voxloom", changeId: "zzz", status: "applied", message: "" } })
    expect(other).toBe(s)
    expect(addModelReducer(s, { type: "secure_ended", ended: { botId: "voxloom", changeId: "m1", status: "cancelled", message: "" } })).toMatchObject({ phase: "form" })
    expect(addModelReducer(s, { type: "secure_ended", ended: { botId: "voxloom", changeId: "m1", status: "applied", message: "ok", model: { restart: "not_needed", message: "m" } } })).toMatchObject({ phase: "done" })
  })
  test("an unsupported server says why; the New Agent dialog offers the button only with Add a model", () => {
    expect(addModelReducer(addModelReducer(null, { type: "open", botId: "v", origin: "new_agent" }), { type: "spec_loaded", outcome: { status: "unsupported", reason: "old" } })).toMatchObject({ phase: "unsupported", notice: "old" })
    const err = { code: "default_model_unavailable", message: "VoxLoom has no model yet, so no Agent was created." }
    expect(problemOf(err, "create", null, true).fix?.kind).toBe("add_model")
    expect(problemOf(err, "create", null).fix?.kind).toBe("command")
    let d = newAgentReducer(null, { type: "open", botId: "v", submission: "s-12345678", dataDir: null, skills: false, canAddModel: true })
    d = newAgentReducer(newAgentReducer(d, { type: "create" }), { type: "create_failed", error: err })
    expect(d!.problem?.fix?.kind).toBe("add_model")
    d = newAgentReducer(d, { type: "model_added", message: "Added" })
    expect(d).toMatchObject({ problem: null, note: "Added", phase: "form" })
  })
  test("capability gating: the status line and the card offer the secure path only where the server can take it", () => {
    const status = { sidecar: { state: "running", ready: { executor: "connected", model: "missing", agent: "A" } }, login: "ok", dataDir: null } as never
    expect(describeStatus(status, { canAddModel: true }).addModel).toBe(true)
    expect(describeStatus(status).addModel).toBeUndefined()
    const view = { state: "pending", fields: [{ name: "apiKey", label: "k", secret: true }], expiresAt: 0 } as unknown as ChangeView
    expect(cardKind(view, 1)).toBe("needs_input")
  })
})

describe("Add a model and the secure window, through the handlers (fakes at the SDK boundary)", () => {
  test("spec comes from the server; a server without changeFields or without the tool says why; an A2A bot is refused", async () => {
    const s = setup()
    expect(value<{ status: string; fields: unknown[] }>(await s.call(CHANNELS.modelsSpec, { botId: "voxloom" })).fields).toHaveLength(5)
    const old = new ModelBackend(); old.metaValue = { ...old.metaValue, capabilities: { conversations: true, changes: true } }
    expect(value<{ status: string }>(await setup(old).call(CHANNELS.modelsSpec, { botId: "voxloom" })).status).toBe("unsupported")
    const none = new ModelBackend(); none.tools = []
    expect(value<{ status: string; reason: string }>(await setup(none).call(CHANNELS.modelsSpec, { botId: "voxloom" })).reason).toContain("operator")
  })
  test("add creates one app Change with exactly the schema's arguments, opens the window, and a stray argument is never sent", async () => {
    const s = setup()
    expect(value<unknown>(await s.call(CHANNELS.modelsAdd, ADD))).toEqual({ status: "awaiting_key", changeId: "m1" })
    expect(s.backend.created2).toEqual([{ providerId: "local", label: "Local", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"] }])
    expect(s.shell.shown).toBe(1)
    expect(failure(await s.call(CHANNELS.modelsAdd, { botId: "voxloom", values: { ...ADD.values, apiKey: SECRET } })).message).not.toContain(SECRET)
    expect(s.backend.created2).toHaveLength(1)
  })
  test("the server's validation comes back inline; nothing opens", async () => {
    const backend = new ModelBackend(); backend.invalid = "baseUrl must be an http or https URL."
    const s = setup(backend)
    expect(value<unknown>(await s.call(CHANNELS.modelsAdd, ADD))).toEqual({ status: "invalid", message: "baseUrl must be an http or https URL." })
    expect(s.shell.shown).toBe(0)
  })
  test("one window at a time: a second, different request is refused as busy and the open one is brought forward; the same one just focuses", async () => {
    const s = setup()
    value(await s.call(CHANNELS.modelsAdd, ADD))
    s.backend.add(modelChange({ changeId: "m2", digest: "dm2" }))
    expect(value<unknown>(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "m2" }))).toMatchObject({ status: "busy" })
    expect(value<unknown>(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "m1" }))).toEqual({ status: "opened" })
    expect(s.shell.shown).toBe(3)
    expect(s.secure.view()?.summary).toBe("Add model provider Local")
  })
  test("the window sees host-written facts only: no tool, no arguments", async () => {
    const s = setup()
    value(await s.call(CHANNELS.modelsAdd, ADD))
    const view = value<SecureRequestView>(await s.call(CHANNELS.secureRequest, undefined, SECURE))
    expect(Object.keys(view).sort()).toEqual(["expiresAt", "fields", "items", "requestId", "summary"])
    expect(JSON.stringify(view)).not.toContain("add_model_provider")
  })
  test("submit approves with the digest and the fields, closes, and the follow-up says what happened (not needed / restarted / manual)", async () => {
    for (const [options, restart, restarts] of [[{}, "not_needed", 0], [{ executor: "external" }, "restarted", 1], [{ state: "attached", hasChild: false }, "manual", 0]] as const) {
      const s = setup(new ModelBackend(), options)
      value(await s.call(CHANNELS.modelsAdd, ADD))
      const id = s.secure.view()!.requestId
      expect(value<unknown>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE))).toEqual({ status: "done" })
      expect(s.backend.decisions).toEqual([{ id: "m1", decision: "approve", digest: "dm1" }])
      expect(s.backend.decidedFields).toEqual([{ apiKey: SECRET }])
      await s.secure.whenIdle()
      expect(s.shell.closed).toBe(1)
      expect(s.shell.ended).toHaveLength(1)
      expect(s.shell.ended[0]).toMatchObject({ status: "applied", changeId: "m1", model: { restart } })
      expect(s.sidecar.restarts).toBe(restarts)
      expect(s.sidecar.noted).toBe(1)
      expect(s.secure.view()).toBeNull()
    }
  })
  test("wrong or missing fields are refused before anything is sent; a second submit with the same id after success is refused", async () => {
    const s = setup()
    value(await s.call(CHANNELS.modelsAdd, ADD))
    const id = s.secure.view()!.requestId
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { other: "x" } }, SECURE)).message).toContain("apiKey")
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: "x", extra: "y" } }, SECURE)).code).toBe("invalid_request")
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: "c".repeat(32), values: { apiKey: "x" } }, SECURE)).code).toBe("not_found")
    expect(s.backend.decisions).toEqual([])
    value(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE))
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)).code).toBe("not_found")
  })
  test("a failed call leaves the request open so the user can retry; cancel sends nothing and leaves the Change pending", async () => {
    const s = setup()
    value(await s.call(CHANNELS.modelsAdd, ADD))
    const id = s.secure.view()!.requestId
    s.backend.failures.decideChange = [new AgentApiError("unavailable", "no network", 0)]
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)).code).toBe("unavailable")
    expect(s.secure.view()?.requestId).toBe(id)
    value(await s.call(CHANNELS.secureCancel, { requestId: id }, SECURE))
    expect(s.shell.closed).toBe(1)
    expect(s.shell.ended[0]).toMatchObject({ status: "cancelled" })
    expect(s.backend.changes.get("m1")!.state).toBe("pending")
    expect(s.secure.view()).toBeNull()
  })
  test("a Change that moved on: the window is shown what it is now (digest updated), nothing applied; one that is gone ends the request", async () => {
    const s = setup()
    value(await s.call(CHANNELS.modelsAdd, ADD))
    const id = s.secure.view()!.requestId
    s.backend.changes.set("m1", modelChange({ digest: "dm9", summary: "Different" }))
    const out = value<{ status: string; request: SecureRequestView }>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE))
    expect(out).toMatchObject({ status: "changed", request: { summary: "Different" } })
    expect(value<unknown>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE))).toEqual({ status: "done" })
    expect(s.backend.decisions.at(-1)!.digest).toBe("dm9")
    const g = setup()
    value(await g.call(CHANNELS.modelsAdd, ADD))
    g.backend.changes.delete("m1")
    expect(failure(await g.call(CHANNELS.secureSubmit, { requestId: g.secure.view()!.requestId, values: { apiKey: SECRET } }, SECURE)).code).toBe("not_found")
    expect(g.secure.view()).toBeNull()
  })
  test("expiry closes the window and ends the request; a late submit is refused", async () => {
    let now = 1_000
    const timers: Array<() => void> = []
    const backend = new ModelBackend()
    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
    const deps = secureDeps(registry, fakeSidecar(), { clock: { now: () => now, setTimeout: (h) => { timers.push(h); return timers.length }, clearTimeout: () => undefined } })
    expect(deps.secure.open("voxloom", backend.add(modelChange({ expiresAt: 5_000 })), "add_model")).toEqual({ status: "opened" })
    const id = deps.secure.view()!.requestId
    now = 6_000
    timers.forEach((t) => t())
    expect(deps.shell.closed).toBe(1)
    expect(deps.shell.ended[0]).toMatchObject({ status: "expired" })
    await expect(deps.secure.submit(id, { apiKey: SECRET })).rejects.toThrow()
    expect(backend.decidedFields).toEqual([])
  })
  test("a Change card opens the window for any pending Change with fields; one without fields or a settled one is refused with a reason", async () => {
    const s = setup()
    s.backend.add(modelChange())
    expect(value<unknown>(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "m1" }))).toEqual({ status: "opened" })
    s.backend.add(changeInfo({ changeId: "plain", expiresAt: Date.now() + 600_000 }))
    expect(failure(await setup(s.backend).call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "plain" })).message).toContain("does not ask")
    s.backend.add(modelChange({ changeId: "done", state: "applied" }))
    expect(failure(await setup(s.backend).call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "done" })).message).toContain("applied")
  })
})

describe("CANARY: a typed secret goes to the server call and nowhere else", () => {
  async function runCanary(leak?: (where: { logs: string[]; events: unknown[] }) => void) {
    const logs: string[] = []
    const captured: string[] = []
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((name) => { const original = console[name]; console[name] = (...args: unknown[]) => { captured.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ")) }; return () => { console[name] = original } })
    const replies: unknown[] = []
    const thrown: string[] = []
    try {
      const backend = new ModelBackend()
      const s = setup(backend, {}, { logs })
      const persist = s.store.read()
      const call = async (channel: InvokeChannel, payload: unknown, surface: Surface = "main") => { try { const r = await s.call(channel, payload, surface); replies.push(r); return r } catch (error) { thrown.push((error as Error).message); throw error } }
      await call(CHANNELS.modelsAdd, ADD)
      const id = s.secure.view()!.requestId
      // A failing call first (the server echoes what it was given: the worst case), then a refused shape, then the success.
      backend.failures.decideChange = [new AgentApiError("internal_error", `upstream rejected ${SECRET}`, 500)]
      await call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)
      await call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET, extra: SECRET } }, SECURE)
      backend.failures.decideChange = [new Error(`boom ${SECRET}`)]
      await call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)
      await call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)
      await s.secure.whenIdle()
      await call(CHANNELS.secureSubmit, { requestId: id, values: { apiKey: SECRET } }, SECURE)
      expect(backend.decidedFields.filter((f) => f !== undefined).length).toBeGreaterThan(0) // the value really did reach the one place it belongs
      if (leak !== undefined) leak({ logs, events: s.shell.ended })
      return { replies, events: s.shell.ended, settings: JSON.stringify(s.store.read()) + JSON.stringify(persist), logs, captured, thrown, views: [JSON.stringify(s.secure.view())] }
    } finally { spies.forEach((restore) => restore()) }
  }
  const everywhere = (r: Awaited<ReturnType<typeof runCanary>>): string => JSON.stringify([r.replies, r.events, r.settings, r.logs, r.captured, r.thrown, r.views])
  test("no IPC reply, persisted setting, event, log or console line, thrown message or view contains it", async () => {
    const result = await runCanary()
    expect(result.replies.length).toBeGreaterThan(4)
    expect(everywhere(result)).not.toContain(SECRET)
  })
  test("the canary is not vacuous: leaking the value in one place makes it fail", async () => {
    const leaked = await runCanary(({ events }) => { events.push({ botId: "x", changeId: "y", status: "applied", message: `typed ${SECRET}` }) })
    expect(everywhere(leaked)).toContain(SECRET)
    const logged = await runCanary(({ logs }) => { logs.push(`oops ${SECRET}`) })
    expect(everywhere(logged)).toContain(SECRET)
  })
})

describe("multi-field dynamic secret inputs (env:* and header:*, up to 8 fields)", () => {
  const EIGHT_FIELDS = [
    { name: "env:GITHUB_TOKEN", label: "环境变量 GITHUB_TOKEN", secret: true as const },
    { name: "env:_PRIVATE_KEY", label: "环境变量 _PRIVATE_KEY", secret: true as const },
    { name: "header:X-Api-Key", label: "请求头 X-Api-Key", secret: true as const },
    { name: "header:Authorization", label: "请求头 Authorization", secret: true as const },
    { name: "env:NPM_TOKEN", label: "环境变量 NPM_TOKEN", secret: true as const },
    { name: "env:BRAVE_KEY", label: "环境变量 BRAVE_KEY", secret: true as const },
    { name: "header:X-Tenant-Id", label: "请求头 X-Tenant-Id", secret: true as const },
    { name: "apiKey", label: "API Key", secret: true as const },
  ]
  const EIGHT_VALUES: Record<string, string> = {
    "env:GITHUB_TOKEN": "ghp-short-sub",
    "env:_PRIVATE_KEY": "prefix-ghp-short-sub-suffix",
    "header:X-Api-Key": "x-api-1",
    "header:Authorization": "Bearer secret-auth-token",
    "env:NPM_TOKEN": "npm_tok_123",
    "env:BRAVE_KEY": "brv_456",
    "header:X-Tenant-Id": "tenant-secret-9",
    apiKey: "sk-main-888",
  }

  test("validates, renders, submits all 8 dynamic fields, and scrubs substring secrets longest-first without fragment leaks", async () => {
    const s = setup()
    const multiChange = modelChange({
      changeId: "chg-8",
      tool: "add_stdio_mcp_server",
      summary: "Add MCP server with 8 secrets",
      fields: EIGHT_FIELDS,
    })
    s.backend.add(multiChange)
    expect(value<unknown>(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "chg-8" }))).toEqual({ status: "opened" })
    const view = value<SecureRequestView>(await s.call(CHANNELS.secureRequest, undefined, SECURE))
    expect(view.fields).toHaveLength(8)

    // Reducer stays blocked until every one of the 8 fields is non-empty.
    let state = secureReducer(initialSecure, { type: "loaded", request: view })
    for (const field of EIGHT_FIELDS.slice(0, 7)) {
      state = secureReducer(state, { type: "edit", name: field.name, value: EIGHT_VALUES[field.name]! })
    }
    expect(canSubmit(state)).toBe(false)
    state = secureReducer(state, { type: "edit", name: EIGHT_FIELDS[7]!.name, value: EIGHT_VALUES[EIGHT_FIELDS[7]!.name]! })
    expect(canSubmit(state)).toBe(true)

    // Failure echoing substring/superstring secrets scrubs all 8 longest-first (no "prefix-" or "-suffix" leftovers).
    const noisyError = `Upstream refused ${EIGHT_VALUES["env:_PRIVATE_KEY"]!} and ${EIGHT_VALUES["env:GITHUB_TOKEN"]!} and ${EIGHT_VALUES["header:Authorization"]!}`
    expect(scrub(noisyError, EIGHT_VALUES)).toBe("Upstream refused [redacted] and [redacted] and [redacted]")
    const uiErr = safeError({ code: "unavailable", message: noisyError }, EIGHT_VALUES)
    expect(uiErr).toBe("Upstream refused [hidden] and [hidden] and [hidden] (unavailable)")

    s.backend.failures.decideChange = [new AgentApiError("invalid_request", noisyError, 400)]
    const firstErr = failure(await s.call(CHANNELS.secureSubmit, { requestId: view.requestId, values: EIGHT_VALUES }, SECURE))
    for (const secretVal of Object.values(EIGHT_VALUES)) expect(firstErr.message).not.toContain(secretVal)
    expect(firstErr.message).not.toContain("prefix-")

    // Missing or whitespace-only value is refused before backend is called.
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: view.requestId, values: { ...EIGHT_VALUES, "header:X-Api-Key": "   " } }, SECURE)).code).toBe("invalid_request")

    // Clean final submit sends all 8 values once and clears the request.
    expect(value<unknown>(await s.call(CHANNELS.secureSubmit, { requestId: view.requestId, values: EIGHT_VALUES }, SECURE))).toEqual({ status: "done" })
    expect(s.backend.decidedFields.at(-1)).toEqual(EIGHT_VALUES)
    expect(s.secure.view()).toBeNull()
  })

  test("refuses >8 fields, duplicate field names, prototype keys, and malformed dynamic field names", async () => {
    const s = setup()
    const nineFields = [...EIGHT_FIELDS, { name: "extraKey", label: "9th", secret: true as const }]
    s.backend.add(modelChange({ changeId: "chg-9", fields: nineFields }))
    expect(failure(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "chg-9" })).code).toBe("invalid_request")

    s.backend.add(modelChange({ changeId: "chg-dup", fields: [EIGHT_FIELDS[0]!, EIGHT_FIELDS[0]!] }))
    expect(failure(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "chg-dup" })).code).toBe("invalid_request")

    for (const badName of ["__proto__", "constructor", "bad name", "env:", "header:", "env:bad-name"]) {
      expect(() => parsers[CHANNELS.secureSubmit]({ requestId: "a".repeat(32), values: { [badName]: "secret-123" } })).toThrow(IpcValidationError)
    }
  })
})

// ---------------------------------------------------------------- file fields (a credential file read by the MAIN process)

describe("file fields: validators and channel lists", () => {
  const id = "c".repeat(32)
  test("file: field names are valid; values are limited by BYTES for a file field and by characters for the others; an empty values object is allowed", () => {
    const parse = (values: unknown) => parsers[CHANNELS.secureSubmit]({ requestId: id, values })
    expect(parse({})).toEqual({ requestId: id, values: {} })
    expect(parse({ "file:cert.pem": "-----BEGIN-----\nabc\n-----END-----\n" })).toBeTruthy()
    // 20 000 characters of 3 bytes each = 60 000 bytes (fits); 22 000 = 66 000 bytes (over 64 KiB) although far under no character limit.
    expect(() => parse({ "file:k": "中".repeat(20_000) })).not.toThrow()
    expect(() => parse({ "file:k": "中".repeat(22_000) })).toThrow(IpcValidationError)
    expect(() => parse({ "file:k": "a".repeat(65_536) })).not.toThrow()
    expect(() => parse({ "file:k": "a".repeat(65_537) })).toThrow(IpcValidationError)
    expect(() => parse({ apiKey: "a".repeat(SECRET_VALUE_MAX + 1) })).toThrow(IpcValidationError)
    expect(() => parse({ "file:k": `a\0b` })).toThrow(IpcValidationError)
    for (const name of ["file:", "file:a b", "file:../x", `file:${"a".repeat(65)}`]) expect(() => parse({ [name]: "x" })).toThrow(IpcValidationError)
    let message = ""
    try { parse({ "file:k": `${SECRET}\0` }) } catch (error) { message = (error as Error).message }
    expect(message).not.toBe("")
    expect(message).not.toContain(SECRET)
  })
  test("secure.chooseFile and secure.clearFile name one request and one file: field, nothing else", () => {
    for (const channel of [CHANNELS.secureChooseFile, CHANNELS.secureClearFile] as const) {
      expect(parsers[channel]({ requestId: id, field: "file:cert" })).toEqual({ requestId: id, field: "file:cert" })
      for (const bad of [{ requestId: id, field: "apiKey" }, { requestId: id, field: "env:X" }, { requestId: id }, { requestId: "x", field: "file:a" }, { requestId: id, field: "file:a", path: "/etc/passwd" }]) expect(() => parsers[channel](bad)).toThrow(IpcValidationError)
    }
  })
})

describe("file fields: the secure-input service with a fake file dialog", () => {
  const CERT = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC-CANARY-LINE-ONE\nsecond-CANARY-line-two-xyz\n-----END PRIVATE KEY-----\n"
  const FILE_FIELD = { name: "file:cert", label: "密钥文件 cert", secret: true as const, kind: "file" as const }
  const fileChange = (partial: Partial<ChangeInfo> = {}): ChangeInfo => changeInfo({
    changeId: "f1", origin: "model", tool: "add_stdio_mcp_server", summary: "Add MCP server tool-x", digest: "df1",
    items: [{ key: "serverId", field: "serverId", label: "Server", action: "add", before: "", after: "tool-x" }],
    fields: [FILE_FIELD, { name: "env:TOKEN", label: "环境变量 TOKEN", secret: true }], expiresAt: Date.now() + 600_000, ...partial,
  })
  /** A fake dialog: the next `choose()` answers with what the test scripted. */
  function dialog(script: { path: string | null; read?: ReturnType<typeof readOk> | { ok: false; reason: "too_large"; size: number } | { ok: false; reason: "not_a_file" } }[]) {
    const state = { choose: 0, reads: [] as Array<{ path: string; max: number }> }
    return { state, files: {
      chooseOpenPath: async () => script[state.choose++]?.path ?? null,
      read: (path: string, max: number) => { state.reads.push({ path, max }); return (script[state.choose - 1]?.read ?? readOk(CERT)) as never },
    } }
  }
  const readOk = (text: string | Uint8Array) => ({ ok: true as const, bytes: typeof text === "string" ? new TextEncoder().encode(text) : text })
  async function opened(files: ReturnType<typeof dialog>["files"], extra: Parameters<typeof setup>[2] = {}) {
    const s = setup(new ModelBackend(), {}, { files, ...extra })
    s.backend.add(fileChange())
    expect(value<unknown>(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f1" }))).toEqual({ status: "opened" })
    return { s, id: s.secure.view()!.requestId }
  }
  const choose = (s: Awaited<ReturnType<typeof opened>>["s"], id: string, field = "file:cert") => s.call(CHANNELS.secureChooseFile, { requestId: id, field }, SECURE)

  test("the chat window sees a file field's name, label and kind, never content; the secure window's view marks it loaded by name and size only", async () => {
    const d = dialog([{ path: "/home/me/secrets/cert.pem" }])
    const { s, id } = await opened(d.files)
    const chatView = value<ChangeView>(await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "f1" }))
    expect(chatView.fields).toEqual([{ name: "file:cert", label: "密钥文件 cert", secret: true, kind: "file" }, { name: "env:TOKEN", label: "环境变量 TOKEN", secret: true }])
    const first = value<SecureRequestView>(await s.call(CHANNELS.secureRequest, undefined, SECURE))
    expect(first.fields[0]).toMatchObject({ name: "file:cert", kind: "file" })
    expect(first.loaded).toBeUndefined()
    const outcome = value<{ status: string; name: string; bytes: number }>(await choose(s, id))
    expect(outcome).toEqual({ status: "loaded", name: "cert.pem", bytes: new TextEncoder().encode(CERT).length })
    expect(d.state.reads).toEqual([{ path: "/home/me/secrets/cert.pem", max: 65_536 }])
    const after = value<SecureRequestView>(await s.call(CHANNELS.secureRequest, undefined, SECURE))
    expect(after.loaded).toEqual({ "file:cert": { name: "cert.pem", bytes: outcome.bytes } })
    const shown = JSON.stringify([outcome, after, chatView])
    expect(shown).not.toContain("CANARY")
    expect(shown).not.toContain("/home/me")
  })
  test("submit merges the main-held content with the typed values; one value per field; the content is dropped afterwards", async () => {
    const { s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files)
    await choose(s, id)
    expect(value<unknown>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "tok-1" } }, SECURE))).toEqual({ status: "done" })
    expect(s.backend.decidedFields).toEqual([{ "env:TOKEN": "tok-1", "file:cert": CERT }])
    expect(s.secure.view()).toBeNull()
    // A new request for the same Change starts empty: nothing was kept.
    s.backend.add(fileChange({ changeId: "f2", digest: "df2" }))
    value(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f2" }))
    expect(s.secure.view()!.loaded).toBeUndefined()
  })
  test("text pasted into a file field works as before; pasting AND loading a file for the same field is refused by name; a file field left empty is named", async () => {
    const { s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files)
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "t" } }, SECURE)).message).toBe("Fill in: file:cert.")
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: {} }, SECURE)).message).toBe("Fill in: file:cert, env:TOKEN.")
    await choose(s, id)
    const both = failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "t", "file:cert": "pasted\nlines\n" } }, SECURE))
    expect(both.message).toBe("file:cert: use either the pasted text or the chosen file, not both.")
    expect(s.backend.decidedFields).toEqual([])
    value(await s.call(CHANNELS.secureClearFile, { requestId: id, field: "file:cert" }, SECURE))
    expect(s.secure.view()!.loaded).toBeUndefined()
    expect(value<unknown>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "t", "file:cert": "pasted\nlines\n" } }, SECURE))).toEqual({ status: "done" })
    expect(s.backend.decidedFields).toEqual([{ "env:TOKEN": "t", "file:cert": "pasted\nlines\n" }])
  })
  test("a file that is cancelled, too large, binary, not UTF-8, empty or unreadable loads nothing and says why", async () => {
    const d = dialog([
      { path: null },
      { path: "/x/big", read: { ok: false, reason: "too_large", size: 70_000 } },
      { path: "/x/bin", read: readOk(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2])) },
      { path: "/x/latin1", read: readOk(new Uint8Array([0x63, 0xe9, 0x72, 0x74])) },
      { path: "/x/blank", read: readOk("  \n\n") },
      { path: "/x/dir", read: { ok: false, reason: "not_a_file" } },
      { path: "/x/over", read: readOk("a".repeat(65_537)) },
    ])
    const { s, id } = await opened(d.files)
    const statuses: string[] = []
    for (let i = 0; i < 7; i++) { const r = value<{ status: string; message?: string }>(await choose(s, id)); statuses.push(r.status); if (r.status !== "cancelled") expect(r.message).toBeTruthy() }
    expect(statuses).toEqual(["cancelled", "too_large", "not_text", "not_text", "not_text", "unreadable", "too_large"])
    expect(s.secure.view()!.loaded).toBeUndefined()
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "t" } }, SECURE)).message).toBe("Fill in: file:cert.")
  })
  test("only a declared file field can be chosen; the chat window cannot; a stale request id is refused", async () => {
    const { s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files)
    expect(failure(await choose(s, id, "file:other")).message).toContain("not a file field")
    expect(failure(await choose(s, "d".repeat(32))).code).toBe("not_found")
    expect(failure(await s.call(CHANNELS.secureChooseFile, { requestId: id, field: "file:cert" }, "main")).code).toBe("not_granted")
    expect(failure(await s.call(CHANNELS.secureClearFile, { requestId: id, field: "file:cert" }, "quick")).code).toBe("not_granted")
    // An ordinary secret field is not a file field even if the page asks (the validator already refuses a non-file: name).
    expect(failure(await s.call(CHANNELS.secureChooseFile, { requestId: id, field: "env:TOKEN" }, SECURE)).code).toBe("invalid_request")
  })
  test("the held content is dropped on cancel, window close, expiry and a settled Change; a file chosen while the request ends is never kept", async () => {
    // cancel
    let { s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files)
    await choose(s, id)
    value(await s.call(CHANNELS.secureCancel, { requestId: id }, SECURE))
    expect(failure(await choose(s, id)).code).toBe("not_found")
    // window closed
    ;({ s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files))
    await choose(s, id)
    s.secure.windowClosed()
    expect(s.secure.view()).toBeNull()
    // a new request for the same Change shows nothing loaded
    value(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f1" }))
    expect(s.secure.view()!.loaded).toBeUndefined()
    // settled elsewhere: the Change is rejected on the server, the submit sees it moved on and ends not_applied
    ;({ s, id } = await opened(dialog([{ path: "/x/cert.pem" }]).files))
    await choose(s, id)
    s.backend.add({ ...fileChange(), state: "rejected", digest: "df1-moved" })
    s.backend.failures.decideChange = [new AgentApiError("confirmation_mismatch", "moved", 409)]
    expect(value<{ status: string }>(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "env:TOKEN": "t" } }, SECURE)).status).toBe("not_applied")
    expect(s.secure.view()).toBeNull()
    // the request ends while the dialog is still open: what was read is not stored, and the page is told the request is gone
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow = { chooseOpenPath: async () => { await gate; return "/x/late.pem" }, read: () => readOk(CERT) as never }
    ;({ s, id } = await opened(slow))
    const pending = choose(s, id)
    s.secure.windowClosed()
    release!()
    expect(failure(await pending).code).toBe("not_found")
    expect(s.secure.view()).toBeNull()
  })
  test("expiry drops the held content and a late submit is refused", async () => {
    let now = 1_000
    const timers: Array<() => void> = []
    const backend = new ModelBackend()
    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
    const d = dialog([{ path: "/x/cert.pem" }])
    const deps = secureDeps(registry, fakeSidecar(), { files: d.files, clock: { now: () => now, setTimeout: (h) => { timers.push(h); return timers.length }, clearTimeout: () => undefined } })
    deps.secure.open("voxloom", backend.add(fileChange({ expiresAt: 5_000 })), "other")
    const id = deps.secure.view()!.requestId
    expect((await deps.secure.chooseFile(id, "file:cert")).status).toBe("loaded")
    now = 6_000
    timers.forEach((t) => t())
    expect(deps.shell.ended[0]).toMatchObject({ status: "expired" })
    await expect(deps.secure.submit(id, { "env:TOKEN": "t" })).rejects.toThrow()
    await expect(deps.secure.chooseFile(id, "file:cert")).rejects.toThrow()
    expect(backend.decidedFields).toEqual([])
  })
  test("a server that does not call a field a file, or calls a non-file: field a file, is refused (never guessed)", async () => {
    for (const field of [{ name: "file:cert", label: "x", secret: true as const }, { name: "env:CERT", label: "x", secret: true as const, kind: "file" as const }, { name: "env:CERT", label: "x", secret: true as const, kind: "blob" as never }]) {
      const s = setup()
      s.backend.add(fileChange({ fields: [field as never] }))
      expect(failure(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f1" })).message).toContain("does not ask for a value")
    }
  })
  test("without a file dialog (a build that has none) the field is filled by pasting, and the reason is said", async () => {
    const s = setup()
    s.backend.add(fileChange())
    value(await s.call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f1" }))
    expect(failure(await s.call(CHANNELS.secureChooseFile, { requestId: s.secure.view()!.requestId, field: "file:cert" }, SECURE)).message).toContain("Paste the content")
  })
  test("while the dialog is open a second dialog and a submit are refused as busy", async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { s, id } = await opened({ chooseOpenPath: async () => { await gate; return null }, read: () => readOk(CERT) as never })
    const first = choose(s, id)
    expect(failure(await choose(s, id)).code).toBe("conversation_busy")
    expect(failure(await s.call(CHANNELS.secureSubmit, { requestId: id, values: { "file:cert": "x", "env:TOKEN": "t" } }, SECURE)).code).toBe("conversation_busy")
    release!()
    expect(value<{ status: string }>(await first).status).toBe("cancelled")
  })
  test("scrub covers a multi-line value line by line", () => {
    const text = `boom: second-CANARY-line-two-xyz and ${CERT.trim()}`
    const clean = scrub(text, { "file:cert": CERT })
    expect(clean).not.toContain("CANARY")
    expect(scrub("short", { a: "a\nb" })).toBe("short")
  })
})

describe("CANARY: a credential file's content goes to the server call and nowhere else", () => {
  const CONTENT = "-----BEGIN-----\nCANARY-FILE-LINE-aaaaaaaaaa\nCANARY-FILE-LINE-bbbbbbbbbb\n-----END-----\n"
  const FILE_FIELD = { name: "file:cert", label: "cert", secret: true as const, kind: "file" as const }
  async function runCanary(leak?: (where: { logs: string[]; events: unknown[] }) => void) {
    const logs: string[] = []
    const captured: string[] = []
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((name) => { const original = console[name]; console[name] = (...args: unknown[]) => { captured.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ")) }; return () => { console[name] = original } })
    const replies: unknown[] = []
    const thrown: string[] = []
    try {
      const backend = new ModelBackend()
      const s = setup(backend, {}, { logs, files: { chooseOpenPath: async () => "/secret/dir/id_key", read: () => ({ ok: true, bytes: new TextEncoder().encode(CONTENT) }) } })
      const persist = s.store.read()
      const call = async (channel: InvokeChannel, payload: unknown, surface: Surface = "main") => { try { const r = await s.call(channel, payload, surface); replies.push(r); return r } catch (error) { thrown.push((error as Error).message); throw error } }
      backend.add(changeInfo({ changeId: "f9", origin: "app", tool: "add_stdio_mcp_server", summary: "Add MCP server", digest: "d9", fields: [FILE_FIELD], expiresAt: Date.now() + 600_000 }))
      await call(CHANNELS.secureOpen, { botId: "voxloom", changeId: "f9" })
      const id = s.secure.view()!.requestId
      await call(CHANNELS.secureRequest, undefined, SECURE)
      await call(CHANNELS.secureChooseFile, { requestId: id, field: "file:cert" }, SECURE)
      await call(CHANNELS.secureRequest, undefined, SECURE)
      // The server echoes what it was given: the worst case, with the whole file and with one line of it.
      backend.failures.decideChange = [new AgentApiError("internal_error", `upstream rejected ${CONTENT}`, 500), new AgentApiError("invalid_request", "bad line CANARY-FILE-LINE-bbbbbbbbbb", 400), new Error(`boom ${CONTENT}`)]
      await call(CHANNELS.secureSubmit, { requestId: id, values: {} }, SECURE)
      await call(CHANNELS.secureSubmit, { requestId: id, values: {} }, SECURE)
      await call(CHANNELS.secureSubmit, { requestId: id, values: {} }, SECURE)
      await call(CHANNELS.secureSubmit, { requestId: id, values: {} }, SECURE)
      await s.secure.whenIdle()
      await call(CHANNELS.changesGet, { botId: "voxloom", changeId: "f9" })
      expect(backend.decidedFields.filter((f) => f?.["file:cert"] === CONTENT).length).toBeGreaterThan(0) // it did reach the one place it belongs
      if (leak !== undefined) leak({ logs, events: s.shell.ended })
      return { replies, events: s.shell.ended, settings: JSON.stringify(s.store.read()) + JSON.stringify(persist), logs, captured, thrown, views: [JSON.stringify(s.secure.view())] }
    } finally { spies.forEach((restore) => restore()) }
  }
  const everywhere = (r: Awaited<ReturnType<typeof runCanary>>): string => JSON.stringify([r.replies, r.events, r.settings, r.logs, r.captured, r.thrown, r.views])
  test("no reply, setting, event, log, console line, thrown message or view contains the content, one of its lines, or the file's path", async () => {
    const result = await runCanary()
    expect(result.replies.length).toBeGreaterThan(6)
    const all = everywhere(result)
    expect(all).not.toContain("CANARY")
    expect(all).not.toContain("/secret/dir")
  })
  test("the canary is not vacuous: leaking one line in one place makes it fail", async () => {
    expect(everywhere(await runCanary(({ events }) => { events.push({ message: "CANARY-FILE-LINE-bbbbbbbbbb" }) }))).toContain("CANARY")
    expect(everywhere(await runCanary(({ logs }) => { logs.push(`oops ${CONTENT}`) }))).toContain("CANARY")
  })
})
