// Task 3 (desktop A2A gateway): the A2aShellService over BotsService/A2aBot, the MAIN-window-only IPC channels,
// and the renderer-side AgentBackend proxy. Fake backends are injected through BotsService's factory (no module mocks).
import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError, type AgentBackend, type ConversationHistory, type LoggedRunEvent, type RunView } from "../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend, type A2aBackendOptions } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { A2aShellService, type A2aShellDeps, type A2aShellOptions } from "../src/main/a2a-shell.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { noBundleFiles, BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { fileSettingsIo, SettingsStore } from "../src/main/settings.ts"
import { a2aRunChannel, CHANNELS, createA2aBackendProxy, type A2aShellClient, type A2aPickedFile, type InvokeChannel, type Surface } from "../src/shared/ipc.ts"
import type { Result } from "../src/shared/model.ts"
import type { A2aBot } from "../src/qca-ui/a2a-model.ts"
import { FakeA2aBackend, FakeBackend, FakeBot, fakeSafeStorage, logged, runView, secureDeps } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const KEY = `vlu_${"k".repeat(43)}`
const PIN = "a".repeat(64)
const URL1 = "https://peer.example/a2a/agents/one"
const CONNECTION = JSON.stringify({ format: "flybots.a2a.v1", name: "Peer", agentUrl: URL1, key: KEY, pin: PIN })
const AGENT = { ownerAccountId: "peer.example", agentId: "agent" }

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const until = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Resolves with the pending value, or rejects after `ms` — a hung iterator fails the test instead of stalling it. */
async function within<T>(pending: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms) })
  try { return await Promise.race([pending, timeout]) } finally { if (timer !== undefined) clearTimeout(timer) }
}

function setup(options: Pick<A2aShellDeps, "files" | "preview"> & { sdk?: (options: A2aBackendOptions) => AgentBackend; clipboard?: string; shell?: A2aShellOptions; onBackend?: (backend: FakeA2aBackend, index: number) => void } = {}) {
  const dir = tempDir()
  const settingsFile = join(dir, "settings.json")
  const keysFile = join(dir, "bot-keys.json")
  const store = new SettingsStore(fileSettingsIo(settingsFile))
  const keys = new BotKeyStore(keysFile, fakeSafeStorage(true))
  const registry = new BackendRegistry([])
  const built: A2aBackendOptions[] = []
  const backends: FakeA2aBackend[] = []
  const createBackend = (backendOptions: A2aBackendOptions): AgentBackend => {
    built.push(backendOptions)
    const backend = new FakeA2aBackend()
    options.onBackend?.(backend, backends.length)
    backends.push(backend)
    return backend
  }
  const runs = new Runs(registry)
  const bots = new BotsService({ store, keys, registry, runs, bot: { keys, createBackend: options.sdk ?? createBackend, artifactCacheDir: join(dir, "cache") } })
  const clipboard = { readText: async () => options.clipboard ?? "" }
  const shell = new A2aShellService({ registry, bots, clipboard, ...(options.files && { files: options.files }), ...(options.preview && { preview: options.preview }), options: { attachGraceMs: 100, cancelGraceMs: 100, ...options.shell } })
  const sent: Array<{ channel: string; message: unknown }> = []
  const listeners = new Map<string, Set<(message: never) => void>>()
  const sink = {
    send: (channel: string, message: unknown): boolean => {
      sent.push({ channel, message })
      for (const listener of [...(listeners.get(channel) ?? [])]) listener(message as never)
      return true
    },
  }
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/a2a-shell-test", retry: async () => undefined } as never
  const holder = { login: "ok", current: () => null } as never
  const settings = new SettingsService({ store, keys, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: noBundleFiles })
  const handlers = createHandlers({
    ...secureDeps(registry), sidecar, keys: holder, registry, runs, bots, bundles, settings, store, clipboard,
    a2aShell: shell, appVersion: "0.0.0", openExternal: () => undefined,
  })
  const call = <T,>(channel: InvokeChannel, payload?: unknown, surface: Surface = "main"): Promise<Result<T>> =>
    handlers[channel](payload, { sink: sink as never, surface }) as Promise<Result<T>>
  const client: A2aShellClient = {
    a2aShell: {
      bots: () => call(CHANNELS.a2aShellBots),
      paste: () => call(CHANNELS.a2aShellPaste),
      remove: (botId) => call(CHANNELS.a2aShellRemove, { botId }),
      card: (botId) => call(CHANNELS.a2aShellCard, { botId }),
      run: (input) => call(CHANNELS.a2aShellRun, input),
      events: (input) => call(CHANNELS.a2aShellEvents, input),
      cancel: (botId, runId) => call(CHANNELS.a2aShellCancel, { botId, runId }),
      historyRead: () => call(CHANNELS.a2aShellHistoryRead),
      historyWrite: (botId, snapshot) => call(CHANNELS.a2aShellHistoryWrite, { botId, snapshot }),
    },
    onA2aRun(runId, listener) {
      const channel = a2aRunChannel(runId)
      const set = listeners.get(channel) ?? new Set()
      set.add(listener as (message: never) => void)
      listeners.set(channel, set)
      return () => { set.delete(listener as (message: never) => void) }
    },
  }
  return { shell, bots, keys, registry, store, settingsFile, keysFile, built, backends, sent, sink, call, client }
}

