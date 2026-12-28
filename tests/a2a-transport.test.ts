// Task 1: the mobile A2A transport shim. The vendored A2A client runs in the
// WebView over a fetch/ReadableStream shim; every request travels through the
// native authenticated transport as {botId, path, method, body, contentType}.
// The key and the certificate pin are attached natively and never enter
// JavaScript. These tests drive the real shim against a recording fake plugin
// injected as a plain argument (no mock.module: it leaks across test files in
// the same Bun process) and prove:
//  - an authorization header is never forwarded, whatever the caller sends;
//  - only URLs inside the bot's own agentUrl are mapped to {botId, path};
//  - inherited (prototype) init fields are dropped, own fields survive;
//  - SSE chunks reassemble into a ReadableStream in order, end closes, fail
//    errors, and abort/cancel tears down the native stream exactly once;
//  - the vendored createA2aBackend runs over the shim without a token.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  createA2aFetch, createA2aStreamFetch, createMobileA2aBackend, verifyA2aImport,
  type A2aFrame, type A2aRequestInput, type A2aRequestResult, type A2aStreamInput, type A2aTransportPlugin,
} from "../src/mobile/a2a-transport.ts"
import type { A2aBot } from "../src/qca-ui/a2a-model.ts"
import type { A2aGateway } from "../src/qca-ui/a2a-gateway.ts"

const bot: A2aBot = {
  id: "a2a-1", kind: "a2a", name: "Peer", host: "peer.example",
  agentUrl: "https://peer.example/a2a", description: "", streaming: true, state: "ready",
}

type Call = { method: string; input: Record<string, unknown> }

const jsonResult = (body: unknown, status = 200): A2aRequestResult => ({
  status, headers: { "content-type": "application/json" }, bodyBase64: btoa(JSON.stringify(body)),
})

/**
 * A recording fake of the native bridge. Frames are emitted by the test by
 * hand; `onStream` runs inside a2aStream BEFORE its promise resolves, so a
 * test can deliver end/fail frames while the native open is still pending.
 */
function fakePlugin(
  request?: (input: A2aRequestInput) => A2aRequestResult,
  onStream?: (input: A2aStreamInput) => void | Promise<void>,
) {
  const calls: Call[] = []
  const sinks: Array<(frame: A2aFrame) => void> = []
  const state = { removed: 0 }
  const plugin: A2aTransportPlugin = {
    a2aRequest: async input => {
      calls.push({ method: "a2aRequest", input: input as unknown as Record<string, unknown> })
      return request ? request(input) : jsonResult({ ok: true })
    },
    a2aStream: async input => {
      calls.push({ method: "a2aStream", input: input as unknown as Record<string, unknown> })
      await onStream?.(input)
    },
    a2aCancelStream: async input => { calls.push({ method: "a2aCancelStream", input }) },
    addListener: async (event, fn) => {
      calls.push({ method: "addListener", input: { event } })
      sinks.push(fn)
      return { remove: async () => { state.removed += 1 } }
    },
  }
  return {
    plugin, calls, state,
    emit: (frame: A2aFrame) => { for (const sink of sinks) sink(frame) },
    streamId: (): string => {
      const opened = calls.find(call => call.method === "a2aStream")
      if (!opened) throw new Error("no a2aStream call was recorded")
      return opened.input.streamId as string
    },
    countOf: (method: string) => calls.filter(call => call.method === method).length,
  }
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
const chunk = (text: string): string => btoa(text)

async function readAll(response: Response): Promise<string> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let out = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    out += decoder.decode(value, { stream: true })
  }
}

