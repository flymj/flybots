// Opt-in REAL A2A acceptance against a live peer, plus a local self-signed TLS pin probe.
//
// Run:  FLYBOTS_A2A_URL=https://host/a2a/agents/<id> FLYBOTS_A2A_KEY=<key> \
//       [FLYBOTS_A2A_PIN=<64 hex certificate fingerprint>] bun scripts/a2a-real-acceptance.ts
//
// Without both variables the script prints an explicit SKIP and exits 0 — it never fabricates a
// pass. With them it drives the vendored `createA2aBackend` (the single A2A protocol implementation,
// `vendor/voxloom-agent-client/src/a2a.ts`) directly against the real peer: card read → startRun →
// streamed/committed answer → getRun reconcile → reopen reconcile (a fresh client) → cancel, plus
// an invalid-key refusal through the same `testAgent` path the desktop uses. A local self-signed
// HTTPS server (node:https over the app's own `prepareA2aIdentity`, pin computed from the
// certificate) proves pin-mismatch refusal before any HTTP request and pin-match acceptance.
//
// The logic is exported so tests/a2a-real-acceptance.test.ts can drive it against a local
// deterministic peer and prove the assertions are real without a live peer. The key is never
// printed, never in a check detail, and never sent anywhere but the peer's own origin.
import { X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentApiError, isKind } from "../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import type { AgentInfo, LoggedRunEvent } from "../vendor/voxloom-agent-client/src/index.ts"
import { guardedFetch, testAgent } from "../src/main/a2a-bots.ts"
import { A2A_PIN, pinnedFetch, prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { checkAgentUrl } from "../src/shared/agent-url.ts"

export interface AcceptanceConfig { agentUrl: string; key: string; pin?: string }

/** The opt-in variables that are absent (empty or whitespace counts as absent). */
export function missingEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  const missing: string[] = []
  if (!env.FLYBOTS_A2A_URL?.trim()) missing.push("FLYBOTS_A2A_URL")
  if (!env.FLYBOTS_A2A_KEY?.trim()) missing.push("FLYBOTS_A2A_KEY")
  return missing
}

/** Reads the opt-in environment. Returns null when the peer or the key is absent (the caller skips). */
export function acceptanceConfig(env: Readonly<Record<string, string | undefined>>): AcceptanceConfig | null {
  if (missingEnv(env).length > 0) return null
  const pin = env.FLYBOTS_A2A_PIN?.trim()
  return { agentUrl: env.FLYBOTS_A2A_URL!.trim(), key: env.FLYBOTS_A2A_KEY!.trim(), ...(pin ? { pin } : {}) }
}

export interface AcceptanceCheck { name: string; ok: boolean; detail?: string }

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"])

function recorder(checks: AcceptanceCheck[], log: (line: string) => void) {
  return (name: string, ok: boolean, detail?: string): void => {
    checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) })
    log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? `: ${detail}` : ""}`)
  }
}

// ---------------------------------------------------------------- local pin probe

/**
 * A local self-signed HTTPS server proves the pin rules with real TLS: a wrong pin refuses the
 * handshake before any HTTP request leaves; the pin computed from the certificate is accepted and
 * the vendored client reads the card through it. Runs entirely on loopback; no real peer needed.
 */
export async function runPinAcceptance(deps: { log?: (line: string) => void } = {}): Promise<AcceptanceCheck[]> {
  const checks: AcceptanceCheck[] = []
  const record = recorder(checks, deps.log ?? (() => undefined))
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-accept-"))
  const identity = prepareA2aIdentity(directory, undefined, 0, true)
  if (identity === null) throw new Error("A self-signed identity could not be prepared (openssl is required).")
  let requests = 0
  const server = createServer({ cert: readFileSync(identity.cert), key: readFileSync(identity.key) }, (req, res) => {
    requests += 1
    if (req.method === "GET" && req.url?.endsWith("/.well-known/agent-card.json")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ name: "Pin probe", version: "1", description: "Local self-signed pin acceptance probe.", capabilities: { streaming: false } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("The pin probe server has no TLS address.")
    const origin = `https://127.0.0.1:${address.port}`
    const cardUrl = `${origin}/a2a/agents/probe/.well-known/agent-card.json`

    let refused: unknown
    try { await pinnedFetch("0".repeat(64))(cardUrl, { signal: AbortSignal.timeout(5_000) }) } catch (error) { refused = error }
    record("pin mismatch: TLS is refused before any HTTP request",
      refused instanceof Error && /certificate/i.test(refused.message) && requests === 0,
      refused instanceof Error ? refused.message : "the wrong pin was accepted")

    // The pin is computed from the certificate itself, exactly as a Share connection carries it.
    const pin = new X509Certificate(readFileSync(identity.cert)).fingerprint256.replaceAll(":", "").toLowerCase()
    const backend = createA2aBackend({ agentUrl: `${origin}/a2a/agents/probe`, fetch: pinnedFetch(pin) as typeof fetch })
    const meta = await backend.meta()
    record("pin match: the pinned certificate serves the agent card", meta.backend === "a2a" && requests === 1, `pin ${pin.slice(0, 12)}…`)
  } finally {
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
    rmSync(directory, { recursive: true, force: true })
  }
  return checks
}