test("desktop attachments pass through proxy, IPC and SDK, then preview and save from the cache", async () => {
  const dir = tempDir()
  const source = join(dir, "note.txt"), destination = join(dir, "saved.png")
  writeFileSync(source, "hello")
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  let preview = "", sent: unknown, sdkOptions: A2aBackendOptions | undefined
  const s = setup({
    files: { chooseOpen: async () => [source], chooseSave: async () => ({ path: destination, exists: false }) },
    preview: async bytes => { preview = Buffer.from(bytes).toString("base64") },
    sdk(options) {
      sdkOptions = options
      return createA2aBackend({ ...options, card: { name: "Peer" }, fetch: (async (_url, init) => {
        const request = JSON.parse(String(init?.body))
        sent = request.params.message.parts
        return Response.json({ jsonrpc: "2.0", id: request.id, result: { message: { parts: [{ raw: image, filename: "reply.png", mediaType: "image/png" }] } } })
      }) as typeof fetch })
    },
  })
  const botId = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY }).id
  const pick = await s.call<A2aPickedFile[]>(CHANNELS.a2aPickFiles, { botId })
  if (!pick.ok) throw Error(pick.error.message)
  const handle = pick.value[0]!.handle
  expect(pick.value).toEqual([{ handle, name: "note.txt", sizeBytes: 5, mediaType: "text/plain" }])
  await expect(s.shell.run({ botId, op: "start", agent: AGENT, input: "", handles: [handle] }, {})).rejects.toThrow("Attachment unavailable")
  const proxy = createA2aBackendProxy(s.client, botId)
  const input = { agent: AGENT, input: "", fileRefs: [{ uploadId: handle }] }
  const run = await proxy.startRun(input)
  expect(sent).toEqual([{ text: "" }, { raw: "aGVsbG8=", filename: "note.txt", mediaType: "text/plain" }])
  expect(run.artifacts?.map(file => file.source?.direction)).toEqual(["sent", "received"])
  expect(JSON.stringify(run)).not.toContain(image)
  await expect(proxy.startRun(input)).rejects.toThrow("Attachment unavailable")
  const file = { botId, runId: run.taskId, revisionId: run.artifacts![1]!.revisionId, name: "reply.png" }
  const fresh = createA2aBackend(sdkOptions!)
  const cached = await fresh.getRunArtifactContent!(file.runId, file.revisionId)
  expect(Buffer.from(cached.bytes).toString("base64")).toBe(image)
  expect(await s.call(CHANNELS.a2aShowFile, { ...file, action: "preview" })).toEqual({ ok: true, value: null })
  expect(preview).toBe(image)
  expect(await s.call(CHANNELS.a2aShowFile, { ...file, action: "save" })).toEqual({ ok: true, value: null })
  expect(readFileSync(destination).toString("base64")).toBe(image)
  expect((await s.call(CHANNELS.a2aShowFile, { ...file, action: "save", name: "../reply.png" })).ok).toBe(false)
  rmSync(destination)
  const { botId: bot, runId } = file
  const both = run.artifacts!.map(({ revisionId, name }) => ({ revisionId, name }))
  expect(await s.call(CHANNELS.a2aSaveFiles, { botId: bot, runId, files: both })).toEqual({ ok: true, value: null })
  const zip = readFileSync(destination)
  for (const part of ["PK\u0003\u0004", "note.txt", "hello", "reply.png"]) expect(zip.includes(part)).toBe(true)
  expect(zip.includes(Buffer.from(image, "base64"))).toBe(true)
  for (const files of [[], [{ ...both[0]!, name: "../note.txt" }], [{ ...both[0]!, path: "/x" }]]) expect((await s.call(CHANNELS.a2aSaveFiles, { botId: bot, runId, files })).ok).toBe(false)
  const lost = await s.call(CHANNELS.a2aSaveFiles, { botId: bot, runId, files: [both[0]!, { revisionId: "gone", name: "lost.txt" }] })
  expect(lost).toMatchObject({ ok: false, error: { message: expect.stringContaining("lost.txt: ") } })
  s.shell.dispose()
})

