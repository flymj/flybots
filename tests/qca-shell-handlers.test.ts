// Task 2: the typed IPC surface of the desktop QCA shell. Channels are
// main-window only, payloads are validated shapes (never a PAT, origin, URL or
// header bag), and results fold failures into {code, message}.
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { agentThreadId } from "../src/shared/agent-thread.ts"
import type { OpenTarget } from "../src/shared/model.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { QcaShellService } from "../src/main/qca-shell.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, LIMITS, OPAQUE_ID, parsers, QCA_EVENT_ID, QCA_SESSION_ID, qcaSessionChannel } from "../src/shared/ipc.ts"
import { secureDeps, FakeBackend, FakeBot } from "./fakes.ts"

const PAT = "pat-ipc-test-secret"
const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }

const QCA_CHANNELS = [
  CHANNELS.qcaShellCatalog, CHANNELS.qcaShellCreateEnvironment, CHANNELS.qcaShellCreateBot, CHANNELS.qcaShellSessions, CHANNELS.qcaShellSession,
  CHANNELS.qcaShellHistory, CHANNELS.qcaShellSessionModels, CHANNELS.qcaShellCreateSession, CHANNELS.qcaShellSend, CHANNELS.qcaShellConfirm,
  CHANNELS.qcaShellCancel, CHANNELS.qcaShellAttach, CHANNELS.qcaShellDetach, CHANNELS.qcaShellCredentialState,
  CHANNELS.qcaShellConnect, CHANNELS.qcaShellDisconnect, CHANNELS.qcaShellNotificationState,
  CHANNELS.qcaShellRegisterNotifications, CHANNELS.qcaShellUnregisterNotifications,
  CHANNELS.qcaShellAgentSettings, CHANNELS.qcaShellUpdateAgentSettings,
] as const

