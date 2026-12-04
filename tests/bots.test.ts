import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError, type AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend, type A2aBackendOptions } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { A2aBot, BotsService, guardedFetch, testAgent, type FetchLike } from "../src/main/a2a-bots.ts"
import { BackendRegistry, LocalVoxloomBot } from "../src/main/backends.ts"
import { createCore } from "../src/main/core.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { ProfileSyncError } from "../src/main/profile-file.ts"
import { memorySettingsIo, fileSettingsIo, SettingsStore } from "../src/main/settings.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { FakeA2aBackend, FakeBackend, fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const KEY = "vlu_TopSecretBotKey_0123456789abcdef"
const URL1 = "https://peer.example/a2a/agents/one"

interface Setup { registry: BackendRegistry; store: SettingsStore; keys: BotKeyStore; service: BotsService; built: A2aBackendOptions[]; backends: FakeA2aBackend[]; settingsFile: string; keysFile: string }

function setup(options: { secure?: boolean; initial?: string } = {}): Setup {
  const dir = tempDir()
  const settingsFile = join(dir, "settings.json")
  const keysFile = join(dir, "bot-keys.json")
  const store = new SettingsStore(fileSettingsIo(settingsFile))
  if (options.initial !== undefined) store.update((raw) => { Object.assign(raw, JSON.parse(options.initial!)) })
  const keys = new BotKeyStore(keysFile, fakeSafeStorage(options.secure ?? true))
  const registry = new BackendRegistry([])
  const built: A2aBackendOptions[] = []
  const backends: FakeA2aBackend[] = []
  const createBackend = (backendOptions: A2aBackendOptions): AgentBackend => { built.push(backendOptions); const backend = new FakeA2aBackend(); backends.push(backend); return backend }
  const service = new BotsService({ store, keys, registry, runs: new Runs(registry), bot: { keys, createBackend } })
  return { registry, store, keys, service, built, backends, settingsFile, keysFile }
}