describe("createA2aFetch", () => {
  test("the shim never forwards an authorization header", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    const response = await fetchShim("https://peer.example/a2a", {
      method: "POST",
      headers: { authorization: "Bearer leak", "content-type": "application/json" },
      body: "{}",
    })
    expect(JSON.stringify(fake.calls)).not.toContain("leak")
    expect(fake.calls[0]).toMatchObject({ method: "a2aRequest" })
    expect(fake.calls[0]!.input).toEqual({ botId: "a2a-1", path: "", method: "POST", body: "{}", contentType: "application/json" })
    // The response is rebuilt from {status, headers, bodyBase64}.
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/json")
    expect(await response.json()).toEqual({ ok: true })
    expect(fake.countOf("a2aRequest")).toBe(1)
  })

  test("the card URL maps to a path relative to the bot's agentUrl", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    await fetchShim("https://peer.example/a2a/.well-known/agent-card.json", { headers: { accept: "application/json" } })
    expect(fake.calls[0]!.input).toEqual({ botId: "a2a-1", path: "/.well-known/agent-card.json", method: "GET" })
  })

  test("a non-2xx status survives the rebuild", async () => {
    const fake = fakePlugin(() => jsonResult({ error: "denied" }, 401))
    const response = await createA2aFetch(fake.plugin, bot)("https://peer.example/a2a", { method: "POST", body: "{}" })
    expect(response.status).toBe(401)
    expect(response.ok).toBe(false)
    expect(await response.json()).toEqual({ error: "denied" })
  })

  test("a URL outside the bot's agentUrl is refused before any native call", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    await expect(fetchShim("https://evil.example/a2a", { method: "POST", body: "{}" })).rejects.toThrow()
    await expect(fetchShim("https://peer.example/other", { method: "POST", body: "{}" })).rejects.toThrow()
    // A sibling path that merely starts with the same text is not inside the prefix.
    await expect(fetchShim("https://peer.example/a2a-evil", { method: "POST", body: "{}" })).rejects.toThrow()
    expect(fake.countOf("a2aRequest")).toBe(0)
    expect(fake.countOf("a2aStream")).toBe(0)
  })

  test("a request URL with a query or fragment is refused before any native call", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    // The root endpoint must never travel as the path "?x=1": the native
    // transport accepts a path that is empty or starts with "/" only.
    await expect(fetchShim("https://peer.example/a2a?x=1", { method: "POST", body: "{}" })).rejects.toThrow(/query|fragment/iu)
    await expect(fetchShim("https://peer.example/a2a/tasks?t=1", { method: "POST", body: "{}" })).rejects.toThrow(/query|fragment/iu)
    await expect(fetchShim("https://peer.example/a2a#frag", { method: "POST", body: "{}" })).rejects.toThrow(/query|fragment/iu)
    expect(fake.countOf("a2aRequest")).toBe(0)
    expect(fake.countOf("a2aStream")).toBe(0)
  })

  test("inherited init fields are dropped while own fields survive", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    const init = Object.create({
      body: "injected-body",
      headers: { authorization: "Bearer leak", "content-type": "text/injected" },
    }) as RequestInit
    init.method = "POST"
    await fetchShim("https://peer.example/a2a", init)
    expect(fake.calls[0]!.input).toEqual({ botId: "a2a-1", path: "", method: "POST" })
    expect(JSON.stringify(fake.calls)).not.toContain("injected")
    expect(JSON.stringify(fake.calls)).not.toContain("leak")
  })

  test("a pre-aborted signal never leaves the late native rejection unhandled", async () => {
    // The native call is started before the abort check; when it rejects
    // later, the shim must still have a handler on it (no unhandled rejection).
    let rejectLate!: (error: Error) => void
    const work = new Promise<A2aRequestResult>((_resolve, reject) => { rejectLate = reject })
    const fake = fakePlugin()
    const plugin: A2aTransportPlugin = { ...fake.plugin, a2aRequest: () => work }
    const controller = new AbortController()
    controller.abort()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on("unhandledRejection", onUnhandled)
    try {
      await expect(createA2aFetch(plugin, bot)("https://peer.example/a2a", {
        method: "POST", body: "{}", signal: controller.signal,
      })).rejects.toMatchObject({ name: "AbortError" })
      rejectLate(new Error("the native request failed late"))
      await new Promise(resolve => setTimeout(resolve, 20))
      await flush()
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("a protocol-relative or overlong path is refused before any native call", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    // Mirrors native isValidPath: never "//host", never longer than 2048.
    await expect(fetchShim("https://peer.example/a2a//evil.example/x", { method: "POST", body: "{}" })).rejects.toThrow(/\/\//u)
    await expect(fetchShim(`https://peer.example/a2a/${"x".repeat(2048)}`, { method: "POST", body: "{}" })).rejects.toThrow(/2048/u)
    await expect(createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a//evil.example/x", { method: "POST", body: "{}" })).rejects.toThrow(/\/\//u)
    expect(fake.countOf("a2aRequest")).toBe(0)
    expect(fake.countOf("a2aStream")).toBe(0)
    // Exactly 2048 characters is still inside the native limit.
    await fetchShim(`https://peer.example/a2a/${"x".repeat(2047)}`, { method: "POST", body: "{}" })
    expect(fake.countOf("a2aRequest")).toBe(1)
  })

  test("an a2a-version header never crosses the bridge; the native side attaches 1.0", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    // The vendored client sends the card's declared version (e.g. 0.3); the
    // shim must drop it — the native transport attaches the implemented 1.0.
    await fetchShim("https://peer.example/a2a", {
      method: "POST",
      headers: { "a2a-version": "0.3", "content-type": "application/json" },
      body: "{}",
    })
    expect(fake.calls[0]!.input).toEqual({ botId: "a2a-1", path: "", method: "POST", body: "{}", contentType: "application/json" })
    const streaming = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST",
      headers: { "A2A-Version": "0.3", "content-type": "application/json" },
      body: "{}",
    })
    const streamCall = fake.calls.find(call => call.method === "a2aStream")!
    expect(streamCall.input).toEqual({ botId: "a2a-1", path: "", method: "POST", body: "{}", contentType: "application/json", streamId: streamCall.input.streamId })
    expect(JSON.stringify(fake.calls)).not.toContain("a2a-version")
    expect(JSON.stringify(fake.calls)).not.toContain("0.3")
    fake.emit({ streamId: fake.streamId(), kind: "end" })
    await readAll(streaming)
  })

  test("an accept of text/event-stream routes through the native stream", async () => {
    const fake = fakePlugin()
    const fetchShim = createA2aFetch(fake.plugin, bot)
    const response = await fetchShim("https://peer.example/a2a", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream, application/json" },
      body: "{}",
    })
    expect(fake.countOf("a2aRequest")).toBe(0)
    expect(fake.countOf("a2aStream")).toBe(1)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    fake.emit({ streamId: fake.streamId(), kind: "end" })
    expect(await readAll(response)).toBe("")
  })
})

