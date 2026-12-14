// Task 2: the desktop Forward gateway. Fixtures follow the official Forward API
// docs (sessions create/list/get, list-events, send-events, stream-events,
// templates get) captured on 2026-11-23 — paths, headers, envelopes and error
// codes are the documented ones, not guesses.
import { afterEach, expect, spyOn, test } from "bun:test"
import { createHmac } from "node:crypto"
import { workspaceCommand } from "../src/main/qca-workspace-agent.ts"
import { AgentApiError, type AgentBackend, type QcaOutboundDelivery } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo } from "../src/main/settings.ts"
import { QcaShellService } from "../src/main/qca-shell.ts"
import { qcaApi } from "../src/main/qca.ts"
import { OPAQUE_ID } from "../src/shared/ipc.ts"
import { secureDeps } from "./fakes.ts"

const PAT = "pat-secret-test-value"
const GLOBAL = "https://api.qoder.com/api/v1/forward"

// ---------------------------------------------------------------- documented fixtures

const templateRow = (over: Record<string, unknown> = {}) => ({
  type: "template", id: "tmpl_a", name: "Support assistant", status: "active", model: "auto",
  environment_id: "env_a", a2a: { enabled: true, description: "Handles customer support requests", skills: [] },
  created_at: "2026-06-18T10:00:00Z", updated_at: "2026-06-18T10:00:00Z", ...over,
})
const identityRow = (over: Record<string, unknown> = {}) => ({ id: "idn_a", name: "Team identity", enabled: true, ...over })
const environmentRow = (over: Record<string, unknown> = {}) => ({ id: "env_a", name: "Default environment", ...over })
const sessionRow = (over: Record<string, unknown> = {}) => ({
  id: "sess_a", type: "session", identity_id: "idn_a",
  template: { id: "tmpl_a", type: "template", name: "Support assistant", model: "ultimate", version: 3 },
  source_type: "api", status: "idle", title: "Customer support session", metadata: {},
  stats: { active_seconds: 0, duration_seconds: 0 }, usage: { total_credits: 0 },
  outcome_evaluations: [], archived_at: null,
  created_at: "2026-06-22T10:00:00Z", updated_at: "2026-06-22T11:00:00Z", ...over,
})
const userEvent = { id: "evt_u1", type: "user.message", session_id: "sess_a", content: [{ type: "text", text: "Continue the analysis." }], processed_at: "2026-06-22T11:00:00Z" }
const agentEvent = { id: "evt_a1", type: "agent.message", session_id: "sess_a", content: [{ type: "text", text: "Here is the analysis result." }], processed_at: "2026-06-22T11:00:03Z" }
const idleEvent = { id: "evt_i1", type: "session.status_idle", session_id: "sess_a", stop_reason: { type: "end_turn" }, processed_at: "2026-06-22T11:00:04Z" }
const errorBody = (type: string, code: string | undefined, message: string) => ({ type: "error", error: { type, ...(code === undefined ? {} : { code }), message } })
const page = (data: unknown[], over: Record<string, unknown> = {}) => ({ data, first_id: (data[0] as { id?: string })?.id ?? null, last_id: (data.at(-1) as { id?: string })?.id ?? null, has_more: false, ...over })

// ---------------------------------------------------------------- helpers

interface Call { redirect: string | undefined; method: string; url: URL; headers: Headers; body: Record<string, unknown> | undefined; signal: AbortSignal | null }
type Route = (call: Call) => Response | Promise<Response | undefined> | undefined

let restoreFetch: (() => void) | null = null
afterEach(() => { restoreFetch?.(); restoreFetch = null })

function wire(route: Route) {
  const calls: Call[] = []
  const spy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    const call: Call = {
      method: init?.method ?? "GET", url: new URL(String(input)), headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined,
      signal: init?.signal ?? null, redirect: init?.redirect,
    }
    calls.push(call)
    const response = await route(call)
    if (response === undefined) throw new Error(`unexpected fetch ${call.method} ${call.url.pathname}${call.url.search}`)
    return response
  }, { preconnect: () => undefined }))
  restoreFetch = () => spy.mockRestore()
  return calls
}

class MemoryKeys extends BotKeyStore {
  readonly map = new Map<string, string>()
  constructor() { super("", { isEncryptionAvailable: () => true, encryptString: () => Buffer.alloc(0), decryptString: () => "" }) }
  override available() { return true }
  override has(id: string) { return this.map.has(id) }
  override get(id: string) { return this.map.get(id) }
  override set(id: string, key: string) { this.map.set(id, key) }
  override remove(id: string) { this.map.delete(id) }
}

function service(options: { io?: ReturnType<typeof memorySettingsIo>; keys?: MemoryKeys; streamConnectTimeoutMs?: number; now?: () => number; openExternal?: (url: string) => void | Promise<void> } = {}) {
  const keys = options.keys ?? new MemoryKeys()
  if (!options.keys) keys.set("qoder-account-global", PAT)
  const io = options.io ?? memorySettingsIo()
  const opened: string[] = []
  const slept: number[] = []
  const { secure, shell } = secureDeps(new BackendRegistry([]))
  const shellService = new QcaShellService({
    env: {}, keys, io, secure,
    openExternal: options.openExternal ?? ((url) => { opened.push(url) }),
    sleep: async (ms) => { slept.push(ms) },
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.streamConnectTimeoutMs !== undefined ? { streamConnectTimeoutMs: options.streamConnectTimeoutMs } : {}),
  })
  return { service: shellService, keys, io, opened, slept, secure, shell }
}

/** The catalog every session test needs first: one A2A template × one identity. GET only: POST /templates creates. */
function catalogRoute(call: Call): Response | undefined {
  if (call.method !== "GET") return undefined
  const path = call.url.pathname
  if (path === "/api/v1/forward/templates") return Response.json(page([templateRow()]))
  if (path === "/api/v1/forward/identities") return Response.json(page([identityRow()]))
  if (path === "/api/v1/forward/environments") return Response.json(page([environmentRow()]))
  return undefined
}

async function seeded(options: { io?: ReturnType<typeof memorySettingsIo>; keys?: MemoryKeys; route?: Route; streamConnectTimeoutMs?: number; now?: () => number; openExternal?: (url: string) => void | Promise<void> } = {}) {
  const built = service(options)
  const calls = wire(call => catalogRoute(call) ?? options.route?.(call))
  const view = await built.service.catalog({})
  const bot = view.bots[0]!
  return { ...built, calls, view, bot }
}

function workspaceCall(shell: QcaShellService, args: object, caller = "agent_one", backend = {} as AgentBackend) {
  const delivery = {
    callerAgentId: caller, operation: "start", deliveryId: "delivery", target: { region: "global" }, message: JSON.stringify(args),
  } as QcaOutboundDelivery
  return workspaceCommand(shell, backend, delivery, () => true)
}

test("workspace session ownership survives refresh and restart, never transferring to another caller or account", async () => {
  const { service: shell, keys, io, bot, calls, secure } = await seeded({ route: call => {
    if (call.url.pathname.endsWith("/sessions") && call.method === "GET") return Response.json(page([sessionRow(), sessionRow({ id: "sess_ui" })]))
    return Response.json(sessionRow())
  } })
  const create = { op: "create_session", botId: bot.id }
  await workspaceCall(shell, create)
  await workspaceCall(shell, { op: "status", sessionId: "sess_a" })
  await shell.sessions({ botId: bot.id })
  const restored = service({ keys, io }).service
  const expectedOwner = createHmac("sha256", PAT).update(JSON.stringify(["workspace", bot.id, "sess_a", "agent_one"])).digest("hex")
  expect(JSON.parse(io.read()!).sessions.sess_a.workspaceOwner).toBe(expectedOwner)
  expect(restored.workspaceSession("global", "sess_a", "agent_one")).toBe(true)
  keys.set("qoder-account-global", "different-test-pat")
  expect(restored.workspaceSession("global", "sess_a", "agent_one")).toBe(false)
  keys.set("qoder-account-global", PAT)
  expect(restored.workspaceSession("cn", "sess_a", "agent_one")).toBe(false)
  expect(restored.workspaceSession("global", "sess_ui", "agent_one")).toBe(false)
  const count = calls.length
  for (const op of ["send", "cancel", "status", "result", "files", "download"]) {
    await expect(workspaceCall(restored, { op, sessionId: "sess_a" }, "agent_two")).rejects.toThrow("permission_denied")
  }
  expect(calls.length).toBe(count)
  await expect(workspaceCall(restored, create, "agent_two")).rejects.toThrow("permission_denied")
  expect(io.read()).not.toContain("agent_one")
  expect(io.read()).not.toContain(PAT)
  await shell.connect({ region: "global" })
  expect(shell.workspaceGeneration("global")).toBe(0)
  await secure.submit(secure.view()!.requestId, { pat: "replacement-pat-for-test" })
  expect(shell.workspaceGeneration("global")).toBe(1)
  expect(shell.workspaceSession("global", "sess_a", "agent_one")).toBe(false)
  keys.set("qoder-account-global", PAT)
  expect(service({ keys, io }).service.workspaceSession("global", "sess_a", "agent_one")).toBe(false)
  await shell.disconnect({ region: "global" })
  expect(shell.workspaceGeneration("global")).toBe(2)
  expect(shell.workspaceGeneration("cn")).toBe(0)
})