describe("adding and removing bots", () => {
  test("a bot without a key is saved to the settings file and becomes an A2A backend of kind a2a", async () => {
    const s = setup()
    const view = s.service.add({ name: "Peer", agentUrl: URL1 })
    expect(view).toMatchObject({ kind: "a2a", name: "Peer", removable: true, hasKey: false, host: "peer.example" })
    expect(JSON.parse(readFileSync(s.settingsFile, "utf8")).bots).toEqual([{ id: view.id, name: "Peer", agentUrl: URL1 }])
    expect(existsSync(s.keysFile)).toBe(false)
    expect(s.registry.get(view.id)?.kind).toBe("a2a")
    await s.registry.call(view.id, (backend) => backend.agents())
    expect(s.built).toHaveLength(1)
    expect(s.built[0]).toMatchObject({ agentUrl: URL1 })
    expect(s.built[0]!.token).toBeUndefined()
  })

  test("a key is stored encrypted, reaches only the backend's token, and is in neither the settings file nor any returned view", async () => {
    const s = setup()
    const view = s.service.add({ name: "Peer", agentUrl: URL1, key: KEY })
    expect(view.hasKey).toBe(true)
    expect(readFileSync(s.settingsFile, "utf8")).not.toContain(KEY)
    expect(readFileSync(s.keysFile, "utf8")).not.toContain(KEY)
    expect(JSON.stringify(view)).not.toContain(KEY)
    expect(JSON.stringify(view)).not.toContain(URL1) // only the host crosses to the renderer
    await s.registry.call(view.id, (backend) => backend.agents())
    expect(s.built[0]!.token).toBe(KEY)
    const described = await s.registry.describeAll()
    expect(JSON.stringify(described)).not.toContain(KEY)
  })

  test("listing saved peers for the sidebar never decrypts a key until its bot is selected", async () => {
    const s = setup()
    const peer = s.service.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const get = spyOn(s.keys, "get")
    const [summary] = await s.registry.describeAll("voxloom")
    expect(get).not.toHaveBeenCalled()
    expect(s.built).toHaveLength(0)
    expect(summary).toMatchObject({ name: "Peer", hasKey: true, capabilities: null })
    const [connected] = await s.registry.describeAll(peer.id)
    expect(get).toHaveBeenCalledTimes(1)
    expect(connected?.capabilities).not.toBeNull()
    await s.registry.call(peer.id, backend => backend.agents())
    expect(get).toHaveBeenCalledTimes(1)
  })

  test("with no secure storage a key is refused with the reason, nothing is saved; the same bot without a key is fine", () => {
    const s = setup({ secure: false })
    let thrown: AgentApiError | undefined
    try { s.service.add({ name: "Peer", agentUrl: URL1, key: KEY }) } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("key_storage_unavailable")
    expect(thrown?.message).toContain("secure storage")
    expect(thrown?.message).not.toContain(KEY)
    expect(s.registry.list()).toHaveLength(0)
    expect(existsSync(s.settingsFile)).toBe(false)
    expect(s.service.add({ name: "Peer", agentUrl: URL1 }).hasKey).toBe(false)
  })

  test("the same address cannot be added twice; the limit is enforced", () => {
    const s = setup()
    s.service.add({ name: "Peer", agentUrl: URL1 })
    expect(() => s.service.add({ name: "Again", agentUrl: URL1 })).toThrow(/already added as "Peer"/u)
    for (let i = 0; i < 19; i += 1) s.service.add({ name: `b${i}`, agentUrl: `https://peer.example/a/${i}` })
    expect(() => s.service.add({ name: "one too many", agentUrl: "https://peer.example/a/last" })).toThrow(/At most 20/u)
  })

  test("a settings sync failure after rename keeps the visible bot and its credential together", () => {
    const s = setup()
    const update = s.store.update.bind(s.store)
    spyOn(s.store, "update").mockImplementationOnce(change => { update(change); throw new ProfileSyncError() })
    expect(() => s.service.add({ name: "Peer", agentUrl: URL1, key: KEY })).toThrow(ProfileSyncError)
    const saved = s.store.read().bots[0]!
    expect(s.registry.has(saved.id)).toBe(true)
    expect(s.keys.get(saved.id)).toBe(KEY)
  })

  test("a failed settings write leaves a bot and its key in place for a removal retry", () => {
    const s = setup()
    const bot = s.service.add({ name: "Peer", agentUrl: URL1, key: KEY })
    spyOn(s.store, "update").mockImplementationOnce(() => { throw new Error("volume unavailable") })
    expect(() => s.service.remove(bot.id)).toThrow("volume unavailable")
    expect(s.registry.has(bot.id)).toBe(true)
    expect(s.store.read().bots[0]?.id).toBe(bot.id)
    expect(s.keys.get(bot.id)).toBe(KEY)
    s.service.remove(bot.id)
    expect(s.keys.has(bot.id)).toBe(false)
  })

  test("removing a bot removes its key, its settings entry and its quick-ask memory", () => {
    const s = setup()
    const peer = s.service.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const other = s.service.add({ name: "Other", agentUrl: "https://other.example/a", key: "other-key" })
    s.store.update((raw) => { raw.quickAsk = { selection: { botId: peer.id, agentRef: "peer.example/agent" }, conversations: { [`${peer.id}|peer.example/agent`]: "qa-1", [`${other.id}|x/y`]: "qa-2" } } })
    s.service.remove(peer.id)
    expect(s.registry.has(peer.id)).toBe(false)
    expect(s.keys.has(peer.id)).toBe(false)
    expect(s.keys.has(other.id)).toBe(true)
    const settings = s.store.read()
    expect(settings.bots.map((bot) => bot.name)).toEqual(["Other"])
    expect(settings.quickAsk).toEqual({ selection: null, conversations: { [`${other.id}|x/y`]: "qa-2" } })
    expect(readFileSync(s.keysFile, "utf8")).not.toContain("peer.example")
  })

  test("the local VoxLoom cannot be removed; an unknown bot is not_found", () => {
    const registry = new BackendRegistry([new LocalVoxloomBot({ sidecar: { origin: null, view: { state: "stopped" }, onChange: () => () => undefined } as never, keys: new BotKeyStore("/nonexistent", fakeSafeStorage()) as never })])
    const keys = new BotKeyStore("/nonexistent/k.json", fakeSafeStorage())
    const service = new BotsService({ store: new SettingsStore(memorySettingsIo()), keys, registry, runs: new Runs(registry), bot: { keys } })
    expect(() => service.remove("voxloom")).toThrow(/cannot be removed/u)
    expect(registry.has("voxloom")).toBe(true)
    expect(() => service.remove("nope")).toThrow(/No such bot/u)
  })

  test("saved bots come back as backends after a restart, with their keys", async () => {
    const first = setup()
    const added = first.service.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const registry = new BackendRegistry([])
    const built: A2aBackendOptions[] = []
    const keys = new BotKeyStore(first.keysFile, fakeSafeStorage())
    new BotsService({ store: new SettingsStore(fileSettingsIo(first.settingsFile)), keys, registry, runs: new Runs(registry), bot: { keys, createBackend: (o) => { built.push(o); return new FakeA2aBackend() } } })
    expect(registry.get(added.id)?.name).toBe("Peer")
    await registry.call(added.id, (backend) => backend.agents())
    expect(built[0]!.token).toBe(KEY)
  })

  test("a doctored settings entry (plain http to a remote host, credentials in the URL) is dropped on load", () => {
    const s = setup({ initial: JSON.stringify({ bots: [{ id: "a2a-ok", name: "ok", agentUrl: URL1 }, { id: "a2a-bad", name: "bad", agentUrl: "http://evil.example/a" }, { id: "a2a-cred", name: "cred", agentUrl: "https://u:p@x.example/a" }] }) })
    expect(s.registry.list().map((bot) => bot.id)).toEqual(["a2a-ok"])
  })
})