describe("createA2aStreamFetch", () => {
  test("chunks reassemble in order and end closes the body", async () => {
    const fake = fakePlugin()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    })
    const streamId = fake.streamId()
    expect(fake.calls.find(call => call.method === "a2aStream")!.input).toEqual({
      botId: "a2a-1", path: "", method: "POST", body: "{}", contentType: "application/json", streamId,
    })
    // The listener is registered before the native stream opens.
    const names = fake.calls.map(call => call.method)
    expect(names.indexOf("addListener")).toBeLessThan(names.indexOf("a2aStream"))
    expect(fake.calls[0]!.input).toEqual({ event: "a2aFrame" })
    fake.emit({ streamId: "other-stream", kind: "chunk", chunkBase64: chunk("data: foreign\n\n") })
    fake.emit({ streamId, kind: "chunk", chunkBase64: chunk("data: one\n\n") })
    fake.emit({ streamId, kind: "chunk", chunkBase64: chunk("data: two\n\n") })
    fake.emit({ streamId, kind: "end" })
    expect(await readAll(response)).toBe("data: one\n\ndata: two\n\n")
    await flush()
    expect(fake.state.removed).toBe(1)
    expect(fake.countOf("a2aCancelStream")).toBe(0)
    // A late frame after end is ignored, never enqueued into a closed stream.
    expect(() => fake.emit({ streamId, kind: "chunk", chunkBase64: chunk("late") })).not.toThrow()
  })

  test("a fail frame errors the body with its reason", async () => {
    const fake = fakePlugin()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", { method: "POST", body: "{}" })
    // A real consumer (the vendored readSse) always has a read pending while
    // frames arrive; Bun reports an errored stream nobody reads as unhandled.
    const reader = response.body!.getReader()
    const first = reader.read()
    fake.emit({ streamId: fake.streamId(), kind: "chunk", chunkBase64: chunk("data: partial\n\n") })
    const second = reader.read()
    fake.emit({ streamId: fake.streamId(), kind: "fail", message: "The peer dropped the stream." })
    expect(new TextDecoder().decode((await first).value)).toBe("data: partial\n\n")
    await expect(second).rejects.toThrow("The peer dropped the stream.")
    await flush()
    expect(fake.state.removed).toBe(1)
  })

  test("abort cancels the native stream exactly once", async () => {
    const fake = fakePlugin()
    const controller = new AbortController()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", body: "{}", signal: controller.signal,
    })
    const streamId = fake.streamId()
    const reader = response.body!.getReader()
    controller.abort()
    controller.abort() // a second abort never cancels twice
    await expect(reader.read()).rejects.toThrow()
    await flush()
    expect(fake.countOf("a2aCancelStream")).toBe(1)
    expect(fake.calls.find(call => call.method === "a2aCancelStream")!.input).toEqual({ streamId })
    expect(fake.state.removed).toBe(1)
  })

  test("cancelling the body cancels the native stream once, even with a later abort", async () => {
    const fake = fakePlugin()
    const controller = new AbortController()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", body: "{}", signal: controller.signal,
    })
    await response.body!.cancel()
    controller.abort()
    await flush()
    expect(fake.countOf("a2aCancelStream")).toBe(1)
    expect(fake.state.removed).toBe(1)
    expect(() => fake.emit({ streamId: fake.streamId(), kind: "end" })).not.toThrow()
  })

  test("a URL outside the bot's agentUrl never opens a stream", async () => {
    const fake = fakePlugin()
    await expect(createA2aStreamFetch(fake.plugin, bot)("https://evil.example/a2a", { method: "POST", body: "{}" })).rejects.toThrow()
    expect(fake.calls).toHaveLength(0)
  })

  test("a stream URL with a query or fragment never opens a native stream", async () => {
    const fake = fakePlugin()
    await expect(createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a?x=1", { method: "POST", body: "{}" })).rejects.toThrow(/query|fragment/iu)
    await expect(createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a#frag", { method: "POST", body: "{}" })).rejects.toThrow(/query|fragment/iu)
    expect(fake.calls).toHaveLength(0)
  })

  test("an end frame before a2aStream resolves still returns the closed body (no signal)", async () => {
    const fake = fakePlugin(undefined, input => {
      fake.emit({ streamId: input.streamId, kind: "chunk", chunkBase64: chunk("data: early\n\n") })
      fake.emit({ streamId: input.streamId, kind: "end" })
    })
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", { method: "POST", body: "{}" })
    expect(await readAll(response)).toBe("data: early\n\n")
    await flush()
    expect(fake.state.removed).toBe(1)
    expect(fake.countOf("a2aCancelStream")).toBe(0)
  })

  test("an end frame before a2aStream resolves is not mistaken for an abort", async () => {
    const fake = fakePlugin(undefined, input => { fake.emit({ streamId: input.streamId, kind: "end" }) })
    const controller = new AbortController()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", body: "{}", signal: controller.signal,
    })
    expect(await readAll(response)).toBe("")
    await flush()
    expect(fake.state.removed).toBe(1)
    expect(fake.countOf("a2aCancelStream")).toBe(0)
  })

  test("a fail frame before a2aStream resolves errors the body with its reason, not AbortError", async () => {
    const fake = fakePlugin(undefined, input => {
      fake.emit({ streamId: input.streamId, kind: "fail", message: "The peer dropped the stream." })
    })
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", { method: "POST", body: "{}" })
    await expect(response.body!.getReader().read()).rejects.toThrow("The peer dropped the stream.")
    await flush()
    expect(fake.state.removed).toBe(1)
    expect(fake.countOf("a2aCancelStream")).toBe(0)
  })

  test("an undecodable chunk errors the body with fail semantics instead of hanging", async () => {
    const fake = fakePlugin()
    const response = await createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", { method: "POST", body: "{}" })
    const reader = response.body!.getReader()
    const pending = reader.read()
    // A corrupt frame must settle the body as a failure, never throw out of
    // the frame sink and leave the reader waiting forever.
    expect(() => fake.emit({ streamId: fake.streamId(), kind: "chunk", chunkBase64: "%%%not-base64%%%" })).not.toThrow()
    await expect(pending).rejects.toThrow(/base64/iu)
    await flush()
    expect(fake.state.removed).toBe(1)
    // The stream is settled: a later frame is ignored.
    expect(() => fake.emit({ streamId: fake.streamId(), kind: "end" })).not.toThrow()
  })

  test("an abort while the native open is still pending rejects with AbortError", async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fake = fakePlugin(undefined, async () => { await gate })
    const controller = new AbortController()
    const opened = createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", body: "{}", signal: controller.signal,
    })
    await flush()
    controller.abort()
    release()
    await expect(opened).rejects.toMatchObject({ name: "AbortError" })
    await flush()
    expect(fake.countOf("a2aCancelStream")).toBe(1)
    expect(fake.state.removed).toBe(1)
  })

  test("a native open failure after an abort still rejects with AbortError, not the native error", async () => {
    let failLate!: (error: Error) => void
    const gate = new Promise<void>((_resolve, reject) => { failLate = reject })
    const fake = fakePlugin(undefined, async () => { await gate })
    const controller = new AbortController()
    const opened = createA2aStreamFetch(fake.plugin, bot)("https://peer.example/a2a", {
      method: "POST", body: "{}", signal: controller.signal,
    })
    await flush()
    controller.abort()
    failLate(new Error("the native open failed late"))
    await expect(opened).rejects.toMatchObject({ name: "AbortError" })
    await flush()
    expect(fake.countOf("a2aCancelStream")).toBe(1)
    expect(fake.state.removed).toBe(1)
  })
})

