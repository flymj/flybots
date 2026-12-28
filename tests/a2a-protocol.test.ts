// A2A 1.0.1 conformance on Flybots-owned transports. The vendored client is
// left untouched; `conformA2aFetch` (used by guardedFetch, the mobile shim,
// contacts and teams) closes the remaining protocol gaps.
import { describe, expect, test } from "bun:test"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/errors.ts"
import { A2aBot, guardedFetch, type FetchLike } from "../src/main/a2a-bots.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { conformA2aFetch, tenantOfCard } from "../src/shared/a2a-protocol.ts"
import { createA2aFetch, createMobileA2aBackend, type A2aRequestInput, type A2aRequestResult, type A2aTransportPlugin } from "../src/mobile/a2a-transport.ts"
import type { A2aBot as MobileBot } from "../src/qca-ui/a2a-model.ts"

const ORIGIN = "https://peer.example"
const AGENT_URL = `${ORIGIN}/a2a`
const CARD = {
  name: "Peer", description: "a peer", version: "1", capabilities: { streaming: false },
  supportedInterfaces: [{ protocolBinding: "JSONRPC", url: AGENT_URL, protocolVersion: "1.0", tenant: "billing" }],
}
const TASK = {
  id: "task-1", contextId: "ctx-1",
  status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-01T00:00:00Z" },
  artifacts: [{ parts: [{ text: "answer" }] }],
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

describe("tenantOfCard", () => {
  test("reads tenant from the first JSON-RPC interface and ignores other bindings", () => {
    expect(tenantOfCard(CARD)).toBe("billing")
    expect(tenantOfCard({ supportedInterfaces: [{ protocolBinding: "HTTP+JSON", tenant: "other" }, { protocolBinding: "JSONRPC", tenant: "rpc" }] })).toBe("rpc")
    expect(tenantOfCard({ name: "Peer" })).toBeUndefined()
  })
})

describe("conformA2aFetch", () => {
  test("copies AgentInterface.tenant onto RPC params and omits it when the card has none", async () => {
    const bodies: unknown[] = []
    const base: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/.well-known/agent-card.json")) return json(CARD)
      bodies.push(JSON.parse(String(init?.body)))
      const rpc = JSON.parse(String(init?.body)) as { id: unknown }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: TASK } })
    }
    const backend = createA2aBackend({ agentUrl: AGENT_URL, fetch: conformA2aFetch(base) as typeof fetch })
    await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" })
    expect(bodies[0]).toMatchObject({ method: "SendMessage", params: { tenant: "billing" } })

    const bare: unknown[] = []
    const noTenant: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/.well-known/agent-card.json")) return json({ name: "Peer", capabilities: { streaming: false } })
      bare.push(JSON.parse(String(init?.body)))
      const rpc = JSON.parse(String(init?.body)) as { id: unknown }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: TASK } })
    }
    await createA2aBackend({ agentUrl: AGENT_URL, fetch: conformA2aFetch(noTenant) as typeof fetch })
      .startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" })
    expect((bare[0] as { params: Record<string, unknown> }).params.tenant).toBeUndefined()
  })

  test("rejects a JSON-RPC response that lacks jsonrpc 2.0 or a matching id", async () => {
    for (const reply of [
      { result: { task: TASK } },
      { jsonrpc: "1.0", id: 1, result: { task: TASK } },
      { jsonrpc: "2.0", id: 99, result: { task: TASK } },
      { jsonrpc: "2.0", id: 1, result: { task: TASK }, error: { code: -32001, message: "no" } },
    ]) {
      const base: FetchLike = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/.well-known/agent-card.json")) return json({ name: "Peer", capabilities: { streaming: false } })
        return json(reply)
      }
      const backend = createA2aBackend({ agentUrl: AGENT_URL, fetch: conformA2aFetch(base) as typeof fetch })
      await expect(backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" }))
        .rejects.toMatchObject({ code: "internal_error" })
    }
  })

  test("maps -32008 and -32009 to unsupported instead of internal_error", async () => {
    for (const code of [-32008, -32009] as const) {
      const base: FetchLike = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/.well-known/agent-card.json")) return json({ name: "Peer", capabilities: { streaming: false } })
        const rpc = JSON.parse(String(init?.body)) as { id: unknown }
        return json({ jsonrpc: "2.0", id: rpc.id, error: { code, message: code === -32008 ? "extension required" : "version not supported" } })
      }
      const backend = createA2aBackend({ agentUrl: AGENT_URL, fetch: conformA2aFetch(base) as typeof fetch })
      try {
        await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" })
        throw new Error("expected the RPC error")
      } catch (error) {
        expect(error).toBeInstanceOf(AgentApiError)
        expect(error).toMatchObject({ code: "unsupported" })
        expect((error as AgentApiError).message).toContain(`JSON-RPC ${code}`)
        expect((error as AgentApiError).code).not.toBe("internal_error")
      }
    }
  })

  test("rejects an SSE frame whose id does not match the request", async () => {
    const base: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/.well-known/agent-card.json")) return json({ name: "Peer", capabilities: { streaming: true } })
      const rpc = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: unknown }
      if (rpc.method === "SubscribeToTask") {
        return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: 999, result: { statusUpdate: { status: { state: "TASK_STATE_WORKING" } } } })}\n\n`, {
          status: 200, headers: { "content-type": "text/event-stream" },
        })
      }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: { id: "moving", status: { state: "TASK_STATE_WORKING" } } } })
    }
    const backend = createA2aBackend({ agentUrl: AGENT_URL, fetch: conformA2aFetch(base) as typeof fetch, card: { name: "Peer", capabilities: { streaming: true } } })
    const events = backend.events("moving")[Symbol.asyncIterator]()
    await expect(events.next()).rejects.toMatchObject({ code: "internal_error" })
  })
})

describe("guardedFetch keeps A2A 1.0 headers and refuses redirects", () => {
  test("still clamps A2A-Version to 1.0 and sets redirect error after the 1.0.1 wrapper", async () => {
    const seen: Array<{ headers: Headers; redirect?: RequestInit["redirect"] }> = []
    const base: FetchLike = async (_input, init) => {
      seen.push({ headers: new Headers(init?.headers), ...(init?.redirect === undefined ? {} : { redirect: init.redirect }) })
      return json({ ok: true })
    }
    await guardedFetch(base, { origin: ORIGIN })(`${ORIGIN}/x`, { headers: { "a2a-version": "0.3" } })
    expect(seen[0]!.headers.get("a2a-version")).toBe("1.0")
    expect(seen[0]!.redirect).toBe("error")
  })

  test("an added bot copies tenant from the card and still sends A2A-Version 1.0", async () => {
    const bodies: unknown[] = []
    const headersSeen: Headers[] = []
    const base: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      headersSeen.push(new Headers(init?.headers))
      if (url.endsWith("/.well-known/agent-card.json")) return json(CARD)
      bodies.push(JSON.parse(String(init?.body)))
      const rpc = JSON.parse(String(init?.body)) as { id: unknown }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: TASK } })
    }
    class Keys extends BotKeyStore {
      override get(): string { return "peer-key" }
      override has(): boolean { return true }
    }
    const keys = new Keys("", { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" })
    const bot = new A2aBot({ id: "a2a-1", name: "Peer", agentUrl: AGENT_URL }, { keys, fetch: base })
    const backend = await bot.backend()
    const [agent] = await backend.agents()
    await backend.startRun({ agent: agent!, input: "hi" })
    expect(bodies[0]).toMatchObject({ params: { tenant: "billing" } })
    expect(headersSeen.every(headers => headers.get("a2a-version") === "1.0")).toBe(true)
  })
})

describe("mobile shim and provided cards", () => {
  const bot: MobileBot = {
    id: "a2a-1", kind: "a2a", name: "Peer", host: "peer.example",
    agentUrl: AGENT_URL, description: "", streaming: false, state: "ready",
  }
  const jsonResult = (body: unknown, status = 200): A2aRequestResult => ({
    status, headers: { "content-type": "application/json" }, bodyBase64: btoa(JSON.stringify(body)),
  })

  test("the mobile backend copies tenant learned from the card", async () => {
    const bodies: unknown[] = []
    const plugin: A2aTransportPlugin = {
      a2aRequest: async (input: A2aRequestInput) => {
        if (input.path === "/.well-known/agent-card.json") return jsonResult(CARD)
        bodies.push(JSON.parse(input.body ?? "{}"))
        const rpc = JSON.parse(input.body ?? "{}") as { id: unknown }
        return jsonResult({ jsonrpc: "2.0", id: rpc.id, result: { task: TASK } })
      },
      a2aStream: async () => {},
      a2aCancelStream: async () => {},
      addListener: async () => ({ remove: async () => {} }),
    }
    const backend = createMobileA2aBackend(plugin, bot)
    await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" })
    expect(bodies[0]).toMatchObject({ params: { tenant: "billing" } })
  })

  test("a provided card tenant is copied even when no card GET is made", async () => {
    const bodies: unknown[] = []
    const base: FetchLike = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      const rpc = JSON.parse(String(init?.body)) as { id: unknown }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: TASK } })
    }
    const backend = createA2aBackend({
      agentUrl: AGENT_URL, card: CARD, fetch: conformA2aFetch(base, { card: CARD }) as typeof fetch,
    })
    await backend.startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi" })
    expect(bodies[0]).toMatchObject({ params: { tenant: "billing" } })
  })

  test("the shim fetch itself stays a typed native call; conformance sits above it", async () => {
    const calls: A2aRequestInput[] = []
    const plugin: A2aTransportPlugin = {
      a2aRequest: async input => { calls.push(input); return jsonResult({ ok: true }) },
      a2aStream: async () => {},
      a2aCancelStream: async () => {},
      addListener: async () => ({ remove: async () => {} }),
    }
    await createA2aFetch(plugin, bot)(AGENT_URL, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    expect(calls[0]).toEqual({ botId: "a2a-1", path: "", method: "POST", body: "{}", contentType: "application/json" })
  })
})

describe("A2A live HTTP subscription recovery", () => {
  // Real socket and desktop transport; no production peer or external provider.
  async function withPeer(mode: "terminal" | "extension" | "version" | "extension-sse" | "version-sse" | "malformed" | "malformed-sse" | "http-unauthorized", run: (backend: Awaited<ReturnType<A2aBot["backend"]>>, calls: string[]) => Promise<void>) {
    const calls: string[] = []
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      const url = new URL(request.url)
      if (request.method === "GET") return json({ ...CARD, capabilities: { streaming: true }, supportedInterfaces: [{ protocolBinding: "JSONRPC", url: url.origin + "/a2a", protocolVersion: "1.0", tenant: "billing" }] })
      const rpc = await request.json() as { id: number; method: string; params: { tenant: string; id: string } }
      calls.push(rpc.method)
      expect(rpc.params.tenant).toBe("billing")
      expect(rpc.params.id).toBe("task-1")
      expect(request.headers.get("a2a-version")).toBe("1.0")
      if (rpc.method === "SubscribeToTask") {
        const code = mode === "terminal" ? -32004 : mode.startsWith("extension") ? -32008 : -32009
        if (mode === "malformed") return json({ jsonrpc: "1.0", id: 999, error: { code: -32004, message: "unrelated error" } }, 400)
        if (mode === "malformed-sse") return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: 999, error: { code: -32004, message: "unrelated error" } })}\n\n`, { headers: { "content-type": "text/event-stream" } })
        if (mode === "http-unauthorized") return json({ error: "not signed in" }, 401)
        if (mode.endsWith("-sse")) return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code, message: mode } })}\n\n`, { headers: { "content-type": "text/event-stream" } })
        return json({ jsonrpc: "2.0", id: rpc.id, error: { code, message: mode } })
      }
      return json({ jsonrpc: "2.0", id: rpc.id, result: { task: mode === "terminal" || mode.startsWith("malformed") ? TASK : { id: "task-1", status: { state: "TASK_STATE_WORKING" } } } })
    } })
    class Keys extends BotKeyStore {
      override get(): string { return "synthetic-key" }
      override has(): boolean { return true }
    }
    try {
      const bot = new A2aBot({ id: "wire", name: "Peer", agentUrl: `http://127.0.0.1:${server.port}/a2a` }, { keys: new Keys("", { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" }) })
      await run(await bot.backend(), calls)
    } finally { server.stop(true) }
  }

  test("terminal UnsupportedOperation recovers the original task without sending another message", async () => {
    await withPeer("terminal", async (backend, calls) => {
      const events = []
      for await (const item of backend.events("task-1", { signal: AbortSignal.timeout(1000) })) events.push(item.event)
      expect(calls).toEqual(["SubscribeToTask", "GetTask"])
      expect(events).toContainEqual(expect.objectContaining({ kind: "body.commit", text: "answer" }))
      expect(events).toContainEqual(expect.objectContaining({ kind: "terminal", code: "completed" }))
    })
  })

  for (const [mode, code] of [["extension", -32008], ["version", -32009], ["extension-sse", -32008], ["version-sse", -32009]] as const) {
    test(`SubscribeToTask stops on compatibility refusal ${mode} ${code}`, async () => {
      await withPeer(mode, async (backend, calls) => {
        const iterator = backend.events("task-1", { signal: AbortSignal.timeout(500) })[Symbol.asyncIterator]()
        try {
          await expect(iterator.next()).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining(String(code)) })
          expect(calls).toEqual(["SubscribeToTask"])
        } finally { await iterator.return?.() }
      })
    })
  }

  test("plain HTTP authentication refusal preserves its HTTP classification", async () => {
    await withPeer("http-unauthorized", async (backend, calls) => {
      const iterator = backend.events("task-1", { signal: AbortSignal.timeout(500) })[Symbol.asyncIterator]()
      try {
        await expect(iterator.next()).rejects.toMatchObject({ code: "unauthorized", status: 401 })
        expect(calls).toEqual(["SubscribeToTask"])
      } finally { await iterator.return?.() }
    })
  })

  for (const mode of ["malformed", "malformed-sse"] as const) {
    test(`invalid response cannot trigger fallback: ${mode}`, async () => {
      await withPeer(mode, async (backend, calls) => {
        const iterator = backend.events("task-1", { signal: AbortSignal.timeout(500) })[Symbol.asyncIterator]()
        try {
          await expect(iterator.next()).rejects.toMatchObject({ code: "internal_error" })
          expect(calls).toEqual(["SubscribeToTask"])
        } finally { await iterator.return?.() }
      })
    })
  }
})