describe("a2aBots projection", () => {
  test("projects imported peers with a logical scope, never a callable URL or key", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const rows = await s.shell.a2aBots()
    expect(rows).toEqual([{ id: view.id, kind: "a2a", name: "Peer", host: "peer.example", agentUrl: `https://${view.id}.invalid/agent`, description: "", streaming: false, state: "ready" }])
    expect(JSON.stringify(rows)).not.toContain(KEY)
    expect(JSON.stringify(rows)).not.toContain(PIN)
  })

  test("a refused key marks the bot invalid with its reason; an unreachable peer is unreachable", async () => {
    const s = setup({ onBackend: (backend, index) => {
      backend.failures.meta = [index === 0
        ? new AgentApiError("unauthorized", "The peer refused the access key.", 401)
        : new AgentApiError("unavailable", "The A2A peer could not be reached: fetch failed", 0)]
    } })
    const refused = s.bots.add({ name: "Refused", agentUrl: URL1, key: KEY })
    const offline = s.bots.add({ name: "Offline", agentUrl: "https://down.example/a2a" })
    const rows = await s.shell.a2aBots()
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(byId.get(refused.id)).toMatchObject({ state: "invalid" })
    expect(byId.get(refused.id)?.problem).toContain("refused")
    expect(byId.get(offline.id)).toMatchObject({ state: "unreachable" })
    expect(byId.get(offline.id)?.problem).toBeDefined()
    expect(JSON.stringify(rows)).not.toContain(KEY)
  })

  test("the local VoxLoom is not an A2A row", async () => {
    const s = setup()
    s.registry.add(new FakeBot("voxloom", new FakeBackend()))
    expect(await s.shell.a2aBots()).toEqual([])
  })

  test("a transient not_found (a missing task or run) does not mark the connection invalid", async () => {
    const s = setup({ onBackend: (backend) => { backend.failures.meta = [new AgentApiError("not_found", "The requested task was not found.", 404)] } })
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const rows = await s.shell.a2aBots()
    expect(rows.find((row) => row.id === view.id)).toMatchObject({ state: "unreachable" })
  })

  test("an endpoint that answers 404 for the card itself marks the connection invalid", async () => {
    const s = setup({ onBackend: (backend) => { backend.failures.meta = [new AgentApiError("not_found", "The A2A endpoint was not found.", 404)] } })
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const rows = await s.shell.a2aBots()
    expect(rows.find((row) => row.id === view.id)).toMatchObject({ state: "invalid" })
  })
})