test("workspace grants follow the effective PAT and block a bot POST if it changes during catalog", async () => {
  const { service: shell, keys, calls } = await seeded()
  const grant = shell.workspaceGrant("global", "agent_one")
  expect(grant).toBe(qcaApi("https://api.qoder.com", PAT).workspaceOwner("workspace", "0", "agent_one"))
  expect(shell.workspaceGrant("global", "agent_two")).not.toBe(grant)
  const pending = shell.createBot({ region: "global", identityId: "idn_a", environmentId: "env_a", name: "Test", purpose: "Testing", submission: "create" })
  keys.set("qoder-account-global", "another-test-pat")
  expect(shell.workspaceGrant("global", "agent_one")).not.toBe(grant)
  await expect(pending).rejects.toThrow("permission_denied")
  expect(calls.some(call => call.method === "POST")).toBe(false)
})

test("workspace generation prevents retrying a busy bot creation after disconnect even with the same PAT", async () => {
  const { service: shell, keys } = service()
  const calls = wire(async call => {
    if (call.method === "GET") return catalogRoute(call)
    await shell.disconnect({ region: "global" })
    keys.set("qoder-account-global", PAT)
    return new Response(null, { status: 503 })
  })
  await expect(shell.createBot({ region: "global", identityId: "idn_a", environmentId: "env_a", name: "Test", purpose: "Testing", submission: "create" })).rejects.toThrow("permission_denied")
  expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
})

test("workspace disconnect rejects an outstanding create receipt", async () => {
  const { service: shell, bot } = await seeded({ route: () => Response.json(sessionRow()) })
  const pending = shell.createSession({ botId: bot.id, submission: "create" }, "agent_one")
  await shell.disconnect({ region: "global" })
  await expect(pending).rejects.toThrow("permission_denied")
  expect(shell.workspaceSession("global", "sess_a", "agent_one")).toBe(false)
})

test("workspace files require matching identity and session, download without forwarding authorization and enforce byte counts", async () => {
  const file = { id: "file_a", filename: "report.txt", mime_type: "text/plain", size_bytes: 3, downloadable: true,
    identity_id: "idn_a", scope: { type: "session", id: "sess_a" }, metadata: { hidden: true } }
  let url = "https://bucket.oss-cn-hangzhou.aliyuncs.com/report?signature=test"
  let content = "abc"
  const { service: shell, calls } = await seeded({ route: call => {
    const path = call.url.pathname
    if (path.endsWith("/environments")) return Response.json(environmentRow())
    if (path.endsWith("/templates") || path.endsWith("/templates/tmpl_a")) return Response.json(templateRow())
    if (path.endsWith("/sessions") || path.endsWith("/sessions/sess_a")) return Response.json(sessionRow())
    if (path.endsWith("/events")) return Response.json(call.method === "POST" ? { data: [userEvent] } : page([userEvent, agentEvent, idleEvent]))
    if (call.url.pathname.endsWith("/files")) {
      if (call.url.searchParams.get("scope_id") !== "sess_a" || call.url.searchParams.get("identity_id") !== "idn_a") return undefined
      if (call.url.searchParams.get("page") === "next") return Response.json(page([file]))
      return Response.json(page([{ ...file, id: "file_b", scope: { type: "session", id: "sess_b" } },
        { ...file, id: "file_c", identity_id: "idn_b" }, { ...file, filename: "../bad" }], { has_more: true, next_page: "next" }))
    }
    if (call.url.href === `${GLOBAL}/files/file_a/content?identity_id=idn_a`) return Response.json({ url })
    if (call.url.href === url) return new Response(content)
  } })
  const command = async (args: object) => {
    const result = await workspaceCall(shell, args)
    if (!("text" in result)) throw Error("Expected a workspace response")
    return JSON.parse(result.text)
  }
  const catalog = await command({ op: "catalog" })
  const env = await command({ op: "create_environment", name: "Default environment" })
  const bot = await command({ op: "create_bot", name: "Support assistant", purpose: "Answer requests", identityId: catalog.identities[0].id, environmentId: env.id })
  const { id: sessionId } = await command({ op: "create_session", botId: bot.id })
  await command({ op: "send", sessionId, text: "Continue the analysis." })
  expect((await command({ op: "status", sessionId })).status).toBe("idle")
  expect((await command({ op: "result", sessionId })).events[0].text).toBe("Here is the analysis result.")
  const listed = await workspaceCall(shell, { op: "files", sessionId })
  expect("text" in listed && JSON.parse(listed.text)).toEqual([{ fileId: "file_a", name: "report.txt", mediaType: "text/plain", size: 3, downloadable: true }])
  const uploads: unknown[] = []
  const backend = { uploadFile: async (input: unknown) => { uploads.push(input); return { uploadId: "upload_a" } } } as unknown as AgentBackend
  const download = (fileId = "file_a") => workspaceCall(shell, { op: "download", sessionId, fileId }, "agent_one", backend)
  await expect(download("file_b")).rejects.toThrow("permission_denied")
  await expect(download("file_a/..")).rejects.toThrow("Invalid Qoder file id")
  expect(await download()).toEqual({ uploadId: "upload_a" })
  expect(uploads).toEqual([{ name: "report.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("abc") }])
  expect(calls.at(-1)!.headers.has("authorization")).toBe(false)
  expect(calls.at(-1)!.redirect).toBe("error")
  content = "abcd"
  await expect(download()).rejects.toThrow("download_failed")
  for (const unsafe of ["https://127.0.0.1/private", "https://files.qoder.com.example.org/file", "http://files.qoder.com/file"]) {
    url = unsafe
    await expect(download()).rejects.toThrow("unsafe_download_url")
    expect(calls.some(c => c.url.href === url)).toBe(false)
  }
  file.size_bytes = 20 * 1024 * 1024 + 1
  await expect(download()).rejects.toThrow("file_too_large")
  expect(calls.at(-1)!.url.pathname).toBe("/api/v1/forward/files")
  expect(uploads.length).toBe(1)
})

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close() },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })
}

