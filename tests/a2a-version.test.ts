// The vendored A2A client sends the protocolVersion the peer's card declares
// (vendor/voxloom-agent-client/src/a2a.ts#endpointOf) as the `a2a-version`
// header, but the vendored wire (a2a-wire.ts) implements A2A 1.0 proto names
// only. A peer whose card declares "0.3" would otherwise answer JSON-RPC
// -32009 ("requested A2A protocol version '0.3' is not supported"). The
// desktop guard clamps the declared version to the implemented one: every
// request that leaves guardedFetch carries `a2a-version: 1.0`, whatever the
// caller (or the card) said, and keeps every other header.
import { describe, expect, test } from "bun:test"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { A2aBot, guardedFetch, type FetchLike } from "../src/main/a2a-bots.ts"
import { BotKeyStore } from "../src/main/key-store.ts"

const ORIGIN = "https://peer.example"
const AGENT_URL = `${ORIGIN}/a2a`

function recording(): { base: FetchLike; seen: Array<{ url: string; headers: Headers; init?: RequestInit }> } {
  const seen: Array<{ url: string; headers: Headers; init?: RequestInit }> = []
  const base: FetchLike = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    seen.push({ url, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)), ...(init === undefined ? {} : { init }) })
    return Response.json({ ok: true })
  }
  return { base, seen }
}

describe("guardedFetch clamps a2a-version to the implemented 1.0", () => {
  test("a declared 0.3 is overwritten; the other headers survive", async () => {
    const rec = recording()
    const guarded = guardedFetch(rec.base, { origin: ORIGIN })
    await guarded(`${ORIGIN}/x`, {
      method: "POST",
      headers: { "a2a-version": "0.3", "content-type": "application/json", accept: "application/json", authorization: "Bearer k" },
      body: "{}",
    })
    expect(rec.seen[0]!.headers.get("a2a-version")).toBe("1.0")
    expect(rec.seen[0]!.headers.get("content-type")).toBe("application/json")
    expect(rec.seen[0]!.headers.get("accept")).toBe("application/json")
    expect(rec.seen[0]!.headers.get("authorization")).toBe("Bearer k")
    expect(rec.seen[0]!.init?.redirect).toBe("error")
  })

  test("the header name is matched case-insensitively and never duplicated", async () => {
    const rec = recording()
    const guarded = guardedFetch(rec.base, { origin: ORIGIN })
    await guarded(`${ORIGIN}/x`, { headers: { "A2A-Version": "0.3" } })
    expect(rec.seen[0]!.headers.get("a2a-version")).toBe("1.0")
  })

  test("a Request input's headers are clamped too", async () => {
    const rec = recording()
    const guarded = guardedFetch(rec.base, { origin: ORIGIN })
    await guarded(new Request(`${ORIGIN}/x`, { headers: { "a2a-version": "0.3", accept: "application/json" } }))
    expect(rec.seen[0]!.headers.get("a2a-version")).toBe("1.0")
    expect(rec.seen[0]!.headers.get("accept")).toBe("application/json")
  })

  test("a request without any version header still carries 1.0", async () => {
    const rec = recording()
    const guarded = guardedFetch(rec.base, { origin: ORIGIN })
    await guarded(`${ORIGIN}/x`)
    expect(rec.seen[0]!.headers.get("a2a-version")).toBe("1.0")
  })
})

describe("a peer card declaring 0.3 is spoken to at 1.0", () => {
  test("the vendored backend over guardedFetch sends a2a-version 1.0 on the RPC call", async () => {
    const card = {
      name: "Peer", description: "a peer", version: "1", capabilities: { streaming: false },
      supportedInterfaces: [{ protocolBinding: "JSONRPC", url: AGENT_URL, protocolVersion: "0.3" }],
    }
    const task = {
      id: "task-1", contextId: "ctx-1",
      status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-01T00:00:00Z" },
      artifacts: [{ parts: [{ text: "answer" }] }],
    }
    const seen: Array<{ url: string; headers: Headers }> = []
    const base: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      seen.push({ url, headers: new Headers(init?.headers) })
      if (url.endsWith("/.well-known/agent-card.json")) return Response.json(card)
      return Response.json({ jsonrpc: "2.0", id: 1, result: { task } })
    }
    const guarded = guardedFetch(base, { origin: ORIGIN })
    const backend = createA2aBackend({ agentUrl: AGENT_URL, fetch: guarded as typeof fetch })
    const [agent] = await backend.agents()
    const view = await backend.startRun({ agent: agent!, input: "hi" })
    expect(view.status).toBe("completed")
    const rpc = seen.filter(entry => entry.url === AGENT_URL)
    expect(rpc.length).toBeGreaterThan(0)
    for (const entry of rpc) expect(entry.headers.get("a2a-version")).toBe("1.0")
  })

  test("an added A2aBot sends 1.0 even when the card declares 0.3, keeping the bearer key", async () => {
    const card = {
      name: "Peer", description: "a peer", version: "1", capabilities: { streaming: false },
      supportedInterfaces: [{ protocolBinding: "JSONRPC", url: AGENT_URL, protocolVersion: "0.3" }],
    }
    const seen: Array<{ url: string; headers: Headers }> = []
    const base: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      seen.push({ url, headers: new Headers(init?.headers) })
      if (url.endsWith("/.well-known/agent-card.json")) return Response.json(card)
      return Response.json({ jsonrpc: "2.0", id: 1, result: { task: { id: "task-1", contextId: "ctx-1", status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-01T00:00:00Z" }, artifacts: [{ parts: [{ text: "answer" }] }] } } })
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
    const rpc = seen.filter(entry => entry.url === AGENT_URL)
    expect(rpc.length).toBeGreaterThan(0)
    for (const entry of rpc) {
      expect(entry.headers.get("a2a-version")).toBe("1.0")
      expect(entry.headers.get("authorization")).toBe("Bearer peer-key")
      expect(entry.headers.get("content-type")).toBe("application/json")
    }
  })
})