describe("a2aPaste", () => {
  test("imports the clipboard connection in the main process; key and pin never cross to the page", async () => {
    const s = setup({ clipboard: CONNECTION })
    const result = await s.shell.a2aPaste()
    expect(result.bot).toMatchObject({ kind: "a2a", name: "Peer", host: "peer.example", agentUrl: `https://${result.bot.id}.invalid/agent`, description: "A peer", streaming: true, state: "ready" })
    expect(s.registry.has(result.bot.id)).toBe(true)
    expect(s.keys.has(result.bot.id)).toBe(true)
    expect(readFileSync(s.settingsFile, "utf8")).not.toContain(KEY)
    expect(readFileSync(s.settingsFile, "utf8")).not.toContain(PIN)
    expect(JSON.stringify(result)).not.toContain(URL1)
    expect(JSON.stringify(result)).not.toContain(KEY)
    expect(JSON.stringify(result)).not.toContain(PIN)
  })

  test("an empty or malformed clipboard is refused with an actionable message and adds nothing", async () => {
    for (const clipboard of ["", "not json", JSON.stringify({ format: "flybots.a2a.v1", name: "x", agentUrl: "http://insecure.example/a", key: KEY, pin: PIN })]) {
      const s = setup({ clipboard })
      let thrown: AgentApiError | undefined
      try { await s.shell.a2aPaste() } catch (error) { thrown = error as AgentApiError }
      expect(thrown?.code).toBe("invalid_request")
      expect(thrown?.message).toContain("Copy a Flybots A2A connection")
      expect(s.store.read().bots).toEqual([])
    }
  })

  test("a QCA Forward card URL is refused with Connect Qoder guidance before any peer test", async () => {
    // The real misuse: the card's RPC address hides in supportedInterfaces, it authenticates with the
    // Qoder PAT and has no pin — the generic Share path can only fail with a misleading error.
    const cardUrls = [
      "https://api.qoder.com/api/v1/forward/templates/tpl_9f2/a2a/agent-card.json?identity_id=id_7",
      "https://api.qoder.com.cn/api/v1/forward/templates/tpl_9f2/a2a/agent-card.json?identity_id=id_7",
      "  https://api.qoder.com/api/v1/forward/templates/tpl_9f2/a2a/agent-card.json \n",
    ]
    for (const clipboard of cardUrls) {
      const s = setup({ clipboard })
      let thrown: AgentApiError | undefined
      try { await s.shell.a2aPaste() } catch (error) { thrown = error as AgentApiError }
      expect(thrown?.code).toBe("qca_forward_card")
      expect(thrown?.message).toContain("Qoder Cloud Agent card")
      expect(thrown?.message).toContain("Connect Qoder")
      expect(thrown?.message).toContain("Flybots Share")
      expect(s.built).toEqual([]) // refused before any backend is built or any request is made
      expect(s.store.read().bots).toEqual([])
    }
  })

  test("lookalike URLs are not QCA cards and keep the generic Share-connection refusal", async () => {
    const lookalikes = [
      "https://evil.example/api/v1/forward/templates/t/a2a/agent-card.json",
      "https://api.qoder.com.evil.example/api/v1/forward/templates/t/a2a/agent-card.json",
      "http://api.qoder.com/api/v1/forward/templates/t/a2a/agent-card.json",
      "https://api.qoder.com/api/v1/forward/templates/t/a2a/other.json",
      "https://api.qoder.com/api/v1/sessions/t/a2a/agent-card.json",
    ]
    for (const clipboard of lookalikes) {
      const s = setup({ clipboard })
      let thrown: AgentApiError | undefined
      try { await s.shell.a2aPaste() } catch (error) { thrown = error as AgentApiError }
      expect(thrown?.code).toBe("invalid_request")
      expect(thrown?.message).toContain("Copy a Flybots A2A connection")
      expect(s.store.read().bots).toEqual([])
    }
  })

  test("a key the peer refuses is not imported", async () => {
    const s = setup({ clipboard: CONNECTION, onBackend: (backend) => { backend.failures.conversationRuns = [new AgentApiError("unauthorized", "The peer refused the access key.", 401)] } })
    let thrown: AgentApiError | undefined
    try { await s.shell.a2aPaste() } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("unauthorized")
    expect(s.store.read().bots).toEqual([])
  })

  test("a card that answers but never verifies the key (ok:true, keyVerified:false) is not imported and never reaches add", async () => {
    const s = setup({ clipboard: CONNECTION })
    // The narrow gap the refused-key test above cannot reach: bots.test succeeds, yet the key was never
    // positively verified. Inject that exact result and watch that a2aPaste refuses before calling add.
    s.bots.test = async () => ({ ok: true, name: "Peer", description: "A peer", streaming: true, keyVerified: false })
    const addCalls: unknown[] = []
    const realAdd = s.bots.add.bind(s.bots)
    s.bots.add = (input) => { addCalls.push(input); return realAdd(input) }
    let thrown: AgentApiError | undefined
    try { await s.shell.a2aPaste() } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("not_granted")
    expect(thrown?.message).toContain("did not verify this key")
    expect(addCalls).toEqual([])
    expect(s.store.read().bots).toEqual([])
  })
})

