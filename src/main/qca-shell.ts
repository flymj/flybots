// The desktop QCA gateway (Task 2): QcaGateway implemented in the main process
// over the bounded Forward client in qca.ts. The PAT lives only here (keyring);
// the renderer sees projected views and normalized events, never a credential
// or an origin. A small view cache (qca-shell.json through SettingsIo) keeps the
// bot mapping, session summaries and the durable event cursor across restarts.
//
// Stream rules:
//  - one live stream per session; a new attach replaces the old one;
//  - reconnect recovery is history FIRST (from the durable complete-event
//    cursor), then the SSE tail resumed with Last-Event-ID. Old deltas are never
//    re-fed into the normal append path — the projection dedupes complete events
//    and replaces assembled deltas exactly once;
//  - a 401 stops the region's streams and marks the credential invalid until the
//    secure window stores a working token again; an expired stream cursor
//    rebuilds history, it is never reported as a deleted session.
import type { QcaSkillFile } from "./qca-marketplace-package.ts"
import { createHash, randomUUID } from "node:crypto"
import { AgentApiError, readSse, type SseMessage } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { QcaGateway, QcaEventSink, QcaUnsubscribe } from "../qca-ui/gateway.ts"
import type {
  QcaBot, QcaBotCreate, QcaCatalogView, QcaCredentialState, QcaEvent, QcaHistory,
  QcaNotificationState, QcaOutcome, QcaRegion, QcaSession,
} from "../qca-ui/model.ts"
import { applyEvents, initProjection, normalizeQcaEvent, projectSession, type QcaProjectionState } from "../qca-ui/projection.ts"
import type { QcaEnvironmentCreate, QcaEnvironmentView } from "../shared/qca-environment.ts"
import type { OpenTarget, RunStreamMessage, SecureOpenOutcome } from "../shared/model.ts"
import { QCA_SETTINGS_EFFORT_ID, QCA_SETTINGS_MODEL_ID, validQcaSecretName, type AgentSessionModelOverride, type AgentSettingsMutation, type AgentSettingsSection, type AgentSettingsView, type QcaConnectionAdd, type QcaConnectionHelpInput, type QcaIdentityConnectionTarget } from "../shared/agent-settings.ts"
import { agentThreadId } from "../shared/agent-thread.ts"
import type { BackendRegistry } from "./backends.ts"
import type { DesktopHooks } from "./desktop.ts"
import { qcaSessionChannel, QCA_EVENT_ID } from "../shared/ipc.ts"
import { KeyStoreError, type BotKeyStore } from "./key-store.ts"
import { qcaCardAddress, qcaOrigin, qcaProfile } from "./qca.ts"
import { qcaConnectionHelp, readQcaConnections } from "./qca-connections.ts"
import type { SecureInput } from "./secure-input.ts"
import type { BotRecord, SettingsIo } from "./settings.ts"

type QcaApi = ReturnType<ReturnType<typeof qcaProfile>["connection"]>

/**
 * What a QCA stream writes to. The renderer's sink (the runs' RunSink) carries
 * both frame families on their own channels, so a RunSink satisfies this and
 * QCA frames travel on the session's own channel, never a run channel.
 */
export interface QcaFrameSink {
  send(channel: string, message: QcaEvent | RunStreamMessage): boolean
}

export interface QcaShellDeps {
  env: Readonly<Record<string, string | undefined>>
  keys?: BotKeyStore | undefined
  /** Legacy per-bot records, only for the keyring migration qcaProfile already does. */
  bots?: (() => readonly BotRecord[]) | undefined
  io: SettingsIo
  secure?: SecureInput | undefined
  openExternal?: ((url: string) => void | Promise<void>) | undefined
  sleep?: ((ms: number) => Promise<void>) | undefined
  now?: (() => number) | undefined
  /** Connect-phase deadline for opening a stream (tests); the established tail has no timeout. */
  streamConnectTimeoutMs?: number | undefined
}

interface CachedBot { region: QcaRegion; templateId: string; identityId: string; name: string; description: string; accent: string }
interface CachedSession { workspaceOwner?: string; botId: string; title: string; status: string; updatedAt: number; preview: string; outcome: QcaOutcome; cursor?: string; modelOverride?: AgentSessionModelOverride }
interface Cache { bots: Record<string, CachedBot>; sessions: Record<string, CachedSession> }

interface LiveSession {
  sessionId: string
  region: QcaRegion
  sink: QcaFrameSink | undefined
  onEvent: QcaEventSink
  abort: AbortController
  stopped: boolean
  /** The last complete Event ID (history never contains delta frames). */
  durable: string | undefined
  /** The last frame ID received, complete or delta: the Last-Event-ID to resume from. */
  lastFrame: string | undefined
  attempts: number
  /** History closed the startup gap at least once; a failed first read retries through the bounded path. */
  primed: boolean
  body: ReadableStream<Uint8Array> | null
}

const MAX_CACHED = 200
const MAX_PROJECTIONS = 64
const MAX_HISTORY_PAGES = 10
const MAX_STREAM_RETRIES = 6
/** A quiet connection must live this long before it proves health and clears the retry budget. */
const MIN_STREAM_ALIVE_MS = 10_000
/** The bot id prefix this app mints; a tampered cache file cannot plant prototype keys ("constructor", "__proto__", …) as bots. */
const CACHED_BOT_ID = /^qca-[\w-]{1,128}$/u
const OUTCOMES: readonly QcaOutcome[] = ["running", "waiting", "complete", "failed", "cancelled", "unavailable", "unknown"]
const ACCENTS = ["#e8590c", "#1971c2", "#2f9e44", "#9c36b5", "#e03131", "#0c8599", "#f08c00", "#6741d9"] as const
const STREAM_ONLY = new Set(["event_delta", "event_start"])
const invalid = (message: string): AgentApiError => new AgentApiError("invalid_request", message, 0)
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function isRegion(value: unknown): value is QcaRegion { return value === "global" || value === "cn" }
function str(value: unknown): value is string { return typeof value === "string" && value !== "" }
/** Own-property lookup only: "constructor", "__proto__" and friends are never cache entries. */
function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/** A stable, safe bot id for region × template × identity; the display name is never an identifier. */
function botIdentity(region: QcaRegion, templateId: string, identityId: string): { id: string; accent: string } {
  const digest = createHash("sha256").update(`${region}\n${templateId}\n${identityId}`).digest("hex")
  return { id: "qca-" + digest.slice(0, 32), accent: ACCENTS[Number.parseInt(digest.slice(32, 34), 16) % ACCENTS.length]! }
}

