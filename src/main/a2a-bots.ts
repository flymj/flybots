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
import type { AgentBackend, Meta } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl, isQcaCard } from "../shared/agent-url.ts"
import type { BotTestResult, BotView } from "../shared/model.ts"
import type { Bot, BackendRegistry } from "./backends.ts"
import type { CollabGrants } from "./collab-grants.ts"
import { BotKeyStore, KEY_STORAGE_UNAVAILABLE, KeyStoreError } from "./key-store.ts"
import { redact } from "./origin.ts"
import type { Runs } from "./runs.ts"
import { MAX_BOTS, type BotRecord, type SettingsStore } from "./settings.ts"
import { pinnedFetch } from "./a2a-connection.ts"

export type A2aBackendFactory = (options: A2aBackendOptions) => AgentBackend
export type FetchLike = (input: Request | string | URL, init?: RequestInit) => Promise<Response>

async function connectBackend(factory: A2aBackendFactory, address: string, key: string | undefined, guarded: FetchLike): Promise<AgentBackend> {
  const url = new URL(address)
  const options = { fetch: guarded as typeof fetch, ...(key === undefined ? {} : { token: key }) }
  if (!isQcaCard(url)) return factory({ ...options, agentUrl: address })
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
  return factory({
    ...options, fetch: qcaContextFetch(guarded) as typeof fetch,
    agentUrl: url.origin + url.pathname.split("/a2a/")[0],
    card: await loadCard(), refreshCard: loadCard,
  })
}