describe("a2aRemove and a2aScan", () => {
  test("remove deletes the bot and its stored key; an unknown bot is not_found", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    await s.shell.a2aRemove({ botId: view.id })
    expect(s.registry.has(view.id)).toBe(false)
    expect(s.keys.has(view.id)).toBe(false)
    expect(s.store.read().bots).toEqual([])
    let thrown: AgentApiError | undefined
    try { await s.shell.a2aRemove({ botId: "a2a-missing" }) } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("not_found")
  })

  test("desktop scan is unsupported and points at paste", async () => {
    const s = setup()
    let thrown: AgentApiError | undefined
    try { await s.shell.a2aScan() } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("unsupported")
    expect(thrown?.message).toContain("Paste")
  })
})

describe("backend and card", () => {
  test("a2aBackend is the vendored backend with the keyring key and a fetch guarded to the bot's origin", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const backend = await s.shell.a2aBackend({ botId: view.id })
    expect((await backend.meta()).backend).toBe("a2a")
    expect(s.built[0]?.token).toBe(KEY)
    expect(typeof s.built[0]?.fetch).toBe("function")
    let thrown: Error | undefined
    try { await s.built[0]!.fetch!("https://evil.example/steal") } catch (error) { thrown = error as Error }
    expect(thrown?.message).toContain("another origin")
  })

  test("the card channel answers meta and agents without the key", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const result = await s.call<{ meta: { backend?: string }; agents: Array<{ ref: string }> }>(CHANNELS.a2aShellCard, { botId: view.id })
    expect(result.ok).toBe(true)
    expect(result.ok && result.value.meta.backend).toBe("a2a")
    expect(result.ok && result.value.agents[0]?.ref).toBe("peer.example/agent")
    expect(JSON.stringify(result)).not.toContain(KEY)
  })
})

