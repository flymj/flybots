// Task 6: the opt-in real A2A acceptance. Without FLYBOTS_A2A_URL + FLYBOTS_A2A_KEY the script must
// SKIP (never fake a pass); the live-peer suite below is skipped with its reason in the title.
// Without a live peer the assertions are still proven real: the pin probe runs against a local
// self-signed TLS server, and the SAME peer sequence runs against a local deterministic A2A peer
// served over that same pinned TLS — card, stream, reconcile, reopen, cancel and invalid key.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { acceptanceConfig, missingEnv, runPeerAcceptance, runPinAcceptance, type AcceptanceCheck } from "../scripts/a2a-real-acceptance.ts"

// ---------------------------------------------------------------- gating

test("no url or no key: acceptanceConfig returns null so the script skips", () => {
  expect(acceptanceConfig({})).toBeNull()
  expect(acceptanceConfig({ FLYBOTS_A2A_URL: "https://peer.example/a2a/agents/a" })).toBeNull()
  expect(acceptanceConfig({ FLYBOTS_A2A_KEY: "a-key" })).toBeNull()
  expect(acceptanceConfig({ FLYBOTS_A2A_URL: "   ", FLYBOTS_A2A_KEY: "   " })).toBeNull()
  expect(missingEnv({})).toEqual(["FLYBOTS_A2A_URL", "FLYBOTS_A2A_KEY"])
  expect(missingEnv({ FLYBOTS_A2A_URL: "https://peer.example/a2a/agents/a" })).toEqual(["FLYBOTS_A2A_KEY"])
})

test("url + key select the peer; the pin is optional and carried verbatim", () => {
  const url = "https://peer.example/a2a/agents/a"
  expect(acceptanceConfig({ FLYBOTS_A2A_URL: url, FLYBOTS_A2A_KEY: "a-key" })).toEqual({ agentUrl: url, key: "a-key" })
  const pin = "ab".repeat(32)
  expect(acceptanceConfig({ FLYBOTS_A2A_URL: ` ${url} `, FLYBOTS_A2A_KEY: " a-key ", FLYBOTS_A2A_PIN: pin })).toEqual({ agentUrl: url, key: "a-key", pin })
})

// ---------------------------------------------------------------- local pin probe (real TLS, no peer)

const PIN_CHECKS = [
  "pin mismatch: TLS is refused before any HTTP request",
  "pin match: the pinned certificate serves the agent card",
]

test("the pin probe passes against a local self-signed TLS server", async () => {
  const checks = await runPinAcceptance()
  for (const name of PIN_CHECKS) {
    const check = checks.find((candidate) => candidate.name === name)
    expect(check, `missing check ${name}`).toBeDefined()
    expect(check!.ok, `${name}: ${check!.detail ?? ""}`).toBe(true)
  }
  expect(checks.every((check) => check.ok)).toBe(true)
}, 20_000)

// ---------------------------------------------------------------- a deterministic local A2A peer

const PEER_CHECKS = [
  "card read: the peer answers as an A2A agent",
  "send/stream: a committed answer and a terminal event arrive",
  "getRun reconcile: the durable task matches the streamed answer",
  "reopen reconcile: a fresh client reads the same completed answer",
  "cancel: a long run ends cancelled",
  "invalid key: refused with an actionable message",
]

interface FakeTask { state: string; input: string; reply: string | null }