/** Forward creates its own context on the first message and requires that id on subsequent messages. */
function qcaContextFetch(guarded: FetchLike): FetchLike {
  const contexts = new Map<string, string>()
  return async (target, init) => {
    if (typeof init?.body !== "string") return guarded(target, init)
    const rpc = JSON.parse(init.body)
    const message = rpc.method === "SendMessage" ? rpc.params?.message : undefined
    if (rpc.method === "ListTasks" && typeof rpc.params?.contextId === "string") {
      const context = contexts.get(rpc.params.contextId)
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

export const HEADERS_TIMEOUT_MS = 30_000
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

/** `fetch` restricted to one origin, without redirects, with a header deadline. */
export function guardedFetch(base: FetchLike, options: GuardOptions): FetchLike {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== options.origin) throw new TypeError("A request to another origin was refused.")
    const controller = new AbortController()
    const signals = [controller.signal, ...(init?.signal == null ? [] : [init.signal]), ...(options.signal === undefined ? [] : [options.signal])]
    const timer = options.headersMs === undefined ? null : setTimeout(() => controller.abort(new Error(`The bot did not answer within ${Math.round(options.headersMs! / 1000)} seconds.`)), options.headersMs)
    try { return await base(input, { ...init, redirect: "error", signal: AbortSignal.any(signals) }) } finally { if (timer !== null) clearTimeout(timer) }
  }
}

const isKeyStoreError = (error: unknown): error is KeyStoreError => error instanceof KeyStoreError

export interface A2aBotDeps {
  manageQca?: (record: BotRecord, backend: AgentBackend) => AgentBackend
  keys: BotKeyStore
  grants?: CollabGrants
  createBackend?: A2aBackendFactory
  fetch?: FetchLike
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
  readonly pin: string | undefined
  readonly #deps: A2aBotDeps
  readonly #record: BotRecord
  #backend: Promise<AgentBackend> | null = null
  #described: { at: number; view: BotView } | null = null

  constructor(record: BotRecord, deps: A2aBotDeps) { this.id = record.id; this.name = record.name; this.agentUrl = record.agentUrl; this.pin = record.pin; this.#deps = deps; this.#record = record }

  get host(): string { return new URL(this.agentUrl).host }

  async backend(): Promise<AgentBackend> {
    if (this.#backend !== null) return this.#backend
    let key: string | undefined
    try { key = this.#deps.keys.get(this.id) } catch (error) {
      if (isKeyStoreError(error)) throw new AgentApiError("unauthorized", error.message, 401)
      throw error
    }
    const fetchImpl = guardedFetch(this.pin === undefined ? (this.#deps.fetch ?? fetch) : pinnedFetch(this.pin), { origin: new URL(this.agentUrl).origin, headersMs: this.#deps.headersMs ?? HEADERS_TIMEOUT_MS })
    this.#backend = connectBackend(this.#deps.createBackend ?? createA2aBackend, this.agentUrl, key, fetchImpl).then(backend => this.#record.managedQca && this.#deps.manageQca ? this.#deps.manageQca(this.#record, backend) : backend).catch(error => { this.#backend = null; throw error })
    return this.#backend
  }

  /** A key of a bot is fixed by the user; there is nothing to refresh. */
  async refreshCredential(): Promise<boolean> { return false }

  /** What is known without asking the bot: capabilities stay null until `describe()` has read its card. */
  summary(): BotView {
    return { id: this.id, kind: this.kind, name: this.name, capabilities: null, removable: true, hasKey: this.#deps.keys.has(this.id), host: this.host,
      ...(this.#record.managedQca && this.#deps.grants?.has() === true ? { collabGrant: true } : {}) }
  }

  async describe(cachedOnly = false): Promise<BotView> {
    if (cachedOnly) return this.#described?.view ?? this.summary()
    const ttl = this.#deps.describeTtlMs ?? 30_000
    if (this.#described !== null && Date.now() - this.#described.at < ttl) return { ...this.#described.view, hasKey: this.#deps.keys.has(this.id) }
    const base = this.summary()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const meta = await Promise.race([
        this.backend().then((backend) => backend.meta()),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new AgentApiError("unavailable", "The bot did not answer in time.", 0)), this.#deps.describeTimeoutMs ?? DESCRIBE_TIMEOUT_MS) }),
      ])
      if (meta.backend !== "a2a") return { ...base, problem: "This address did not answer as an A2A agent." }
      const view: BotView = { ...base, capabilities: capabilitiesOf(meta) }
      this.#described = { at: Date.now(), view }
      return view
    } catch (error) {
      return { ...base, problem: error instanceof AgentApiError ? redact(error.message) : "The bot could not be reached." }
    } finally { if (timer !== undefined) clearTimeout(timer) }
  }
}

// ---------------------------------------------------------------- bots.test

export interface TestOptions {
  agentUrl: string
  key?: string
  pin?: string
  createBackend?: A2aBackendFactory
  fetch?: FetchLike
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

/**
 * The card of an A2A agent is usually public, so reading it proves nothing about the key. One side-effect-free
 * authenticated call (ListTasks for a conversation id nobody uses) does: 401/403 are failures of the key, anything else
 * (not found, unsupported) means the key was not refused. Returns whether the peer positively accepted it.
 */
async function verifyKey(backend: AgentBackend): Promise<boolean> {
  try { await backend.conversationRuns("flybots-key-check", { limit: 1 }); return true } catch (error) {
    if (error instanceof AgentApiError && (error.code === "unauthorized" || error.code === "not_granted")) throw error
    return error instanceof AgentApiError && error.code === "not_found"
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
  const fetchImpl = guardedFetch(options.pin === undefined ? (options.fetch ?? fetch) : pinnedFetch(options.pin), { origin: new URL(checked.url).origin, signal: controller.signal })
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
  /** For `bots.test`; defaults to the bot deps' factory and fetch. */
  test?: Pick<TestOptions, "createBackend" | "fetch" | "timeoutMs">
}

export class BotsService {
  readonly #deps: BotsServiceDeps
  constructor(deps: BotsServiceDeps) {
    this.#deps = deps
    // Bots saved earlier come back as backends (lazily: nothing is contacted until a call needs it).
    for (const record of deps.store.read().bots) deps.registry.add(new A2aBot(record, deps.bot))
  }

  keyStorageAvailable(): boolean { return this.#deps.keys.available() }

  /** Whether the standing QCA <-> VoxLoom collaboration authorization is held (both directions, all assistants, until revoked). */
  collabGrant(): boolean { return this.#deps.bot.grants?.has() === true }

  revokeCollab(botId: string): void {
    if (this.#deps.registry.get(botId) === undefined) throw new AgentApiError("not_found", "No such bot.", 404)
    this.#deps.bot.grants?.revoke()
  }

  add(input: { name: string; agentUrl: string; key?: string; pin?: string; managedQca?: true }): BotView {
    const { store, keys, registry } = this.#deps
    const settings = store.read()
    if (settings.bots.length >= MAX_BOTS) throw new AgentApiError("invalid_request", `At most ${MAX_BOTS} bots can be added. Remove one first.`, 0)
    const existing = settings.bots.find((bot) => bot.agentUrl === input.agentUrl)
    if (existing !== undefined) throw new AgentApiError("invalid_request", `This address is already added as "${existing.name}".`, 0)
    if (input.key !== undefined && !keys.available()) throw new AgentApiError("key_storage_unavailable", KEY_STORAGE_UNAVAILABLE, 0)
    const record: BotRecord = { id: `a2a-${crypto.randomUUID()}`, name: input.name, agentUrl: input.agentUrl, ...(input.managedQca ? { managedQca: true } : {}), ...(input.pin === undefined ? {} : { pin: input.pin }) }
    if (input.key !== undefined) {
      try { keys.set(record.id, input.key) } catch (error) {
        if (isKeyStoreError(error)) throw new AgentApiError("key_storage_unavailable", error.message, 0)
        throw error
      }
    }
    try { store.update((raw) => { raw.bots = [...settings.bots, record] }) } catch (error) { keys.remove(record.id); throw error }
    const bot = new A2aBot(record, this.#deps.bot)
    registry.add(bot)
    return bot.summary()
  }

  remove(botId: string): void {
    const { store, keys, registry, runs } = this.#deps
    const bot = registry.get(botId)
    if (bot === undefined) throw new AgentApiError("not_found", "No such bot.", 404)
    if (bot.kind !== "a2a") throw new AgentApiError("invalid_request", "The local VoxLoom cannot be removed.", 0)
    registry.remove(botId)
    runs.stopBot(botId)
    keys.remove(botId)
    store.update((raw) => {
      const current = store.read()
      raw.bots = current.bots.filter((record) => record.id !== botId)
      const quick = current.quickAsk
      const conversations = Object.fromEntries(Object.entries(quick.conversations).filter(([key]) => !key.startsWith(`${botId}|`)))
      raw.quickAsk = { selection: quick.selection?.botId === botId ? null : quick.selection, conversations }
      raw.agentIcons = Object.fromEntries(Object.entries(current.agentIcons).filter(([key]) => !key.startsWith(`${botId}|`)))
    })
  }

  async test(target: { agentUrl: string; key?: string; pin?: string } | { botId: string }): Promise<BotTestResult> {
    const createBackend = this.#deps.test?.createBackend ?? this.#deps.bot.createBackend
    const fetchImpl = this.#deps.test?.fetch ?? this.#deps.bot.fetch
    const timeoutMs = this.#deps.test?.timeoutMs
    const options = { ...(createBackend === undefined ? {} : { createBackend }), ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }), ...(timeoutMs === undefined ? {} : { timeoutMs }) }
    if ("botId" in target) {
      const bot = this.#deps.registry.get(target.botId)
      if (!(bot instanceof A2aBot)) return { ok: false, code: "invalid_request", message: "Only an added bot can be tested here." }
      let key: string | undefined
      try { key = this.#deps.keys.get(bot.id) } catch (error) { return { ok: false, code: "unauthorized", message: isKeyStoreError(error) ? error.message : "The stored key could not be read." } }
      return await testAgent({ ...options, agentUrl: bot.agentUrl, ...(key === undefined ? {} : { key }), ...(bot.pin === undefined ? {} : { pin: bot.pin }) })
    }
    return await testAgent({ ...options, ...target })
  }
}