describe("the vendored backend runs over the shim without a token", () => {
  test("a replacement stays uncommitted on HTTP or RPC not_found and malformed ListTasks results", async () => {
    const denied = { error: { code: -32001, message: "Task unavailable" } }
    const success = { result: { tasks: [] } }
    const replies = [
      ...[401, 403, 404, 500].flatMap(status => [jsonResult(denied, status), jsonResult(success, status)]),
      jsonResult(denied), jsonResult({ ...success, ...denied }), jsonResult({ result: {} }), jsonResult({ result: { tasks: [null] } }),
      jsonResult({ error: { code: -32001, message: "No task of this conversation was found." } }),
    ]
    for (const reply of replies) {
      const fake = fakePlugin(input => input.method === "GET" ? jsonResult({ name: "Peer" }) : reply)
      const finishes: { pendingId: string; accept: boolean }[] = []
      const plugin = { ...fake.plugin, a2aFinishImport: async (action: typeof finishes[number]) => { finishes.push(action) } }
      const pendingId = "a2a-staged"
      await expect(verifyA2aImport(plugin, { bot, pendingId })).rejects.toThrow("previous connection was kept")
      expect(finishes).toEqual([{ pendingId, accept: false }])
    }
  })

  test("only the staged connection is checked before an existing bot is updated", async () => {
    for (const status of [200, 401, 403]) {
      const fake = fakePlugin(input => {
        if (input.path === "/.well-known/agent-card.json") return jsonResult({ name: "Peer" })
        if (status !== 200) return jsonResult({}, status)
        const rpc = JSON.parse(input.body ?? "{}") as { id?: unknown }
        return jsonResult({ jsonrpc: "2.0", id: rpc.id, result: { tasks: [] } })
      })
      const finishes: { pendingId: string; accept: boolean }[] = []
      const plugin = { ...fake.plugin, a2aFinishImport: async (action: typeof finishes[number]) => { finishes.push(action) } }
      const pendingId = "a2a-staged"
      const result = verifyA2aImport(plugin, { bot, pendingId })
      if (status === 200) expect(await result).toEqual({ bot })
      else await expect(result).rejects.toThrow("previous connection was kept")
      expect(finishes).toEqual([{ pendingId, accept: status === 200 }])
      expect(fake.calls.map(c => c.input.botId)).toEqual([pendingId, pendingId])
      expect(JSON.parse(String(fake.calls[1]?.input.body))).toMatchObject({
        method: "ListTasks", params: { contextId: "flybots-key-check", pageSize: 1 },
      })
    }
  })

  test("a lost native stream resumes the original task, deduplicates its answer and never replays SendMessage", async () => {
    const methods: string[] = []
    const task = { id: "moving", status: { state: "TASK_STATE_WORKING" } }
    const artifact = { artifactId: "answer", parts: [{ text: "hello" }] }
    const fake = fakePlugin(input => {
      if (input.path === "/.well-known/agent-card.json") return jsonResult({ name: "Peer", capabilities: { streaming: true } })
      const rpc = JSON.parse(input.body ?? "{}")
      methods.push(rpc.method)
      return jsonResult({ jsonrpc: "2.0", id: rpc.id, result: { task: rpc.method === "SendMessage" ? task
        : { ...task, status: { state: "TASK_STATE_COMPLETED" }, artifacts: [artifact] } } })
    }, input => {
      const rpc = JSON.parse(input.body ?? "{}")
      methods.push(rpc.method)
      expect(rpc.params.id).toBe("moving")
      if (fake.countOf("a2aStream") === 1) {
        // A real frame reaches the SDK before the network goes away.
        setTimeout(() => {
          const result = { artifactUpdate: { artifact, lastChunk: true } }
          fake.emit({ streamId: input.streamId, kind: "chunk", chunkBase64: chunk("data: " + JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }) + "\n\n") })
          setTimeout(() => fake.emit({ streamId: input.streamId, kind: "fail", code: "unavailable", message: "Connection lost" }), 0)
        }, 0)
      } else fake.emit({ streamId: input.streamId, kind: "end" })
    })
    const backend = createMobileA2aBackend(fake.plugin, bot)
    const run = await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi", idempotencyKey: "client-id" })
    const events = []
    for await (const frame of backend.events(run.taskId)) events.push(frame.event)
    expect(methods).toEqual(["SendMessage", "SubscribeToTask", "SubscribeToTask", "GetTask"])
    expect(events.filter(event => event.kind === "body.commit")).toHaveLength(1)
    expect(events.filter(event => event.kind === "terminal")).toHaveLength(1)
    expect(fake.state.removed).toBe(2)
  })

  test("native pin failures, cancellation and invalid payloads never cause another subscription", async () => {
    for (const code of ["pin_mismatch", "cancelled", "response_too_large", "secure_storage"]) {
      for (const atOpen of [true, false]) {
        const fake = fakePlugin(() => jsonResult({ name: "Peer", capabilities: { streaming: true } }), input => {
          if (atOpen) throw Object.assign(new Error(code), { code })
          fake.emit({ streamId: input.streamId, kind: "fail", code, message: code })
        })
        const backend = createMobileA2aBackend(fake.plugin, bot)
        const events = backend.events("moving")[Symbol.asyncIterator]()
        await expect(events.next()).rejects.toThrow(code)
        expect(fake.countOf("a2aStream")).toBe(1)
        expect(fake.state.removed).toBe(1)
      }
    }
  })

  test("card read and message/send travel as typed native calls only", async () => {
    const card = { name: "Peer", version: "1", description: "a peer", capabilities: { streaming: false } }
    const task = {
      id: "task-1", contextId: "ctx-1",
      status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-01T00:00:00Z" },
      artifacts: [{ parts: [{ text: "answer" }] }],
      history: [{ role: "ROLE_USER", parts: [{ text: "hi" }] }],
    }
    const fake = fakePlugin(input => {
      if (input.path === "/.well-known/agent-card.json") return jsonResult(card)
      const rpc = JSON.parse(input.body ?? "{}") as { method: string }
      expect(rpc.method).toBe("SendMessage")
      return jsonResult({ jsonrpc: "2.0", id: 1, result: { task } })
    })
    const backend = createMobileA2aBackend(fake.plugin, bot)
    const view = await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi", idempotencyKey: "key-1" })
    expect(view.taskId).toBe("task-1")
    expect(view.status).toBe("completed")
    expect(view.result?.text).toBe("answer")
    expect(fake.countOf("a2aRequest")).toBe(2) // card + SendMessage, nothing else
    expect(JSON.stringify(fake.calls)).not.toContain("authorization")
    expect(JSON.stringify(fake.calls)).not.toContain("Bearer")
  })

  test("a card declaring 0.3 still travels as typed calls without any version header", async () => {
    const card = {
      name: "Peer", version: "1", description: "a peer", capabilities: { streaming: false },
      supportedInterfaces: [{ protocolBinding: "JSONRPC", url: "https://peer.example/a2a", protocolVersion: "0.3" }],
    }
    const task = {
      id: "task-1", contextId: "ctx-1",
      status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-01T00:00:00Z" },
      artifacts: [{ parts: [{ text: "answer" }] }],
    }
    const fake = fakePlugin(input => {
      if (input.path === "/.well-known/agent-card.json") return jsonResult(card)
      return jsonResult({ jsonrpc: "2.0", id: 1, result: { task } })
    })
    const backend = createMobileA2aBackend(fake.plugin, bot)
    const view = await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi", idempotencyKey: "key-1" })
    expect(view.status).toBe("completed")
    expect(fake.countOf("a2aRequest")).toBe(2)
    // The declared 0.3 never crosses the bridge: the native transport attaches
    // the implemented wire version (1.0) itself.
    expect(JSON.stringify(fake.calls)).not.toContain("a2a-version")
    expect(JSON.stringify(fake.calls)).not.toContain("0.3")
  })
})