describe("qcaShell validators", () => {
  test("session overrides accept only fixed model and effort fields", () => {
    const qcaBotId = "qca-" + "a".repeat(32)
    const input = { qcaBotId, submission: "session-123", modelOverride: { model: "ultimate", effort: "high" } }
    expect(parsers[CHANNELS.qcaShellSessionModels]({ qcaBotId })).toEqual({ qcaBotId })
    expect(parsers[CHANNELS.qcaShellCreateSession](input)).toEqual(input)
    reject(CHANNELS.qcaShellCreateSession, { ...input, modelOverride: { ...input.modelOverride, headers: {} } })
    reject(CHANNELS.qcaShellCreateSession, { ...input, modelOverride: { ...input.modelOverride, effort: "arbitrary" } })
    reject(CHANNELS.qcaShellCreateSession, { ...input, modelOverride: { effort: "high" } })
  })

  test("Agent settings take an opaque Bot and a closed change shape", () => {
    const qcaBotId = "qca-" + "a".repeat(32)
    const update = CHANNELS.qcaShellUpdateAgentSettings
    for (const change of [
      { kind: "model", mode: "set", model: "qoder-standard", effort: "high" },
      { kind: "model", mode: "inherit" },
      { kind: "skill", mode: "set", id: "skill_a", version: "3" },
      { kind: "mcp", mode: "off", id: "server-a" },
      { kind: "webFetch", mode: "inherit" },
    ] as const) expect(parsers[update]({ qcaBotId, change })).toEqual({ qcaBotId, change })
    reject(CHANNELS.qcaShellAgentSettings, { qcaBotId, identityId: "idn_other" })
    reject(CHANNELS.qcaShellAgentSettings, { qcaBotId: "tmpl_a" })
    reject(update, { qcaBotId, change: { kind: "model", mode: "inherit", model: "standard" } })
    reject(update, { qcaBotId, change: { kind: "mcp", mode: "set", id: "known", headers: { Authorization: PAT } } })
    reject(update, { qcaBotId, change: { kind: "webFetch", mode: "set", url: "https://example.test" } })
  })

  test("accept the documented shapes", () => {
    expect(parsers[CHANNELS.qcaShellCatalog](undefined)).toBeUndefined()
    expect(parsers[CHANNELS.qcaShellCatalog]({ region: "cn" })).toEqual({ region: "cn" })
    expect(parsers[CHANNELS.qcaShellSessions]({ qcaBotId: "qca-abc123" })).toEqual({ qcaBotId: "qca-abc123" })
    expect(parsers[CHANNELS.qcaShellSession]({ sessionId: "sess_a" })).toEqual({ sessionId: "sess_a" })
    expect(parsers[CHANNELS.qcaShellHistory]({ sessionId: "sess_a", after: "evt_1" })).toEqual({ sessionId: "sess_a", after: "evt_1" })
    expect(parsers[CHANNELS.qcaShellCreateSession]({ qcaBotId: "qca-abc123", title: "Weekly risks", submission: "sub-12345678" })).toEqual({ qcaBotId: "qca-abc123", title: "Weekly risks", submission: "sub-12345678" })
    expect(parsers[CHANNELS.qcaShellSend]({ sessionId: "sess_a", text: "hi", submission: "sub-12345678" })).toMatchObject({ text: "hi" })
    expect(parsers[CHANNELS.qcaShellConfirm]({ sessionId: "sess_a", toolUseId: "evt_t1", decision: "deny", submission: "sub-12345678" })).toMatchObject({ decision: "deny" })
    expect(parsers[CHANNELS.qcaShellCancel]({ sessionId: "sess_a", submission: "sub-12345678" })).toMatchObject({ sessionId: "sess_a" })
    expect(parsers[CHANNELS.qcaShellAttach]({ sessionId: "sess_a", after: "evt_1" })).toEqual({ sessionId: "sess_a", after: "evt_1" })
    expect(parsers[CHANNELS.qcaShellAttach]({ sessionId: "sess_a" })).toEqual({ sessionId: "sess_a" })
    expect(parsers[CHANNELS.qcaShellDetach]({ sessionId: "sess_a" })).toEqual({ sessionId: "sess_a" })
    expect(parsers[CHANNELS.qcaShellCredentialState]({ region: "global" })).toEqual({ region: "global" })
    expect(parsers[CHANNELS.qcaShellConnect]({ region: "cn" })).toEqual({ region: "cn" })
    expect(parsers[CHANNELS.qcaShellDisconnect]({ region: "global" })).toEqual({ region: "global" })
    expect(parsers[CHANNELS.qcaShellNotificationState](undefined)).toBeUndefined()
    expect(parsers[CHANNELS.qcaShellCreateBot]({ region: "global", name: "Risk helper", purpose: "Finds risks", identityId: "idn_a", environmentId: "env_a", submission: "sub-12345678" }))
      .toEqual({ region: "global", name: "Risk helper", purpose: "Finds risks", identityId: "idn_a", environmentId: "env_a", submission: "sub-12345678" })
  })

  test("new Bot starting models and region-scoped catalogs use typed inputs", () => {
    const modelCatalog = CHANNELS.qcaShellSessionModels
    expect(parsers[modelCatalog]({ region: "cn" })).toEqual({ region: "cn" })
    reject(modelCatalog, { region: "global", qcaBotId: "qca-abc123" })
    reject(modelCatalog, { region: "https://api.qoder.com" })
    const input = {
      region: "global" as const, name: "Research", purpose: "Research", identityId: "idn_a", environmentId: "env_a",
      submission: "sub-12345678", startingModel: { model: "ultimate", effort: "high" },
    }
    expect(parsers[CHANNELS.qcaShellCreateBot](input)).toEqual(input)
    reject(CHANNELS.qcaShellCreateBot, { ...input, startingModel: { ...input.startingModel, context_window: 1000 } })
    reject(CHANNELS.qcaShellCreateBot, { ...input, startingModel: { model: "ultimate", effort: "unsupported" } })
  })

  test("environment creation accepts only a name and fixed package choices", () => {
    const input = { region: "global" as const, name: "Cloud development", git: false, cursorOrigin: true, submission: "sub-12345678" }
    expect(parsers[CHANNELS.qcaShellCreateEnvironment]({ ...input, name: "  Cloud development " })).toEqual(input)
    reject(CHANNELS.qcaShellCreateEnvironment, { ...input, setup_script: "untrusted" })
    reject(CHANNELS.qcaShellCreateEnvironment, { ...input, network: { enabled: true } })
    reject(CHANNELS.qcaShellCreateEnvironment, { ...input, git: "true" })
    reject(CHANNELS.qcaShellCreateEnvironment, { ...input, name: "  " })
  })

  test("ids are restricted to the Forward shapes; a session id can never name another channel", () => {
    for (const bad of ["sess_", "run:1", "sess_a b", "sess_" + "x".repeat(129), "flybots:app.status", "../sess_a", "sess_a\n", 5]) {
      reject(CHANNELS.qcaShellSession, { sessionId: bad })
      reject(CHANNELS.qcaShellSend, { sessionId: bad, text: "x", submission: "sub-12345678" })
    }
    reject(CHANNELS.qcaShellHistory, { sessionId: "sess_a", after: "evt_" })
    reject(CHANNELS.qcaShellHistory, { sessionId: "sess_a", after: "not-an-event" })
    reject(CHANNELS.qcaShellConfirm, { sessionId: "sess_a", toolUseId: "tool-1", decision: "allow", submission: "sub-12345678" })
    expect(QCA_SESSION_ID.test("sess_a")).toBe(true)
    expect(QCA_EVENT_ID.test("evt_1")).toBe(true)
    expect(qcaSessionChannel("sess_a")).toBe("flybots:qcaSession:sess_a")
    expect(QCA_SESSION_ID.test("flybots:app.status\u0000")).toBe(false)
    expect(QCA_SESSION_ID.test("a b")).toBe(false)
  })

  test("no payload takes a PAT, an origin, a URL or a header bag; decisions and limits are enforced", () => {
    reject(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "x", submission: "sub-12345678", pat: PAT })
    reject(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "x", submission: "sub-12345678", origin: "https://api.qoder.com" })
    reject(CHANNELS.qcaShellCatalog, { region: "global", url: "https://evil.test" })
    reject(CHANNELS.qcaShellConnect, { region: "global", key: PAT })
    reject(CHANNELS.qcaShellAttach, { sessionId: "sess_a", headers: { authorization: "Bearer x" } })
    reject(CHANNELS.qcaShellConfirm, { sessionId: "sess_a", toolUseId: "evt_t1", decision: "maybe", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "x".repeat(LIMITS.input + 1), submission: "sub-12345678" })
    reject(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "   ", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "x", submission: "short" })
    reject(CHANNELS.qcaShellCreateBot, { name: "X", purpose: "Y", identityId: "idn_a", environmentId: "env_a", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellCreateBot, { region: "global", name: "X", purpose: "Y", identityId: "tmpl_a", environmentId: "env_a", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellCreateBot, { region: "global", name: "X", purpose: "Y", identityId: "idn_a", environmentId: "idn_a", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellCreateBot, { region: "global", name: "x".repeat(LIMITS.botName + 1), purpose: "Y", identityId: "idn_a", environmentId: "env_a", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellCreateBot, { region: "global", name: "X", purpose: "  ", identityId: "idn_a", environmentId: "env_a", submission: "sub-12345678" })
    reject(CHANNELS.qcaShellCredentialState, {})
    reject(CHANNELS.qcaShellNotificationState, { region: "global" })
  })

  test("every qcaShell channel is served to the two main-window pages only; the quick window is refused", () => {
    for (const channel of QCA_CHANNELS) expect(CHANNEL_SURFACES[channel]).toEqual(["main", "qca"])
  })

  test("the QCA workspace page is served the shell; the secure window is refused", async () => {
    const { call } = setup()
    wire(call => catalogRoute(call))
    const catalog = await call(CHANNELS.qcaShellCatalog, {}, "qca")
    expect(catalog.ok).toBe(true)
    for (const channel of QCA_CHANNELS) {
      expect(await call(channel, undefined, "secure")).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
    }
  })

  test("app.page switches the main window between the QCA workspace and the local agents page", async () => {
    const pages: string[] = []
    const { call } = setup({ ...noDesktop, showPage: (page) => { pages.push(page) } })
    expect(await call(CHANNELS.appPage, { page: "local" }, "qca")).toEqual({ ok: true, value: { page: "local" } })
    expect(await call(CHANNELS.appPage, { page: "qca" }, "main")).toEqual({ ok: true, value: { page: "qca" } })
    expect(pages).toEqual(["local", "qca"])
    for (const surface of ["quick", "secure"] as const) {
      expect(await call(CHANNELS.appPage, { page: "local" }, surface)).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
    }
    expect(await call(CHANNELS.appPage, { page: "https://evil.test" }, "qca")).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(pages).toEqual(["local", "qca"])
  })
})

// ---------------------------------------------------------------- handlers over a real service

interface Call { method: string; url: URL; headers: Headers; body: Record<string, unknown> | undefined }
let restoreFetch: (() => void) | null = null
afterEach(() => { restoreFetch?.(); restoreFetch = null })

function wire(route: (call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = []
  const spy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    const call: Call = { method: init?.method ?? "GET", url: new URL(String(input)), headers: new Headers(init?.headers), body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined }
    calls.push(call)
    const response = await route(call)
    if (response === undefined) throw new Error(`unexpected fetch ${call.method} ${call.url.pathname}`)
    return response
  }, { preconnect: () => undefined }))
  restoreFetch = () => spy.mockRestore()
  return calls
}