function outcomeFor(status: string, cached?: CachedSession): QcaOutcome {
  if (status === "running" || status === "rescheduling" || status === "canceling") return "running"
  if (status === "terminated") return "unavailable"
  const prior = cached?.outcome
  if (prior === "complete" || prior === "failed" || prior === "cancelled" || prior === "waiting") return prior
  return "unknown"
}

function sessionModelOverride(value: unknown, idKey: "id" | "model"): AgentSessionModelOverride | undefined {
  if (typeof value === "string" && idKey === "id" && QCA_SETTINGS_MODEL_ID.test(value)) return { model: value }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const spec = value as Record<string, unknown>
  const model = own(spec, idKey)
  const effort = own(spec, "effort")
  if (typeof model !== "string" || !QCA_SETTINGS_MODEL_ID.test(model)) return undefined
  return { model, ...(typeof effort === "string" && QCA_SETTINGS_EFFORT_ID.test(effort) ? { effort } : {}) }
}

const toSession = (id: string, cached: CachedSession): QcaSession => ({
  id, botId: cached.botId, title: cached.title, status: cached.status,
  updatedAt: cached.updatedAt, preview: cached.preview, outcome: cached.outcome,
  ...(cached.modelOverride === undefined ? {} : { modelOverride: cached.modelOverride }),
})

export class QcaShellService implements QcaGateway {
  readonly #env: QcaShellDeps["env"]
  readonly #keys: BotKeyStore | undefined
  readonly #bots: () => readonly BotRecord[]
  readonly #io: SettingsIo
  readonly #secure: SecureInput | undefined
  readonly #openExternal: ((url: string) => void | Promise<void>) | undefined
  readonly #sleep: (ms: number) => Promise<void>
  readonly #now: () => number
  readonly #connectTimeoutMs: number | undefined
  readonly #cache: Cache
  readonly #invalid = new Set<QcaRegion>()
  readonly #generation = { global: 0, cn: 0 }
  readonly #navigation = new WeakMap<QcaFrameSink, { qcaBotId: string; target?: OpenTarget }>()
  readonly #streams = new Map<string, LiveSession>()
  readonly #settingsWrites = new Map<string, Promise<AgentSettingsView>>()
  readonly #projections = new Map<string, QcaProjectionState>()

  constructor(deps: QcaShellDeps) {
    this.#env = deps.env
    this.#keys = deps.keys
    this.#bots = deps.bots ?? (() => [])
    this.#io = deps.io
    this.#secure = deps.secure
    this.#openExternal = deps.openExternal
    this.#sleep = deps.sleep ?? defaultSleep
    this.#now = deps.now ?? Date.now
    this.#connectTimeoutMs = deps.streamConnectTimeoutMs
    this.#cache = this.#load()
  }

  // ------------------------------------------------------------ credentials

