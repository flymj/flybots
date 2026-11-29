// A private Qoder chat delegates on one engine. Only the main process records
// the engine/account identities to which the user granted that access.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { qcaCardIdentity } from "../shared/agent-url.ts"
import type { PeerConnectionsView } from "../shared/model.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { QcaPeerGrant, QcaPeers } from "./qca-peers.ts"
import type { BotRecord, SettingsStore } from "./settings.ts"

export function qcaPeerLabel(bot: BotRecord, bots: readonly BotRecord[]): string {
  if (!bots.some(other => other.id !== bot.id && other.name === bot.name)) return bot.name
  const target = qcaCardIdentity(new URL(bot.agentUrl))
  return target ? `${bot.name} (${target.region} / ${target.templateId} / ${target.identityId})` : bot.name
}

/** Rotation and revocation commit with the server removal so a failed removal keeps its selected private machine. */
export function forgetQcaPeerHost(raw: Record<string, unknown>, serverId: string): void {
  if (!Array.isArray(raw.qcaPeerGrants)) return
  const revoked = new Set<string>()
  raw.qcaPeerGrants = raw.qcaPeerGrants.filter(grant => {
    if (grant?.serverId !== serverId) return true
    revoked.add(grant.botId)
    return false
  })
  if (Array.isArray(raw.bots)) {
    for (const bot of raw.bots) if (bot && revoked.has(bot.id)) bot.qcaLocalEpoch = crypto.randomUUID()
  }
}

export class QcaPeerAccess {
  readonly #pending = new Map<string, { serverId: string }>()

  constructor(private readonly store: SettingsStore,
    private readonly peers: Pick<QcaPeers, "inspect" | "sync" | "registrationStatus">,
    private readonly confirm: DesktopHooks["confirmCloud"]) {}

  list(): PeerConnectionsView["qca"] {
    const settings = this.store.read()
    return settings.bots.filter(bot => bot.managedQca && !bot.qcaGroupOnly).map(bot => {
      const grant = settings.qcaPeerGrants?.find(row => row.botId === bot.id)
      return { botId: bot.id, label: qcaPeerLabel(bot, settings.bots), serverId: grant?.serverId ?? null, ...(grant ? this.peers.registrationStatus(grant) : { ready: false }) }
    })
  }

  #save(botId: string, grant?: QcaPeerGrant): void {
    const current = this.store.read()
    this.store.update(raw => {
      const keep = (current.qcaPeerGrants ?? []).filter(row => row.botId !== botId)
      raw.qcaPeerGrants = grant ? [...keep, grant] : keep
      if (Array.isArray(raw.bots)) raw.bots = raw.bots.map(bot =>
        bot && typeof bot === "object" && bot.id === botId ? { ...bot, qcaLocalEpoch: crypto.randomUUID() } : bot)
    })
    this.peers.sync()
  }

  async select(botId: string, serverId: string | null): Promise<void> {
    const settings = this.store.read()
    const bot = settings.bots.find(row => row.id === botId && row.managedQca && !row.qcaGroupOnly)
    if (!bot) throw new AgentApiError("invalid_request", "Choose a Qoder connection that supports private Agent collaboration.", 0)
    const previous = settings.qcaPeerGrants?.find(row => row.botId === botId)
    if (serverId === null) {
      this.#pending.delete(botId)
      if (previous) this.#save(botId)
      return
    }
    const server = settings.servers.find(row => row.id === serverId)
    if (!server || !this.confirm) throw new AgentApiError("unavailable", "Add the SSH server in Network, then select it here.", 0)
    if (this.#pending.has(botId)) throw new AgentApiError("conflict", "Finish the open collaboration confirmation before trying again.", 0)
    const request = { serverId }
    this.#pending.set(botId, request)
    try {
      const identity = await this.peers.inspect(serverId)
      if (this.#pending.get(botId) !== request) throw new AgentApiError("conflict", "The Qoder connection or server changed. Review the current selection and try again.", 0)
      if (previous?.serverId === serverId && previous.ownerAccountId === identity.ownerAccountId && previous.engineId === identity.engineId) return
      const message = `Allow “${qcaPeerLabel(bot, settings.bots)}” to delegate tasks to enabled Agents you own on ${server.name} (${server.host}). Their results may be sent to Qoder. You will be asked to review outgoing server requests to this Qoder connection. Flybots keeps the Qoder credential on this desktop. This choice applies to new private collaboration turns until you change it in Network.`
      if (!await this.confirm("Allow Qoder collaboration on this server?", message, "Allow collaboration")) {
        throw new AgentApiError("invalid_request", "The collaboration change was cancelled.", 0)
      }
      const current = await this.peers.inspect(serverId)
      const after = this.store.read()
      if (this.#pending.get(botId) !== request || current.engineId !== identity.engineId || current.ownerAccountId !== identity.ownerAccountId
        || !after.bots.some(row => row.id === botId && row.agentUrl === bot.agentUrl && row.managedQca && !row.qcaGroupOnly)
        || !after.servers.some(row => row.id === serverId && row.host === server.host)
        || after.qcaPeerGrants?.find(row => row.botId === botId)?.grantId !== previous?.grantId) {
        throw new AgentApiError("conflict", "The Qoder connection or server changed. Review the current selection and try again.", 0)
      }
      this.#save(botId, { botId, serverId, ...current, grantId: crypto.randomUUID() })
    } finally {
      if (this.#pending.get(botId) === request) this.#pending.delete(botId)
    }
  }

  removedBot(botId: string): void {
    this.#pending.delete(botId)
    this.peers.sync()
  }

  removingServer(serverId: string): void {
    for (const [botId, request] of this.#pending) if (request.serverId === serverId) this.#pending.delete(botId)
    for (const grant of this.store.read().qcaPeerGrants ?? []) {
      if (grant.serverId === serverId) this.#pending.delete(grant.botId)
    }
    this.peers.sync()
  }
}