class MemoryKeys extends BotKeyStore {
  readonly map = new Map<string, string>([["qoder-account-global", PAT]])
  constructor() { super("", { isEncryptionAvailable: () => true, encryptString: () => Buffer.alloc(0), decryptString: () => "" }) }
  override available() { return true }
  override has(id: string) { return this.map.has(id) }
  override get(id: string) { return this.map.get(id) }
  override set(id: string, key: string) { this.map.set(id, key) }
  override remove(id: string) { this.map.delete(id) }
}

const sessionRow = {
  id: "sess_a", type: "session", identity_id: "idn_a",
  template: { id: "tmpl_a", type: "template", name: "Support assistant", model: "ultimate", version: 3 },
  source_type: "api", status: "idle", title: "Customer support session", metadata: {},
  outcome_evaluations: [], archived_at: null, created_at: "2026-06-22T10:00:00Z", updated_at: "2026-06-22T11:00:00Z",
}
const page = (data: unknown[]) => ({ data, first_id: (data[0] as { id?: string })?.id ?? null, last_id: (data.at(-1) as { id?: string })?.id ?? null, has_more: false })

function setup(desktop?: DesktopHooks) {
  const backend = new FakeBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new MemoryKeys()
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const secure = secureDeps(registry)
  const opened: string[] = []
  const qcaShell = new QcaShellService({ env: {}, keys: keyStore, bots: () => store.read().bots, io: memorySettingsIo(), secure: secure.secure, openExternal: (url) => { opened.push(url) }, sleep: async () => undefined })
  const handlers = createHandlers({
    ...secure, sidecar, keys, registry, runs, bots, bundles, settings, store, botKeys: keyStore, qcaShell,
    ...(desktop !== undefined ? { desktop } : {}),
    clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: (url) => { opened.push(url) },
  })
  const frames: { channel: string; message: unknown }[] = []
  const sink = { send: (channel: string, message: never) => { frames.push({ channel, message }); return true } }
  return {
    handlers, qcaShell, frames, sink, opened, secure, keyStore, bots,
    call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" | "qca" | "secure" = "main") => handlers[channel](payload, { sink, surface }),
  }
}