// The plugin whitelist is a compile-time table; without a native bridge these
// static assertions pin the exact keys each new method may ever send.
describe("the plugin whitelist covers exactly the A2A contract", () => {
  const source = readFileSync(new URL("../src/mobile/plugin.ts", import.meta.url), "utf8")
  test("each new method has its own key whitelist and the frame listener is named", () => {
    expect(source).toContain("a2aBots: []")
    expect(source).toContain("a2aScan: []")
    expect(source).toContain("a2aPaste: []")
    expect(source).toContain('a2aRemove: ["botId"]')
    expect(source).toContain('a2aRequest: ["botId", "path", "method", "body", "contentType"]')
    expect(source).toContain('a2aStream: ["botId", "path", "method", "body", "contentType", "streamId", "lastEventId"]')
    expect(source).toContain('a2aCancelStream: ["streamId"]')
    expect(source).toContain('"a2aFrame"')
    // No credential-shaped key ever joins a whitelist.
    expect(source).not.toMatch(/"(?:key|pin|password|token|pat|authorization|headers|url|origin)"/u)
  })
})

// The shared gateway contract exists and is implementable by a typed adapter.
test("the A2aGateway contract is shaped for both platforms", () => {
  const adapter: A2aGateway = {
    a2aBots: async () => [bot],
    a2aScan: async () => ({ bot }),
    a2aPaste: async () => ({ bot }),
    a2aRemove: async () => {},
    a2aBackend: async () => createMobileA2aBackend(fakePlugin().plugin, bot),
  }
  expect(typeof adapter.a2aBackend).toBe("function")
})
