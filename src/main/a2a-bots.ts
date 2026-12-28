// User-added A2A bots: the Bot implementation, the guarded `fetch` every A2A request goes through, the card test, and
// the service behind `bots.add / remove / test`.
//
// Network rules (the bot's address and key are user-supplied, the peer is a remote endpoint):
//  - the key is sent to the bot's own origin only. The SDK already ignores a card that names another origin; the guard
//    below makes any request to another origin impossible, and refuses redirects (a redirect could carry the request
//    to a host the user never named);
//  - every request has a deadline for the response headers (an event stream may then stay open as long as the run does),
//    and `bots.test` bounds the whole check, body included, to 10 seconds.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { createA2aBackend, type A2aBackendOptions } from "../../vendor/voxloom-agent-client/src/a2a.ts"
import { a2aArtifactCache } from "./a2a-cache.ts"
import type { AgentBackend, Meta } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl, isQcaCard } from "../shared/agent-url.ts"
import { checkA2aKey, checkA2aProbeResponse } from "../shared/a2a-key-check.ts"
import { conformA2aBackend, conformA2aFetch } from "../shared/a2a-protocol.ts"
import type { BotTestResult, BotView } from "../shared/model.ts"
import type { Bot, BackendRegistry } from "./backends.ts"
import type { CollabGrants } from "./collab-grants.ts"
import { BotKeyStore, KEY_STORAGE_UNAVAILABLE, KeyStoreError } from "./key-store.ts"
import { ProfileSyncError } from "./profile-file.ts"
import { redact } from "./origin.ts"
import type { Runs } from "./runs.ts"
import { MAX_BOTS, type AcpBotRecord, type BotRecord, type SettingsStore } from "./settings.ts"
import { AcpBot, presetOf, testAcpAgent, type AcpBotDeps, type AcpTestOptions, type AcpPresetId } from "./acp.ts"
import { A2A_PIN, pinnedFetch, type A2aConnection, type A2aLookup } from "./a2a-connection.ts"

export type A2aBackendFactory = (options: A2aBackendOptions) => AgentBackend
export type FetchLike = (input: Request | string | URL, init?: RequestInit) => Promise<Response>

async function connectBackend(factory: A2aBackendFactory, address: string, key: string | undefined, guarded: FetchLike, artifactCache?: ReturnType<typeof a2aArtifactCache>): Promise<AgentBackend> {
  const url = new URL(address)
  const options = { fetch: guarded as typeof fetch, ...(key === undefined ? {} : { token: key }), ...(artifactCache && { artifactCache }) }
  if (!isQcaCard(url)) return conformA2aBackend(factory({ ...options, agentUrl: address }))
  const loadCard = async () => {
    const response = await guarded(url, { headers: { "A2A-Version": "1.0", ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) }, signal: AbortSignal.timeout(TEST_TIMEOUT_MS) })
    if (!response.ok) throw new AgentApiError(response.status === 401 ? "unauthorized" : "unavailable", `Qoder refused the Agent Card (HTTP ${response.status}). Check the token, template and identity.`, response.status)
    const raw = await response.json()
    const card = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
    const endpoint = new URL(url)
    endpoint.pathname = endpoint.pathname.replace(/\/agent-card\.json$/u, "")
    const iface = Array.isArray(card?.supportedInterfaces) && card.supportedInterfaces.find((item: { protocolVersion?: string; protocolBinding?: string; url?: string } | null) =>
      item?.protocolVersion === "1.0" && item.protocolBinding === "JSONRPC" && item.url === endpoint.href)
    if (!iface) throw new AgentApiError("unsupported", "Qoder did not advertise the template's A2A 1.0 endpoint. Check its A2A settings.", 0)
    return { ...card, supportedInterfaces: [iface] }
  }
  return conformA2aBackend(factory({
    ...options, fetch: qcaContextFetch(guarded) as typeof fetch,
    agentUrl: url.origin + url.pathname.split("/a2a/")[0],
    card: await loadCard(), refreshCard: loadCard,
  }))
}