function catalogRoute(call: Call): Response | undefined {
  if (call.method !== "GET") return undefined
  const path = call.url.pathname
  if (path === "/api/v1/forward/templates") return Response.json(page([{ id: "tmpl_a", name: "Support assistant", a2a: { enabled: true, description: "Handles support" } }]))
  if (path === "/api/v1/forward/identities") return Response.json(page([{ id: "idn_a", name: "Team identity" }]))
  if (path === "/api/v1/forward/environments") return Response.json(page([{ id: "env_a", name: "Default" }]))
  return undefined
}

describe("opening private collaboration from a workspace Bot", () => {
  const navigation = CHANNELS.qcaShellOpenCollaboration
  const payload = { qcaBotId: "qca-" + "a".repeat(32), phase: "prepare" }

  test("only the QCA surface can prepare or open a known Bot, without choosing any local target", async () => {
    const { call } = setup()
    expect(CHANNEL_SURFACES[navigation]).toEqual(["qca"])
    for (const surface of ["main", "secure", "quick"] as const) {
      expect(await call(navigation, payload, surface)).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
    for (const bad of [{ ...payload, url: "https://api.qoder.com" }, { ...payload, botId: "voxloom" }, { ...payload, phase: "send" }, { ...payload, qcaBotId: "voxloom" }]) reject(navigation, bad)
    expect(await call(navigation, payload, "qca")).toMatchObject({ ok: false, error: { message: expect.stringContaining("Local agents → Import Agent") } })
  })

  test("rechecks the same region, template and identity and opens its SDK Agent thread without sending", async () => {
    const opened: OpenTarget[] = []
    const { call, bots, qcaShell, sink } = setup({ ...noDesktop, openInFlybots: target => { opened.push(target) } })
    const address = "https://api.qoder.com/api/v1/forward/templates/tmpl_a/a2a/agent-card.json?identity_id=idn_a"
    const calls = wire(call => catalogRoute(call) ?? (call.url.href === address ? Response.json({
      name: "Support assistant", supportedInterfaces: [{ protocolVersion: "1.0", protocolBinding: "JSONRPC", url: address.replace("/agent-card.json", "") }],
    }) : undefined))
    const catalog = await call(CHANNELS.qcaShellCatalog, {}, "qca") as { ok: true; value: { bots: { id: string }[] } }
    const qcaBotId = catalog.value.bots[0]!.id
    const open = (phase: "prepare" | "open") => call(navigation, { qcaBotId, phase }, "qca")
    for (const wrong of [address.replace("idn_a", "idn_b"), address.replace("tmpl_a", "tmpl_b"), address.replace(".com/", ".com.cn/")]) {
      bots.add({ name: "Support assistant", agentUrl: wrong, managedQca: true })
    }
    expect(await open("prepare")).toMatchObject({ ok: false, error: { message: expect.stringContaining("Local agents → Import Agent") } })
    const ordinary = bots.add({ name: "Support assistant", agentUrl: address })
    expect(await open("prepare")).toMatchObject({ ok: false, error: { message: expect.stringContaining("enable Flybots collaboration") } })
    bots.remove(ordinary.id)
    const group = bots.add({ name: "Support assistant", agentUrl: address, managedQca: true, qcaGroupOnly: true })
    expect(await open("prepare")).toMatchObject({ ok: false, error: { message: expect.stringContaining("group replies") } })
    bots.remove(group.id)
    const first = bots.add({ name: "My custom label", agentUrl: address, managedQca: true })
    expect(await open("open")).toMatchObject({ ok: false })
    expect(await open("prepare")).toEqual({ ok: true, value: null })
    qcaShell.detach(sink)
    expect(await open("open")).toMatchObject({ ok: false })
    expect(await open("prepare")).toEqual({ ok: true, value: null })
    bots.remove(first.id)
    const second = bots.add({ name: "Different local name", agentUrl: address, managedQca: true })
    expect(await open("open")).toMatchObject({ ok: false })
    expect(opened).toEqual([])
    expect(await open("prepare")).toEqual({ ok: true, value: null })
    expect(await open("open")).toEqual({ ok: true, value: null })
    const agent = { ownerAccountId: "api.qoder.com", agentId: "tmpl_a" }
    expect(opened).toEqual([{ botId: second.id, agent, conversationId: agentThreadId(agent, second.id) }])
    expect(await open("open")).toMatchObject({ ok: false })
    expect(calls.every(c => c.method === "GET")).toBe(true)
    expect(calls.filter(c => c.url.pathname.endsWith("/agent-card.json")).map(c => c.url.href)).toEqual([address, address])
  })
})

describe("qcaShell handlers", () => {
  test("workspace Connections list and securely add credentials for an Identity with zero Bots", async () => {
    const { call, secure, opened } = setup()
    const identity = { region: "global", identityId: "idn_workspace" } as const
    const vault = { id: "vault_workspace", type: "vault", identity_id: identity.identityId, display_name: "Development" }
    const credential = {
      id: "vcred_workspace", type: "vault_credential", vault_id: vault.id,
      auth: { type: "environment_variable", secret_name: "GH_TOKEN", secret_value: "secret-canary" },
    }
    let stored = false
    let catalogAvailable = true
    const calls = wire(({ method, url, body }) => {
      if (url.pathname === "/api/v1/forward/identities") {
        return Response.json(page([{ id: identity.identityId, name: "Personal workspace" }]))
      }
      if (url.pathname === "/api/v1/forward/templates" && catalogAvailable) return Response.json(page([]))
      if (url.pathname === "/api/v1/forward/environments" && catalogAvailable) return Response.json(page([]))
      if (url.searchParams.get("identity_id") !== identity.identityId) return undefined
      if (url.pathname === "/api/v1/forward/vaults") return Response.json(page([vault]))
      if (url.pathname === "/api/v1/forward/vaults/vault_workspace/credentials") {
        if (method === "POST") {
          expect(body).toEqual({ auth: credential.auth })
          stored = true
          return Response.json(credential)
        }
        return Response.json(page(stored ? [credential] : []))
      }
      return undefined
    })
    expect(await call(CHANNELS.qcaShellCatalog, { region: "global" }, "qca")).toMatchObject({ ok: true, value: { bots: [] } })
    catalogAvailable = false
    expect(await call(CHANNELS.qcaShellWorkspaceConnections, { ...identity, identityId: "idn_other" }, "qca")).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.qcaShellWorkspaceConnections, identity, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    const listing = await call(CHANNELS.qcaShellWorkspaceConnections, identity, "qca")
    if (!listing.ok) throw new Error("Expected workspace Vaults for the listed Identity")
    expect(listing.value).toMatchObject({ state: "reported", items: [], vaults: [{ name: "Development", state: "Identity Vault" }] })
    const handle = (listing.value as { vaults: { id: string }[] }).vaults[0]!.id
    expect(await call(CHANNELS.qcaShellAddConnection, { ...identity, vault: handle, name: "GH_TOKEN" }, "qca")).toMatchObject({ ok: true, value: { status: "opened" } })
    const request = secure.secure.view()!
    expect(request.summary).toContain("Personal workspace")
    expect(await secure.secure.submit(request.requestId, { credential: "secret-canary" })).toEqual({ status: "done" })
    const refreshed = await call(CHANNELS.qcaShellWorkspaceConnections, identity, "qca")
    expect(refreshed).toMatchObject({ ok: true, value: { items: [{ name: "GH_TOKEN", state: "Configured" }] } })
    expect(JSON.stringify(refreshed)).not.toMatch(/secret-canary|vault_workspace|vcred_workspace/u)
    expect(await call(CHANNELS.qcaShellConnectionHelp, { ...identity, destination: "qoder" }, "qca")).toEqual({ ok: true, value: null })
    expect(opened).toEqual(["https://qoder.com/cloud/quickstart"])
    expect(calls.filter(request => request.url.pathname.endsWith("/templates"))).toHaveLength(1)
  })

  test("settings refuse unknown Bot handles before contacting Forward", async () => {
    const { call } = setup()
    const calls = wire(() => undefined)
    const qcaBotId = "qca-" + "a".repeat(32)
    expect(await call(CHANNELS.qcaShellAgentSettings, { qcaBotId }, "qca")).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.qcaShellUpdateAgentSettings, { qcaBotId, change: { kind: "model", mode: "inherit" } }, "qca")).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.qcaShellAgentSettings, { qcaBotId }, "secure")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(calls).toEqual([])
  })

  test("settings resolve the Bot's region and identity and read back an isolated default", async () => {
    const { call, keyStore } = setup()
    keyStore.set("qoder-account-cn", "cn-" + PAT)
    const overrides = new Map<string, string>()
    const writeStarted = Promise.withResolvers<void>()
    const releaseWrite = Promise.withResolvers<void>()
    const calls = wire(async request => {
      const { method, url, body } = request
      const path = url.pathname
      if (path === "/api/v1/forward/identities") {
        return Response.json(page([{ id: "idn_a", name: "Identity A" }, { id: "idn_b", name: "Identity B" }]))
      }
      const catalog = catalogRoute(request)
      if (catalog) return catalog
      if (path === "/api/v1/forward/templates/tmpl_a") return Response.json({ id: "tmpl_a", model: "standard" })
      if (path === "/api/v1/forward/models") return Response.json({ data: [{ id: "standard" }, { id: "advanced" }] })
      const setting = /\/identities\/(idn_[ab])\/templates\/tmpl_a\/(effective|config)$/u.exec(path)
      if (!setting) return new Response(null, { status: 404 })
      const [, identityId, endpoint] = setting
      const key = url.hostname + "/" + identityId
      const target = { identity_id: identityId, template_id: "tmpl_a" }
      if (endpoint === "effective") return Response.json({ ...target, agent: { model: overrides.get(key) ?? "standard" } })
      if (method === "POST") {
        expect(body).toEqual({ identity_config: { model: { id: "advanced" } } })
        writeStarted.resolve()
        await releaseWrite.promise
        overrides.set(key, "advanced")
      }
      const model = overrides.get(key)
      return model === undefined ? new Response(null, { status: 404 }) : Response.json({ ...target, identity_config: { model: { id: model } } })
    })
    const global = await call(CHANNELS.qcaShellCatalog, { region: "global" })
    const china = await call(CHANNELS.qcaShellCatalog, { region: "cn" })
    if (!global.ok || !china.ok) throw new Error("Expected catalogs from both regions")
    const globalBots = (global.value as { bots: { id: string; identityId: string }[] }).bots
    const chinaBots = (china.value as { bots: { id: string; identityId: string }[] }).bots
    const target = chinaBots.find(bot => bot.identityId === "idn_b")!
    const update = call(CHANNELS.qcaShellUpdateAgentSettings, {
      qcaBotId: target.id, change: { kind: "model", mode: "set", model: "advanced" },
    }, "qca")
    await writeStarted.promise
    let reopenedResolved = false
    const reopened = call(CHANNELS.qcaShellAgentSettings, { qcaBotId: target.id }, "qca").then(result => {
      reopenedResolved = true
      return result
    })
    try {
      expect(await call(CHANNELS.qcaShellUpdateAgentSettings, {
        qcaBotId: target.id, change: { kind: "model", mode: "inherit" },
      }, "qca")).toMatchObject({ ok: false, error: { code: "conflict" } })
      expect(await call(CHANNELS.qcaShellUpdateAgentSettings, {
        qcaBotId: target.id, change: { kind: "vault", mode: "off", id: "a".repeat(32) },
      }, "qca")).toMatchObject({ ok: false, error: { code: "conflict" } })
      const other = await call(CHANNELS.qcaShellAgentSettings, { qcaBotId: globalBots[0]!.id }, "qca")
      expect(other).toMatchObject({ ok: true, value: { model: { value: "standard", source: "default" } } })
      expect(reopenedResolved).toBe(false)
    } finally {
      releaseWrite.resolve()
    }
    const updated = await update
    expect(updated).toMatchObject({ ok: true, value: { model: { value: "advanced", source: "override" } } })
    expect(await reopened).toMatchObject({ ok: true, value: { model: { value: "advanced", source: "override" } } })
    for (const bot of [...chinaBots.filter(bot => bot !== target), ...globalBots]) {
      const settings = await call(CHANNELS.qcaShellAgentSettings, { qcaBotId: bot.id }, "qca")
      expect(settings).toMatchObject({ ok: true, value: { model: { value: "standard", source: "default" } } })
    }
    const writes = calls.filter(request => request.method === "POST")
    expect(writes).toHaveLength(1)
    expect(writes[0]?.url.href).toBe("https://api.qoder.com.cn/api/v1/forward/identities/idn_b/templates/tmpl_a/config")
    expect(writes[0]?.headers.get("authorization")).toBe("Bearer cn-" + PAT)
    expect(JSON.stringify(updated)).not.toContain(PAT)
    expect(JSON.stringify(updated)).not.toContain("api.qoder.com")
  })

  test("the quick-ask window is served none of the qcaShell channels", async () => {
    const { call } = setup()
    for (const channel of QCA_CHANNELS) {
      expect(await call(channel, undefined, "quick")).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
    }
  })

  test("catalog and send flow through the typed surface; no PAT or origin appears in any result", async () => {
    const { call } = setup()
    wire(call => catalogRoute(call) ?? (
      call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions" ? Response.json(sessionRow)
        : call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events" ? Response.json({ data: [{ id: "evt_u1", type: "user.message", session_id: "sess_a", content: [{ type: "text", text: "hi" }], processed_at: "2026-06-22T11:00:00Z" }] })
          : undefined))
    const catalog = await call(CHANNELS.qcaShellCatalog, {})
    expect(catalog.ok).toBe(true)
    const botId = (catalog as { ok: true; value: { bots: { id: string }[] } }).value.bots[0]!.id
    expect(OPAQUE_ID.test(botId)).toBe(true)
    const created = await call(CHANNELS.qcaShellCreateSession, { qcaBotId: botId, submission: "ipc-session-1" })
    expect(created).toMatchObject({ ok: true, value: { id: "sess_a", botId } })
    const sent = await call(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "hi", submission: "ipc-send-1" })
    expect(sent).toMatchObject({ ok: true, value: { id: "sess_a", outcome: "running" } })
    for (const result of [catalog, created, sent]) {
      const text = JSON.stringify(result)
      expect(text).not.toContain(PAT)
      expect(text).not.toContain("api.qoder.com")
      expect(text).not.toContain("Bearer")
    }
  })

  test("failures cross as {code, message} only: a 401 becomes qca_credential_required, an invalid payload invalid_request", async () => {
    const { call } = setup()
    wire(call => catalogRoute(call) ?? (
      call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions" ? Response.json(sessionRow)
        : call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions/sess_a/events" ? Response.json({ type: "error", error: { type: "authentication_error", message: "expired" } }, { status: 401 })
          : undefined))
    const catalog = await call(CHANNELS.qcaShellCatalog, {}) as { ok: true; value: { bots: { id: string }[] } }
    await call(CHANNELS.qcaShellCreateSession, { qcaBotId: catalog.value.bots[0]!.id, submission: "ipc-session-2" })
    const failed = await call(CHANNELS.qcaShellSend, { sessionId: "sess_a", text: "hi", submission: "ipc-send-401" })
    expect(failed).toEqual({ ok: false, error: { code: "qca_credential_required", message: expect.any(String) } })
    expect(JSON.stringify(failed)).not.toContain(PAT)
    const invalid = await call(CHANNELS.qcaShellSend, { sessionId: "not a session", text: "hi", submission: "ipc-send-1" })
    expect(invalid).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    const state = await call(CHANNELS.qcaShellCredentialState, { region: "global" })
    expect(state).toMatchObject({ ok: true, value: { region: "global", state: "invalid" } })
  })

  test("attach delivers normalized frames on the session's own channel; detach and window teardown stop the stream", async () => {
    const { call, frames, sink, qcaShell } = setup()
    let streams = 0
    const secondOpen = Promise.withResolvers<void>()
    wire(call => catalogRoute(call) ?? (
      call.method === "POST" && call.url.pathname === "/api/v1/forward/sessions" ? Response.json(sessionRow)
        : call.url.pathname === "/api/v1/forward/sessions/sess_a/events/stream" ? (() => {
          streams++
          if (streams > 1) { secondOpen.resolve(); return new Response(new ReadableStream<Uint8Array>({ start() { /* open */ } }), { status: 200 }) }
          const frame = `id: evt_a1\nevent: agent.message\ndata: ${JSON.stringify({ id: "evt_a1", type: "agent.message", session_id: "sess_a", content: [{ type: "text", text: "Hello." }], processed_at: "2026-06-22T11:00:03Z" })}\n\n`
          return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode(frame)); controller.close() } }), { status: 200 })
        })()
          : call.url.pathname === "/api/v1/forward/sessions/sess_a/events" ? Response.json(page([]))
            : undefined))
    const catalog = await call(CHANNELS.qcaShellCatalog, {}) as { ok: true; value: { bots: { id: string }[] } }
    await call(CHANNELS.qcaShellCreateSession, { qcaBotId: catalog.value.bots[0]!.id, submission: "ipc-attach-1" })
    expect(await call(CHANNELS.qcaShellAttach, { sessionId: "sess_a", after: "evt_0" })).toEqual({ ok: true, value: null })
    await secondOpen.promise
    expect(frames.some(frame => frame.channel === qcaSessionChannel("sess_a") && (frame.message as { id: string }).id === "evt_a1")).toBe(true)
    // The renderer gone (navigation/close): the sink's streams stop.
    qcaShell.detach(sink)
    const before = streams
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(streams).toBe(before)
    // The explicit detach channel is served too.
    expect(await call(CHANNELS.qcaShellDetach, { sessionId: "sess_a" })).toEqual({ ok: true, value: null })
  })

  test("connect reuses the secure Qoder window; notifications are unavailable, never a fake success", async () => {
    const { call, opened, secure, keyStore } = setup()
    wire(call => catalogRoute(call))
    const connected = await call(CHANNELS.qcaShellConnect, { region: "cn" })
    expect(connected).toMatchObject({ ok: true, value: { region: "cn" } })
    expect(opened).toContain("https://qoder.cn/account/integrations")
    const request = secure.secure.view()!
    expect(request.purpose).toBe("qoder_pat")
    await secure.secure.submit(request.requestId, { pat: PAT })
    expect(keyStore.get("qoder-account-cn")).toBe(PAT)
    expect(JSON.stringify(connected)).not.toContain(PAT)
    expect(await call(CHANNELS.qcaShellDisconnect, { region: "cn" })).toMatchObject({ ok: true, value: { region: "cn", state: "missing" } })
    for (const channel of [CHANNELS.qcaShellNotificationState, CHANNELS.qcaShellRegisterNotifications, CHANNELS.qcaShellUnregisterNotifications] as const) {
      expect(await call(channel)).toMatchObject({ ok: true, value: { state: "unavailable" } })
    }
  })
})