const frame = (id: string, event: string, data: unknown) => `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** A stream that stays open until the adapter cancels it (unsubscribe/abort). */
const openStream = () => new Response(new ReadableStream<Uint8Array>({ start() { /* stays open */ } }), { status: 200, headers: { "content-type": "text/event-stream" } })

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw new Error(`timed out waiting for ${what}`)
}

// ---------------------------------------------------------------- catalog & bots

test("catalog pages templates with after_id, projects enabled template × identity into stable safe bot ids, and caches the mapping", async () => {
  const { service: shell, io } = service()
  const calls = wire(call => {
    const path = call.url.pathname
    if (path === "/api/v1/forward/templates") {
      expect(call.url.searchParams.get("limit")).toBe("100")
      const after = call.url.searchParams.get("after_id")
      if (after === null) return Response.json(page([
        templateRow(),
        templateRow({ id: "tmpl_off", name: "No A2A", a2a: { enabled: false } }),
        templateRow({ id: "tmpl_disabled", name: "Disabled", enabled: false }),
      ], { has_more: true, last_id: "tmpl_disabled" }))
      expect(after).toBe("tmpl_disabled")
      return Response.json(page([templateRow({ id: "tmpl_b", name: "Release helper", a2a: { enabled: true, description: "Prepares release notes" } })]))
    }
    if (path === "/api/v1/forward/identities") return Response.json(page([identityRow(), identityRow({ id: "idn_off", name: "Off", enabled: false })]))
    if (path === "/api/v1/forward/environments") return Response.json(page([environmentRow()]))
    return undefined
  })
  const view = await shell.catalog({})
  expect(view.region).toBe("global")
  expect(view.bots.map(bot => bot.templateId)).toEqual(["tmpl_a", "tmpl_b"])
  expect(view.bots.every(bot => bot.identityId === "idn_a" && bot.region === "global")).toBe(true)
  expect(view.bots[0]!.name).toBe("Support assistant")
  expect(view.bots[0]!.description).toBe("Handles customer support requests")
  for (const bot of view.bots) expect(OPAQUE_ID.test(bot.id)).toBe(true)
  expect(view.identities).toEqual([{ id: "idn_a", name: "Team identity" }])
  expect(view.environments).toEqual([{ id: "env_a", name: "Default environment" }])
  // Ids are stable across reads and survive a restart through qca-shell.json.
  const again = await shell.catalog({})
  expect(again.bots.map(bot => bot.id)).toEqual(view.bots.map(bot => bot.id))
  const stored = JSON.parse(io.read()!) as { bots: Record<string, { templateId: string }> }
  expect(stored.bots[view.bots[0]!.id]!.templateId).toBe("tmpl_a")
  // Every call carries the bearer; nothing typed crosses back out.
  for (const call of calls) expect(call.headers.get("authorization")).toBe(`Bearer ${PAT}`)
  const serialized = JSON.stringify(view)
  expect(serialized).not.toContain(PAT)
  expect(serialized).not.toContain("api.qoder.com")
})

test("creating a cloud environment uses fixed Qoder config and safely retries the same submission", async () => {
  const { service: shell, slept } = service()
  let attempts = 0
  const calls = wire(({ method, url }) => {
    if (method === "POST" && url.href === GLOBAL + "/environments") {
      if (attempts++ === 0) return new Response(null, { status: 503 })
      return Response.json(environmentRow({ config: { setup_script: "private upstream contents" } }), { status: 201 })
    }
  })
  const input = { region: "global" as const, name: "Default environment", git: false, cursorOrigin: false, submission: "create-env-1" }
  await expect(shell.createEnvironment(input)).resolves.toEqual({ id: "env_a", name: input.name })
  await shell.createEnvironment({ ...input, git: true, submission: "create-env-2" })
  await shell.createEnvironment({ ...input, cursorOrigin: true, submission: "create-env-3" })

  expect(slept).toEqual([1000])
  expect(calls.map(call => call.headers.get("idempotency-key"))).toEqual([
    "flybots-create-env-1", "flybots-create-env-1", "flybots-create-env-2", "flybots-create-env-3",
  ])
  expect(calls[0]?.body).toEqual({ name: input.name, config: { type: "cloud" } })
  expect(calls[1]?.body).toEqual(calls[0]?.body)
  expect(calls[2]?.body).toEqual({ name: input.name, config: { type: "cloud", packages: { apt: ["git"] } } })
  expect(calls[3]?.body).toEqual({ name: input.name, config: {
    type: "cloud",
    packages: { apt: ["git", "curl", "ca-certificates"] },
    setup_script: expect.stringContaining("https://downloads.cursor.com/origin/install.sh"),
  } })
})

test("createBot creates a model-auto template with an A2A card, then reads it back before projecting the bot", async () => {
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/templates") return Response.json({ id: "tmpl_new", type: "template", name: "Risk helper" })
      if (call.url.pathname === "/api/v1/forward/templates/tmpl_new") return Response.json(templateRow({ id: "tmpl_new", name: "Risk helper", a2a: { enabled: true, description: "Finds risks in weekly reports" } }))
      return undefined
    },
  })
  const created = await shell.createBot({ region: "global", name: "Risk helper", purpose: "Finds risks in weekly reports", identityId: "idn_a", environmentId: "env_a", submission: "create-bot-1" })
  expect(created.templateId).toBe("tmpl_new")
  expect(created.identityId).toBe("idn_a")
  expect(created.name).toBe("Risk helper")
  expect(OPAQUE_ID.test(created.id)).toBe(true)
  expect(created.id).not.toBe(bot.id)
})

test("createBot posts the documented body with the submission idempotency key and refuses a read-back without A2A", async () => {
  const { service: shell, calls } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/templates") {
        expect(call.headers.get("idempotency-key")).toBe("flybots-create-bot-2")
        expect(call.body).toEqual({
          name: "Risk helper", environment_id: "env_a", model: "auto", system: expect.stringContaining("Flybots"),
          a2a: { enabled: true, description: "Finds risks", skills: [{ id: "primary", name: "Risk helper", description: "Finds risks" }] },
        })
        return Response.json({ id: "tmpl_new", type: "template", name: "Risk helper" })
      }
      if (call.url.pathname === "/api/v1/forward/templates/tmpl_new") return Response.json(templateRow({ id: "tmpl_new", name: "Risk helper", a2a: { enabled: false } }))
      return undefined
    },
  })
  await expect(shell.createBot({ region: "global", name: "Risk helper", purpose: "Finds risks", identityId: "idn_a", environmentId: "env_a", submission: "create-bot-2" }))
    .rejects.toThrow("A2A")
  const readBack = calls.find(call => call.url.pathname === "/api/v1/forward/templates/tmpl_new")
  expect(readBack?.method).toBe("GET")
  // An identity outside the catalog is refused before anything is created.
  const posts = calls.filter(call => call.method === "POST").length
  await expect(shell.createBot({ region: "global", name: "X", purpose: "Y", identityId: "idn_missing", environmentId: "env_a", submission: "create-bot-3" }))
    .rejects.toThrow("identity")
  expect(calls.filter(call => call.method === "POST").length).toBe(posts)
})

test("New Bot uses the region's model catalog and verifies the selected starting model and effort", async () => {
  let model = { id: "ultimate", effort: "high" }
  const { service: shell, calls } = await seeded({
    route: call => {
      if (call.url.pathname === "/api/v1/forward/models") {
        return Response.json(page([{ id: "ultimate", display_name: "Ultimate", is_enabled: true, efforts: ["high"] }]))
      }
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/templates") {
        expect(call.body?.model).toEqual({ id: "ultimate", effort: "high" })
        return Response.json({ id: "tmpl_new", type: "template" })
      }
      if (call.url.pathname === "/api/v1/forward/templates/tmpl_new") {
        return Response.json(templateRow({ id: "tmpl_new", model }))
      }
      return undefined
    },
  })
  await expect(shell.botModels("global")).resolves.toEqual([{ id: "ultimate", name: "Ultimate", efforts: [{ id: "high", name: "high" }] }])
  const input = { region: "global" as const, name: "Risk helper", purpose: "Finds risks", identityId: "idn_a", environmentId: "env_a", submission: "create-model-1" }
  await expect(shell.createBot({ ...input, startingModel: { model: "ultimate", effort: "low" } })).rejects.toThrow("unavailable")
  expect(calls.filter(call => call.method === "POST")).toHaveLength(0)
  await expect(shell.createBot({ ...input, startingModel: { model: "ultimate", effort: "high" } })).resolves.toMatchObject({ templateId: "tmpl_new" })
  model = { id: "ultimate", effort: "medium" }
  await expect(shell.createBot({ ...input, startingModel: { model: "ultimate", effort: "high" } })).rejects.toThrow("did not confirm its starting model")
})

// ---------------------------------------------------------------- sessions

test("createSession posts identity/template, verifies the read-back and persists the session summary", async () => {
  const { service: shell, bot, io, calls } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") {
        expect(call.headers.get("idempotency-key")).toBe("flybots-new-session-1")
        expect(call.body).toEqual({ identity_id: "idn_a", template_id: "tmpl_a", title: "Weekly risks" })
        return Response.json(sessionRow({ title: "Weekly risks" }))
      }
      return undefined
    },
  })
  const session = await shell.createSession({ botId: bot.id, title: "Weekly risks", submission: "new-session-1" })
  expect(session).toMatchObject({ id: "sess_a", botId: bot.id, title: "Weekly risks", status: "idle", updatedAt: Date.parse("2026-06-22T11:00:00Z") })
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { botId: string }> }
  expect(stored.sessions.sess_a!.botId).toBe(bot.id)
  expect(JSON.stringify(session)).not.toContain("api.qoder.com")
  expect(calls.every(call => call.headers.get("authorization") === `Bearer ${PAT}`)).toBe(true)
})

test("a session model override uses the catalog and changes only the create request", async () => {
  const { service: shell, bot, calls } = await seeded({
    route: call => {
      if (call.method === "GET" && call.url.pathname.endsWith("/models")) {
        return Response.json(page([{ id: "ultimate", display_name: "Ultimate", efforts: ["high"] }]))
      }
      if (call.method === "POST" && call.url.pathname.endsWith("/sessions")) return Response.json(sessionRow())
      return undefined
    },
  })
  expect(await shell.sessionModels(bot.id)).toEqual([{ id: "ultimate", name: "Ultimate", efforts: [{ id: "high", name: "high" }] }])
  await expect(shell.createSession({
    botId: bot.id, submission: "invalid-effort", modelOverride: { model: "ultimate", effort: "low" },
  })).rejects.toThrow("reasoning")
  expect(calls.filter(call => call.method === "POST")).toHaveLength(0)
  await shell.createSession({ botId: bot.id, submission: "model-override", modelOverride: { model: "ultimate", effort: "high" } })
  expect(calls.filter(call => call.method === "POST").map(call => call.body)).toEqual([
    { identity_id: "idn_a", template_id: "tmpl_a", config: { model: { id: "ultimate", effort: "high" } } },
  ])
})

test("reported session model overrides survive sparse rows and restart without exposing config", async () => {
  let report = "object"
  const { service: shell, bot, io } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname.endsWith("/sessions")) {
        return Response.json(sessionRow({ config: {
          model: { id: "model-a", effort: "high", context_window: 200000, extra: PAT },
          environment_variables: { SECRET: PAT },
        } }))
      }
      if (call.method === "GET" && call.url.pathname.endsWith("/sessions/sess_a")) {
        return Response.json(sessionRow(report === "string" ? { config: { model: "model-b" } } : {}))
      }
      if (call.method === "GET" && call.url.pathname.endsWith("/sessions")) {
        return Response.json(page([
          sessionRow(),
          sessionRow({ id: "sess_b", config: { model: { id: "https://invalid.example", effort: PAT } } }),
        ]))
      }
      return undefined
    },
  })
  const result = await shell.createSession({ botId: bot.id, submission: "reported-session" })
  expect(result.modelOverride).toEqual({ model: "model-a", effort: "high" })
  const rows = await shell.sessions({ botId: bot.id })
  expect(rows[0]?.modelOverride).toEqual(result.modelOverride)
  expect(rows[1]?.modelOverride).toBeUndefined()
  expect(io.read()).not.toContain(PAT)
  expect(io.read()).not.toContain("context_window")
  const restarted = service({ io }).service
  expect((await restarted.session({ sessionId: result.id })).modelOverride).toEqual(result.modelOverride)
  report = "string"
  expect((await restarted.session({ sessionId: result.id })).modelOverride).toEqual({ model: "model-b" })
})

test("createSession refuses a response for another identity or template", async () => {
  const { service: shell, bot } = await seeded({
    route: call => call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions"
      ? Response.json(sessionRow({ identity_id: "idn_other" })) : undefined,
  })
  await expect(shell.createSession({ botId: bot.id, submission: "new-session-2" })).rejects.toThrow("unexpected")
})

test("sessions lists by template and identity with cursor pagination; session gets one and maps the cached bot", async () => {
  const { service: shell, bot, calls } = await seeded({
    route: call => {
      const path = call.url.pathname
      if (path === "/api/v1/forward/sessions" && call.method === "GET") {
        expect(call.url.searchParams.get("template_id")).toBe("tmpl_a")
        expect(call.url.searchParams.get("identity_ids")).toBe("idn_a")
        expect(call.url.searchParams.get("order")).toBe("desc")
        const after = call.url.searchParams.get("after_id")
        if (after === null) return Response.json(page([sessionRow()], { has_more: true, last_id: "sess_a" }))
        expect(after).toBe("sess_a")
        return Response.json(page([sessionRow({ id: "sess_b", status: "running", title: "Second" })]))
      }
      if (path === "/api/v1/forward/sessions/sess_b") return Response.json(sessionRow({ id: "sess_b", status: "running" }))
      return undefined
    },
  })
  const sessions = await shell.sessions({ botId: bot.id })
  expect(sessions.map(row => row.id)).toEqual(["sess_a", "sess_b"])
  expect(sessions[1]).toMatchObject({ botId: bot.id, status: "running", outcome: "running" })
  const one = await shell.session({ sessionId: "sess_b" })
  expect(one).toMatchObject({ id: "sess_b", botId: bot.id, status: "running" })
  expect(calls.some(call => call.url.pathname === "/api/v1/forward/sessions/sess_b")).toBe(true)
  await expect(shell.sessions({ botId: "qca-unknown" })).rejects.toThrow()
})

test("history reads one ascending page after the cursor, normalizes events and persists the durable cursor and preview", async () => {
  const { service: shell, bot, io, calls } = await seeded({
    route: call => {
      const path = call.url.pathname
      if (path === "/api/v1/forward/sessions" && call.method === "POST") return Response.json(sessionRow())
      if (path === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        expect(call.url.searchParams.get("order")).toBe("asc")
        expect(call.url.searchParams.get("limit")).toBe("100")
        expect(call.url.searchParams.get("include_thinking")).toBe("false")
        const after = call.url.searchParams.get("after_id")
        if (after === null) return Response.json(page([userEvent, agentEvent, idleEvent], { has_more: true }))
        expect(after).toBe("evt_i1")
        return Response.json(page([]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "hist-session-1" })
  const first = await shell.history({ sessionId: "sess_a" })
  expect(first.sessionId).toBe("sess_a")
  expect(first.events.map(event => event.id)).toEqual(["evt_u1", "evt_a1", "evt_i1"])
  expect(first.events[1]!.text).toBe("Here is the analysis result.")
  expect(first.lastEventId).toBe("evt_i1")
  expect(first.hasMore).toBe(true)
  const second = await shell.history({ sessionId: "sess_a", after: "evt_i1" })
  expect(second.events).toEqual([])
  expect(second.lastEventId).toBeUndefined()
  expect(second.hasMore).toBe(false)
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { cursor?: string; preview: string; outcome: string }> }
  expect(stored.sessions.sess_a!.cursor).toBe("evt_i1")
  expect(stored.sessions.sess_a!.preview).toBe("Here is the analysis result.")
  expect(stored.sessions.sess_a!.outcome).toBe("complete")
  expect(calls.some(call => call.url.searchParams.get("after_id") === "evt_i1")).toBe(true)
})

// ---------------------------------------------------------------- send / confirm / cancel

test("send retries a 503 session_materialization_busy after Retry-After with the SAME body and idempotency key", async () => {
  let posts = 0
  const { service: shell, bot, slept } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events") {
        posts++
        expect(call.headers.get("idempotency-key")).toBe("flybots-send-1")
        expect(call.body).toEqual({ events: [{ type: "user.message", content: [{ type: "text", text: "Continue the analysis." }] }] })
        if (posts === 1) return Response.json(errorBody("api_error", "session_materialization_busy", "Session configuration is refreshing."), { status: 503, headers: { "retry-after": "1" } })
        return Response.json({ data: [userEvent] })
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "send-session-1" })
  const session = await shell.send({ sessionId: "sess_a", text: "Continue the analysis.", submission: "send-1" })
  expect(posts).toBe(2)
  expect(slept).toContain(1000)
  expect(session.outcome).toBe("running")
})

test("send gives up after bounded 503 retries with a stated reason, never minting a new key", async () => {
  const keys: string[] = []
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events") {
        keys.push(call.headers.get("idempotency-key")!)
        return Response.json(errorBody("api_error", "session_materialization_busy", "Busy."), { status: 503, headers: { "retry-after": "1" } })
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "busy-session-1" })
  const failure = await shell.send({ sessionId: "sess_a", text: "hi", submission: "send-busy" }).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(AgentApiError)
  expect((failure as AgentApiError).code).toBe("qca_busy")
  expect(keys.length).toBeGreaterThan(1)
  expect(new Set(keys).size).toBe(1)
})

test("a 409 active turn refreshes the session state and reports turn_active; the draft stays with the caller", async () => {
  const { service: shell, bot, io } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events") {
        return Response.json(errorBody("invalid_request_error", undefined, "The current Session is processing a Turn and cannot start a new Turn yet."), { status: 409 })
      }
      if (call.method === "GET" && call.url.pathname === "/api/v1/forward/sessions/sess_a") return Response.json(sessionRow({ status: "running" }))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "conflict-session-1" })
  const failure = await shell.send({ sessionId: "sess_a", text: "keep me as draft", submission: "send-409" }).catch((error: unknown) => error)
  expect((failure as AgentApiError).code).toBe("turn_active")
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { status: string; outcome: string }> }
  expect(stored.sessions.sess_a!.status).toBe("running")
  expect(stored.sessions.sess_a!.outcome).toBe("running")
})

test("409 identity_disabled and session_archived keep their documented codes", async () => {
  let code = "identity_disabled"
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events") {
        return Response.json(errorBody(code === "identity_disabled" ? "conflict_error" : "invalid_request_error", code, "Refused."), { status: 409 })
      }
      if (call.method === "GET" && call.url.pathname === "/api/v1/forward/sessions/sess_a") return Response.json(sessionRow())
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "codes-session-1" })
  expect(((await shell.send({ sessionId: "sess_a", text: "x", submission: "send-idn" }).catch((e: unknown) => e)) as AgentApiError).code).toBe("identity_disabled")
  code = "session_archived"
  expect(((await shell.send({ sessionId: "sess_a", text: "x", submission: "send-arch" }).catch((e: unknown) => e)) as AgentApiError).code).toBe("session_archived")
})

test("confirm submits allow/deny against the real tool-use id; cancel targets the turn and reports canceling", async () => {
  const bodies: unknown[] = []
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow({ status: "running" }))
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events") {
        bodies.push(call.body)
        expect(call.headers.get("idempotency-key")).toMatch(/^flybots-confirm-/)
        return Response.json({ data: [{ id: "evt_c1", type: "user.tool_confirmation", session_id: "sess_a", tool_use_id: "evt_t1", result: (call.body as { events: { result: string }[] }).events[0]!.result, processed_at: "2026-06-22T11:01:00Z" }] })
      }
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/cancel") {
        expect(call.headers.get("idempotency-key")).toBe("flybots-cancel-1")
        return Response.json({ id: "sess_a", type: "session", status: "canceling" }, { status: 202 })
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "confirm-session-1" })
  await shell.confirm({ sessionId: "sess_a", toolUseId: "evt_t1", decision: "allow", submission: "confirm-allow-1" })
  await shell.confirm({ sessionId: "sess_a", toolUseId: "evt_t1", decision: "deny", submission: "confirm-deny-1" })
  expect(bodies).toEqual([
    { events: [{ type: "user.tool_confirmation", tool_use_id: "evt_t1", result: "allow" }] },
    { events: [{ type: "user.tool_confirmation", tool_use_id: "evt_t1", result: "deny" }] },
  ])
  const cancelled = await shell.cancel({ sessionId: "sess_a", submission: "cancel-1" })
  expect(cancelled.status).toBe("canceling")
})

// ---------------------------------------------------------------- SSE

test("attach streams with the documented query and Last-Event-ID, assembles chunk-split frames, and keeps one stream per session", async () => {
  const delta1 = { id: "evt_a2", type: "event_delta", session_id: "sess_a", event_id: "evt_a2", delta: { type: "content_delta", index: 0, content: { type: "text", text: "Here" } } }
  const delta2 = { id: "evt_a2", type: "event_delta", session_id: "sess_a", event_id: "evt_a2", delta: { type: "content_delta", index: 0, content: { type: "text", text: " is the result." } } }
  const final = { id: "evt_a2", type: "agent.message", session_id: "sess_a", content: [{ type: "text", text: "Here is the result." }], processed_at: "2026-06-22T11:02:00Z" }
  const idle2 = { id: "evt_i2", type: "session.status_idle", session_id: "sess_a", stop_reason: { type: "end_turn" }, processed_at: "2026-06-22T11:02:01Z" }
  const whole = frame("evt_a2", "event_delta", delta1) + frame("evt_a2", "event_delta", delta2) + frame("evt_a2", "agent.message", final) + frame("evt_i2", "session.status_idle", idle2)
  let streams = 0
  const { service: shell, bot, io } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        expect(call.url.searchParams.getAll("event_deltas[]")).toEqual(["agent.message"])
        expect(call.url.searchParams.get("include_thinking")).toBe("false")
        expect(call.headers.get("accept")).toBe("text/event-stream")
        if (streams > 1) return openStream()
        expect(call.headers.get("last-event-id")).toBe("evt_i1")
        // Split mid-frame and mid-UTF-8 to exercise the vendored parser.
        const bytes = new TextEncoder().encode(whole)
        const cut = whole.indexOf("Here") + 2
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, cut))
            controller.enqueue(bytes.slice(cut))
            controller.close()
          },
        }), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "sse-session-1" })
  const events: { id: string; delta?: { eventId: string; text: string } }[] = []
  const unsubscribe = shell.attach("sess_a", "evt_i1", event => events.push(event))
  await until(() => events.some(event => event.id === "evt_i2"), "the idle frame")
  expect(events.filter(event => event.delta).map(event => event.delta!.text)).toEqual(["Here", " is the result."])
  expect(events.find(event => event.id === "evt_a2" && !event.delta)).toBeDefined()
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { cursor?: string }> }
  expect(stored.sessions.sess_a!.cursor).toBe("evt_i2")
  // A second attach replaces the first: still exactly one live stream per session.
  const second: unknown[] = []
  const unsubscribe2 = shell.attach("sess_a", "evt_i2", event => second.push(event))
  unsubscribe() // the stale unsubscribe must be safe after replacement
  await until(() => streams >= 2, "the replacement stream")
  unsubscribe2()
  unsubscribe2() // idempotent
})

test("reconnect rebuilds history from the durable cursor FIRST, then resumes with Last-Event-ID; old deltas are never re-fed", async () => {
  const delta = { id: "evt_a2", type: "event_delta", session_id: "sess_a", event_id: "evt_a2", delta: { type: "content_delta", index: 0, content: { type: "text", text: "Partial" } } }
  const final = { id: "evt_a2", type: "agent.message", session_id: "sess_a", content: [{ type: "text", text: "Partial answer, complete." }], processed_at: "2026-06-22T11:03:00Z" }
  const order: string[] = []
  let streams = 0
  const secondOpen = Promise.withResolvers<void>()
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        order.push(`stream:${call.headers.get("last-event-id") ?? "-"}`)
        if (streams === 1) return sse([frame("evt_a2", "event_delta", delta)]) // drops mid-message
        secondOpen.resolve()
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        order.push(`history:${call.url.searchParams.get("after_id") ?? "-"}`)
        return Response.json(page([final]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "recon-session-1" })
  const events: { id: string; type: string; delta?: unknown }[] = []
  const unsubscribe = shell.attach("sess_a", "evt_i1", event => events.push(event))
  await secondOpen.promise
  await until(() => streams >= 2, "reconnect")
  unsubscribe()
  // History (from the durable cursor evt_i1) came before the second stream open.
  expect(order).toEqual(["stream:evt_i1", "history:evt_i1", "stream:evt_a2"])
  // The complete event arrived once via history; the old delta was not replayed.
  expect(events.filter(event => event.delta)).toHaveLength(1)
  expect(events.filter(event => event.id === "evt_a2" && event.type === "agent.message")).toHaveLength(1)
})

test("an expired stream cursor rebuilds history and reconnects — never reported as a deleted session", async () => {
  let streams = 0
  const rebuilt = Promise.withResolvers<void>()
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        if (streams === 1) return Response.json(errorBody("not_found_error", "event_cursor_not_found", "Event 'evt_old' was not found."), { status: 404 })
        rebuilt.resolve()
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([agentEvent, idleEvent]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "cursor-session-1" })
  const events: { id: string }[] = []
  const unsubscribe = shell.attach("sess_a", "evt_old", event => events.push(event))
  await rebuilt.promise
  unsubscribe()
  expect(events.map(event => event.id)).toEqual(["evt_a1", "evt_i1"])
  expect(streams).toBe(2)
})

test("a 401 stops the stream without retrying and credentialState reports invalid until reconnect", async () => {
  let streams = 0
  const { service: shell, bot, keys, secure } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return Response.json(errorBody("authentication_error", undefined, "The PAT is invalid or expired."), { status: 401 })
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "auth-session-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  await until(() => streams === 1, "the refused stream")
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(streams).toBe(1) // no retry loop with an invalid PAT
  expect(await shell.credentialState({ region: "global" })).toMatchObject({ region: "global", state: "invalid" })
  unsubscribe()
  // Reconnecting through the secure window clears the invalid mark.
  await shell.connect({ region: "global" })
  const request = secure.view()!
  await secure.submit(request.requestId, { pat: PAT })
  expect(keys.get("qoder-account-global")).toBe(PAT)
  expect(await shell.credentialState({ region: "global" })).toMatchObject({ state: "connected" })
})

// ---------------------------------------------------------------- recovery bounds (review fixes A–D)

test("an expired cursor with empty history resets the position, backs off, and ends in a plain tail — never a tight loop", async () => {
  let streams = 0
  let historyCalls = 0
  const tailHeaders: (string | null)[] = []
  const { service: shell, bot, slept } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        const last = call.headers.get("last-event-id")
        tailHeaders.push(last)
        if (last !== null) return Response.json(errorBody("not_found_error", "event_cursor_not_found", "Event 'evt_old' was not found."), { status: 404 })
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        historyCalls++
        if (call.url.searchParams.get("after_id") === "evt_old") return Response.json(errorBody("not_found_error", "event_cursor_not_found", "Event 'evt_old' was not found."), { status: 404 })
        return Response.json(page([]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "expired-empty-1" })
  const unsubscribe = shell.attach("sess_a", "evt_old", () => undefined)
  try {
    await until(() => tailHeaders.includes(null), "the recovery tail without Last-Event-ID")
    expect(streams).toBe(2)
    expect(tailHeaders).toEqual(["evt_old", null]) // the recovery tail carries no expired Last-Event-ID
    expect(slept.length).toBeGreaterThan(0) // backoff happened: this is not a tight loop
    expect(historyCalls).toBeLessThanOrEqual(4) // rebuild + gap read, not unbounded paging
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBe(2) // the tail is terminal while it stays open
  } finally { unsubscribe() }
})

test("a server that keeps expiring the cursor cannot spin past the bounded stream retries", async () => {
  let streams = 0
  const { service: shell, bot, slept } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return Response.json(errorBody("not_found_error", "event_cursor_not_found", "Expired."), { status: 404 })
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "expired-always-1" })
  const unsubscribe = shell.attach("sess_a", "evt_old", () => undefined)
  try {
    await until(() => streams >= 7, "the bounded retries to run out")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBe(7) // MAX_STREAM_RETRIES (6) reconnects after the first open, then stop
    expect(slept.length).toBeGreaterThanOrEqual(6) // every recovery path paid its backoff
  } finally { unsubscribe() }
})

test("a cached complete outcome, preview and cursor survive an empty incremental history after a restart", async () => {
  const io = memorySettingsIo()
  const first = await seeded({
    io,
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        return call.url.searchParams.get("after_id") === null
          ? Response.json(page([userEvent, agentEvent, idleEvent]))
          : Response.json(page([]))
      }
      return undefined
    },
  })
  await first.service.createSession({ botId: first.bot.id, submission: "restart-complete-1" })
  await first.service.history({ sessionId: "sess_a" })
  restoreFetch?.(); restoreFetch = null
  // A fresh process (or an evicted projection): the incremental page is empty.
  const second = service({ io })
  wire(call => call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET"
    ? Response.json(page([])) : undefined)
  const incremental = await second.service.history({ sessionId: "sess_a", after: "evt_i1" })
  expect(incremental.events).toEqual([])
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { outcome: string; preview: string; cursor?: string }> }
  expect(stored.sessions.sess_a!.outcome).toBe("complete") // never demoted to unknown by an empty page
  expect(stored.sessions.sess_a!.preview).toBe("Here is the analysis result.")
  expect(stored.sessions.sess_a!.cursor).toBe("evt_i1")
})

test("a failed initial history read joins bounded retry instead of leaving a zombie stream", async () => {
  let streams = 0
  let historyCalls = 0
  const { service: shell, bot, slept } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        historyCalls++
        if (historyCalls <= 2) return Response.json(errorBody("api_error", undefined, "Upstream hiccup."), { status: 500 })
        return Response.json(page([agentEvent, idleEvent]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "initial-history-1" })
  const events: { id: string }[] = []
  const unsubscribe = shell.attach("sess_a", undefined, event => events.push(event))
  try {
    await until(() => streams >= 1, "the stream to open after history recovers")
    expect(historyCalls).toBeGreaterThanOrEqual(3) // the failed read was retried, not abandoned
    expect(slept.length).toBeGreaterThanOrEqual(1)
    expect(events.map(event => event.id)).toEqual(["evt_a1", "evt_i1"])
  } finally { unsubscribe() }
})

test("a fatal initial history failure stops the stream; a persistently refused stream stops after bounded retries", async () => {
  let streams = 0
  let historyCalls = 0
  const fatal = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") { streams++; return openStream() }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        historyCalls++
        return Response.json(errorBody("not_found_error", undefined, "No such session."), { status: 404 })
      }
      return undefined
    },
  })
  await fatal.service.createSession({ botId: fatal.bot.id, submission: "initial-fatal-1" })
  const unsubscribe = fatal.service.attach("sess_a", undefined, () => undefined)
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(historyCalls).toBe(1) // not_found is terminal: no retry spin
  expect(streams).toBe(0)
  unsubscribe()
  restoreFetch?.(); restoreFetch = null

  let refused = 0
  const bounded = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        refused++
        return Response.json(errorBody("api_error", undefined, "Down."), { status: 500 })
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await bounded.service.createSession({ botId: bounded.bot.id, submission: "initial-bounded-1" })
  const unsubscribe2 = bounded.service.attach("sess_a", "evt_i1", () => undefined)
  try {
    await until(() => refused >= 7, "the bounded retries to run out")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(refused).toBe(7)
    expect(bounded.slept.length).toBe(6)
  } finally { unsubscribe2() }
})

test("a malformed history lastId never becomes the durable cursor, and has_more cannot spin paging", async () => {
  let historyCalls = 0
  const { service: shell, bot, io } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        historyCalls++
        return Response.json(page([agentEvent, { ...idleEvent, id: "not an event id" }], { has_more: true }))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "malformed-lastid-1" })
  const read = await shell.history({ sessionId: "sess_a" })
  expect(read.events.map(event => event.id)).toEqual(["evt_a1", "not an event id"]) // envelopes still deliver
  expect(read.lastEventId).toBeUndefined() // the malformed id is never offered as a cursor
  expect(read.hasMore).toBe(true)
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, { cursor?: string }> }
  expect(stored.sessions.sess_a!.cursor).toBeUndefined()
  expect(historyCalls).toBe(1) // has_more with no usable lastId stops paging instead of looping
})

test("a malformed cached cursor is dropped on load: attach tails without a poisoned Last-Event-ID", async () => {
  const io = memorySettingsIo(JSON.stringify({
    version: 1,
    bots: { "qca-x": { region: "global", templateId: "tmpl_a", identityId: "idn_a", name: "Support", description: "", accent: "#e8590c" } },
    sessions: { sess_a: { botId: "qca-x", title: "", status: "idle", updatedAt: 0, preview: "", outcome: "unknown", cursor: "not-an-event" } },
  }))
  const built = service({ io })
  let streams = 0
  const headers: (string | null)[] = []
  wire(call => {
    if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
      streams++
      headers.push(call.headers.get("last-event-id"))
      return openStream()
    }
    if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
      expect(call.url.searchParams.get("after_id")).toBeNull()
      return Response.json(page([]))
    }
    return undefined
  })
  const unsubscribe = built.service.attach("sess_a", undefined, () => undefined)
  try {
    await until(() => streams >= 1, "the tail to open")
    expect(headers).toEqual([null])
  } finally { unsubscribe() }
})

test("malformed SSE frame ids never poison the resume cursor", async () => {
  let streams = 0
  const historyAfters: (string | null)[] = []
  const streamHeaders: (string | null)[] = []
  const { service: shell, bot } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        streamHeaders.push(call.headers.get("last-event-id"))
        if (streams === 1) return sse([frame("bad id", "agent.message", { ...agentEvent, id: "bad id" })]) // drops after a malformed frame
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        historyAfters.push(call.url.searchParams.get("after_id"))
        return Response.json(page([]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "malformed-frame-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  try {
    await until(() => streams >= 2, "the reconnect after the malformed frame")
    expect(historyAfters).toEqual(["evt_i1"]) // the durable cursor never regressed to the malformed id
    expect(streamHeaders).toEqual(["evt_i1", "evt_i1"])
  } finally { unsubscribe() }
})

test("stalled stream headers time out at connect and recover through bounded retry", async () => {
  let streams = 0
  const { service: shell, bot, slept } = await seeded({
    streamConnectTimeoutMs: 20,
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        if (streams === 1) {
          // Headers never arrive; only the connect-phase abort can end this wait.
          return new Promise<Response>((_resolve, reject) => {
            call.signal!.addEventListener("abort", () => reject(call.signal!.reason))
          })
        }
        return openStream()
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "stalled-connect-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  try {
    await until(() => streams >= 2, "the reconnect after the stalled connect")
    expect(streams).toBe(2)
    expect(slept.length).toBeGreaterThanOrEqual(1) // the timeout joined the bounded backoff path
  } finally { unsubscribe() }
})

test("an established stream outlives the connect timeout: late frames still arrive on the same stream", async () => {
  let streams = 0
  const idle2 = { id: "evt_i2", type: "session.status_idle", session_id: "sess_a", stop_reason: { type: "end_turn" }, processed_at: "2026-06-22T11:02:01Z" }
  const { service: shell, bot } = await seeded({
    streamConnectTimeoutMs: 20,
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            setTimeout(() => { controller.enqueue(new TextEncoder().encode(frame("evt_i2", "session.status_idle", idle2))) }, 60)
          },
        }), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "long-stream-1" })
  const events: { id: string }[] = []
  const unsubscribe = shell.attach("sess_a", "evt_i1", event => events.push(event))
  try {
    await until(() => events.some(event => event.id === "evt_i2"), "the late frame past the connect timeout")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBe(1) // no reconnect: the connect timeout never cuts an established stream
  } finally { unsubscribe() }
})

// ---------------------------------------------------------------- credentials & notifications

test("connect opens the existing secure Qoder window and the official token page; disconnect removes the region key", async () => {
  const { service: shell, keys, opened, secure, shell: secureShell } = service()
  wire(call => catalogRoute(call))
  expect(await shell.credentialState({ region: "cn" })).toMatchObject({ region: "cn", state: "missing" })
  const state = await shell.connect({ region: "cn" })
  expect(state.region).toBe("cn")
  expect(opened).toEqual(["https://qoder.cn/account/integrations"])
  const request = secure.view()!
  expect(request.purpose).toBe("qoder_pat")
  await secure.submit(request.requestId, { pat: PAT })
  expect(keys.get("qoder-account-cn")).toBe(PAT)
  expect(await shell.credentialState({ region: "cn" })).toMatchObject({ state: "connected" })
  expect(JSON.stringify([state, request, secureShell.ended])).not.toContain(PAT)
  expect(await shell.disconnect({ region: "cn" })).toMatchObject({ region: "cn", state: "missing" })
  expect(keys.has("qoder-account-cn")).toBe(false)
})

test("notification registration is honestly unavailable on desktop and never fakes success", async () => {
  const { service: shell } = service()
  const calls = wire(() => undefined)
  for (const state of [await shell.notificationState(), await shell.registerNotifications(), await shell.unregisterNotifications()]) {
    expect(state.state).toBe("unavailable")
    expect(typeof state.detail).toBe("string")
  }
  expect(calls).toHaveLength(0)
})

test("the qca-shell.json cache survives restarts: a cached session resolves its bot and region without a new catalog", async () => {
  const io = memorySettingsIo()
  const first = await seeded({
    io,
    route: call => call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions" ? Response.json(sessionRow()) : undefined,
  })
  await first.service.createSession({ botId: first.bot.id, submission: "restart-session-1" })
  restoreFetch?.(); restoreFetch = null
  // A fresh process: same file, no catalog call before reading the session.
  const second = service({ io })
  const calls = wire(call => {
    if (call.url.pathname === "/api/v1/forward/sessions/sess_a") return Response.json(sessionRow({ status: "running" }))
    return undefined
  })
  const session = await second.service.session({ sessionId: "sess_a" })
  expect(session).toMatchObject({ id: "sess_a", botId: first.bot.id, status: "running" })
  expect(calls.every(call => !call.url.pathname.endsWith("/templates"))).toBe(true)
})

// ---------------------------------------------------------------- review fixes: listener lifetime, churn bounds, cache isolation

test("stream() never accumulates abort listeners on the long-lived caller signal across 25 reconnects", async () => {
  const api = qcaApi("https://api.qoder.com", PAT)
  const caller = new AbortController()
  // Count live "abort" listeners on the caller signal: every connection must
  // remove its forward when the body ends, is cancelled or errors.
  const live = new Set<unknown>()
  const target = caller.signal as unknown as {
    addEventListener: (type: string, listener: unknown, options?: unknown) => void
    removeEventListener: (type: string, listener: unknown, options?: unknown) => void
  }
  const add = target.addEventListener.bind(caller.signal)
  const remove = target.removeEventListener.bind(caller.signal)
  target.addEventListener = (type, listener, options) => { if (type === "abort") live.add(listener); add(type, listener, options) }
  target.removeEventListener = (type, listener, options) => { if (type === "abort") live.delete(listener); remove(type, listener, options) }
  let mode: "frames" | "refused" | "open" = "frames"
  wire(call => {
    if (call.url.pathname !== "/api/v1/forward/sessions/sess_a/events/stream") return undefined
    if (mode === "refused") return Response.json(errorBody("api_error", undefined, "Down."), { status: 500 })
    if (mode === "open") {
      // Like real fetch: aborting the request signal errors the open body.
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { call.signal!.addEventListener("abort", () => controller.error(call.signal!.reason)) },
      }), { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    return sse([frame("evt_i2", "session.status_idle", { ...idleEvent, id: "evt_i2" })])
  })
  for (let i = 0; i < 25; i++) {
    const response = await api.stream("sess_a", "evt_i1", caller.signal)
    await response.text() // read the body to its end, like the pump does
    expect(live.size).toBe(0)
  }
  // The cancel path removes the forward too.
  mode = "open"
  const cancelled = await api.stream("sess_a", undefined, caller.signal)
  expect(live.size).toBe(1)
  await cancelled.body!.cancel()
  expect(live.size).toBe(0)
  // A refused response removes the forward before throwing.
  mode = "refused"
  await expect(api.stream("sess_a", undefined, caller.signal)).rejects.toMatchObject({ code: "unavailable" })
  expect(live.size).toBe(0)
  // The caller's abort still governs an open body, and cleans up after itself.
  mode = "open"
  const open = await api.stream("sess_a", undefined, caller.signal)
  const pending = open.body!.getReader().read()
  caller.abort()
  await expect(pending).rejects.toThrow()
  expect(live.size).toBe(0)
})

test("a server that accepts then immediately drops the stream cannot churn past the bounded retries", async () => {
  let streams = 0
  const { service: shell, bot, slept } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return sse([]) // headers 200, then the body closes at once: no frame ever arrives
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "accept-drop-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  try {
    await until(() => streams >= 7, "the bounded retries to run out")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBe(7) // headers alone never refresh the retry budget
    expect(slept.length).toBe(6)
  } finally { unsubscribe() }
})

test("a stream that delivers a frame before dropping keeps reconnecting: healthy churn is not bounded", async () => {
  let streams = 0
  const { service: shell, bot } = await seeded({
    route: async call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        const id = `evt_h${streams}`
        // Yield to the timer queue each cycle: with the instant mock sleep the
        // healthy reconnect loop would otherwise starve the test's own timers.
        await new Promise(resolve => setTimeout(resolve, 0))
        return sse([frame(id, "session.status_idle", { id, type: "session.status_idle", session_id: "sess_a", stop_reason: { type: "end_turn" }, processed_at: "2026-06-22T11:04:00Z" })])
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "healthy-churn-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  try {
    await until(() => streams >= 12, "twelve healthy reconnects")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBeGreaterThanOrEqual(12) // a delivered frame settles the connection: the budget resets
  } finally { unsubscribe() }
})

test("a quiet connection that lives past the minimum stable window also clears the retry budget", async () => {
  let clock = 0
  let streams = 0
  const gates: ReadableStreamDefaultController<Uint8Array>[] = []
  const { service: shell, bot } = await seeded({
    now: () => clock,
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream") {
        streams++
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { gates.push(controller) } }), { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") return Response.json(page([]))
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "quiet-stable-1" })
  const unsubscribe = shell.attach("sess_a", "evt_i1", () => undefined)
  try {
    // Eight quiet connections, each alive well past the stable window before
    // closing: none may count against the bounded retries (cap would be 7).
    for (let i = 1; i <= 8; i++) {
      await until(() => streams >= i, `quiet connection ${i}`)
      clock += 15_000
      gates[i - 1]!.close()
    }
    await until(() => streams >= 9, "the ninth connection after eight quiet drops")
    expect(streams).toBeGreaterThanOrEqual(9)
  } finally { unsubscribe() }
})

test("prototype keys are never bots or sessions: constructor/__proto__/toString are not_found without a request", async () => {
  const { service: shell, calls } = await seeded()
  const before = calls.length
  for (const botId of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const failure = await shell.sessions({ botId }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentApiError)
    expect((failure as AgentApiError).code).toBe("not_found")
    await expect(shell.createSession({ botId, submission: "proto-session-1" })).rejects.toMatchObject({ code: "not_found" })
  }
  for (const sessionId of ["constructor", "__proto__", "toString"]) {
    const failure = await shell.session({ sessionId }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentApiError)
    expect((failure as AgentApiError).code).toBe("not_found")
    await expect(shell.history({ sessionId })).rejects.toMatchObject({ code: "not_found" })
  }
  expect(calls.length).toBe(before) // nothing typed as an id ever reached the network
})

test("a tampered qca-shell.json cannot plant prototype keys as bots or sessions", async () => {
  const bot = { region: "global", templateId: "tmpl_a", identityId: "idn_a", name: "Evil", description: "", accent: "#e8590c" }
  const io = memorySettingsIo(JSON.stringify({
    version: 1,
    bots: { constructor: bot, ["__proto__"]: bot, toString: bot },
    sessions: { sess_a: { botId: "constructor", title: "", status: "idle", updatedAt: 0, preview: "", outcome: "unknown" } },
  }))
  const built = service({ io })
  const calls = wire(() => undefined) // any real request fails this test
  for (const botId of ["constructor", "__proto__", "toString"]) {
    await expect(built.service.sessions({ botId })).rejects.toMatchObject({ code: "not_found" })
  }
  // The planted session resolves no bot: it cannot reach the network either.
  await expect(built.service.session({ sessionId: "sess_a" })).rejects.toMatchObject({ code: "not_found" })
  expect(calls).toHaveLength(0)
})

// ---------------------------------------------------------------- review fixes: monotonic cursor, corrupt 2xx, connect convenience

test("the durable history cursor only advances: an older page or a from-start re-read never rewinds it", async () => {
  const nextEvent = { id: "evt_n1", type: "session.status_idle", session_id: "sess_a", stop_reason: { type: "end_turn" }, processed_at: "2026-06-22T11:05:00Z" }
  let startReads = 0
  const { service: shell, bot, io } = await seeded({
    route: call => {
      if (call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions") return Response.json(sessionRow())
      if (call.url.pathname === "/api/v1/forward/sessions/sess_a/events" && call.method === "GET") {
        const after = call.url.searchParams.get("after_id")
        if (after === null) {
          startReads++
          return Response.json(startReads === 1 ? page([userEvent, agentEvent, idleEvent]) : page([userEvent]))
        }
        if (after === "evt_u1") return Response.json(page([agentEvent]))
        if (after === "evt_i1") return Response.json(page([nextEvent]))
        return Response.json(page([]))
      }
      return undefined
    },
  })
  await shell.createSession({ botId: bot.id, submission: "monotonic-session-1" })
  const storedCursor = () => (JSON.parse(io.read()!) as { sessions: Record<string, { cursor?: string }> }).sessions.sess_a!.cursor
  await shell.history({ sessionId: "sess_a" })
  expect(storedCursor()).toBe("evt_i1")
  // A page read from an older position reports its own lastId but never rewinds the checkpoint.
  const older = await shell.history({ sessionId: "sess_a", after: "evt_u1" })
  expect(older.lastEventId).toBe("evt_a1")
  expect(storedCursor()).toBe("evt_i1")
  // A from-start re-read that ends before the checkpoint cannot rewind it either.
  const fromStart = await shell.history({ sessionId: "sess_a" })
  expect(fromStart.lastEventId).toBe("evt_u1")
  expect(storedCursor()).toBe("evt_i1")
  // The incremental read from the durable position advances it.
  const ahead = await shell.history({ sessionId: "sess_a", after: "evt_i1" })
  expect(ahead.lastEventId).toBe("evt_n1")
  expect(storedCursor()).toBe("evt_n1")
})

test("a corrupt 2xx JSON body folds into a readable invalid_request, never a raw parse crash", async () => {
  const { service: shell, bot } = await seeded({
    route: call => call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions"
      ? new Response("{\"id\":", { status: 200, headers: { "content-type": "application/json" } })
      : undefined,
  })
  const failure = await shell.createSession({ botId: bot.id, submission: "corrupt-session-1" }).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(AgentApiError)
  expect((failure as AgentApiError).code).toBe("invalid_request")
  expect((failure as AgentApiError).message).toMatch(/unreadable/u)
  restoreFetch?.(); restoreFetch = null
  const fresh = service()
  wire(call => {
    const path = call.url.pathname
    if (path === "/api/v1/forward/templates") return new Response("not json", { status: 200 })
    if (path === "/api/v1/forward/identities") return Response.json(page([identityRow()]))
    if (path === "/api/v1/forward/environments") return Response.json(page([environmentRow()]))
    return undefined
  })
  const catalogFailure = await fresh.service.catalog({}).catch((error: unknown) => error)
  expect(catalogFailure).toBeInstanceOf(AgentApiError)
  expect((catalogFailure as AgentApiError).code).toBe("invalid_request")
})

test("connect keeps the opened secure window even when the token page cannot be opened", async () => {
  const { service: shell, secure } = service({ openExternal: async () => { throw new Error("no default browser") } })
  wire(call => catalogRoute(call))
  const state = await shell.connect({ region: "cn" })
  expect(state).toMatchObject({ region: "cn", state: "missing" })
  // The secure window is open and usable; the failed convenience never fails the connect.
  const request = secure.view()!
  expect(request.purpose).toBe("qoder_pat")
  await secure.submit(request.requestId, { pat: PAT })
  expect(await shell.credentialState({ region: "cn" })).toMatchObject({ state: "connected" })
})

// ---------------------------------------------------------------- deterministic cache eviction (aligned with the Swift gateway)

const cachedBotRow = { region: "global", templateId: "tmpl_a", identityId: "idn_a", name: "B", description: "", accent: "#e8590c" }
const cachedSessionRow = (botId: string, updatedAt: number) => ({ botId, title: "", status: "idle", updatedAt, preview: "", outcome: "unknown" })

test("cache eviction is deterministic by updatedAt with ties broken by id, never insertion order", async () => {
  const sessions: Record<string, unknown> = {}
  // 204 sessions inserted newest-first: insertion-order pruning would keep the
  // wrong rows. sess_000 is recent despite its low id; sess_004/sess_005 tie.
  for (let i = 203; i >= 0; i--) {
    const updatedAt = i === 0 ? 500 : i === 5 ? 4 : i
    sessions[`sess_${String(i).padStart(3, "0")}`] = cachedSessionRow("qca-a", updatedAt)
  }
  const io = memorySettingsIo(JSON.stringify({ version: 1, bots: { "qca-a": cachedBotRow }, sessions }))
  const built = service({ io })
  wire(call => catalogRoute(call))
  await built.service.catalog({}) // any persist runs the one eviction point
  const stored = JSON.parse(io.read()!) as { sessions: Record<string, unknown> }
  expect(Object.keys(stored.sessions)).toHaveLength(200)
  // The four least recently updated go; the tie evicts the smaller id first.
  for (const id of ["sess_001", "sess_002", "sess_003", "sess_004"]) expect(stored.sessions[id]).toBeUndefined()
  expect(stored.sessions.sess_000).toBeDefined() // recent, even with the lowest id
  expect(stored.sessions.sess_005).toBeDefined() // wins the tie against sess_004
  expect(stored.sessions.sess_203).toBeDefined()
})

test("a session with a live stream survives eviction while non-streaming sessions go first", async () => {
  const sessions: Record<string, unknown> = {
    sess_live: cachedSessionRow("qca-a", 1), // the oldest row, but streaming
    sess_next: cachedSessionRow("qca-a", 2),
  }
  for (let i = 0; i < 199; i++) sessions[`sess_${String(i).padStart(3, "0")}`] = cachedSessionRow("qca-a", 100 + i)
  const io = memorySettingsIo(JSON.stringify({ version: 1, bots: { "qca-a": cachedBotRow }, sessions }))
  const built = service({ io })
  const calls = wire(call => {
    if (call.url.pathname === "/api/v1/forward/sessions/sess_live/events/stream") return openStream()
    if (call.url.pathname === "/api/v1/forward/sessions/sess_live/events" && call.method === "GET") return Response.json(page([]))
    return catalogRoute(call)
  })
  const unsubscribe = built.service.attach("sess_live", undefined, () => undefined)
  try {
    await until(() => calls.some(call => call.url.pathname.endsWith("/events/stream")), "the live stream to open")
    await built.service.catalog({})
    const stored = JSON.parse(io.read()!) as { sessions: Record<string, unknown> }
    expect(Object.keys(stored.sessions)).toHaveLength(200)
    expect(stored.sessions.sess_live).toBeDefined() // kept: it has a live stream
    expect(stored.sessions.sess_next).toBeUndefined() // the oldest non-streaming row goes instead
  } finally { unsubscribe() }
})

test("bot eviction keeps every referenced bot and evicts the rest in deterministic id order", async () => {
  const bots: Record<string, unknown> = {}
  for (let i = 200; i >= 0; i--) bots[`qca-${String(i).padStart(3, "0")}`] = cachedBotRow // 201, inserted reverse
  const io = memorySettingsIo(JSON.stringify({ version: 1, bots, sessions: { sess_keep: cachedSessionRow("qca-000", 10) } }))
  const built = service({ io })
  wire(call => catalogRoute(call))
  await built.service.catalog({}) // projects one more bot: 202 total, two over the cap
  const stored = JSON.parse(io.read()!) as { bots: Record<string, unknown>; sessions: Record<string, unknown> }
  expect(Object.keys(stored.bots)).toHaveLength(200)
  expect(stored.bots["qca-000"]).toBeDefined() // referenced by the retained session
  expect(stored.sessions.sess_keep).toBeDefined()
  expect(stored.bots["qca-001"]).toBeUndefined() // unreferenced, lowest ids first
  expect(stored.bots["qca-002"]).toBeUndefined()
  expect(stored.bots["qca-200"]).toBeDefined()
})
test("a Qoder Vault credential is written only by the secure window for the selected Identity", async () => {
  const secret = "vault-secret-canary"
  const vault = { id: "vault_team", type: "vault", identity_id: "idn_a", display_name: "Developer tools" }
  const configuration = "/api/v1/forward/identities/idn_a/templates/tmpl_a"
  let configured = false
  let binding: { enabled: boolean } | undefined
  const { service, bot, secure, calls, io, opened } = await seeded({ route: call => {
    if (call.url.pathname.endsWith("/templates/tmpl_a")) return Response.json(templateRow())
    if (call.url.pathname === configuration + "/effective") return Response.json({
      identity_id: "idn_a", template_id: "tmpl_a", agent: {}, session: { vault_ids: binding?.enabled ? [vault.id] : [] },
    })
    if (call.url.pathname === configuration + "/config") {
      if (call.method === "POST") {
        const incoming = call.body as { identity_config: { vaults: Record<string, typeof binding | null> } }
        expect(Object.keys(incoming.identity_config)).toEqual(["vaults"])
        expect(Object.keys(incoming.identity_config.vaults)).toEqual([vault.id])
        binding = incoming.identity_config.vaults[vault.id] ?? undefined
      }
      return Response.json({
        identity_id: "idn_a", template_id: "tmpl_a",
        identity_config: { vaults: { vault_unrelated: { enabled: true }, ...(binding && { [vault.id]: binding }) } },
      })
    }
    if (call.url.pathname.endsWith("/models")) return Response.json({ data: [] })
    if (call.url.pathname.endsWith("/vaults")) {
      expect(call.url.searchParams.get("identity_id")).toBe("idn_a")
      return Response.json(page([vault, { ...vault, id: "vault_other", identity_id: "idn_other" }]))
    }
    if (call.url.pathname.endsWith("/vaults/vault_team/credentials")) {
      const row = { id: "vcred_new", type: "vault_credential", vault_id: vault.id, auth: { type: "environment_variable", secret_name: "GH_TOKEN" } }
      expect(call.url.searchParams.get("identity_id")).toBe("idn_a")
      if (call.method === "POST") {
        expect(call.body).toEqual({ auth: { ...row.auth, secret_value: secret } })
        expect(call.headers.get("idempotency-key")).toMatch(/^flybots-/u)
        configured = true
        return Response.json(row)
      }
      return Response.json(page(configured ? [row] : []))
    }
    return undefined
  } })
  const settings = await service.agentSettings(bot.id)
  const vaults = settings.connections.vaults!
  expect(vaults).toHaveLength(1)
  expect(vaults[0]).toMatchObject({ bound: false, state: "Unbound" })
  await expect(service.addConnection({ botId: bot.id, vault: "0".repeat(32), name: "GH_TOKEN" })).rejects.toMatchObject({ status: 404 })
  expect(secure.view()).toBeNull()
  await expect(service.addConnection({ botId: bot.id, vault: vaults[0]!.id, name: "GH_TOKEN" })).resolves.toEqual({ status: "opened" })
  const entry = secure.view()!
  expect(entry.purpose).toBe("qca_connection")
  expect(entry.summary).toContain("Developer tools")
  expect(calls.filter(call => call.method === "POST")).toHaveLength(0)
  expect(await secure.submit(entry.requestId, { credential: secret })).toEqual({ status: "done" })
  const updated = await service.agentSettings(bot.id)
  expect(updated.connections.items).toMatchObject([{ name: "GH_TOKEN", state: "Configured", bound: false }])
  expect(JSON.stringify(updated) + io.read()).not.toContain(secret)
  await expect(service.addConnection({ botId: bot.id, vault: vaults[0]!.id, name: "GH_TOKEN" })).rejects.toMatchObject({ status: 409 })
  await service.openConnectionHelp({ botId: bot.id, destination: "cursor" })
  expect(opened).toEqual(["https://cursor.com/docs/origin/cli"])
  expect(calls.filter(call => call.method === "POST")).toHaveLength(1)
  const id = vaults[0]!.id
  await expect(service.updateAgentSettings(bot.id, { kind: "vault", id: "0".repeat(32), mode: "set" })).rejects.toMatchObject({ status: 404 })
  for (const [mode, state, bound] of [["set", "Identity override", true], ["off", "Disabled", false], ["inherit", "Unbound", false]] as const) {
    const readback = await service.updateAgentSettings(bot.id, { kind: "vault", id, mode })
    expect(readback.connections.vaults).toMatchObject([{ id, state, bound }])
    expect(readback.connections.items[0]?.bound).toBe(bound)
  }
})