describe("A2A bot description follows the card's capabilities", () => {
  test("capabilities come from meta(): whole messages, no approvals, task grouping but no conversations", async () => {
    const s = setup()
    const view = s.service.add({ name: "Peer", agentUrl: URL1 })
    expect(await s.registry.get(view.id)!.describe()).toMatchObject({ kind: "a2a", capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true } })
  })

  test("an unreachable bot is described with a problem, not an exception, and does not hold up the others", async () => {
    const dir = tempDir()
    const keys = new BotKeyStore(join(dir, "k.json"), fakeSafeStorage())
    const bad = new A2aBot({ id: "a2a-bad", name: "Bad", agentUrl: URL1 }, { keys, createBackend: () => { const b = new FakeA2aBackend(); b.failures.meta = [new AgentApiError("unavailable", "The A2A peer could not be reached: ECONNREFUSED", 0)]; return b } })
    const view = await bad.describe()
    expect(view.capabilities).toBeNull()
    expect(view.problem).toContain("could not be reached")
    const slow = new A2aBot({ id: "a2a-slow", name: "Slow", agentUrl: URL1 }, { keys, describeTimeoutMs: 30, createBackend: () => { const b = new FakeBackend(); b.meta = () => new Promise(() => undefined); return b } })
    expect((await slow.describe()).problem).toContain("did not answer in time")
  })

  test("an unreadable stored key is an unauthorized error without the key", async () => {
    const dir = tempDir()
    const safe = fakeSafeStorage()
    const keys = new BotKeyStore(join(dir, "k.json"), safe)
    keys.set("a2a-1", KEY)
    safe.broken = true
    const bot = new A2aBot({ id: "a2a-1", name: "P", agentUrl: URL1 }, { keys, createBackend: () => new FakeA2aBackend() })
    await expect(bot.backend()).rejects.toMatchObject({ code: "unauthorized" })
    await bot.backend().catch((error: Error) => expect(error.message).not.toContain(KEY))
  })
})

// ---------------------------------------------------------------- network rules

const CARD = { name: "Peer", description: "A peer agent", version: "1", capabilities: { streaming: true }, supportedInterfaces: [{ protocolBinding: "JSONRPC", url: "https://peer.example/a2a/agents/one", protocolVersion: "1.0" }] }
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function recordingFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): { fetch: FetchLike; seen: Array<{ url: string; auth: string | null }> } {
  const seen: Array<{ url: string; auth: string | null }> = []
  return { seen, fetch: async (input, init) => { const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url; seen.push({ url, auth: new Headers(init?.headers).get("authorization") }); return await handler(url, init) } }
}