/** Forward creates its own context on the first message and requires that id on subsequent messages. */
function qcaContextFetch(guarded: FetchLike): FetchLike {
  const contexts = new Map<string, string>()
  return async (target, init) => {
    if (typeof init?.body !== "string") return guarded(target, init)
    const rpc = JSON.parse(init.body)
    const message = rpc.method === "SendMessage" ? rpc.params?.message : undefined
    if (rpc.method === "ListTasks") {
      const context = typeof rpc.params?.contextId === "string" ? contexts.get(rpc.params.contextId) : undefined
      // Never list across all of the identity's sessions when the local thread has no cloud context.
      if (!context) return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { tasks: [] } })
      rpc.params.contextId = context
      return guarded(target, { ...init, body: JSON.stringify(rpc) })
    }
    if (typeof message?.contextId !== "string" || message.taskId) return guarded(target, init)
    const local = message.contextId
    message.contextId = contexts.get(local)
    const response = await guarded(target, { ...init, body: JSON.stringify(rpc) })
    if (response.ok) {
      const frame = await response.clone().json() as { result?: { task?: { contextId?: string }; message?: { contextId?: string }; contextId?: string } }
      const context = frame?.result?.task?.contextId ?? frame?.result?.message?.contextId ?? frame?.result?.contextId
      if (typeof context === "string" && context) contexts.set(local, context)
    }
    return response
  }
}

export const HEADERS_TIMEOUT_MS = 120_000
export const TEST_TIMEOUT_MS = 10_000
export const DESCRIBE_TIMEOUT_MS = 8_000

export interface GuardOptions {
  /** The only origin a request may go to. */
  origin: string
  /** Deadline for the response headers of each request. */
  headersMs?: number
  /** Aborts every request (the overall deadline of `bots.test`). */
  signal?: AbortSignal
}

const artifactPath = /^\/a2a\/artifacts\/[^/]+$/u

/** `fetch` restricted to one origin, without redirects, with a header deadline. */
export function guardedFetch(base: FetchLike, options: GuardOptions): FetchLike {
  const guarded: FetchLike = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== options.origin) throw new TypeError("A request to another origin was refused.")
    // The vendored client sends the protocolVersion the peer's card declares,
    // but the vendored wire implements A2A 1.0 only; a declared "0.3" would be
    // refused with JSON-RPC -32009. Clamp the header to the implemented version
    // here (the vendor copy is synced, never edited); keep every other header.
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (artifactPath.test(url.pathname)) {
      if ((init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() !== "GET") throw new TypeError("Attachments require GET.")
      headers.delete("authorization")
      headers.delete("cookie")
    }
    headers.set("a2a-version", "1.0")
    const controller = new AbortController()
    const signals = [controller.signal, ...(init?.signal == null ? [] : [init.signal]), ...(options.signal === undefined ? [] : [options.signal])]
    const timer = options.headersMs === undefined ? null : setTimeout(() => controller.abort(new Error(`The bot did not answer within ${Math.round(options.headersMs! / 1000)} seconds.`)), options.headersMs)
    try {
      const response = await base(input, { ...init, headers, redirect: "error", signal: AbortSignal.any(signals) })
      return await checkA2aProbeResponse(init?.body, response)
    } finally { if (timer !== null) clearTimeout(timer) }
  }
  // A2A 1.0.1: tenant, JSON-RPC envelope checks and -32008/-32009 mapping.
  // Version clamp and redirect refusal stay on the guarded call above.
  return conformA2aFetch(guarded)
}

const isKeyStoreError = (error: unknown): error is KeyStoreError => error instanceof KeyStoreError

type Connection = { agentUrl: string; key?: string; pin?: string }

/** The SDK's agent ref contains the original host. Bind the encrypted physical
 *  route to that exact bot and path, even across a restart or a failed upgrade. */
function savedConnection(keys: BotKeyStore, record: BotRecord): Connection {
  const invalid = () => new KeyStoreError("unreadable", "The pinned connection is missing or does not match this bot. Restore the key store or remove this bot and paste a fresh share.")
  const sealed = keys.getPinned(record.id)
  if (sealed !== undefined) {
    let data: Partial<A2aConnection> & { id?: unknown; logicalUrl?: unknown }
    try { data = JSON.parse(sealed) } catch { throw invalid() }
    if (data?.id !== record.id || data.logicalUrl !== record.agentUrl ||
        typeof data.key !== "string" || !data.key || typeof data.pin !== "string" || !A2A_PIN.test(data.pin) ||
        (record.pin !== undefined && record.pin !== data.pin)) throw invalid()
    const checked = checkAgentUrl(data.agentUrl)
    if (!checked.ok || !checked.url.startsWith("https:") || !sameAgentPath(record.agentUrl, checked.url)) throw invalid()
    return { agentUrl: checked.url, key: data.key, pin: data.pin }
  }
  if (record.pinned) throw invalid()
  const key = keys.get(record.id)
  return { agentUrl: record.agentUrl, ...(key === undefined ? {} : { key }), ...(record.pin === undefined ? {} : { pin: record.pin }) }
}