  async credentialState(input: { region: QcaRegion }): Promise<QcaCredentialState> {
    const profile = qcaProfile(this.#env, this.#keys, this.#bots(), input.region)
    const region = profile.region
    if (this.#invalid.has(region)) return { region, state: "invalid", detail: "Qoder refused the stored token. Reconnect your Qoder account using the secure token window." }
    try {
      profile.current()
      return { region, state: "connected" }
    } catch (error) {
      if (error instanceof KeyStoreError || (this.#keys !== undefined && !this.#keys.available())) {
        return { region, state: "unavailable", detail: "The system keyring is locked or unreadable. Unlock it, then try again." }
      }
      return { region, state: "missing", detail: "Connect your Qoder account using the secure token window." }
    }
  }

  /** Opens the same secure Qoder window the bots page uses; the PAT is typed there and stored by the main process only. */
  async connect(input: { region: QcaRegion }): Promise<QcaCredentialState> {
    const keys = this.#keys
    if (keys === undefined || !keys.available()) throw new AgentApiError("unavailable", "Unlock your system keyring and try again so Flybots can save this connection.", 0)
    const secure = this.#secure
    if (secure === undefined) throw new AgentApiError("unavailable", "Connecting a Qoder account needs the desktop secure window.", 0)
    const profile = qcaProfile(this.#env, keys, this.#bots(), input.region)
    const region = profile.region
    const outcome = secure.openQoder(region,
      async (pat) => { await profile.connection(pat).catalog() },
      (pat) => {
        const changed = keys.get(profile.slot) !== pat
        keys.set(profile.slot, pat)
        if (changed) this.#revokeWorkspace(region)
        this.#invalid.delete(region)
      })
    if (outcome.status === "opened") {
      try {
        await this.#openExternal?.(region === "cn" ? "https://qoder.cn/account/integrations" : "https://qoder.com/account/integrations")
      } catch { /* the secure window is already open; the token page is a convenience, never a failed connect */ }
    }
    return await this.credentialState({ region })
  }

  async disconnect(input: { region: QcaRegion }): Promise<QcaCredentialState> {
    const profile = qcaProfile(this.#env, this.#keys, this.#bots(), input.region)
    const region = profile.region
    this.#stopRegion(region)
    this.#invalid.delete(region)
    this.#keys?.remove(profile.slot)
    this.#revokeWorkspace(region)
    return { region, state: "missing", detail: "Disconnected. Connect again to use Qoder assistants." }
  }

  workspaceGeneration(region: QcaRegion): number { return this.#generation[region] }

  workspaceGrant(region: QcaRegion, caller: string): string {
    if (!caller || this.#invalid.has(region)) throw Error("permission_denied")
    const api = qcaProfile(this.#env, this.#keys, this.#bots(), region).current()
    return api.workspaceOwner("workspace", String(this.workspaceGeneration(region)), caller)
  }

  #revokeWorkspace(region: QcaRegion) {
    this.#generation[region]++
    for (const session of Object.values(this.#cache.sessions)) {
      if (own(this.#cache.bots, session.botId)?.region === region) delete session.workspaceOwner
    }
    this.#persist()
  }

  workspaceBot(region: QcaRegion, botId: string): boolean {
    const bot = own(this.#cache.bots, botId)
    return bot?.region === region && botIdentity(region, bot.templateId, bot.identityId).id === botId
  }

  workspaceSession(region: QcaRegion, sessionId: string, caller: string): boolean {
    const session = own(this.#cache.sessions, sessionId)
    if (!caller || !session?.workspaceOwner || !this.workspaceBot(region, session.botId) || this.#invalid.has(region)) return false
    const api = qcaProfile(this.#env, this.#keys, this.#bots(), region).current()
    return session.workspaceOwner === api.workspaceOwner(session.botId, sessionId, caller)
  }

  #workspaceIdentity(region: QcaRegion, sessionId: string) {
    const { cached } = this.#resolve(sessionId)
    if (!cached.workspaceOwner || !this.workspaceBot(region, cached.botId)) throw Error("permission_denied")
    return this.#bot(cached.botId).identityId
  }

  async workspaceFiles(region: QcaRegion, sessionId: string) {
    const identity = this.#workspaceIdentity(region, sessionId)
    return this.#call(region, api => api.sessionFiles(sessionId, identity))
  }

  async workspaceDownload(region: QcaRegion, sessionId: string, fileId: string) {
    const identity = this.#workspaceIdentity(region, sessionId)
    return this.#call(region, api => api.downloadSessionFile(sessionId, identity, fileId))
  }

  // ------------------------------------------------------------ bots

  async catalog(input: { region?: QcaRegion }): Promise<QcaCatalogView> {
    const profile = qcaProfile(this.#env, this.#keys, this.#bots(), input.region, { sleep: this.#sleep })
    const region = profile.region
    const listed = await this.#call(region, (api) => api.catalog())
    const bots: QcaBot[] = []
    outer: for (const template of listed.templates) {
      for (const identity of listed.identities) {
        const bot = this.#projectBot(region, template.id, identity.id, template.name, template.description ?? "")
        bots.push(bot)
        if (bots.length >= MAX_CACHED) break outer
      }
    }
    this.#persist()
    return { region, bots, identities: listed.identities, environments: listed.environments, fetchedAt: this.#now() }
  }

  async createEnvironment(input: QcaEnvironmentCreate): Promise<QcaEnvironmentView> {
    return this.#call(input.region, (api) => api.createEnvironment(input))
  }

  async createBot(input: QcaBotCreate): Promise<QcaBot> {
    const profile = qcaProfile(this.#env, this.#keys, this.#bots(), input.region, { sleep: this.#sleep })
    const region = profile.region
    const grant = this.workspaceGrant(region, "createBot")
    const listed = await this.#call(region, (api) => api.catalog())
    if (!listed.identities.some((row) => row.id === input.identityId)) throw invalid("The Qoder identity is unavailable. Reload and choose an enabled identity.")
    if (!listed.environments.some((row) => row.id === input.environmentId)) throw invalid("The Qoder environment is unavailable. Reload and choose an environment.")
    const created = await this.#call(region, (api) => api.createTemplate({
      name: input.name, purpose: input.purpose, environmentId: input.environmentId, submission: input.submission,
      ...(input.startingModel === undefined ? {} : { startingModel: input.startingModel }),
    }, () => {
      if (grant !== this.workspaceGrant(region, "createBot")) throw Error("permission_denied")
    }))
    const bot = this.#projectBot(region, created.id, input.identityId, created.name, created.description)
    this.#persist()
    return bot
  }

  async agentSettings(botId: string): Promise<AgentSettingsView> {
    const target = this.#settingsTarget(botId)
    // An editor reopened during a write needs the resulting state, including
    // when Forward did not confirm the write and a fresh read is required.
    await this.#settingsWrites.get(botId)?.catch(() => undefined)
    return this.#call(target.region, async (api) => {
      const { view, vaults } = await api.agentSettingsWithVaults(target)
      return { ...view, connections: await readQcaConnections(api, target.identityId, vaults) }
    })
  }

  async readMarketplaceSkills(botId: string, wanted: readonly { id: string; version: string }[]) {
    const target = this.#settingsTarget(botId)
    await this.#settingsWrites.get(botId)?.catch(() => undefined)
    return this.#call(target.region, api => api.readMarketplaceSkills(target, wanted))
  }

  async createMarketplaceSkill(botId: string, files: readonly QcaSkillFile[], submission: string) {
    const target = this.#settingsTarget(botId)
    await this.#settingsWrites.get(botId)?.catch(() => undefined)
    return this.#call(target.region, api => api.createMarketplaceSkill(target, files, submission))
  }

  async updateAgentSettings(botId: string, change: AgentSettingsMutation): Promise<AgentSettingsView> {
    const target = this.#settingsTarget(botId)
    if (this.#settingsWrites.has(botId)) {
      throw new AgentApiError("conflict", "Another change for this Bot is still pending. Wait for it to finish, then review the reloaded settings before trying again.", 409)
    }
    const write = this.#call(target.region, async (api) => {
      if (change.kind === "vault") {
        const vault = await this.#connectionVault(api, target.identityId, change.id)
        await api.updateVaultBinding(target, vault.id, change.mode)
      }
      const { view, vaults } = change.kind === "vault"
        ? await api.agentSettingsWithVaults(target) : await api.updateAgentSettingsWithVaults(target, change)
      return { ...view, connections: await readQcaConnections(api, target.identityId, vaults) }
    })
    this.#settingsWrites.set(botId, write)
    try {
      return await write
    } finally {
      this.#settingsWrites.delete(botId)
    }
  }

  async #connectionVault(api: QcaApi, identityId: string, handle: string) {
    const vault = (await api.connectionVaults(identityId)).find(entry => entry.handle === handle)
    if (!vault) throw new AgentApiError("not_found", "This Vault is unavailable for the selected Identity. Reload and select its Vault.", 404)
    return vault
  }

  async #requireConnectionIdentity(api: QcaApi, identityId: string) {
    const identity = (await api.connectionIdentities()).find(entry => entry.id === identityId)
    if (!identity) throw new AgentApiError("not_found", "This Qoder Identity is unavailable in the selected region. Reload the workspace and choose an enabled Identity.", 404)
    return identity
  }

  async workspaceConnections(target: QcaIdentityConnectionTarget): Promise<AgentSettingsSection> {
    return this.#call(target.region, async api => {
      await this.#requireConnectionIdentity(api, target.identityId)
      return readQcaConnections(api, target.identityId)
    })
  }

  async addConnection(input: QcaConnectionAdd): Promise<SecureOpenOutcome> {
    const secure = this.#secure
    if (!secure) throw new AgentApiError("unavailable", "Adding a Vault credential needs the desktop secure window.", 0)
    if (!validQcaSecretName(input.name)) throw invalid("Enter an environment variable name using letters, digits and underscores, starting with a letter or underscore.")
    const target = "botId" in input ? this.#settingsTarget(input.botId) : input
    const { region, identityId } = target
    const findVault = async (api: QcaApi) => {
      const identity = "botId" in input ? undefined : await this.#requireConnectionIdentity(api, identityId)
      const vault = await this.#connectionVault(api, identityId, input.vault)
      const credentials = await api.connectionCredentials(identityId, vault)
      if (credentials.some(row => row.secretName === input.name)) {
        throw new AgentApiError("conflict", "This variable is already configured in the Vault. Reload connections or update the existing credential in Qoder.", 409)
      }
      return { vault, identity }
    }
    const { vault, identity } = await this.#call(region, findVault)
    const submission = randomUUID()
    let submitted = false
    const identityName = identity?.name.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 80)
    const vaultLabel = identityName ? `${vault.name} for ${identityName}` : vault.name
    const secureTarget = "botId" in input ? input.botId : "flybots-qca"
    return secure.openQcaConnection(secureTarget, input.name, vaultLabel, region, async (value, active) => {
      if (!value.trim() || Buffer.byteLength(value, "utf8") > 8192 || value.includes("\0")) {
        throw invalid("Enter a non-empty credential of at most 8 KiB.")
      }
      if (submitted) throw new AgentApiError("conflict", "Qoder may have received this credential. Close this window and reload connections before trying again.", 409)
      await this.#call(region, async api => {
        const { vault: currentVault } = await findVault(api)
        if (!active()) throw new AgentApiError("not_found", "The secure entry expired or was closed. Open it again from Connections.", 404)
        submitted = true
        try {
          await api.createConnectionCredential(identityId, currentVault, input.name, value, submission)
        } catch (error) {
          if (error instanceof AgentApiError && [400, 401, 403, 404, 409, 422].includes(error.status)) throw error
          // A successful read can confirm whether a credential exists. It
          // cannot prove which value was stored when another client can write.
          let configured = false
          try {
            configured = (await api.connectionCredentials(identityId, currentVault)).some(row => row.secretName === input.name)
          } catch (readError) {
            if (readError instanceof AgentApiError && readError.status === 401) throw readError
          }
          const reason = configured
            ? "Qoder lists this variable, but could not confirm that it saved this value. Close this window and reload connections."
            : "Qoder could not confirm it saved this credential. Close this window and reload connections before trying again."
          throw new AgentApiError("unavailable", reason, 0)
        }
      })
    })
  }

  async openConnectionHelp(input: QcaConnectionHelpInput): Promise<void> {
    const { region } = "botId" in input ? this.#settingsTarget(input.botId) : input
    if ("identityId" in input) await this.#call(region, api => this.#requireConnectionIdentity(api, input.identityId))
    const url = qcaConnectionHelp(region, input.destination)
    if (this.#openExternal === undefined || !url) throw new AgentApiError("unavailable", "Open the provider’s official documentation in your browser.", 0)
    try { await this.#openExternal(url) }
    catch { throw new AgentApiError("unavailable", "Flybots could not open the browser. Open the provider’s official documentation directly.", 0) }
  }

  // ------------------------------------------------------------ sessions

  /** Resolve the workspace selection against the exact private collaboration enrollment on this desktop. */
  #privateCollaborationBot(qcaBotId: string): string {
    const bot = own(this.#cache.bots, qcaBotId)
    if (bot && botIdentity(bot.region, bot.templateId, bot.identityId).id === qcaBotId) {
      const card = qcaCardAddress(qcaOrigin(bot.region), bot.templateId, bot.identityId)
      const saved = this.#bots().find(entry => entry.agentUrl === card)
      if (saved?.managedQca && !saved.qcaGroupOnly) return saved.id
      if (saved?.qcaGroupOnly) throw invalid("This Bot is connected for group replies. Enable flybots_agent_call and flybots_ask_caller on its Qoder template, then reconnect this template and runtime identity under Local agents → Import Agent → Qoder Cloud Agent.")
    }
    throw invalid("Open Local agents → Import Agent → Qoder Cloud Agent. Choose this Bot’s region, template and runtime identity, enable Flybots collaboration, and connect it.")
  }

  /** Card discovery can finish after the user switches Bots or leaves the page. Only the still-selected Bot commits the navigation. */
  async navigateToCollaboration(qcaBotId: string, phase: "prepare" | "open", sink: QcaFrameSink, registry: BackendRegistry, desktop: DesktopHooks): Promise<void> {
    const botId = this.#privateCollaborationBot(qcaBotId)
    if (phase === "open") {
      const pending = this.#navigation.get(sink)
      if (pending?.qcaBotId !== qcaBotId || pending.target?.botId !== botId || !registry.has(botId)) {
        throw new AgentApiError("conflict", "The Bot connection changed. Open its details and try again.", 0)
      }
      this.#navigation.delete(sink)
      desktop.openInFlybots(pending.target)
      return
    }
    const pending: { qcaBotId: string; target?: OpenTarget } = { qcaBotId }
    this.#navigation.set(sink, pending)
    const agents = await registry.call(botId, backend => backend.agents())
    const agent = agents[0]
    if (agents.length !== 1 || !agent?.enabled || !agent.callable.submitTask) {
      throw new AgentApiError("unavailable", "This connection did not return one callable Agent. Check its Qoder template and runtime identity, then retry.", 0)
    }
    pending.target = { botId, agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, conversationId: agentThreadId(agent, botId) }
  }

  async sessions(input: { botId: string }): Promise<QcaSession[]> {
    const bot = this.#bot(input.botId)
    const rows = await this.#call(bot.region, (api) => api.listSessions({ templateId: bot.templateId, identityId: bot.identityId }))
    const out: QcaSession[] = []
    for (const row of rows) {
      if (!str(row.id) || !/^sess_[\w-]{1,128}$/u.test(row.id)) continue
      const cached = this.#summarize(row, input.botId)
      this.#cache.sessions[row.id] = cached
      out.push(toSession(row.id, cached))
    }
    this.#persist()
    return out
  }

  async session(input: { sessionId: string }): Promise<QcaSession> {
    const { region, cached } = this.#resolve(input.sessionId)
    const row = await this.#call(region, (api) => api.getSession(input.sessionId))
    const next = this.#summarize(row, cached.botId)
    this.#cache.sessions[input.sessionId] = next
    this.#persist()
    return toSession(input.sessionId, next)
  }

  async history(input: { sessionId: string; after?: string }): Promise<QcaHistory> {
    const { region } = this.#resolve(input.sessionId)
    const page = await this.#call(region, (api) => api.events(input.sessionId, input.after))
    const events = page.data.map(normalizeQcaEvent).filter((event): event is QcaEvent => event !== undefined && event.sessionId === input.sessionId)
    const state = applyEvents(this.#projection(input.sessionId), events)
    this.#remember(input.sessionId, state)
    const cursor = own(this.#cache.sessions, input.sessionId)?.cursor
    // The durable cursor is monotonic: only the first established cursor or a
    // page read from the durable position may advance it. An older page or a
    // from-start re-read never rewinds the checkpoint.
    const durable = page.lastId !== undefined && (cursor === undefined || input.after === cursor) ? page.lastId : cursor
    this.#saveProjection(input.sessionId, durable)
    return { sessionId: input.sessionId, events, ...(page.lastId !== undefined ? { lastEventId: page.lastId } : {}), hasMore: page.hasMore }
  }

  async botModels(region: QcaRegion) {
    return this.#call(region, api => api.sessionModels())
  }

  async sessionModels(botId: string) {
    return this.botModels(this.#bot(botId).region)
  }

  async createSession(input: { botId: string; title?: string; submission: string; modelOverride?: AgentSessionModelOverride }, caller?: string): Promise<QcaSession> {
    const bot = this.#bot(input.botId)
    if (caller !== undefined && (!caller || !this.workspaceBot(bot.region, input.botId))) throw Error("permission_denied")
    const { row, owner } = await this.#call(bot.region, async (api) => {
      const row = await api.createSession({
        identityId: bot.identityId, templateId: bot.templateId,
        ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
        ...(input.title !== undefined ? { title: input.title } : {}), submission: input.submission,
      })
      return { row, owner: caller && api.workspaceOwner(input.botId, row.id as string, caller) }
    })
    const id = row.id as string
    const existing = own(this.#cache.sessions, id)
    if (existing && (existing.botId !== input.botId || existing.workspaceOwner !== owner)) throw Error("permission_denied")
    const cached = this.#summarize(row, input.botId)
    if (owner) cached.workspaceOwner = owner
    this.#cache.sessions[id] = cached
    this.#persist()
    return toSession(id, cached)
  }

  async send(input: { sessionId: string; text: string; submission: string }): Promise<QcaSession> {
    const { region, cached } = this.#resolve(input.sessionId)
    try {
      await this.#call(region, (api) => api.send(input.sessionId, [{ type: "user.message", content: [{ type: "text", text: input.text }] }], input.submission))
    } catch (error) {
      await this.#refreshOnConflict(input.sessionId, region, error)
      throw error
    }
    const held = own(this.#cache.sessions, input.sessionId)
    const latest = held?.botId === cached.botId ? held : cached
    const next: CachedSession = { ...latest, status: "running", outcome: "running", updatedAt: Math.max(latest.updatedAt, this.#now()) }
    this.#cache.sessions[input.sessionId] = next
    this.#persist()
    return toSession(input.sessionId, next)
  }

  async confirm(input: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }): Promise<QcaSession> {
    const { region, cached } = this.#resolve(input.sessionId)
    try {
      await this.#call(region, (api) => api.send(input.sessionId, [{ type: "user.tool_confirmation", tool_use_id: input.toolUseId, result: input.decision }], input.submission))
    } catch (error) {
      await this.#refreshOnConflict(input.sessionId, region, error)
      throw error
    }
    const held = own(this.#cache.sessions, input.sessionId)
    return toSession(input.sessionId, held?.botId === cached.botId ? held : cached)
  }

  async cancel(input: { sessionId: string; submission: string }): Promise<QcaSession> {
    const { region, cached } = this.#resolve(input.sessionId)
    const row = await this.#call(region, (api) => api.cancel(input.sessionId, input.submission))
    const next = this.#summarize(row, cached.botId)
    this.#cache.sessions[input.sessionId] = next
    this.#persist()
    return toSession(input.sessionId, next)
  }

  // ------------------------------------------------------------ streams

  attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink): QcaUnsubscribe {
    return this.#attach(sessionId, after, onEvent, undefined)
  }

  /** The IPC form: normalized frames go to one renderer on the session's own channel. */
  attachFor(sink: QcaFrameSink, sessionId: string, after?: string): QcaUnsubscribe {
    return this.#attach(sessionId, after, (event) => {
      if (!sink.send(qcaSessionChannel(sessionId), event)) this.detachSession(sessionId)
    }, sink)
  }

  /** The renderer behind `sink` is gone (navigation, close): stop its streams. */
  detach(sink: QcaFrameSink): void {
    this.#navigation.delete(sink)
    for (const stream of [...this.#streams.values()]) if (stream.sink === sink) this.#stop(stream)
  }

  detachSession(sessionId: string): void {
    const stream = this.#streams.get(sessionId)
    if (stream !== undefined) this.#stop(stream)
  }

  /** App quit: abort every stream. */
  dispose(): void {
    for (const stream of [...this.#streams.values()]) this.#stop(stream)
  }

  // ------------------------------------------------------------ notifications (honest on desktop)

  async notificationState(): Promise<QcaNotificationState> {
    return { state: "unavailable", detail: "Attention notifications are not wired on desktop; they arrive with the mobile companion app." }
  }

  async registerNotifications(): Promise<QcaNotificationState> { return await this.notificationState() }
  async unregisterNotifications(): Promise<QcaNotificationState> { return await this.notificationState() }

  // ------------------------------------------------------------ internals

  /** Every API call goes through here: a 401 marks the region invalid and stops its streams; a success clears the mark. */
  async #call<T>(region: QcaRegion, fn: (api: QcaApi) => Promise<T>): Promise<T> {
    const profile = qcaProfile(this.#env, this.#keys, this.#bots(), region, { sleep: this.#sleep, connectTimeoutMs: this.#connectTimeoutMs })
    const generation = this.workspaceGeneration(region)
    try {
      const result = await fn(profile.current())
      if (generation !== this.workspaceGeneration(region)) throw Error("permission_denied")
      this.#invalid.delete(region)
      return result
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 401 && generation === this.workspaceGeneration(region)) {
        this.#invalid.add(region)
        this.#stopRegion(region)
        this.#revokeWorkspace(region)
      }
      throw error
    }
  }

  #bot(botId: string): CachedBot {
    const bot = own(this.#cache.bots, botId)
    if (bot === undefined) throw new AgentApiError("not_found", "Flybots does not know this Qoder bot. Reload the catalog and try again.", 404)
    return bot
  }

  #settingsTarget(botId: string): Pick<CachedBot, "region" | "identityId" | "templateId"> {
    const { region, templateId, identityId } = this.#bot(botId)
    if (botIdentity(region, templateId, identityId).id !== botId) {
      throw new AgentApiError("not_found", "This Qoder Bot mapping changed. Reload the catalog and reopen its settings.", 404)
    }
    return { region, templateId, identityId }
  }

  #resolve(sessionId: string): { region: QcaRegion; cached: CachedSession } {
    const cached = own(this.#cache.sessions, sessionId)
    const bot = cached === undefined ? undefined : own(this.#cache.bots, cached.botId)
    if (cached === undefined || bot === undefined) throw new AgentApiError("not_found", "Flybots does not know this Qoder session yet. Open the bot's conversation list first.", 404)
    return { region: bot.region, cached }
  }

  #projectBot(region: QcaRegion, templateId: string, identityId: string, name: string, description: string): QcaBot {
    const { id, accent } = botIdentity(region, templateId, identityId)
    const bot: QcaBot = { id, region, templateId, identityId, name, description, accent }
    this.#cache.bots[id] = { region, templateId, identityId, name, description, accent }
    return bot
  }

  /** A session row becomes a cached summary; the durable cursor and an established outcome survive a refresh. */
  #summarize(row: Record<string, unknown>, botId: string): CachedSession {
    const id = str(row.id) ? row.id : ""
    const held = own(this.#cache.sessions, id)
    const prior = held?.botId === botId ? held : undefined
    const config = row.config as Record<string, unknown> | null | undefined
    // Forward fixes the override when creating the Session. Partial receipts
    // can omit config, so retain previously reported data for this same bot.
    const modelOverride = sessionModelOverride(config?.model, "id") ?? prior?.modelOverride
    const status = str(row.status) ? row.status : prior?.status ?? "idle"
    const parsed = str(row.updated_at) ? Date.parse(row.updated_at) : Number.NaN
    return {
      botId,
      title: str(row.title) ? row.title : prior?.title ?? "",
      status,
      updatedAt: Number.isFinite(parsed) ? parsed : prior?.updatedAt ?? 0,
      preview: prior?.preview ?? "",
      outcome: outcomeFor(status, prior),
      ...(modelOverride === undefined ? {} : { modelOverride }),
      ...(prior?.workspaceOwner && { workspaceOwner: prior.workspaceOwner }),
      ...(prior?.cursor !== undefined ? { cursor: prior.cursor } : {}),
    }
  }

  /** A 409 active turn: show what the session is now; the caller keeps its draft. */
  async #refreshOnConflict(sessionId: string, region: QcaRegion, error: unknown): Promise<void> {
    if (!(error instanceof AgentApiError) || error.code !== "turn_active") return
    try {
      const row = await this.#call(region, (api) => api.getSession(sessionId))
      const cached = own(this.#cache.sessions, sessionId)
      if (cached === undefined) return
      this.#cache.sessions[sessionId] = this.#summarize(row, cached.botId)
      this.#persist()
    } catch { /* the refresh is best effort; the original conflict is what the caller sees */ }
  }

  #projection(sessionId: string): QcaProjectionState {
    const held = this.#projections.get(sessionId)
    if (held !== undefined) return held
    const cached = own(this.#cache.sessions, sessionId)
    if (cached === undefined) throw new AgentApiError("not_found", "Flybots does not know this Qoder session yet.", 404)
    return initProjection(toSession(sessionId, cached))
  }

  #remember(sessionId: string, state: QcaProjectionState): void {
    this.#projections.set(sessionId, state)
    if (this.#projections.size > MAX_PROJECTIONS) {
      for (const key of this.#projections.keys()) {
        if (!this.#streams.has(key)) { this.#projections.delete(key); break }
      }
    }
  }

  /** Fold the projection into the cached summary; only complete events persist (never per delta). */
  #saveProjection(sessionId: string, durable: string | undefined): void {
    const cached = own(this.#cache.sessions, sessionId)
    const state = this.#projections.get(sessionId)
    if (cached === undefined || state === undefined) return
    const view = projectSession(toSession(sessionId, cached), state.conversation)
    // An empty projection (restart, evicted view, empty incremental page)
    // establishes nothing: it must never demote an already established outcome.
    const established = cached.outcome === "complete" || cached.outcome === "failed" || cached.outcome === "cancelled" || cached.outcome === "waiting"
    const outcome = view.outcome === "unknown" && established ? cached.outcome : view.outcome
    this.#cache.sessions[sessionId] = {
      ...cached, status: view.status, outcome, preview: view.preview, updatedAt: view.updatedAt,
      ...(durable !== undefined ? { cursor: durable } : {}),
    }
    this.#persist()
  }

  #attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink, sink: QcaFrameSink | undefined): QcaUnsubscribe {
    const { region, cached } = this.#resolve(sessionId)
    this.detachSession(sessionId) // one live stream per session: the new attach replaces the old
    const cursor = after ?? cached.cursor
    const stream: LiveSession = {
      sessionId, region, sink, onEvent, abort: new AbortController(), stopped: false,
      durable: cursor, lastFrame: cursor, attempts: 0, primed: false, body: null,
    }
    this.#streams.set(sessionId, stream)
    stream.abort.signal.addEventListener("abort", () => { void stream.body?.cancel().catch(() => undefined) })
    void this.#pump(stream)
    return () => { this.#stop(stream) }
  }

  #stop(stream: LiveSession): void {
    stream.stopped = true
    stream.abort.abort()
    void stream.body?.cancel().catch(() => undefined)
    if (this.#streams.get(stream.sessionId) === stream) this.#streams.delete(stream.sessionId)
  }

  #stopRegion(region: QcaRegion): void {
    for (const stream of [...this.#streams.values()]) if (stream.region === region) this.#stop(stream)
  }

  async #pump(stream: LiveSession): Promise<void> {
    try {
      while (!stream.stopped) {
        try {
          // Tailing without a cursor: close the startup gap with a history read
          // first. A failure here joins the same bounded recovery as a dropped
          // stream below — it never leaves a zombie stream behind.
          if (stream.durable === undefined && !stream.primed) {
            await this.#historyInto(stream, undefined)
            stream.primed = true
          }
          const response = await this.#call(stream.region, (api) => api.stream(stream.sessionId, stream.lastFrame, stream.abort.signal))
          if (stream.stopped) { void response.body?.cancel().catch(() => undefined); return }
          const openedAt = this.#now()
          let settled = false
          stream.body = response.body
          if (response.body !== null) {
            for await (const message of readSse(response.body)) {
              if (stream.stopped) return
              // Headers alone prove nothing: an accept-then-drop server must
              // never refresh the retry budget. The first frame settles it.
              if (!settled) { settled = true; stream.attempts = 0 }
              this.#frame(stream, message)
            }
          }
          stream.body = null
          // A quiet tail that lived past the stable window also proved health.
          if (!settled && this.#now() - openedAt >= MIN_STREAM_ALIVE_MS) stream.attempts = 0
        } catch (error) {
          if (stream.stopped || stream.abort.signal.aborted) return
          if (error instanceof AgentApiError) {
            if (error.status === 401) return // already marked invalid and stopped by #call
            if (error.code === "qca_credential_required") { this.#stop(stream); return }
            if (error.code === "not_found") { this.#stop(stream); return } // the session itself is gone
            if (error.code === "event_cursor_not_found" || error.code === "invalid_event_cursor") {
              // An expired stream position is recoverable: rebuild history, never "deleted".
              const before = stream.lastFrame
              const rebuilt = await this.#rebuild(stream)
              if (stream.stopped) return
              if (rebuilt) {
                stream.primed = true
                if (stream.lastFrame !== before) {
                  // Fresh complete events arrived: resume from them, still paying
                  // the bounded attempt count and backoff — never a free continue.
                  stream.attempts += 1
                  if (stream.attempts > MAX_STREAM_RETRIES) { this.#stop(stream); return }
                  await this.#sleep(Math.min(500 * 2 ** (stream.attempts - 1), 5000))
                  if (stream.stopped) return
                  continue
                }
                // The rebuild established nothing new (empty history): the old
                // position is unusable. Drop it so the tail starts fresh and the
                // bounded reconnect history below closes the gap.
                stream.lastFrame = undefined
                stream.durable = undefined
              }
              // A transiently failed rebuild also falls through to bounded retry.
            }
          }
          // Network failure, busy or unknown: bounded recovery below.
        }
        // Reconnect: history FIRST from the durable cursor, then resume with Last-Event-ID.
        // Every recovery path counts attempts; none bypasses MAX_STREAM_RETRIES.
        stream.attempts += 1
        if (stream.attempts > MAX_STREAM_RETRIES) { this.#stop(stream); return }
        await this.#sleep(Math.min(500 * 2 ** (stream.attempts - 1), 5000))
        if (stream.stopped) return
        try {
          await this.#historyInto(stream, stream.durable)
          stream.primed = true
        } catch (error) {
          if (stream.stopped) return
          if (error instanceof AgentApiError) {
            if (error.status === 401 || error.code === "qca_credential_required" || error.code === "not_found") { this.#stop(stream); return }
            if (error.code === "event_cursor_not_found" || error.code === "invalid_event_cursor") {
              if (await this.#rebuild(stream)) stream.primed = true
              if (stream.stopped) return
            }
            // Other history failures: still try to resume the stream itself.
          }
        }
      }
    } catch { /* the pump must never reject unhandled; the stream is simply over */ }
  }

  /** Rebuild from the durable cursor; if that cursor itself expired, restart from the beginning. */
  async #rebuild(stream: LiveSession): Promise<boolean> {
    try {
      await this.#historyInto(stream, stream.durable)
      return !stream.stopped
    } catch (error) {
      if (stream.stopped) return false
      if (error instanceof AgentApiError && (error.code === "event_cursor_not_found" || error.code === "invalid_event_cursor")) {
        this.#projections.delete(stream.sessionId)
        stream.durable = undefined
        try {
          await this.#historyInto(stream, undefined)
          return !stream.stopped
        } catch (again) {
          if (again instanceof AgentApiError && (again.status === 401 || again.code === "not_found")) this.#stop(stream)
          return false
        }
      }
      if (error instanceof AgentApiError && (error.status === 401 || error.code === "not_found")) this.#stop(stream)
      return false
    }
  }

  /** Complete history events through the normal delivery path; the projection dedupes and replaces. */
  async #historyInto(stream: LiveSession, after: string | undefined): Promise<void> {
    let cursor = after
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      if (stream.stopped) return
      const answer = await this.#call(stream.region, (api) => api.events(stream.sessionId, cursor))
      const events = answer.data.map(normalizeQcaEvent).filter((event): event is QcaEvent => event !== undefined && event.sessionId === stream.sessionId)
      this.#deliver(stream, events)
      if (!answer.hasMore || answer.lastId === undefined) return
      cursor = answer.lastId
    }
  }

  #frame(stream: LiveSession, message: SseMessage): void {
    // Record every well-formed frame id, as the Forward docs say: the next
    // Last-Event-ID is the last one seen. A malformed id never becomes a cursor.
    if (str(message.id) && QCA_EVENT_ID.test(message.id)) stream.lastFrame = message.id
    let raw: unknown
    try { raw = JSON.parse(message.data) } catch { return }
    const event = normalizeQcaEvent(raw)
    if (event === undefined || event.sessionId !== stream.sessionId) return
    this.#deliver(stream, [event])
  }

  #deliver(stream: LiveSession, events: readonly QcaEvent[]): void {
    if (events.length === 0) return
    this.#remember(stream.sessionId, applyEvents(this.#projection(stream.sessionId), events))
    let complete = false
    for (const event of events) {
      // Only Forward-shaped Event IDs may advance the resume cursors; a
      // malformed envelope still delivers but never poisons the checkpoint.
      if (QCA_EVENT_ID.test(event.id)) {
        stream.lastFrame = event.id
        if (!STREAM_ONLY.has(event.type) && event.delta === undefined) {
          stream.durable = event.id
          complete = true
        }
      }
      stream.onEvent(event)
    }
    if (complete) this.#saveProjection(stream.sessionId, stream.durable)
  }

  // ------------------------------------------------------------ the view cache (no credential, no origin)

  #load(): Cache {
    // Null-prototype records: a persisted or injected key like "__proto__" or
    // "constructor" is data at most, never a prototype or a built-in member.
    const empty: Cache = { bots: Object.create(null) as Record<string, CachedBot>, sessions: Object.create(null) as Record<string, CachedSession> }
    try {
      const text = this.#io.read()
      if (text === null) return empty
      const raw = JSON.parse(text) as { version?: unknown; bots?: unknown; sessions?: unknown }
      if (raw.version !== 1) return empty
      const bots: Record<string, CachedBot> = Object.create(null)
      if (raw.bots !== null && typeof raw.bots === "object" && !Array.isArray(raw.bots)) {
        // Load keeps every validated row (like the Swift gateway); the one
        // eviction point is #persist, deterministically by updatedAt.
        for (const [id, value] of Object.entries(raw.bots as Record<string, unknown>)) {
          const row = value as Partial<CachedBot> | null
          if (row === null || typeof row !== "object" || !isRegion(row.region) || !str(row.templateId) || !str(row.identityId) || !CACHED_BOT_ID.test(id)) continue
          bots[id] = { region: row.region, templateId: row.templateId, identityId: row.identityId, name: typeof row.name === "string" ? row.name : "", description: typeof row.description === "string" ? row.description : "", accent: typeof row.accent === "string" ? row.accent : ACCENTS[0] }
        }
      }
      const sessions: Record<string, CachedSession> = Object.create(null)
      if (raw.sessions !== null && typeof raw.sessions === "object" && !Array.isArray(raw.sessions)) {
        for (const [id, value] of Object.entries(raw.sessions as Record<string, unknown>)) {
          const row = value as Partial<CachedSession> | null
          if (row === null || typeof row !== "object" || !str(row.botId) || !/^sess_[\w-]{1,128}$/u.test(id)) continue
          const modelOverride = sessionModelOverride(row.modelOverride, "model")
          sessions[id] = {
            ...(modelOverride === undefined ? {} : { modelOverride }),
            ...(str(row.workspaceOwner) && /^[a-f0-9]{64}$/u.test(row.workspaceOwner) && { workspaceOwner: row.workspaceOwner }),
            botId: row.botId, title: typeof row.title === "string" ? row.title : "",
            status: typeof row.status === "string" ? row.status : "idle",
            updatedAt: typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
            preview: typeof row.preview === "string" ? row.preview : "",
            outcome: OUTCOMES.includes(row.outcome as QcaOutcome) ? row.outcome as QcaOutcome : "unknown",
            ...(str(row.cursor) && QCA_EVENT_ID.test(row.cursor) ? { cursor: row.cursor } : {}),
          }
        }
      }
      return { bots, sessions }
    } catch {
      return empty
    }
  }

  #persist(): void {
    try {
      // Deterministic eviction, never object insertion order (same rules as the
      // Swift gateway): the least recently updated sessions go first, ties
      // broken by id, and a session with a live stream is kept while any
      // non-streaming session can still be evicted.
      const ordered = Object.entries(this.#cache.sessions)
        .sort(([idA, a], [idB, b]) => a.updatedAt - b.updatedAt || (idA < idB ? -1 : idA > idB ? 1 : 0))
      let excess = ordered.length - MAX_CACHED
      const evicted = new Set<string>()
      for (const [id] of ordered) {
        if (excess <= 0) break
        if (!this.#streams.has(id)) { evicted.add(id); excess -= 1 }
      }
      for (const [id] of ordered) {
        if (excess <= 0) break
        if (!evicted.has(id)) { evicted.add(id); excess -= 1 }
      }
      // Bots carry no timestamp: keep every bot a retained session still
      // references, then evict the rest in deterministic id order.
      const botIds = Object.keys(this.#cache.bots).sort()
      let botExcess = botIds.length - MAX_CACHED
      const referenced = new Set(ordered.filter(([id]) => !evicted.has(id)).map(([, session]) => session.botId))
      const evictedBots = new Set<string>()
      for (const id of botIds) {
        if (botExcess <= 0) break
        if (!referenced.has(id)) { evictedBots.add(id); botExcess -= 1 }
      }
      for (const id of botIds) {
        if (botExcess <= 0) break
        if (!evictedBots.has(id)) { evictedBots.add(id); botExcess -= 1 }
      }
      // Rebuild null-prototype records so pruning never restores Object.prototype.
      const bots: Record<string, CachedBot> = Object.create(null)
      for (const [id, bot] of Object.entries(this.#cache.bots)) if (!evictedBots.has(id)) bots[id] = bot
      const sessions: Record<string, CachedSession> = Object.create(null)
      for (const [id, session] of Object.entries(this.#cache.sessions)) if (!evicted.has(id)) sessions[id] = session
      this.#cache.bots = bots
      this.#cache.sessions = sessions
      this.#io.write(JSON.stringify({ version: 1, bots, sessions }))
    } catch { /* a full disk must not break the conversation; the cache is rebuilt on the next read */ }
  }
}