describe("runs, events and cancel over IPC", () => {
  test("start answers the run view and streams events on the run's own channel, ending with the final view", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const started = await s.call<RunView>(CHANNELS.a2aShellRun, { op: "start", botId: view.id, agent: AGENT, input: "hi", conversation: "c1" })
    expect(started.ok && started.value.taskId).toBe("run-1")
    expect(s.backends[0]?.starts[0]?.idempotencyKey).toBeDefined()
    const attached = await s.call(CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1" })
    expect(attached).toEqual({ ok: true, value: null })
    const backend = s.backends[0]!
    backend.feed.emit(logged(1, { kind: "body.commit", outputId: "o1", text: "hello" }))
    await waitFor(() => s.sent.some((frame) => frame.channel === "flybots:a2aRun:run-1" && (frame.message as { type: string }).type === "event"), "the event frame")
    backend.run = runView({ status: "completed", result: { text: "hello", completedAt: 2 } })
    backend.feed.finish()
    await waitFor(() => s.sent.some((frame) => (frame.message as { type: string }).type === "end"), "the end frame")
    const end = s.sent.find((frame) => (frame.message as { type: string }).type === "end")!.message as { type: "end"; run: RunView | null; error: unknown }
    expect(end.run?.status).toBe("completed")
    expect(end.error).toBeNull()
    expect(JSON.stringify(s.sent)).not.toContain(KEY)
  })

  test("get and history read the run and the conversation through the run channel", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const got = await s.call<RunView>(CHANNELS.a2aShellRun, { op: "get", botId: view.id, runId: "run-1" })
    expect(got.ok && got.value.taskId).toBe("run-1")
    const history = await s.call<ConversationHistory>(CHANNELS.a2aShellRun, { op: "history", botId: view.id, conversationId: "c1", limit: 50 })
    expect(history.ok && history.value.conversation.id).toBe("c1")
  })

  test("cancel asks the backend and answers the run", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const cancelled = await s.call<RunView>(CHANNELS.a2aShellCancel, { botId: view.id, runId: "run-1" })
    expect(cancelled.ok && cancelled.value.cancellationRequested).toBe(true)
    expect(s.backends[0]?.cancelled).toEqual(["run-1"])
  })

  test("a window that navigates away or closes detaches: its streams stop", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    await s.call(CHANNELS.a2aShellRun, { op: "start", botId: view.id, agent: AGENT, input: "hi", conversation: "c1" })
    await s.call(CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1" })
    expect(s.shell.open).toBe(1)
    s.shell.detach(s.sink as never)
    expect(s.shell.open).toBe(0)
    const before = s.sent.length
    s.backends[0]!.feed.emit(logged(1, { kind: "status", code: "running" }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(s.sent.length).toBe(before)
  })

  test("the events channel can detach one run for this window", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    await s.call(CHANNELS.a2aShellRun, { op: "start", botId: view.id, agent: AGENT, input: "hi", conversation: "c1" })
    await s.call(CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1" })
    expect(s.shell.open).toBe(1)
    const detached = await s.call(CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1", detach: true })
    expect(detached).toEqual({ ok: true, value: null })
    expect(s.shell.open).toBe(0)
  })
})

describe("the AgentBackend proxy", () => {
  test("runs, streams and cancels through the shell API only", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1, key: KEY })
    const proxy = createA2aBackendProxy(s.client, view.id)
    expect((await proxy.meta()).backend).toBe("a2a")
    expect((await proxy.agents())[0]?.ref).toBe("peer.example/agent")
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    expect(run.taskId).toBe("run-1")
    const events: LoggedRunEvent[] = []
    const iterating = (async () => { for await (const event of proxy.events(run.taskId)) events.push(event) })()
    await waitFor(() => (s.backends[0]?.feed.opened ?? 0) > 0, "the event stream to open")
    s.backends[0]!.feed.emit(logged(1, { kind: "body.commit", outputId: "o1", text: "hello" }))
    s.backends[0]!.run = runView({ status: "completed", result: { text: "hello", completedAt: 2 } })
    s.backends[0]!.feed.finish()
    await iterating
    expect(events).toHaveLength(1)
    expect(events[0]?.event).toMatchObject({ kind: "body.commit", text: "hello" })
    expect((await proxy.getRun(run.taskId)).taskId).toBe("run-1")
    expect((await proxy.conversationRuns("c1", { limit: 10 })).conversation.id).toBe("c1")
    const cancelled = await proxy.cancel(run.taskId)
    expect(cancelled.cancellationRequested).toBe(true)
    let thrown: AgentApiError | undefined
    try { await proxy.approve(run.taskId, "ap1", { expectedRevision: 1, decision: "approve" }) } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("unsupported")
    expect(JSON.stringify(s.sent)).not.toContain(KEY)
  })

  test("a broken stream surfaces its error instead of ending silently", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const iterating = (async () => { for await (const _event of proxy.events(run.taskId)) { /* drain */ } })()
    await waitFor(() => (s.backends[0]?.feed.opened ?? 0) > 0, "the event stream to open")
    s.backends[0]!.feed.fail(new AgentApiError("unavailable", "The A2A peer could not be reached.", 0))
    let thrown: AgentApiError | undefined
    try { await iterating } catch (error) { thrown = error as AgentApiError }
    expect(thrown?.code).toBe("unavailable")

    // Immediate retry within 5s opens a fresh stream rather than replaying the broken stream's cached error.
    s.backends[0]!.feed = new FakeA2aBackend().feed
    s.backends[0]!.feed.emit(logged(1, { kind: "body.commit", outputId: "o1", text: "recovered answer" }))
    s.backends[0]!.run = runView({ status: "completed", result: { text: "recovered answer", completedAt: 3 } })
    s.backends[0]!.feed.finish()
    const recovered: LoggedRunEvent[] = []
    for await (const event of proxy.events(run.taskId)) recovered.push(event)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.event).toMatchObject({ kind: "body.commit", text: "recovered answer" })
  })
})