function sameAgentPath(first: string, second: string): boolean {
  if (first === second) return true
  const a = new URL(first), b = new URL(second)
  return a.protocol === "https:" && b.protocol === "https:" && !a.search && !b.search &&
    /^\/a2a\/agents\/[A-Za-z0-9._-]{1,128}$/u.test(a.pathname) && a.pathname === b.pathname
}

function savePinned(keys: BotKeyStore, record: BotRecord, input: A2aConnection): void {
  const { key, pin, agentUrl } = input
  if (!A2A_PIN.test(pin) || !key || !agentUrl.startsWith("https:") || !sameAgentPath(record.agentUrl, agentUrl)) {
    throw new AgentApiError("invalid_request", "Copy a valid pinned connection from this Agent’s owner.", 0)
  }
  keys.setPinned(record.id, JSON.stringify({ id: record.id, logicalUrl: record.agentUrl, agentUrl, key, pin }))
}

export interface A2aBotDeps {
  manageQca?: (record: BotRecord, backend: AgentBackend) => AgentBackend
  artifactCacheDir?: string
  keys: BotKeyStore
  grants?: CollabGrants
  createBackend?: A2aBackendFactory
  fetch?: FetchLike
  lookup?: A2aLookup
  headersMs?: number
  describeTimeoutMs?: number
  /** Milliseconds a successful description is reused. */
  describeTtlMs?: number
}

export function capabilitiesOf(meta: Meta): NonNullable<BotView["capabilities"]> {
  const caps = meta.capabilities ?? {}
  return { conversations: caps.conversations === true, approvals: caps.approvals === true, streaming: caps.tokenStreaming === true, taskGrouping: caps.taskGrouping === true, bundles: false, management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, models: false }
}

export class A2aBot implements Bot {
  readonly kind = "a2a" as const
  readonly id: string
  readonly name: string
  readonly agentUrl: string
  readonly #deps: A2aBotDeps
  readonly #record: BotRecord
  #ordinary: Promise<AgentBackend> | null = null
  #managed: AgentBackend | null = null
  #described: { at: number; view: BotView } | null = null
  #pinned: { address: URL; key: string | undefined; fetch: ReturnType<typeof pinnedFetch> } | undefined
  #probe?: (signal: AbortSignal) => Promise<AgentBackend>
  #checking: Promise<BotView> | null = null