/** A minimal A2A 1.0 peer (card + JSON-RPC + SSE) behind the same self-signed TLS the pin probe uses. */
function fakeA2aPeer(options: { key: string; requireAuth?: boolean }) {
  const requireAuth = options.requireAuth ?? true
  const tasks = new Map<string, FakeTask>()
  let seq = 0
  const snapshot = (id: string) => {
    const task = tasks.get(id)!
    return {
      id, contextId: "ctx-acceptance",
      status: { state: task.state, timestamp: new Date().toISOString() },
      history: [{ role: "ROLE_USER", parts: [{ text: task.input }] }],
      artifacts: task.reply === null ? [] : [{ artifactId: "answer", parts: [{ text: task.reply }] }],
    }
  }
  const handle = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): void => {
    if (req.method === "GET" && req.url?.endsWith("/.well-known/agent-card.json")) {
      const origin = `https://${req.headers.host}`
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        name: "Acceptance peer", version: "1", description: "A deterministic local A2A peer.",
        capabilities: { streaming: true },
        supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: `${origin}/a2a/agents/acceptance` }],
      }))
      return
    }
    if (req.method !== "POST") { res.writeHead(404); res.end(); return }
    if (requireAuth && req.headers.authorization !== `Bearer ${options.key}`) {
      // A plain 401 body (as real peers send): the client must map the HTTP status to unauthorized.
      res.writeHead(401, { "content-type": "text/plain" })
      res.end("unauthorized")
      return
    }
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: unknown; method: string; params: Record<string, unknown> }
      const answer = (result: unknown): void => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }))
      }
      const fail = (code: number, message: string): void => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code, message } }))
      }
      if (rpc.method === "SendMessage") {
        const message = rpc.params.message as { parts: Array<{ text?: string }> }
        const input = message.parts[0]?.text ?? ""
        const id = `task-${++seq}`
        const long = input.startsWith("Think")
        tasks.set(id, { state: long ? "TASK_STATE_WORKING" : "TASK_STATE_COMPLETED", input, reply: long ? null : `Reply to: ${input}` })
        answer({ task: snapshot(id) })
        return
      }
      const id = String(rpc.params.id ?? "")
      if (!tasks.has(id)) { fail(-32001, "no such task"); return }
      if (rpc.method === "GetTask") { answer({ task: snapshot(id) }); return }
      if (rpc.method === "CancelTask") { tasks.get(id)!.state = "TASK_STATE_CANCELED"; answer({ task: snapshot(id) }); return }
      if (rpc.method === "ListTasks") { answer({ tasks: [] }); return }
      if (rpc.method === "SubscribeToTask") {
        const task = tasks.get(id)!
        res.writeHead(200, { "content-type": "text/event-stream" })
        const frame = (result: unknown): void => { res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`) }
        frame({ statusUpdate: { taskId: id, status: { state: "TASK_STATE_WORKING" } } })
        if (task.reply !== null) {
          frame({ artifactUpdate: { taskId: id, artifact: { artifactId: "answer", parts: [{ text: task.reply }] }, append: false, lastChunk: true } })
          frame({ statusUpdate: { taskId: id, status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() } } })
        }
        res.end()
        return
      }
      fail(-32601, "unsupported method")
    })
  }
  return { handle }
}

async function withTlsPeer(peer: { handle: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void }, run: (config: { agentUrl: string; key: string; pin: string }) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-peer-"))
  const identity = prepareA2aIdentity(directory, undefined, 0, true)
  if (identity === null) throw new Error("openssl is required for the local TLS peer")
  const server: Server = createServer({ cert: readFileSync(identity.cert), key: readFileSync(identity.key) }, peer.handle)
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("no TLS address")
    await run({ agentUrl: `https://127.0.0.1:${address.port}/a2a/agents/acceptance`, key: "acceptance-key-0123456789", pin: identity.pin })
  } finally {
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
    rmSync(directory, { recursive: true, force: true })
  }
}

const fastSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10)))

test("the peer acceptance passes every required scenario against a local deterministic A2A peer", async () => {
  await withTlsPeer(fakeA2aPeer({ key: "acceptance-key-0123456789" }), async (config) => {
    const checks: AcceptanceCheck[] = await runPeerAcceptance({ config, waitMs: 3_000, sleep: fastSleep })
    for (const name of PEER_CHECKS) {
      const check = checks.find((candidate) => candidate.name === name)
      expect(check, `missing check ${name}`).toBeDefined()
      expect(check!.ok, `${name}: ${check!.detail ?? ""}`).toBe(true)
    }
    expect(checks.every((check) => check.ok)).toBe(true)
  })
}, 20_000)

test("a peer that accepts any key fails the invalid-key check, never a fake pass", async () => {
  await withTlsPeer(fakeA2aPeer({ key: "acceptance-key-0123456789", requireAuth: false }), async (config) => {
    const checks = await runPeerAcceptance({ config, waitMs: 3_000, sleep: fastSleep })
    const invalid = checks.find((check) => check.name === "invalid key: refused with an actionable message")
    expect(invalid).toBeDefined()
    expect(invalid!.ok).toBe(false)
    expect(invalid!.detail ?? "").toContain("accepted a wrong key")
  })
}, 20_000)

// ---------------------------------------------------------------- the live peer (opt-in integration)

const live = acceptanceConfig(process.env)
const skipReason = live === null ? `set ${missingEnv(process.env).join(", ")}` : null
if (skipReason !== null) console.warn(`[a2a-real-acceptance] skipped: ${skipReason} (the opt-in real-peer acceptance needs FLYBOTS_A2A_URL and FLYBOTS_A2A_KEY)`)
const suite = live === null ? describe.skip : describe

suite(skipReason === null ? "Real A2A peer end to end (integration)" : `Real A2A peer end to end (SKIPPED: ${skipReason})`, () => {
  test("card, stream, reconcile, reopen, cancel and invalid key against the live peer", async () => {
    const checks = await runPeerAcceptance({ config: live!, log: (line) => console.log(line) })
    expect(checks.length).toBeGreaterThanOrEqual(PEER_CHECKS.length)
    for (const check of checks) expect(check.ok, `${check.name}: ${check.detail ?? ""}`).toBe(true)
  }, 240_000)
})