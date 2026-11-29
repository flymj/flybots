// A managed QCA's private SSH route is a native grant to one engine identity and
// account. Group registrations on the desktop keep their separate ownership.
import { AgentApiError, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { qcaPeerLabel } from "./qca-peer-access.ts"
import type { BackendRegistry } from "./backends.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { BotKeyStore } from "./key-store.ts"
import { peerEngineFingerprint } from "./peer-engine-identity.ts"
import { QcaOutboundWorker } from "./qca-outbound.ts"
import type { SettingsStore } from "./settings.ts"

export interface QcaPeerGrant {
  botId: string
  serverId: string
  ownerAccountId: string
  /** Fingerprint of the engine id and signing key, held in main only. */
  engineId: string
  grantId: string
}

type Identity = Pick<QcaPeerGrant, "engineId" | "ownerAccountId">
const unavailable = (message: string) => new AgentApiError("unavailable", message, 0)
const changed = () => unavailable("This Qoder collaboration's machine or account changed. Review its connection and start a new turn.")

export class QcaPeers {
  readonly #verified = new Map<string, Identity & { backend: AgentBackend }>()
  readonly #reading = new Map<string, Promise<Identity>>()
  readonly #unsupported = new Map<string, string>()
  readonly #workers = new Map<string, QcaOutboundWorker>()
  readonly #sessions = new Map<string, { grant: QcaPeerGrant; abort: AbortController }>()
  #stopped = false

  constructor(private readonly deps: {
    store: SettingsStore; registry: BackendRegistry; keys: BotKeyStore
    owner: (serverId: string) => string | undefined
    confirm?: DesktopHooks["confirmCloud"]
  }) {}

  // The native confirmation, a managed run and the worker may inspect the same SDK
  // client concurrently. A slower, earlier /meta must never restore a retired key.
  async #identity(serverId: string, backend: AgentBackend): Promise<Identity> {
    const prior = this.#reading.get(serverId)
    const read = (prior ?? Promise.resolve()).catch(() => undefined).then(() => this.#readIdentity(serverId, backend))
    this.#reading.set(serverId, read)
    try { return await read } finally { if (this.#reading.get(serverId) === read) this.#reading.delete(serverId) }
  }

  async #readIdentity(serverId: string, backend: AgentBackend): Promise<Identity> {
    const settings = this.deps.store.read()
    for (const id of this.#verified.keys()) {
      if (!settings.servers.some(server => server.id === id)) this.#verified.delete(id)
    }
    if (this.#stopped || !settings.servers.some(server => server.id === serverId)) throw changed()
    for (const id of this.#unsupported.keys()) {
      if (!settings.servers.some(server => server.id === id)) this.#unsupported.delete(id)
    }
    const ownerAccountId = this.deps.owner(serverId)
    if (!ownerAccountId) throw unavailable("Sign in to VoxLoom on the selected server and retry.")
    const cached = this.#verified.get(serverId)
    const sameConnection = cached?.backend === backend && cached.ownerAccountId === ownerAccountId
    if (!sameConnection) this.#verified.delete(serverId)
    const meta = await backend.meta().catch(error => {
      if (this.#verified.get(serverId) === cached) this.#verified.delete(serverId)
      throw error
    })
    if (!meta.engine?.id || meta.capabilities.managedCloudParents !== true || meta.capabilities.qcaOutbound !== true
      || !backend.admitManagedCloudParent || !backend.invokeManagedCloudParent || !backend.reviewManagedCloudResult
      || !backend.acceptManagedCloudResult || !backend.finishManagedCloudParent || !backend.registerQcaOutbound
      || !backend.reviewQcaOutbound || !backend.decideQcaOutbound || !backend.claimQcaOutbound
      || !backend.renewQcaOutbound || !backend.reportQcaOutbound) {
      if (this.#verified.get(serverId) === cached) this.#verified.delete(serverId)
      if (!this.#stopped && this.deps.owner(serverId) === ownerAccountId) this.#unsupported.set(serverId, ownerAccountId)
      throw unavailable("Update VoxLoom on this server to a build with engine identity and two-way Qoder collaboration.")
    }
    const current = this.deps.registry.get(serverId)
    if (this.#stopped || !current || await current.backend() !== backend || this.deps.owner(serverId) !== ownerAccountId
      || !this.deps.store.read().servers.some(server => server.id === serverId)) throw changed()
    let engineId: string
    try { engineId = peerEngineFingerprint(meta.engine) } catch {
      this.#verified.delete(serverId)
      throw unavailable("This server reported an invalid engine identity. Check its VoxLoom installation and reconnect.")
    }
    const verified = { backend, engineId, ownerAccountId }
    this.#unsupported.delete(serverId)
    this.#verified.set(serverId, verified)
    return verified
  }

  /** Used on both sides of the native confirmation. Never return this identity to the page. */
  async inspect(serverId: string): Promise<Identity> {
    if (this.#stopped || !this.deps.store.read().servers.some(server => server.id === serverId)) throw changed()
    const { ownerAccountId, engineId } = await this.deps.registry.call(serverId, backend => this.#identity(serverId, backend))
    return { ownerAccountId, engineId }
  }

  #grant(botId: string, settings = this.deps.store.read()): QcaPeerGrant | undefined {
    return settings.qcaPeerGrants?.find(grant => grant.botId === botId)
  }

  isReady(grant: QcaPeerGrant, settings = this.deps.store.read()): boolean {
    const current = this.#grant(grant.botId, settings)
    const verified = this.#verified.get(grant.serverId)
    return !this.#stopped && current?.grantId === grant.grantId && current.serverId === grant.serverId
      && current.engineId === grant.engineId && current.ownerAccountId === grant.ownerAccountId
      && verified?.engineId === grant.engineId && verified.ownerAccountId === grant.ownerAccountId
      && this.deps.owner(grant.serverId) === grant.ownerAccountId
      && settings.servers.some(server => server.id === grant.serverId)
      && settings.bots.some(bot => bot.id === grant.botId && bot.managedQca && !bot.qcaGroupOnly)
  }

  registrationStatus(grant: QcaPeerGrant): { ready: boolean; reason?: string } {
    const currentOwner = this.deps.owner(grant.serverId)
    if (!currentOwner) return { ready: false, reason: "Start VoxLoom on this server or sign in to restore the connection." }
    if (currentOwner !== grant.ownerAccountId) return { ready: false, reason: "The server account changed. Select this machine again to confirm its current account." }
    if (this.#unsupported.get(grant.serverId) === currentOwner) return { ready: false, reason: "Update this server's VoxLoom to a build that supports two-way Qoder collaboration." }
    const identity = this.#verified.get(grant.serverId)
    if (identity && identity.engineId !== grant.engineId) return { ready: false, reason: "The server's engine identity changed. Select this machine again to authorize it." }
    const worker = this.#workers.get(grant.serverId)
    if (worker?.registrationFailed(grant.botId, grant.grantId)) {
      return { ready: false, reason: "The server refused to register this Qoder connection. Check its existing Qoder connections and the server account. Flybots will retry." }
    }
    const ready = this.isReady(grant) && worker?.registeredFor(grant.botId, grant.grantId) === true
    return ready ? { ready } : { ready: false, reason: "Waiting for the server to register this Qoder connection. Keep Flybots open." }
  }

  /** The local epoch changes when an explicit return-to-desktop breaks private conversation continuity. */
  desktopEpoch(botId: string): string | undefined {
    const settings = this.deps.store.read()
    if (this.#stopped || this.#grant(botId, settings)) return undefined
    const bot = settings.bots.find(bot => bot.id === botId)
    return bot?.managedQca && !bot.qcaGroupOnly ? bot.qcaLocalEpoch ?? "desktop" : undefined
  }

  async session(botId: string) {
    const grant = this.#grant(botId)
    if (!grant) return undefined
    const { serverId } = grant
    const backend = await this.deps.registry.call(serverId, async backend => {
      await this.#identity(serverId, backend)
      return backend
    })
    const assertCurrent = () => { if (!this.isReady(grant) || this.#verified.get(serverId)?.backend !== backend) throw changed() }
    assertCurrent()
    let held = this.#sessions.get(botId)
    if (held?.grant.grantId !== grant.grantId) {
      held?.abort.abort(changed())
      held = { grant, abort: new AbortController() }
      this.#sessions.set(botId, held)
    }
    return { backend, grant, signal: held.abort.signal, assertCurrent }
  }

  /** One claim loop per remote engine, covering only the pairs that are currently authorized. */
  sync(): void {
    if (this.#stopped) return
    const grants = this.deps.store.read().qcaPeerGrants ?? []
    for (const [botId, session] of this.#sessions) {
      if (this.isReady(session.grant)) continue
      session.abort.abort(changed())
      this.#sessions.delete(botId)
    }
    const wanted = new Set(grants.map(grant => grant.serverId))
    for (const [id, worker] of this.#workers) {
      if (wanted.has(id)) continue
      worker.stop()
      this.#workers.delete(id)
      this.#verified.delete(id)
    }
    for (const id of wanted) {
      if (this.#workers.has(id)) continue
      const worker = new QcaOutboundWorker({
        registry: this.deps.registry, keys: this.deps.keys, store: this.deps.store,
        ready: () => !this.#stopped && this.deps.registry.get(id) !== undefined,
        remote: {
          engineId: id,
          verifyBackend: async backend => { await this.#identity(id, backend); return true },
          confirmQueued: async (botId, message) => {
            const settings = this.deps.store.read()
            const bot = settings.bots.find(bot => bot.id === botId)
            const server = settings.servers.find(server => server.id === id)
            const grant = this.#grant(botId, settings)
            if (!bot || !server || !grant || grant.serverId !== id || !this.isReady(grant, settings) || !this.deps.confirm) return false
            const sourceName = server.name === server.host ? server.name : `${server.name} (${server.host})`
            const title = `Send this message from ${sourceName} to ${qcaPeerLabel(bot, settings.bots)} in Qoder?`
            const detail = `Only this message will be sent. It may include a group transcript or files' contents provided by the sending Agent.

${message}`
            if (!await this.deps.confirm(title, detail, "Send this message")) return false
            await this.inspect(id)
            return this.isReady(grant)
          },
          authorization: botId => {
            const settings = this.deps.store.read()
            const grant = this.#grant(botId, settings)
            return grant?.serverId === id && this.isReady(grant, settings) ? grant.grantId : undefined
          },
        },
      })
      this.#workers.set(id, worker)
      worker.start()
    }
  }

  stop(): void {
    this.#stopped = true
    for (const session of this.#sessions.values()) session.abort.abort(changed())
    this.#sessions.clear()
    for (const worker of this.#workers.values()) worker.stop()
    this.#workers.clear()
    this.#verified.clear()
    this.#unsupported.clear()
  }
}