  constructor(record: BotRecord, deps: A2aBotDeps) { this.id = record.id; this.name = record.name; this.agentUrl = record.agentUrl; this.#deps = deps; this.#record = record }

  get host(): string {
    const address = new URL(this.#pinned?.address ?? this.agentUrl)
    const verified = this.#pinned?.fetch.verifiedAddress()
    if (verified) address.hostname = verified
    return address.host
  }

  connection(): Connection { return savedConnection(this.#deps.keys, this.#record) }

  /** Swap only the verified transport. The SDK instance owns live tasks,
   *  input-required replies and conversation history for the original agent. */
  reconnect(input: A2aConnection): void {
    this.#pinned = { address: new URL(input.agentUrl), key: input.key, fetch: pinnedFetch(input.pin, this.#deps.lookup) }
    this.#record.pinned = true
    delete this.#record.pin
    this.#described = null
    this.#checking = null
  }

  /** Called inside guardedFetch, after the SDK's logical origin was checked.
   *  The bearer and destination switch together for each new request. */
  readonly #sendPinned: FetchLike = (input, init) => {
    const route = this.#pinned!
    const url = new URL(input instanceof Request ? input.url : input)
    url.hostname = route.address.hostname
    url.port = route.address.port
    const headers = new Headers(init?.headers)
    if (route.key !== undefined && !artifactPath.test(url.pathname)) headers.set("authorization", `Bearer ${route.key}`)
    return route.fetch(url, { ...init, headers })
  }

  async backend(): Promise<AgentBackend> {
    const ordinary = await this.#ordinaryBackend()
    if (!this.#record.managedQca || this.#record.qcaGroupOnly || !this.#deps.manageQca) return ordinary
    this.#managed ??= this.#deps.manageQca(this.#record, ordinary)
    return this.#managed
  }

  // Preserve the A2A session/context cache when an existing connection opts into collaboration.
  updateQca(record: BotRecord, credentialAdded: boolean): void {
    Object.assign(this.#record, record)
    if (!record.qcaGroupOnly) delete this.#record.qcaGroupOnly
    this.#described = null
    if (credentialAdded) this.#ordinary = null
  }

  async #ordinaryBackend(): Promise<AgentBackend> {
    if (this.#ordinary !== null) return this.#ordinary
    let connection: Connection
    try { connection = this.connection() } catch (error) {
      if (isKeyStoreError(error)) throw new AgentApiError("unauthorized", error.message, 401)
      throw error
    }
    const { agentUrl, pin } = connection
    if (pin !== undefined) this.#pinned = { address: new URL(agentUrl), key: connection.key, fetch: pinnedFetch(pin, this.#deps.lookup) }
    const base = pin === undefined ? (this.#deps.fetch ?? fetch) : this.#sendPinned
    const key = pin === undefined ? connection.key : undefined
    const origin = new URL(this.agentUrl).origin
    const factory = this.#deps.createBackend ?? createA2aBackend
    const fetchImpl = guardedFetch(base, { origin, headersMs: this.#deps.headersMs ?? HEADERS_TIMEOUT_MS })
    // SDK meta() is cached for the backend's lifetime. A fresh read-only card
    // probe after the UI cache expires must not replace the live backend.
    if (!isQcaCard(new URL(this.agentUrl))) {
      this.#probe = signal => connectBackend(factory, this.agentUrl, key, guardedFetch(base, { origin, signal }))
    }
    const cache = this.#deps.artifactCacheDir && a2aArtifactCache(this.#deps.artifactCacheDir, this.id)
    const pending = connectBackend(factory, this.agentUrl, key, fetchImpl, cache || undefined)
    this.#ordinary = pending
    try { return await pending } catch (error) {
      if (this.#ordinary === pending) this.#ordinary = null
      throw error
    }
  }

  /** A key of a bot is fixed by the user; there is nothing to refresh. */
  async refreshCredential(): Promise<boolean> { return false }

  /** What is known without asking the bot: capabilities stay null until `describe()` has read its card. */
  summary(): BotView {
    return { id: this.id, kind: this.kind, name: this.name, capabilities: null, removable: true, hasKey: this.#deps.keys.has(this.id), host: this.host,
      ...(this.#record.qcaGroupOnly ? { qcaGroupOnly: true } : {}),
      ...(this.#record.managedQca && this.#deps.grants?.has() === true ? { collabGrant: true } : {}) }
  }

  async describe(cachedOnly = false): Promise<BotView> {
    const ttl = this.#deps.describeTtlMs ?? 30_000
    if (this.#described !== null && Date.now() - this.#described.at < ttl) return { ...this.#described.view, host: this.host, hasKey: this.#deps.keys.has(this.id) }
    if (cachedOnly) return this.summary()
    if (this.#checking) return this.#checking
    const checking = this.#describeFresh()
    this.#checking = checking
    try {
      const view = await checking
      if (this.#checking === checking && view.capabilities !== null) this.#described = { at: Date.now(), view }
      return view
    } finally { if (this.#checking === checking) this.#checking = null }
  }

  async #describeFresh(): Promise<BotView> {
    const base = this.summary()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const meta = await Promise.race([
        (this.#probe?.(controller.signal) ?? this.backend()).then(async backend => {
          const result = await backend.meta()
          // Flybots cards are public. The read-only check also catches a
          // revoked or expired invitation without ever submitting a message.
          if (this.#pinned?.key && !await verifyKey(backend)) {
            throw new AgentApiError("unavailable", "The Agent did not verify this connection. Check the network and retry.", 0)
          }
          return result
        }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new AgentApiError("unavailable", "The bot did not answer in time.", 0)), this.#deps.describeTimeoutMs ?? DESCRIBE_TIMEOUT_MS) }),
      ])
      if (meta.backend !== "a2a") return { ...base, problem: "This address did not answer as an A2A agent." }
      return { ...base, host: this.host, capabilities: capabilitiesOf(meta) }
    } catch (error) {
      if (this.#pinned && error instanceof AgentApiError && (error.code === "unauthorized" || error.code === "not_granted")) {
        return { ...base, problem: "The Agent refused this key. Ask the owner for a new share and paste it to reconnect." }
      }
      return { ...base, problem: error instanceof AgentApiError ? redact(error.message) : "The bot could not be reached." }
    } finally { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }
}

// ---------------------------------------------------------------- bots.test

export interface TestOptions {
  agentUrl: string
  key?: string
  pin?: string
  createBackend?: A2aBackendFactory
  fetch?: FetchLike
  lookup?: A2aLookup
  timeoutMs?: number
}

function explain(error: unknown, hadKey: boolean): { code: string; message: string } {
  if (!(error instanceof AgentApiError)) return { code: "internal_error", message: "The check failed unexpectedly." }
  switch (error.code) {
    case "unauthorized": return { code: error.code, message: hadKey ? "The bot refused this key. Check the key, or clear the field if the bot needs none." : "The bot needs a key. Enter the key it gave you." }
    case "not_granted": return { code: error.code, message: "The bot accepted the key but does not allow it to use this agent." }
    case "not_found": return { code: error.code, message: "No agent card was found at this address (404). Check the address; the card is read from <address>/.well-known/agent-card.json." }
    case "internal_error": return { code: error.code, message: "The address answered, but not with an agent card (the answer was not JSON)." }
    default: return { code: error.code, message: redact(error.message) }
  }
}

/** Reading a public card never suffices. A refused key fails the test, while
 * an unavailable or unsupported ListTasks leaves the key unverified. */
async function verifyKey(backend: AgentBackend): Promise<boolean> {
  try { await checkA2aKey(backend); return true } catch (error) {
    if (error instanceof AgentApiError && (error.code === "unauthorized" || error.code === "not_granted")) throw error
    return false
  }
}

/** Reads the agent card (one request, bounded to `timeoutMs` overall) and says what the bot is. Never throws. */
export async function testAgent(options: TestOptions): Promise<BotTestResult> {
  const timeoutMs = options.timeoutMs ?? TEST_TIMEOUT_MS
  const checked = checkAgentUrl(options.agentUrl)
  if (!checked.ok) return { ok: false, code: "invalid_request", message: checked.message }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<BotTestResult>((resolve) => {
    timer = setTimeout(() => { resolve({ ok: false, code: "timeout", message: `The bot did not answer within ${Math.round(timeoutMs / 1000)} seconds.` }); controller.abort(new Error("deadline")) }, timeoutMs)
  })
  const fetchImpl = guardedFetch(options.pin === undefined ? (options.fetch ?? fetch) : pinnedFetch(options.pin, options.lookup), { origin: new URL(checked.url).origin, signal: controller.signal })
  const check = (async (): Promise<BotTestResult> => {
    try {
      const backend = await connectBackend(options.createBackend ?? createA2aBackend, checked.url, options.key, fetchImpl)
      const meta = await backend.meta()
      const [agent] = await backend.agents()
      const keyVerified = options.key === undefined ? false : await verifyKey(backend)
      return { ok: true, name: agent?.name ?? meta.product, description: typeof agent?.description === "string" ? agent.description.slice(0, 500) : "", streaming: meta.capabilities?.events === "sse", keyVerified }
    } catch (error) { return { ok: false, ...explain(error, options.key !== undefined) } }
  })()
  try { return await Promise.race([check, deadline]) } finally { clearTimeout(timer); controller.abort(new Error("done")) }
}

// ---------------------------------------------------------------- bots.add / remove / test

export interface BotsServiceDeps {
  store: SettingsStore
  keys: BotKeyStore
  registry: BackendRegistry
  runs: Pick<Runs, "stopBot">
  bot: A2aBotDeps
  acp?: AcpBotDeps
  /** For `bots.test`; defaults to the bot deps' factory and fetch. */
  test?: Pick<TestOptions, "createBackend" | "fetch" | "timeoutMs">
  acpTest?: Pick<AcpTestOptions, "connect" | "spawn" | "timeoutMs">
}

export class BotsService {
  readonly #deps: BotsServiceDeps
  constructor(deps: BotsServiceDeps) {
    this.#deps = deps
    // Bots saved earlier come back as backends (lazily: nothing is contacted until a call needs it).
    for (const record of deps.store.read().bots) deps.registry.add(new A2aBot(record, deps.bot))
    for (const record of deps.store.read().acpBots) deps.registry.add(new AcpBot(record, deps.acp ?? {}))
  }

  keyStorageAvailable(): boolean { return this.#deps.keys.available() }

  /** For the main-process transfer service only. Never project these fields to the page. */
  connectionFor(record: BotRecord): Connection { return savedConnection(this.#deps.keys, record) }

  /** Only after a successful authenticated test of a parsed Flybots share.
   *  A reused IP cannot take over another Agent's conversation. */
  connectVerified(input: A2aConnection): BotView {
    const { store, keys, registry } = this.#deps
    let match: BotRecord | undefined
    for (const record of store.read().bots) {
      if (!sameAgentPath(record.agentUrl, input.agentUrl)) continue
      if (!record.pinned && !record.pin) {
        if (record.agentUrl === input.agentUrl) throw new AgentApiError("conflict", "This address already belongs to a manually added bot. Review it in Network before connecting.", 0)
        continue
      }
      let saved: Connection
      try { saved = this.connectionFor(record) } catch (error) {
        if (isKeyStoreError(error)) throw new AgentApiError("key_storage_unavailable", error.message, 0)
        throw error
      }
      if (saved.pin !== input.pin) {
        if (record.agentUrl === input.agentUrl || saved.agentUrl === input.agentUrl) {
          throw new AgentApiError("conflict", "This address belongs to a different certificate. Verify the owner and remove the old bot before replacing it.", 0)
        }
        continue
      }
      if (match !== undefined) throw new AgentApiError("conflict", "More than one saved bot matches this Agent. Remove the duplicate in Network and reconnect.", 0)
      match = record
    }
    if (!match) return this.add(input)
    const bot = registry.get(match.id)
    if (!(bot instanceof A2aBot) || bot.agentUrl !== match.agentUrl) throw new AgentApiError("conflict", "This saved connection changed. Reopen Flybots and reconnect.", 0)
    try { savePinned(keys, match, input) } catch (error) {
      if (error instanceof ProfileSyncError) bot.reconnect(input)
      if (isKeyStoreError(error)) throw new AgentApiError("key_storage_unavailable", error.message, 0)
      throw error
    }
    bot.reconnect(input)
    // If this upgrade write fails the encrypted connection still works. The
    // legacy pin, if present, must match the encrypted pin on the next read.
    if (match.pin !== undefined) store.update(raw => {
      for (const row of Array.isArray(raw.bots) ? raw.bots : []) if (row?.id === bot.id) {
        row.pinned = true
        delete row.pin
      }
    })
    return bot.summary()
  }

  /** Whether the standing QCA <-> VoxLoom collaboration authorization is held (both directions, all assistants, until revoked). */
  collabGrant(): boolean { return this.#deps.bot.grants?.has() === true }

  revokeCollab(botId: string): void {
    if (this.#deps.registry.get(botId) === undefined) throw new AgentApiError("not_found", "No such bot.", 404)
    this.#deps.bot.grants?.revoke()
  }

  /** Reconnect the same Forward region/template/identity in place, even when its public name changed. */
  async connectQca(input: { name: string; agentUrl: string; key: string; enroll: boolean; privateTools: boolean }): Promise<BotView> {
    const { store, keys, registry } = this.#deps
    if (!isQcaCard(new URL(input.agentUrl))) throw new AgentApiError("invalid_request", "Choose an official Qoder template and runtime identity.", 0)
    const find = () => store.read().bots.find(bot => bot.agentUrl === input.agentUrl)
    const before = find()
    const savedKey = before !== undefined && keys.has(before.id)
    const checked = await this.test(savedKey ? { botId: before.id } : { agentUrl: input.agentUrl, key: input.key })
    if (!checked.ok) throw new AgentApiError("invalid_request", `The template exists in Qoder. Check access to this template and identity and reconnect. ${checked.message}`, 0)
    const existing = find()
    if (existing?.id !== before?.id) {
      // Another connection may have finished its card check first. Verify that record's credential before adopting it.
      if (before === undefined && existing !== undefined) return this.connectQca(input)
      throw new AgentApiError("conflict", "This connection changed during setup. Refresh the list and reconnect.", 0)
    }
    if (existing?.managedQca && !existing.qcaGroupOnly && !input.privateTools) {
      throw new AgentApiError("conflict", "This template no longer advertises its private collaboration tools. Restore flybots_agent_call and flybots_ask_caller in Qoder and reconnect to keep using this connection and its history. For group-only access, finish any active turns, remove this Bot in Network, then reconnect it. The replacement opens a new local thread.", 0)
    }
    const enrolled = input.enroll || existing?.managedQca === true
    // Refreshing an enrolled group-only connection never expands its scope without another opt-in.
    const groupOnly = enrolled && (!input.privateTools || (existing?.qcaGroupOnly === true && !input.enroll))
    if (!existing) {
      return this.add({ name: input.name, agentUrl: input.agentUrl, key: input.key, ...(enrolled ? { managedQca: true } : {}), ...(groupOnly ? { qcaGroupOnly: true } : {}) })
    }
    const bot = registry.get(existing.id)
    if (!(bot instanceof A2aBot)) throw new AgentApiError("conflict", "The saved Qoder connection changed. Reopen Flybots and reconnect.", 0)
    const changed = (existing.managedQca === true) !== enrolled || (existing.qcaGroupOnly === true) !== groupOnly
    if (!changed && savedKey) return bot.summary()
    const record = { ...existing }
    if (enrolled) record.managedQca = true
    if (groupOnly) record.qcaGroupOnly = true
    else delete record.qcaGroupOnly
    if (enrolled && !groupOnly && (!existing.managedQca || existing.qcaGroupOnly)) record.qcaHasOrdinaryHistory = true
    if (!savedKey) keys.set(existing.id, input.key)
    try {
      if (changed) store.update(raw => {
        // Patch only these verified flags. Other fields, including fields a newer build added, belong to their owners.
        for (const item of Array.isArray(raw.bots) ? raw.bots : []) if (item?.id === existing.id) {
          if (record.managedQca) item.managedQca = true
          if (record.qcaGroupOnly) item.qcaGroupOnly = true
          else delete item.qcaGroupOnly
          if (record.qcaHasOrdinaryHistory) item.qcaHasOrdinaryHistory = true
        }
      })
    } catch (error) {
      if (error instanceof ProfileSyncError) bot.updateQca(record, !savedKey)
      else if (!savedKey) keys.remove(existing.id)
      throw error
    }
    bot.updateQca(record, !savedKey)
    return bot.summary()
  }

  add(input: { name: string; agentUrl: string; key?: string; pin?: string; managedQca?: true; qcaGroupOnly?: true }): BotView {
    const { store, keys, registry } = this.#deps
    const settings = store.read()
    if (settings.bots.length >= MAX_BOTS) throw new AgentApiError("invalid_request", `At most ${MAX_BOTS} bots can be added. Remove one first.`, 0)
    const existing = settings.bots.find((bot) => bot.agentUrl === input.agentUrl)
    if (existing !== undefined) throw new AgentApiError("invalid_request", `This address is already added as "${existing.name}".`, 0)
    if (input.key !== undefined && !keys.available()) throw new AgentApiError("key_storage_unavailable", KEY_STORAGE_UNAVAILABLE, 0)
    if (input.pin !== undefined && input.key === undefined) throw new AgentApiError("invalid_request", "Copy a complete pinned connection with an access key.", 0)
    const record: BotRecord = { id: `a2a-${crypto.randomUUID()}`, name: input.name, agentUrl: input.agentUrl, ...(input.managedQca ? { managedQca: true } : {}), ...(input.qcaGroupOnly ? { qcaGroupOnly: true } : {}), ...(input.pin === undefined ? {} : { pinned: true }) }
    if (input.key !== undefined) {
      try {
        if (input.pin === undefined) keys.set(record.id, input.key)
        else savePinned(keys, record, { ...input, pin: input.pin, key: input.key })
      } catch (error) {
        // The new id belongs to this attempt alone. Drop a visible key if its sync failed before saving the bot.
        if (error instanceof ProfileSyncError) keys.remove(record.id)
        if (isKeyStoreError(error)) throw new AgentApiError("key_storage_unavailable", error.message, 0)
        throw error
      }
    }
    const bot = new A2aBot(record, this.#deps.bot)
    try {
      store.update((raw) => { raw.bots = [...(Array.isArray(raw.bots) ? raw.bots : []), record] })
    } catch (error) {
      // A failed directory sync happens after rename. The saved record and its key already belong together.
      if (error instanceof ProfileSyncError) registry.add(bot)
      else if (input.key !== undefined) keys.remove(record.id)
      throw error
    }
    registry.add(bot)
    return bot.summary()
  }

  addAcp(input: { name: string; preset: AcpPresetId; command?: string }): BotView {
    const { store, registry } = this.#deps
    const settings = store.read()
    if (settings.bots.length + settings.acpBots.length >= MAX_BOTS) throw new AgentApiError("invalid_request", `At most ${MAX_BOTS} bots can be added. Remove one first.`, 0)
    const command = input.command ?? presetOf(input.preset).command
    const existing = settings.acpBots.find(bot => bot.preset === input.preset && (bot.command ?? presetOf(bot.preset).command) === command)
    if (existing !== undefined) throw new AgentApiError("invalid_request", `This agent is already added as "${existing.name}".`, 0)
    const record: AcpBotRecord = { id: `acp-${crypto.randomUUID()}`, name: input.name, preset: input.preset, ...(input.command === undefined ? {} : { command: input.command }) }
    const bot = new AcpBot(record, this.#deps.acp ?? {})
    store.update((raw) => { raw.acpBots = [...(Array.isArray(raw.acpBots) ? raw.acpBots : []), record] })
    registry.add(bot)
    return bot.summary()
  }

  remove(botId: string): void {
    const { store, keys, registry, runs } = this.#deps
    const bot = registry.get(botId)
    if (bot === undefined) throw new AgentApiError("not_found", "No such bot.", 404)
    if (bot.kind !== "a2a" && bot.kind !== "acp") throw new AgentApiError("invalid_request", "The local VoxLoom cannot be removed.", 0)
    // Keep the original credential and the live bot usable until its saved record has been removed successfully.
    store.update((raw) => {
      const current = store.read()
      if (Array.isArray(raw.bots)) raw.bots = raw.bots.filter(record => record?.id !== botId)
      if (Array.isArray(raw.acpBots)) raw.acpBots = raw.acpBots.filter(record => record?.id !== botId)
      if (Array.isArray(raw.qcaPeerGrants)) raw.qcaPeerGrants = raw.qcaPeerGrants.filter(grant => grant?.botId !== botId)
      const quick = current.quickAsk
      const conversations = Object.fromEntries(Object.entries(quick.conversations).filter(([key]) => !key.startsWith(`${botId}|`)))
      raw.quickAsk = { selection: quick.selection?.botId === botId ? null : quick.selection, conversations }
      raw.agentIcons = Object.fromEntries(Object.entries(current.agentIcons).filter(([key]) => !key.startsWith(`${botId}|`)))
    })
    keys.remove(botId)
    registry.remove(botId)
    if (bot instanceof AcpBot) bot.close()
    runs.stopBot(botId)
  }

  async test(target: { agentUrl: string; key?: string; pin?: string } | { botId: string } | { acp: { preset: AcpPresetId; command?: string } }): Promise<BotTestResult> {
    const createBackend = this.#deps.test?.createBackend ?? this.#deps.bot.createBackend
    const fetchImpl = this.#deps.test?.fetch ?? this.#deps.bot.fetch
    const timeoutMs = this.#deps.test?.timeoutMs
    const lookup = this.#deps.bot.lookup
    const options = { ...(createBackend === undefined ? {} : { createBackend }), ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }), ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(lookup === undefined ? {} : { lookup }) }
    if ("acp" in target) return await testAcpAgent({ ...this.#deps.acpTest, ...target.acp })
    if ("botId" in target) {
      const bot = this.#deps.registry.get(target.botId)
      if (bot instanceof AcpBot) return await testAcpAgent({ ...this.#deps.acpTest, preset: bot.preset, ...(bot.command === undefined ? {} : { command: bot.command }) })
      if (!(bot instanceof A2aBot)) return { ok: false, code: "invalid_request", message: "Only an added bot can be tested here." }
      let connection: Connection
      try { connection = bot.connection() } catch (error) { return { ok: false, code: "unauthorized", message: isKeyStoreError(error) ? error.message : "The stored key could not be read." } }
      return await testAgent({ ...options, ...connection })
    }
    return await testAgent({ ...options, ...target })
  }
}