describe("stream lifecycle: every close path ends the iterator", () => {
  test("the attach grace expires: an unwatched stream closes and pumps nothing", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    await s.call(CHANNELS.a2aShellRun, { op: "start", botId: view.id, agent: AGENT, input: "hi", conversation: "c1" })
    expect(s.shell.open).toBe(1)
    await waitFor(() => s.shell.open === 0, "the attach grace to close the unwatched stream")
    const before = s.sent.length
    s.backends[0]!.feed.emit(logged(1, { kind: "status", code: "running" }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(s.sent.length).toBe(before)
  })

  test("the cancel grace expires: the proxy iterator ends in bounded time instead of hanging", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const iterating = (async () => { for await (const _event of proxy.events(run.taskId)) { /* drain */ } })()
    await waitFor(() => (s.backends[0]?.feed.opened ?? 0) > 0, "the event stream to open")
    await proxy.cancel(run.taskId)
    await within(iterating, 2_000, "the iterator to end after the cancel grace")
    expect(s.shell.open).toBe(0)
  })

  test("stopBot ends a watched iterator with a reason frame", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const gen = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    const pending = gen.next()
    await waitFor(() => (s.backends[0]?.feed.opened ?? 0) > 0, "the event stream to open")
    s.shell.stopBot(view.id)
    const first = await within(pending, 2_000, "the iterator to end when the bot is stopped")
    expect(first.done).toBe(true)
    expect(s.sent.some((frame) => (frame.message as { type: string; error?: { message: string } }).type === "end" && (frame.message as { error?: { message: string } }).error?.message !== undefined)).toBe(true)
  })

  test("dispose ends every watched iterator", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const gen = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    const pending = gen.next()
    await waitFor(() => (s.backends[0]?.feed.opened ?? 0) > 0, "the event stream to open")
    s.shell.dispose()
    const first = await within(pending, 2_000, "the iterator to end on dispose")
    expect(first.done).toBe(true)
    expect(s.shell.open).toBe(0)
  })
})