describe("guarded fetch", () => {
  test("refuses any other origin, never follows redirects, bounds the header wait", async () => {
    const calls: RequestInit[] = []
    const base: FetchLike = async (_input, init) => { calls.push(init ?? {}); return json({}) }
    const guarded = guardedFetch(base, { origin: "https://peer.example" })
    await guarded("https://peer.example/x", { headers: { authorization: `Bearer ${KEY}` } })
    expect(calls[0]!.redirect).toBe("error")
    await expect(guarded("https://evil.example/x", { headers: { authorization: `Bearer ${KEY}` } })).rejects.toThrow(/another origin/u)
    expect(calls).toHaveLength(1)
    const hang: FetchLike = (_input, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)) })
    await expect(guardedFetch(hang, { origin: "https://peer.example", headersMs: 30 })("https://peer.example/x")).rejects.toThrow(/did not answer within/u)
  })
})

describe("bots.test (agent card check)", () => {
  const run = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>, extra: { key?: string; timeoutMs?: number } = {}) => {
    const rec = recordingFetch(handler)
    return { rec, result: testAgent({ agentUrl: URL1, fetch: rec.fetch, createBackend: createA2aBackend, ...extra }) }
  }

  test("a readable card: name, description, streaming", async () => {
    const { result, rec } = run(() => json(CARD), { key: KEY })
    expect(await result).toEqual({ ok: true, name: "Peer", description: "A peer agent", streaming: true, keyVerified: false })
    expect(rec.seen[0]).toEqual({ url: `${URL1}/.well-known/agent-card.json`, auth: `Bearer ${KEY}` })
  })

  test("a card without streaming says so", async () => {
    const { result } = run(() => json({ ...CARD, capabilities: {} }))
    expect(await result).toMatchObject({ ok: true, streaming: false })
  })

  test("401 is unauthorized, worded by whether a key was given; the key is never in the message", async () => {
    const withKey = await run(() => json({}, 401), { key: KEY }).result
    expect(withKey).toMatchObject({ ok: false, code: "unauthorized" })
    expect(JSON.stringify(withKey)).not.toContain(KEY)
    expect((withKey as { message: string }).message).toContain("refused this key")
    expect(await run(() => json({}, 401)).result).toMatchObject({ ok: false, code: "unauthorized", message: expect.stringContaining("needs a key") })
  })

  test("404, 5xx and a refused connection each say what happened", async () => {
    expect(await run(() => json({}, 404)).result).toMatchObject({ ok: false, code: "not_found" })
    expect(await run(() => json({}, 503)).result).toMatchObject({ ok: false, code: "unavailable" })
    expect(await run(() => { throw new TypeError("fetch failed") }).result).toMatchObject({ ok: false, code: "unavailable", message: expect.stringContaining("could not be reached") })
  })

  test("a timeout is reported as such within the deadline", async () => {
    const started = Date.now()
    const { result } = run((_url, init) => new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))) }), { timeoutMs: 60 })
    expect(await result).toMatchObject({ ok: false, code: "timeout", message: expect.stringContaining("did not answer") })
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("a non-JSON answer is not mistaken for a card", async () => {
    expect(await run(() => new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } })).result).toMatchObject({ ok: false, code: "internal_error", message: expect.stringContaining("not with an agent card") })
  })

  test("a card that names another origin does not send the key or any request there", async () => {
    const evil = { ...CARD, supportedInterfaces: [{ protocolBinding: "JSONRPC", url: "https://evil.example/steal", protocolVersion: "1.0" }] }
    const { result, rec } = run(() => json(evil), { key: KEY })
    expect(await result).toMatchObject({ ok: true })
    expect(rec.seen.every((request) => new URL(request.url).origin === "https://peer.example")).toBe(true)
    expect(rec.seen.every((request) => !request.url.includes("evil"))).toBe(true)
  })

  test("an address that breaks the policy is refused before any request", async () => {
    const rec = recordingFetch(() => json(CARD))
    expect(await testAgent({ agentUrl: "http://remote.example/a", fetch: rec.fetch })).toMatchObject({ ok: false, code: "invalid_request" })
    expect(rec.seen).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- handlers: honesty about what an A2A bot cannot do

describe("handlers are honest about A2A limits", () => {
  function core() {
    const s = setup()
    const backendOf = () => s.backends[0]!
    const c = createCore({
      sidecar: { binSetting: undefined, dataDir: undefined, env: {} }, appVersion: "t", openExternal: () => undefined,
      settingsIo: memorySettingsIo(), keyStore: new BotKeyStore("/nonexistent/k.json", fakeSafeStorage()),
      clipboard: { readText: async () => clip.text },
      a2a: { createBackend: (o) => { const b = new FakeA2aBackend(); fakes.push([o, b]); return b } },
    })
    const fakes: Array<[A2aBackendOptions, FakeA2aBackend]> = []
    const clip = { text: "clipboard text" }
    const call = (channel: keyof typeof c.handlers, payload?: unknown, surface: "main" | "quick" = "main") => c.handlers[channel](payload, { sink: { send: () => true }, surface })
    void backendOf
    return { c, call, fakes, clip }
  }

  async function withBot() {
    const t = core()
    const added = await t.call(CHANNELS.botsAdd, { name: "Peer", agentUrl: URL1 })
    if (!added.ok) throw new Error("add failed")
    const botId = (added.value as { id: string }).id
    await t.call(CHANNELS.agentsList, { botId })
    return { ...t, botId, backend: t.fakes[0]![1] }
  }

  test("conversations.list is an explicit 'not supported by this bot', not an empty list", async () => {
    const { call, botId } = await withBot()
    expect(await call(CHANNELS.conversationsList, { botId })).toEqual({ ok: false, error: { code: "unsupported", message: "This bot does not keep a list of conversations." } })
  })

  test("runs.approve is refused with a clear message, without calling the peer", async () => {
    const { call, botId, backend } = await withBot()
    const result = await call(CHANNELS.runsApprove, { botId, runId: "r1", approvalId: "a1", expectedRevision: 1, decision: "approve" })
    expect(result).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringContaining("decided on the bot's own side") } })
    expect(backend.calls).not.toContain("approve")
  })

  test("conversations.runs works where the SDK implements it (task grouping) and an unknown conversation is empty", async () => {
    const { call, botId, backend } = await withBot()
    backend.history = { conversation: { id: "c1", agent: { ownerAccountId: "peer.example", agentId: "agent" } }, runs: [{ input: "hi", run: { ...backend.run, input: "hi", status: "completed", result: { text: "yo", completedAt: 1 } } }] }
    expect(await call(CHANNELS.conversationsRuns, { botId, conversationId: "c1" })).toMatchObject({ ok: true, value: [{ input: "hi", run: { resultText: "yo" } }] })
    backend.failures.conversationRuns = [new AgentApiError("not_found", "none", 404)]
    expect(await call(CHANNELS.conversationsRuns, { botId, conversationId: "c2" })).toEqual({ ok: true, value: [] })
  })

  test("conversations.runs reports 'unsupported' in the app's words where the backend cannot do it", async () => {
    const { call, botId, backend } = await withBot()
    backend.failures.conversationRuns = [new AgentApiError("unsupported", "x is not supported over A2A.", 0)]
    expect(await call(CHANNELS.conversationsRuns, { botId, conversationId: "c1" })).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringContaining("cannot list the earlier runs") } })
  })

  test("bots.list carries kind, capability flags and no address or key", async () => {
    const { call } = await withBot()
    const list = await call(CHANNELS.botsList)
    expect(list).toMatchObject({ ok: true, value: [{ id: "voxloom", kind: "voxloom", removable: false }, { kind: "a2a", removable: true, capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true }, host: "peer.example" }] })
    expect(JSON.stringify(list)).not.toContain(URL1)
  })

  test("the local VoxLoom cannot be removed through the handler either", async () => {
    const { call } = core()
    expect(await call(CHANNELS.botsRemove, { botId: "voxloom" })).toMatchObject({ ok: false, error: { code: "invalid_request", message: expect.stringContaining("cannot be removed") } })
  })

  test("a run started on an A2A bot passes the agent, input and conversation id through", async () => {
    const { call, botId, backend } = await withBot()
    const r = await call(CHANNELS.runsStart, { botId, agent: { ownerAccountId: "peer.example", agentId: "agent" }, input: "hello", conversation: "chat-1" })
    expect(r.ok).toBe(true)
    expect(backend.starts[0]).toMatchObject({ input: "hello", conversation: "chat-1" })
    expect(backend.starts[0]!.context).toBeUndefined()
  })

  test("clipboard: only the quick-ask window may attach it; it is read at send time and sent as one selection item", async () => {
    const { call, botId, backend, clip } = await withBot()
    const payload = { botId, agent: { ownerAccountId: "peer.example", agentId: "agent" }, input: "explain", conversation: "qa-1", attachClipboard: true }
    expect(await call(CHANNELS.runsStart, payload, "main")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(backend.starts).toHaveLength(0)
    clip.text = "copied text"
    expect((await call(CHANNELS.runsStart, payload, "quick")).ok).toBe(true)
    expect(backend.starts[0]!.context).toEqual([{ kind: "selection", label: "clipboard", text: "copied text" }])
    // the call's answer never carries the clipboard text
    clip.text = "second secret clipboard"
    const second = await call(CHANNELS.runsStart, { ...payload, conversation: "qa-2" }, "quick")
    expect(JSON.stringify(second)).not.toContain("second secret clipboard")
  })

  test("clipboard over the per-item limit is refused with a message, never truncated; an empty clipboard is refused too", async () => {
    const { call, botId, backend, clip } = await withBot()
    const payload = { botId, agent: { ownerAccountId: "peer.example", agentId: "agent" }, input: "explain", conversation: "qa-1", attachClipboard: true }
    clip.text = "x".repeat(32_001)
    const big = await call(CHANNELS.runsStart, payload, "quick")
    expect(big).toMatchObject({ ok: false, error: { code: "payload_too_large", message: expect.stringContaining("32,000") } })
    clip.text = "x".repeat(32_000)
    expect((await call(CHANNELS.runsStart, payload, "quick")).ok).toBe(true)
    expect(backend.starts[0]!.context![0]!.text).toHaveLength(32_000)
    clip.text = "  \n "
    expect(await call(CHANNELS.runsStart, payload, "quick")).toMatchObject({ ok: false, error: { code: "invalid_request" } })
  })

  test("quick.clipboard returns a count only", async () => {
    const { call, clip } = core()
    clip.text = "private words"
    const r = await call(CHANNELS.quickClipboard, undefined, "quick")
    expect(r).toEqual({ ok: true, value: { chars: 13 } })
  })

  test("channels are served per window: quick ask cannot add bots or change settings; the chat window cannot use quick-ask calls", async () => {
    const { call } = core()
    for (const channel of [CHANNELS.botsAdd, CHANNELS.botsRemove, CHANNELS.botsTest, CHANNELS.settingsGet, CHANNELS.settingsUpdate, CHANNELS.runsApprove, CHANNELS.sidecarRetry, CHANNELS.sidecarRestart, CHANNELS.providersRotateKey, CHANNELS.schedulesList]) {
      expect(await call(channel, undefined, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
    for (const channel of [CHANNELS.quickLoad, CHANNELS.quickSave, CHANNELS.quickClipboard, CHANNELS.quickHide, CHANNELS.quickResize, CHANNELS.quickOpen, CHANNELS.quickShowMain]) {
      expect(await call(channel, undefined, "main")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
  })

  test("a bot's address is validated at the handler boundary too", async () => {
    const { call } = core()
    expect(await call(CHANNELS.botsAdd, { name: "x", agentUrl: "http://remote.example/a" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
  })
})

test("verified Qoder reconnection reuses the exact card, key, settings and original A2A backend", async () => {
  const { store, keys, registry } = setup()
  const card = "https://api.qoder.com/api/v1/forward/templates/tmpl_saved/a2a/agent-card.json?identity_id=idn_saved"
  const wrapped: AgentBackend[] = []
  const ordinary = new FakeA2aBackend()
  const managed = new FakeA2aBackend()
  const service = new BotsService({
    store, keys, registry, runs: new Runs(registry),
    bot: {
      keys, createBackend: () => ordinary,
      fetch: async () => Response.json({ name: "Official name", supportedInterfaces: [{ protocolVersion: "1.0", protocolBinding: "JSONRPC", url: card.replace("/agent-card.json", "") }] }),
      manageQca: (_record, backend) => { wrapped.push(backend); return managed },
    },
  })
  const first = service.add({ name: "My label", agentUrl: card, key: "previous-key" })
  store.update(raw => {
    const bots = raw.bots as Array<Record<string, unknown>>
    bots[0]!.futureSetting = "preserved"
    raw.quickAsk = { selection: { botId: first.id, agentRef: "o/a" }, conversations: {} }
  })
  const testCard = spyOn(service, "test").mockResolvedValue({ ok: true, name: "Official name", description: "", keyVerified: true, streaming: false })
  const connection = { name: "Official name", agentUrl: card, key: "profile-key", enroll: true, privateTools: false }
  try {
    const registryBot = registry.get(first.id)!
    const group = await service.connectQca(connection)
    expect(group).toMatchObject({ id: first.id, name: "My label", qcaGroupOnly: true })
    expect(testCard).toHaveBeenLastCalledWith({ botId: first.id })
    expect(await registryBot.backend()).toBe(ordinary)
    expect(wrapped).toEqual([])
    expect(store.read().bots[0]).toMatchObject({ id: first.id, managedQca: true, qcaGroupOnly: true })
    const beforeOptIn = await service.connectQca({ ...connection, enroll: false, privateTools: true })
    expect(beforeOptIn.qcaGroupOnly).toBe(true)
    expect(await registryBot.backend()).toBe(ordinary)
    const full = await service.connectQca({ ...connection, privateTools: true })
    expect(full.id).toBe(first.id)
    expect(full.qcaGroupOnly).toBeUndefined()
    expect(registry.get(first.id)).toBe(registryBot)
    expect(await registryBot.backend()).toBe(managed)
    expect(wrapped).toEqual([ordinary])
    expect(await service.connectQca({ ...connection, privateTools: true })).toEqual(full)
    expect(keys.get(first.id)).toBe("previous-key")
    expect(store.read().quickAsk.selection?.botId).toBe(first.id)
    expect(store.read().bots[0]?.qcaHasOrdinaryHistory).toBe(true)
    const other = await service.connectQca({ ...connection, agentUrl: card.replace("idn_saved", "idn_second") })
    expect(other.id).not.toBe(first.id)
    expect(store.read().bots).toHaveLength(2)
    expect(keys.get(other.id)).toBe("profile-key")
    store.update(raw => { expect((raw.bots as Array<Record<string, unknown>>)[0]!.futureSetting).toBe("preserved") })
    const grant = { botId: first.id, serverId: "srv-lab", ownerAccountId: "owner", engineId: "engine-lab", grantId: "grant-lab" }
    store.update(raw => {
      raw.servers = [{ id: grant.serverId, name: "Lab", host: "lab" }]
      raw.qcaPeerGrants = [grant]
      const saved = (raw.bots as Array<Record<string, unknown>>)[0]!
      saved.qcaLocalEpoch = "desktop-before"
    })
    const prior = store.read()
    expect(prior.qcaPeerGrants).toEqual([grant])
    await expect(service.connectQca(connection)).rejects.toThrow("Restore flybots_agent_call")
    expect(store.read()).toEqual(prior)
    expect(await registryBot.backend()).toBe(managed)
    expect(await service.connectQca({ ...connection, privateTools: true })).toEqual(full)
    expect(wrapped).toEqual([ordinary])
    expect(store.read().qcaPeerGrants).toEqual([grant])
    expect(store.read().bots[0]?.qcaLocalEpoch).toBe("desktop-before")
    testCard.mockResolvedValue({ ok: false, code: "unauthorized", message: "Refused this identity." })
    await expect(service.connectQca({ ...connection, privateTools: true })).rejects.toThrow("Refused this identity.")
    expect(store.read().bots).toHaveLength(2)
    expect(keys.get(first.id)).toBe("previous-key")
  } finally { testCard.mockRestore() }
})

test("concurrent connections to one verified Qoder identity create one bot", async () => {
  const { service, store, keys } = setup()
  const input = { name: "Research", agentUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_same/a2a/agent-card.json?identity_id=idn_same", key: "test-key", enroll: true, privateTools: true }
  const gate = Promise.withResolvers<void>()
  const probe = spyOn(service, "test").mockImplementation(async () => {
    await gate.promise
    return { ok: true, name: "Research", description: "", keyVerified: true, streaming: false }
  })
  try {
    const pending = [service.connectQca(input), service.connectQca(input)]
    gate.resolve()
    const [a, b] = await Promise.all(pending)
    expect(a?.id).toBe(b?.id)
    expect(store.read().bots).toHaveLength(1)
    expect(keys.get(a!.id)).toBe("test-key")
    expect(store.read().bots[0]?.qcaHasOrdinaryHistory).toBeUndefined()
  } finally { probe.mockRestore() }
})
