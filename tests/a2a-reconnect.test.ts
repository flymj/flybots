import { afterAll, expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import { join } from "node:path"
import { A2aBot, BotsService, testAgent } from "../src/main/a2a-bots.ts"
import { prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { A2aShellService } from "../src/main/a2a-shell.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { SettingsStore, memorySettingsIo } from "../src/main/settings.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const connection = {
  format: "flybots.a2a.v1", name: "Custom name",
  agentUrl: "https://10.12.0.25:47822/a2a/agents/A",
  key: `vlu_${"x".repeat(43)}`, pin: "af".repeat(32),
}
const moved = { ...connection, key: `vlu_${"y".repeat(43)}`, agentUrl: "https://10.12.0.37:52001/a2a/agents/A", name: "Renamed" }

function setup(initial?: string) {
  const settings = memorySettingsIo(initial)
  const store = new SettingsStore(settings)
  const file = join(tempDir(), "bot-keys.json")
  const safe = fakeSafeStorage()
  function restart() {
    const keys = new BotKeyStore(file, safe)
    const registry = new BackendRegistry([])
    const bots = new BotsService({ keys, registry, store, runs: { stopBot() {} }, bot: { keys, describeTtlMs: 0 } })
    return { keys, registry, bots }
  }
  return { settings, store, file, safe, restart, ...restart() }
}

test("a verified new IP and key retain the bot id, custom name, logical ref and Quick Ask selection across restarts", async () => {
  const s = setup()
  const first = s.bots.connectVerified(connection)
  const backend = await s.registry.get(first.id)!.backend()
  const selection = { botId: first.id, agentRef: "10.12.0.25:47822/A" }
  s.store.update(raw => { raw.quickAsk = { selection, conversations: { [`${first.id}|${selection.agentRef}`]: "keep-me" } } })
  const before = s.settings.read()
  expect(s.bots.connectVerified(moved)).toMatchObject({ id: first.id, name: first.name, host: "10.12.0.37:52001" })
  expect(await s.registry.get(first.id)!.backend()).toBe(backend)
  expect(s.settings.read()).toBe(before)
  expect(s.store.read().quickAsk.selection).toEqual(selection)
  const saved = s.store.read().bots
  expect(saved).toEqual([{ id: first.id, name: first.name, agentUrl: connection.agentUrl, pinned: true }])
  for (const raw of [s.settings.read()!, readFileSync(s.file, "utf8")]) {
    for (const secret of [connection.pin, connection.key, moved.key, moved.agentUrl]) expect(raw).not.toContain(secret)
  }
  const restarted = s.restart()
  expect(restarted.bots.connectionFor(saved[0]!)).toEqual({ key: moved.key, pin: moved.pin, agentUrl: moved.agentUrl })
  expect(restarted.keys.get(first.id)).toBeUndefined() // an ordinary token reader cannot retrieve a pinned key
  restarted.bots.remove(first.id)
  expect(restarted.keys.has(first.id)).toBe(false)
  expect(restarted.keys.getPinned(first.id)).toBeUndefined()
})

test("a certificate change cannot replace a bot at its original or last verified address, and paths are case sensitive", () => {
  const s = setup()
  const first = s.bots.connectVerified(connection)
  s.bots.connectVerified(moved)
  for (const entry of [connection, moved]) {
    expect(() => s.bots.connectVerified({ ...entry, pin: "e".repeat(64) })).toThrow("different certificate")
  }
  const other = s.bots.connectVerified({ ...moved, agentUrl: moved.agentUrl.replace(/A$/u, "a") })
  expect(other.id).not.toBe(first.id)
  expect(s.store.read().bots).toHaveLength(2)
  expect(s.bots.connectionFor(s.store.read().bots[0]!).key).toBe(moved.key)
})

test("legacy pinned records upgrade only after verification, preserving unknown fields and keeping the old route on write failure", async () => {
  const old = { id: "a2a-old", agentUrl: connection.agentUrl, name: "Peer", pin: connection.pin, future: 42 }
  const s = setup(JSON.stringify({ bots: [old] }))
  s.keys.set(old.id, connection.key)
  const backend = await s.registry.get(old.id)!.backend()
  expect(s.bots.connectionFor(old)).toEqual({ key: connection.key, pin: old.pin, agentUrl: old.agentUrl })
  const encrypt = s.safe.encryptString
  s.safe.encryptString = () => { throw new Error("secret must not leak") }
  expect(() => s.bots.connectVerified(moved)).toThrow("secure storage")
  expect(s.bots.connectionFor(old).key).toBe(connection.key)
  s.safe.encryptString = encrypt
  expect(s.bots.connectVerified(moved).id).toBe(old.id)
  expect(s.settings.read()).not.toContain(connection.pin)
  expect(JSON.parse(s.settings.read()!).bots[0].future).toBe(42)
  expect(await s.registry.get(old.id)!.backend()).toBe(backend)
  expect(s.restart().bots.connectionFor(s.store.read().bots[0]!).key).toBe(moved.key)
})

test("missing or swapped encrypted connections fail before any unpinned request", async () => {
  const s = setup()
  const first = s.bots.connectVerified(connection)
  s.bots.connectVerified({ ...moved, agentUrl: moved.agentUrl + "B" })
  const doc = JSON.parse(readFileSync(s.file, "utf8"))
  const slots = Object.keys(doc.keys)
  doc.keys[slots[0]!] = doc.keys[slots[1]!]
  for (const keys of [doc.keys, {}]) {
    writeFileSync(s.file, JSON.stringify({ ...doc, keys }))
    const r = s.restart()
    await expect(r.registry.get(first.id)!.backend()).rejects.toMatchObject({ code: "unauthorized" })
    expect(await r.bots.test({ botId: first.id })).toMatchObject({ ok: false, code: "unauthorized" })
  }
})

test("a public card with a missing RPC endpoint does not verify an access key", async () => {
  const result = await testAgent({
    agentUrl: connection.agentUrl, key: connection.key,
    fetch: async (_url, init) => init?.method === "POST" ? new Response(null, { status: 404 }) : Response.json({ name: "Peer" }),
  })
  expect(result).toMatchObject({ ok: true, keyVerified: false })
})

test("ListTasks verifies only an actual successful list, never HTTP or RPC not_found", async () => {
  const probe = (body: unknown, status = 200) => testAgent({
    agentUrl: connection.agentUrl, key: connection.key,
    fetch: async (_url, init) => {
      if (init?.method !== "POST") return Response.json({ name: "Peer" })
      const rpc = JSON.parse(String(init.body ?? "{}")) as { id?: unknown }
      // A successful ListTasks probe is a JSON-RPC 2.0 reply; stamp the envelope
      // onto result-only fixtures so the 1.0.1 response check still sees them.
      const framed = body !== null && typeof body === "object" && !Array.isArray(body) && !("jsonrpc" in body) && !("error" in body) && "result" in body
        ? { jsonrpc: "2.0", id: rpc.id, ...body }
        : body
      return Response.json(framed, { status })
    },
  })
  const denied = { error: { code: -32001, message: "Task unavailable" } }
  const success = { result: { tasks: [] } }
  for (const status of [401, 403, 404, 500]) {
    for (const body of [denied, success]) {
      const result = await probe(body, status)
      expect(result.ok && result.keyVerified).toBe(false)
      if (status === 401 || status === 403) expect(result).toMatchObject({ ok: false, code: status === 401 ? "unauthorized" : "not_granted" })
    }
  }
  for (const body of [denied, { ...success, ...denied }, { result: null }, { result: {} }, { result: { tasks: [null] } },
    { error: { code: -32001, message: "No task of this conversation was found." } }]) {
    expect(await probe(body)).toMatchObject({ ok: true, keyVerified: false })
  }
  expect(await probe(success)).toMatchObject({ ok: true, keyVerified: true })
})

test("a second paste on a new TLS port keeps the SDK task context, switches bearer, and rechecks liveness", async () => {
  const identity = prepareA2aIdentity(tempDir(), undefined, 47822, true)!
  const tls = { cert: readFileSync(identity.cert), key: readFileSync(identity.key) }
  const sent: Array<{ port: number; method: string; context?: string }> = []
  const listen = async (token: string) => {
    let revoked = false
    const server = createServer(tls, async (req, res) => {
      res.setHeader("Content-Type", "application/json")
      if (req.url?.endsWith("/.well-known/agent-card.json")) { res.end(JSON.stringify({ name: "Peer", version: "1" })); return }
      if (revoked || req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return }
      let text = ""
      for await (const part of req) text += part
      const rpc = JSON.parse(text)
      sent.push({ port: req.socket.localPort!, method: rpc.method, context: rpc.params.message?.contextId })
      const result = rpc.method === "ListTasks" ? { tasks: [] } :
        { task: { id: "task-one", contextId: "issued-by-peer", status: { state: "TASK_STATE_INPUT_REQUIRED" } } }
      res.end(JSON.stringify({ id: rpc.id, jsonrpc: "2.0", result }))
    })
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("missing bound port")
    return {
      port: address.port,
      revoke() { revoked = true },
      share: JSON.stringify({ ...connection, agentUrl: `https://127.0.0.1:${address.port}/a2a/agents/A`, key: token, pin: identity.pin }),
      close: () => new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()) }),
    }
  }
  const first = await listen(connection.key)
  const second = await listen(moved.key)
  try {
    const s = setup()
    let clipboard = first.share
    const shell = new A2aShellService({ registry: s.registry, bots: s.bots, clipboard: { readText: async () => clipboard } })
    const { bot } = await shell.a2aPaste()
    const live = s.registry.get(bot.id) as A2aBot
    const backend = await live.backend()
    const [agent] = await backend.agents()
    const task = await backend.startRun({ agent: agent!, input: "question", conversation: "local-thread" })
    expect((await live.describe()).capabilities).not.toBeNull()
    first.revoke()
    expect((await shell.a2aBots())[0]?.state).toBe("invalid")
    await first.close()
    expect((await live.describe()).problem).toBeDefined()
    clipboard = second.share
    const renewed = await shell.a2aPaste()
    expect(renewed.bot.id).toBe(bot.id)
    expect(renewed.bot.agentUrl).toBe(bot.agentUrl)
    const probes = sent.length
    const [online, concurrent] = await Promise.all([live.describe(), live.describe()])
    expect(online.problem).toBeUndefined()
    expect(concurrent).toEqual(online)
    expect(sent.length).toBe(probes + 1)
    expect(await live.backend()).toBe(backend)
    const follow = await backend.reply(task.taskId, { message: "answer", expectedRevision: task.revision })
    expect(follow.agent.ref).toBe(agent!.ref)
    expect(follow.conversation).toBe("local-thread")
    expect(sent.filter(call => call.method === "SendMessage")).toEqual([
      { method: "SendMessage", port: first.port, context: "local-thread" },
      { method: "SendMessage", port: second.port, context: "issued-by-peer" },
    ])
    expect(await s.restart().bots.test({ botId: bot.id })).toMatchObject({ ok: true, keyVerified: true })
  } finally { await Promise.all([first.close(), second.close()]) }
}, 15_000)