describe("concurrent iterators on one run", () => {
  test("two iterators each get every frame once; one detaches and the other continues; both detach stops the pump", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const feed = s.backends[0]!.feed
    const genA = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    const firstA = genA.next()
    await waitFor(() => feed.opened > 0, "the event stream to open")
    feed.emit(logged(1, { kind: "body.commit", outputId: "o1", text: "one" }))
    expect((await within(firstA, 2_000, "A's first frame")).value?.readSeq).toBe(1)
    // B attaches late: the replay of event 1 must reach B, and must NOT duplicate it for A.
    const genB = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    expect((await within(genB.next(), 2_000, "B's replayed first frame")).value?.readSeq).toBe(1)
    feed.emit(logged(2, { kind: "body.commit", outputId: "o1", text: "two" }))
    expect((await within(genA.next(), 2_000, "A's second frame")).value?.readSeq).toBe(2)
    expect((await within(genB.next(), 2_000, "B's second frame")).value?.readSeq).toBe(2)
    // A stops watching: only A's subscription goes; B keeps its stream.
    await genA.return(undefined)
    await waitFor(() => s.shell.open === 1, "the stream to stay open for B")
    feed.emit(logged(3, { kind: "body.commit", outputId: "o1", text: "three" }))
    expect((await within(genB.next(), 2_000, "B's third frame after A detached")).value?.readSeq).toBe(3)
    // B stops too: with nobody watching, the pump stops.
    await genB.return(undefined)
    await waitFor(() => s.shell.open === 0, "the pump to stop once both iterators detached")
    const before = s.sent.length
    feed.emit(logged(4, { kind: "body.commit", outputId: "o1", text: "four" }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(s.sent.length).toBe(before)
  })

  test("replay overflow: a late subscriber gets its own backend-replayed stream", async () => {
    const s = setup({ shell: { maxRetainedEvents: 2 } })
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const proxy = createA2aBackendProxy(s.client, view.id)
    const run = await proxy.startRun({ agent: AGENT, input: "hi", conversation: "c1" })
    const feed = s.backends[0]!.feed
    const genA = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    const firstA = genA.next()
    await waitFor(() => feed.opened > 0, "the event stream to open")
    feed.emit(logged(1, { kind: "status", code: "running" }))
    expect((await within(firstA, 2_000, "A's first frame")).value?.readSeq).toBe(1)
    feed.emit(logged(2, { kind: "status", code: "running" }))
    expect((await within(genA.next(), 2_000, "A's second frame")).value?.readSeq).toBe(2)
    feed.emit(logged(3, { kind: "status", code: "running" }))
    expect((await within(genA.next(), 2_000, "A's third frame")).value?.readSeq).toBe(3)
    // The retained log outgrew its bound: B cannot be served from it and opens its own replayed stream.
    const genB = proxy.events(run.taskId) as AsyncGenerator<LoggedRunEvent>
    expect((await within(genB.next(), 2_000, "B's backend-replayed first frame")).value?.readSeq).toBe(1)
    expect(feed.opened).toBe(2)
    expect(s.shell.open).toBe(2)
    expect((await within(genB.next(), 2_000, "B's replayed second frame")).value?.readSeq).toBe(2)
    expect((await within(genB.next(), 2_000, "B's replayed third frame")).value?.readSeq).toBe(3)
    await genA.return(undefined)
    await genB.return(undefined)
    await waitFor(() => s.shell.open === 0, "both streams to stop once their iterators detached")
  })
})

describe("IPC guards", () => {
  test("every a2aShell channel refuses extra keys, including credential-shaped ones", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const attempts: Array<[InvokeChannel, unknown]> = [
      [CHANNELS.a2aShellBots, { extra: 1 }],
      [CHANNELS.a2aShellPaste, { text: CONNECTION }],
      [CHANNELS.a2aShellRemove, { botId: view.id, key: KEY }],
      [CHANNELS.a2aShellCard, { botId: view.id, token: KEY }],
      [CHANNELS.a2aShellRun, { op: "start", botId: view.id, agent: AGENT, input: "hi", conversation: "c1", key: KEY }],
      [CHANNELS.a2aShellRun, { op: "delete", botId: view.id }],
      [CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1", authorization: `Bearer ${KEY}` }],
      [CHANNELS.a2aShellCancel, { botId: view.id, runId: "run-1", pin: PIN }],
    ]
    for (const [channel, payload] of attempts) {
      const result = await s.call(channel, payload)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.error.code).toBe("invalid_request")
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })

  test("the quick-ask and secure windows are not served any a2aShell channel", async () => {
    const s = setup()
    const view = s.bots.add({ name: "Peer", agentUrl: URL1 })
    const channels: Array<[InvokeChannel, unknown]> = [
      [CHANNELS.a2aShellBots, undefined],
      [CHANNELS.a2aShellPaste, undefined],
      [CHANNELS.a2aShellRemove, { botId: view.id }],
      [CHANNELS.a2aShellCard, { botId: view.id }],
      [CHANNELS.a2aShellRun, { op: "get", botId: view.id, runId: "run-1" }],
      [CHANNELS.a2aShellEvents, { botId: view.id, runId: "run-1" }],
      [CHANNELS.a2aShellCancel, { botId: view.id, runId: "run-1" }],
    ]
    for (const surface of ["quick", "secure"] as const) {
      for (const [channel, payload] of channels) {
        const result = await s.call(channel, payload, surface)
        expect(result.ok).toBe(false)
        expect(!result.ok && result.error.code).toBe("not_granted")
      }
    }
  })

  test("a VoxLoom bot cannot be driven through the a2a shell", async () => {
    const s = setup()
    s.registry.add(new FakeBot("voxloom", new FakeBackend()))
    const result = await s.call(CHANNELS.a2aShellCard, { botId: "voxloom" })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error.code).toBe("invalid_request")
  })
})