// ---------------------------------------------------------------- real peer

export interface PeerAcceptanceDeps {
  config: AcceptanceConfig
  log?: (line: string) => void
  /** Bounded wait for a live run to surface its answer / cancellation (ms). Default 90 s. */
  waitMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** Collects events until the terminal event or the deadline; a deadline abort is not an error. */
async function collectEvents(backend: ReturnType<typeof createA2aBackend>, taskId: string, ms: number): Promise<LoggedRunEvent[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  const out: LoggedRunEvent[] = []
  try {
    for await (const logged of backend.events(taskId, { signal: controller.signal })) {
      out.push(logged)
      if (logged.event.kind === "terminal") break
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error
  } finally { clearTimeout(timer) }
  return out
}

/** Runs the whole peer acceptance with the vendored client. One check per scenario; nothing is fabricated. */
export async function runPeerAcceptance(deps: PeerAcceptanceDeps): Promise<AcceptanceCheck[]> {
  const { config } = deps
  const waitMs = deps.waitMs ?? 90_000
  const sleep = deps.sleep ?? defaultSleep
  const checks: AcceptanceCheck[] = []
  const record = recorder(checks, deps.log ?? (() => undefined))

  const origin = new URL(config.agentUrl).origin
  const fetchImpl = guardedFetch(config.pin === undefined ? fetch : pinnedFetch(config.pin), { origin, headersMs: 30_000 })
  const options = { agentUrl: config.agentUrl, token: config.key, fetch: fetchImpl as typeof fetch, pollIntervalMs: 250 }
  const backend = createA2aBackend(options)

  // ---- card read --------------------------------------------------------------
  let agent: AgentInfo | undefined
  try {
    const meta = await backend.meta()
    ;[agent] = await backend.agents()
    record("card read: the peer answers as an A2A agent", meta.backend === "a2a" && agent !== undefined && agent.name !== "",
      `${agent?.name ?? "no agent"} (${meta.capabilities?.events === "sse" ? "sse" : "poll"})`)
  } catch (error) {
    record("card read: the peer answers as an A2A agent", false, messageOf(error))
    return checks
  }
  if (agent === undefined) return checks
  const agentRef = { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }

  // ---- send / stream ----------------------------------------------------------
  const stamp = Date.now().toString(36)
  let taskId: string | null = null
  let committedText: string | null = null
  try {
    const view = await backend.startRun({ agent: agentRef, input: "Reply with a short greeting.", idempotencyKey: `accept-hello-${stamp}` })
    taskId = view.taskId
    const events = await collectEvents(backend, view.taskId, waitMs)
    const bodies: Array<{ kind: "body.commit"; outputId: string; text: string; purpose?: "progress" }> = []
    for (const logged of events) {
      const event = logged.event
      if (isKind(event, "body.commit") && event.purpose !== "progress") bodies.push(event)
    }
    const terminal = events.map((logged) => logged.event).find((event) => isKind(event, "terminal"))
    committedText = bodies.at(-1)?.text ?? null
    record("send/stream: a committed answer and a terminal event arrive",
      terminal !== undefined && isKind(terminal, "terminal") && terminal.code === "completed" && committedText !== null && committedText !== "",
      committedText !== null && committedText !== "" ? committedText.slice(0, 60) : `no committed answer (${events.length} events)`)
  } catch (error) { record("send/stream: a committed answer and a terminal event arrive", false, messageOf(error)) }

  // ---- getRun reconcile -------------------------------------------------------
  if (taskId !== null && committedText !== null && committedText !== "") {
    try {
      const again = await backend.getRun(taskId)
      record("getRun reconcile: the durable task matches the streamed answer", again.status === "completed" && again.result?.text === committedText, again.status)
    } catch (error) { record("getRun reconcile: the durable task matches the streamed answer", false, messageOf(error)) }
  } else { record("getRun reconcile: the durable task matches the streamed answer", false, "no completed run to reconcile; not exercised") }

  // ---- reopen reconcile (a fresh client, as a reopened conversation) ----------
  if (taskId !== null && committedText !== null && committedText !== "") {
    try {
      const reopened = createA2aBackend(options)
      const view = await reopened.getRun(taskId)
      record("reopen reconcile: a fresh client reads the same completed answer", view.status === "completed" && view.result?.text === committedText, view.status)
    } catch (error) { record("reopen reconcile: a fresh client reads the same completed answer", false, messageOf(error)) }
  } else { record("reopen reconcile: a fresh client reads the same completed answer", false, "no completed run to reopen; not exercised") }

  // ---- cancel -----------------------------------------------------------------
  try {
    const long = await backend.startRun({ agent: agentRef, input: "Think for a little while before answering.", idempotencyKey: `accept-long-${stamp}` })
    if (TERMINAL_RUN.has(long.status)) {
      record("cancel: a long run ends cancelled", false, `the peer finished the run (${long.status}) before cancel; not exercised`)
    } else {
      let final = await backend.cancel(long.taskId)
      const deadline = Date.now() + waitMs
      while (!TERMINAL_RUN.has(final.status) && Date.now() < deadline) { await sleep(200); final = await backend.getRun(long.taskId) }
      record("cancel: a long run ends cancelled", final.status === "cancelled", final.status)
    }
  } catch (error) {
    record("cancel: a long run ends cancelled", false,
      error instanceof AgentApiError && error.code === "unsupported" ? "the peer does not support CancelTask; not exercised" : messageOf(error))
  }

  // ---- invalid key: the desktop's own test path must refuse it with guidance --
  try {
    const wrong = config.key.slice(0, -1) + (config.key.endsWith("x") ? "y" : "x")
    const result = await testAgent({ agentUrl: config.agentUrl, key: wrong, ...(config.pin === undefined ? {} : { pin: config.pin }) })
    const actionable = !result.ok && (result.code === "unauthorized" || result.code === "not_granted") &&
      result.message !== "" && !result.message.includes(config.key) && !result.message.includes(wrong)
    record("invalid key: refused with an actionable message", actionable, result.ok ? "the peer accepted a wrong key" : `${result.code}: ${result.message}`)
  } catch (error) { record("invalid key: refused with an actionable message", false, messageOf(error)) }

  return checks
}

// ---------------------------------------------------------------- entry

if (import.meta.main) {
  const config = acceptanceConfig(process.env)
  if (config === null) {
    console.log(`SKIP: real A2A acceptance is opt-in. Set ${missingEnv(process.env).join(" and ")} (and optionally FLYBOTS_A2A_PIN, the 64-hex certificate fingerprint) to run it against a live A2A peer.`)
    process.exit(0)
  }
  const checked = checkAgentUrl(config.agentUrl)
  if (!checked.ok) { console.error(`FLYBOTS_A2A_URL is not a usable agent address: ${checked.message}`); process.exit(1) }
  if (config.pin !== undefined && !A2A_PIN.test(config.pin)) { console.error("FLYBOTS_A2A_PIN must be exactly 64 lowercase hex characters (the certificate fingerprint256 from a Share connection)."); process.exit(1) }
  console.log(`Running real A2A acceptance against ${new URL(config.agentUrl).host} (the key is never printed).`)
  try {
    const checks = [
      ...await runPinAcceptance({ log: (line) => console.log(line) }),
      ...await runPeerAcceptance({ config, log: (line) => console.log(line) }),
    ]
    const failed = checks.filter((check) => !check.ok)
    if (failed.length > 0) { console.error(`\n${failed.length} acceptance check(s) failed`); process.exit(1) }
    console.log("\nreal A2A acceptance passed")
  } catch (error) {
    console.error("real A2A acceptance could not run:", messageOf(error))
    process.exit(1)
  }
}