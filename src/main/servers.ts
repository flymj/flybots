// Servers: machines the user added so that bots can run there instead of on this computer (the machine with the
// display is often not the machine with the code). Each server gets its own engine, started over the user's own
// password-less ssh by a sidecar manager in remote mode (src/main/remote.ts), and shows up as one more VoxLoom-kind
// bot: same API, same capabilities, its own Agents and its own model. Nothing has to be installed there by hand.
//
// Rules:
//  - a server is added only after a native confirmation the page cannot give: adding one makes this app sign in to
//    that machine with the user's ssh identity and run a program there;
//  - an engine on an ordinary server is always one this app started (it is never attached to), so it is always stopped on
//    quit or removal: closing the ssh connection closes its stdin, and `--exit-with-parent` ends it;
//  - the engine of a RESIDENT server (the main computer) stays: every computer of the person attaches to the same one, so
//    quitting and removing only disconnect, and it ends only through `stopResident`, after a native confirmation. What one
//    Flybots keeps in step between its own engines (Agent Cards, person links) leaves it alone, because several would;
//  - nothing is contacted when a record is loaded; `startAll()` does that, and a failure is that server's state, with
//    its reason, never an error of the app.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { BotView, ServerPeerPairView, ServerStatus } from "../shared/model.ts"
import { HOME_BOT_PREFIX } from "../shared/agent-thread.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../shared/remote-host.ts"
import { LOCAL_VOXLOOM_ID, LocalVoxloomBot, type BackendRegistry, type EngineKeys, type EngineProcess } from "./backends.ts"
import type { A2aTransferService } from "./a2a-transfer.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { Runs } from "./runs.ts"
import { MAX_SERVERS, SSH_A2A_PORT, type ServerRecord, type SettingsStore } from "./settings.ts"
import { forgetQcaPeerHost } from "./qca-peer-access.ts"
import { ServerPeerPairs } from "./server-peer-pairs.ts"
import { syncSshAgentCards } from "./ssh-agent-cards.ts"
import { SidecarManager, type SidecarConfig, type SidecarDeps } from "./sidecar.ts"
import { KeyHolder, type KeyHolderOptions } from "./voxloom-key.ts"

export interface ServersDeps {
  store: SettingsStore
  registry: BackendRegistry
  runs: Runs
  desktop: Pick<DesktopHooks, "confirmServer" | "confirmServerPeerPair" | "confirmMainComputer">
  /** The local sidecar's configuration: the same binary (setting, environment, bundled, PATH) is what gets copied to a server. */
  sidecar: SidecarConfig
  sidecarDeps?: SidecarDeps
  collaboration?: { local: SidecarManager; keys: KeyHolder; transfer: A2aTransferService; onError?(server: string): void }
  keys?: Pick<KeyHolderOptions, "timeoutMs" | "execFile">
  /** The account this computer is signed in to (account.ts): an engine that no ssh server record stands for, and that can be the main computer. */
  account?: { engine(botId: string): { record: { id: string; name: string; origin: string }; sidecar: EngineProcess; keys: EngineKeys } | undefined; readonly current: { record: { id: string }; sidecar: EngineProcess; keys: EngineKeys } | undefined }
  /** A server's engine or login state changed. */
  onChange(): void
  /** In-memory consumers invalidate grants/session routes before a removed engine is stopped. */
  onRemovingPeerHost?(botId: string): void
  /** The group links of the person's engines (src/main/group-links.ts): `removing` runs while the server's engine still answers; `removed` after it is gone. */
  groupLinks?: { removing(botId: string): Promise<void>; removed(): void }
}

/** How Agents of the computer Flybots runs on are named on a server (`<name> @desktop`). */
export const LOCAL_MACHINE_LABEL = "desktop"

interface Entry { record: ServerRecord; sidecar: SidecarManager; keys: KeyHolder; bot: LocalVoxloomBot; cardsRevision: number; collaborationProblem?: string }

export class ServersService {
  readonly #deps: ServersDeps
  readonly #entries = new Map<string, Entry>()
  readonly #peers: ServerPeerPairs
  #removing = new Set<string>()
  #timer: ReturnType<typeof setInterval> | undefined
  #syncs = new Map<Entry, Promise<void>>()

  constructor(deps: ServersDeps) {
    this.#deps = deps
    this.#peers = new ServerPeerPairs({
      store: deps.store, registry: deps.registry,
      ...(deps.collaboration === undefined ? {} : { transfer: deps.collaboration.transfer }),
      ...(deps.desktop.confirmServerPeerPair === undefined ? {} : { confirm: (first, second) => deps.desktop.confirmServerPeerPair!(first, second) }),
      endpoint: id => {
        const entry = this.#entries.get(id)
        if (entry === undefined) return undefined
        return {
          record: entry.record,
          owner: entry.sidecar.view.state === "running" ? entry.keys.current()?.account.accountId : undefined,
          forwarding: !this.isRemoving(id) && entry.sidecar.collaborationReady,
          open: (port, signal) => entry.sidecar.openPeerForward(port, signal),
        }
      },
      onChange: deps.onChange,
      cardsChanged: id => {
        const entry = this.#entries.get(id)
        if (entry !== undefined) entry.cardsRevision++
        deps.onChange()
      },
    })
    for (const record of deps.store.read().servers) this.#create(record)
  }

  #create(record: ServerRecord): Entry {
    const { sidecar: config, sidecarDeps, registry, onChange } = this.#deps
    // The local data directory means nothing on the server: its engine keeps its data in its own default place there.
    const sidecar = new SidecarManager({ ...config, dataDir: undefined, remoteHost: record.host, ...(record.resident ? { resident: true } : {}),
      ...(record.collaborationPort === undefined ? {} : { remoteA2aPort: record.collaborationPort }) }, sidecarDeps)
    const keys = new KeyHolder({ command: (words) => sidecar.cliCommand(words), env: config.env, ...this.#deps.keys })
    const bot = new LocalVoxloomBot({ sidecar, keys, server: record })
    sidecar.onChange((view) => {
      onChange()
      this.#peers.changed()
      if (view.state === "running" || view.state === "attached") void keys.refresh().then(() => this.#scheduleSync(entry)).catch(() => undefined)
    })
    keys.onChange(() => { onChange(); this.#peers.changed() })
    const entry: Entry = { record, sidecar, keys, bot, cardsRevision: 0 }
    this.#entries.set(record.id, entry)
    registry.add(bot)
    return entry
  }

  peerPairs(): ServerPeerPairView[] { return this.#peers.views() }

  async setPeerPair(firstBotId: string, secondBotId: string, enabled: boolean): Promise<void> {
    if (this.#removing.has(firstBotId) || this.#removing.has(secondBotId)) {
      throw new AgentApiError("not_found", "A server is being removed. Review the enrolled servers.", 404)
    }
    await this.#peers.set(firstBotId, secondBotId, enabled)
  }

  has(botId: string): boolean { return this.#entries.has(botId) }
  isRemoving(botId: string): boolean { return this.#removing.has(botId) }
  /** The engine behind a bot on a server (its sidecar manager and key holder), or undefined for every other bot. */
  engine(botId: string): { sidecar: EngineProcess; keys: EngineKeys } | undefined { return this.#entries.get(botId) ?? this.#deps.account?.engine(botId) }

  /** By bot id; undefined when no server was added. */
  statuses(): Record<string, ServerStatus> | undefined {
    const account = this.#deps.account?.current
    if (this.#entries.size === 0 && account === undefined) return undefined
    return Object.fromEntries([...(account === undefined ? [] : [[account.record.id, { sidecar: account.sidecar.view, login: account.keys.login, collaboration: false, resident: true as const }] as const]), ...[...this.#entries].map(([id, { record, sidecar, keys, cardsRevision, collaborationProblem }]) => [id, {
      sidecar: sidecar.view, login: keys.login, collaboration: record.collaborationPort !== undefined, cardsRevision, ...(record.resident ? { resident: true as const } : {}),
      // The port problem of the connection comes first: while the forwards are down the cards cannot sync, and saying why is the useful part.
      ...((sidecar.collaborationProblem ?? collaborationProblem) === undefined ? {} : { collaborationProblem: sidecar.collaborationProblem ?? collaborationProblem }),
    }] as const)])
  }

  /** Whether this server's engine is shared with the person's other computers. */
  isResident(botId: string): boolean { return this.#entries.get(botId)?.record.resident === true || this.#deps.account?.engine(botId) !== undefined }

  /** The main computer, by bot id; undefined when it is this computer. */
  get home(): string | undefined { return this.#deps.store.read().homeBotId }

  /** The main computer's engine; undefined when it is this computer. */
  homeEngine(): { botId: string; name: string; host: string; sidecar: EngineProcess } | undefined {
    const id = this.home
    const account = id === undefined ? undefined : this.#deps.account?.engine(id)
    if (account !== undefined) return { botId: account.record.id, name: account.record.name, host: new URL(account.record.origin).host, sidecar: account.sidecar }
    const entry = id === undefined || this.isRemoving(id) ? undefined : this.#entries.get(id)
    return entry === undefined ? undefined : { botId: entry.record.id, name: entry.record.name, host: entry.record.host, sidecar: entry.sidecar }
  }

  /** Chooses the main computer; null is this one. A server that was not one yet becomes resident first, after a native confirmation. */
  async setHome(botId: string | null): Promise<void> {
    const { store, desktop, onChange } = this.#deps
    if (botId === null) {
      store.update((raw) => { delete raw.homeBotId; delete raw.computerAccess; delete raw.currentComputer })
      onChange()
      return
    }
    const entry = this.#entries.get(botId)
    if ((entry === undefined && this.#deps.account?.engine(botId) === undefined) || this.isRemoving(botId)) throw new AgentApiError("not_found", "No such server.", 404)
    if (entry !== undefined && entry.record.resident !== true) {
      if (!(await (desktop.confirmMainComputer?.({ action: "start", host: entry.record.host }) ?? false))) throw new AgentApiError("not_granted", "The main computer was not confirmed, so nothing changed.", 0)
      if (this.#entries.get(botId) !== entry || this.isRemoving(botId)) throw new AgentApiError("invalid_request", "The server list changed. Review it and try again.", 0)
      botId = await this.#makeResident(entry)
    }
    const home = botId
    store.update((raw) => { if (raw.homeBotId !== home) { delete raw.computerAccess; delete raw.currentComputer } raw.homeBotId = home })
    onChange()
  }

  /** What tied the engine to this Flybots alone is undone while it still answers; then it is started again as one that stays. Returns its bot id, which
   * is a new one: it says that this engine is shared, so that its Agents keep one conversation whichever computer the person is on. */
  async #makeResident(entry: Entry): Promise<string> {
    const { store, registry, runs } = this.#deps
    const { id, name, host } = entry.record
    this.#removing.add(id)
    try {
      this.#deps.onRemovingPeerHost?.(id)
      await this.#detach(entry)
      const record: ServerRecord = { id: `${HOME_BOT_PREFIX}${crypto.randomUUID()}`, name, host, resident: true }
      store.update((raw) => { raw.servers = store.read().servers.map((server) => server.id === id ? record : server) })
      runs.stopBot(id)
      await entry.sidecar.stop()
      this.#entries.delete(id)
      registry.remove(id)
      entry.keys.clear()
      void this.#create(record).sidecar.start()
      this.#deps.groupLinks?.removed()
      return record.id
    } finally { this.#removing.delete(id) }
  }

  /** Ends a resident engine for every computer that uses it and forgets the server here. Its data stays there. */
  async stopResident(botId: string): Promise<void> {
    const entry = this.#entries.get(botId)
    if (entry?.record.resident !== true || this.isRemoving(botId)) throw new AgentApiError("not_found", "No such main computer.", 404)
    if (!(await (this.#deps.desktop.confirmMainComputer?.({ action: "stop", host: entry.record.host }) ?? false))) throw new AgentApiError("not_granted", "Stopping was not confirmed, so the engine keeps running.", 0)
    if (this.#entries.get(botId) !== entry || this.isRemoving(botId)) throw new AgentApiError("not_found", "The server was removed.", 404)
    try { await entry.sidecar.stopResident() } catch (error) {
      void entry.sidecar.start()
      throw new AgentApiError("unavailable", error instanceof Error ? error.message : "The engine could not be stopped.", 0)
    }
    await this.remove(botId)
  }

  async add(input: { host: string; name?: string; home?: boolean }): Promise<BotView> {
    const { store, desktop } = this.#deps
    const host = parseRemoteHost(input.host)
    if (host === null) throw new AgentApiError("invalid_request", REMOTE_HOST_HINT, 0)
    const servers = store.read().servers
    const existing = servers.find((server) => server.host === host)
    if (existing !== undefined && input.home === true) {
      await this.setHome(existing.id)
      return await this.#entries.get(this.home ?? existing.id)!.bot.describe()
    }
    if (existing?.collaborationPort !== undefined || existing?.resident === true) throw new AgentApiError("invalid_request", `This server is already added as "${existing.name}".`, 0)
    if (existing === undefined && servers.length >= MAX_SERVERS) throw new AgentApiError("invalid_request", `At most ${MAX_SERVERS} servers can be added. Remove one first.`, 0)
    if (!(await (input.home === true ? desktop.confirmMainComputer?.({ action: "start", host }) ?? false : desktop.confirmServer(host)))) throw new AgentApiError("not_granted", "The server was not confirmed, so it was not added.", 0)
    const current = store.read().servers
    const currentServer = current.find(server => server.host === host)
    if (currentServer?.id !== existing?.id || (currentServer && this.isRemoving(currentServer.id)) || currentServer?.collaborationPort !== undefined || currentServer?.resident === true || (existing === undefined && current.length >= MAX_SERVERS)) {
      throw new AgentApiError("invalid_request", "The server list changed. Review it and try again.", 0)
    }
    const collaborationPort = Array.from({ length: MAX_SERVERS }, (_, index) => SSH_A2A_PORT + index)
      .find(port => !current.some(server => server.collaborationPort === port))!
    const record: ServerRecord = { id: existing?.id ?? `${input.home === true ? HOME_BOT_PREFIX : "srv-"}${crypto.randomUUID()}`, name: existing?.name ?? (input.name?.trim() || host), host, ...(input.home === true ? { resident: true as const } : { collaborationPort }) }
    store.update((raw) => { raw.servers = existing === undefined ? [...current, record] : current.map(server => server.id === record.id ? record : server); if (input.home === true) { raw.homeBotId = record.id; delete raw.computerAccess; delete raw.currentComputer } })
    if (existing !== undefined) {
      const old = this.#entries.get(record.id)
      this.#deps.runs.stopBot(record.id)
      await old?.sidecar.stop()
      if (this.isRemoving(record.id) || !store.read().servers.some(server => server.id === record.id)) throw new AgentApiError("not_found", "The server was removed.", 404)
      this.#deps.registry.remove(record.id)
      old?.keys.clear()
    }
    const entry = this.#create(record)
    void entry.sidecar.start()
    return await entry.bot.describe()
  }

  /** Takes back what this Flybots set up between the server and its other engines, while the server can still answer. */
  async #detach(entry: Entry): Promise<void> {
    const { id } = entry.record
    await this.#peers.remove(id)
    await this.#syncs.get(entry)
    if (entry.record.collaborationPort !== undefined) await this.#sync(entry, true).catch(() => this.#deps.collaboration?.onError?.(entry.record.name))
    // Its Agents leave groups while the server's engine, account and registry entry are still available to cleanup.
    if (entry.record.resident !== true) await this.#deps.groupLinks?.removing(id).catch(() => undefined)
    await this.#purge(id)
  }

  /** Stops the engine there (a resident one is only disconnected) and forgets the server. What its bots know stays on the server and comes back if it is added again. */
  async remove(botId: string): Promise<void> {
    const { store, registry, runs } = this.#deps
    const entry = this.#entries.get(botId)
    if (entry === undefined) throw new AgentApiError("not_found", "No such server.", 404)
    if (this.isRemoving(botId)) throw new AgentApiError("conflict", "This server is being removed. Wait for removal to finish, then refresh Network.", 0)
    this.#removing.add(botId)
    try {
      this.#deps.onRemovingPeerHost?.(botId)
      await this.#detach(entry)
      store.update(raw => {
        const current = store.read()
        if (Array.isArray(raw.servers)) raw.servers = raw.servers.filter(record => record?.id !== botId)
        if (current.homeBotId === botId) { delete raw.homeBotId; delete raw.computerAccess; delete raw.currentComputer }
        forgetQcaPeerHost(raw, botId)
        const quick = current.quickAsk
        const conversations = Object.fromEntries(Object.entries(quick.conversations).filter(([key]) => !key.startsWith(`${botId}|`)))
        raw.quickAsk = { selection: quick.selection?.botId === botId ? null : quick.selection, conversations }
        raw.agentIcons = Object.fromEntries(Object.entries(current.agentIcons).filter(([key]) => !key.startsWith(`${botId}|`)))
      })
      this.#entries.delete(botId)
      registry.remove(botId)
      runs.stopBot(botId)
      await entry.sidecar.stop()
      entry.keys.clear()
      this.#deps.groupLinks?.removed()
    } finally {
      this.#removing.delete(botId)
      this.#deps.onChange()
    }
  }

  /**
   * What is left of a removed server on this machine. The two-sided clear above needs both engines running; a server that is
   * offline (the usual reason to remove one) would otherwise leave its Agents' replicas here: callable by the local Agents,
   * hidden from the rail, and failing on every call. This side is cleaned whatever the server's state; the server's own side
   * is its data, and comes back clean when it is added again (its replicas of local Agents are re-issued then).
   */
  async #purge(serverId: string): Promise<void> {
    const { collaboration, registry, store } = this.#deps
    const left = Object.entries(store.read().sshAgentCards).filter(([key]) => key.startsWith(`${serverId}|`))
    if (left.length === 0) return
    const localUp = collaboration !== undefined && (collaboration.local.view.state === "running" || collaboration.local.view.state === "attached")
    for (const [key, card] of left) {
      const sourceId = key.split("|")[1]
      if (!localUp) continue
      // A card whose source is the server is a replica on this machine; one whose source is this machine is an invite this machine issued.
      if (sourceId === serverId) await collaboration.transfer.removeA2aAgent(LOCAL_VOXLOOM_ID, card.ref).catch(() => undefined)
      else await registry.call(LOCAL_VOXLOOM_ID, async (backend) => { await backend.revokeA2aInvite?.(card.tokenId) }).catch(() => undefined)
    }
    // With the local engine down nothing could be removed: the records stay, and the next start of a re-added server reconciles them.
    if (!localUp) return
    store.update((raw) => { raw.sshAgentCards = Object.fromEntries(Object.entries(store.read().sshAgentCards).filter(([key]) => !key.startsWith(`${serverId}|`))) })
  }

  /** Begins connecting to every server; does not wait (a slow or dead server must not hold the app's start up). */
  startAll(): void {
    for (const { sidecar } of this.#entries.values()) void sidecar.start()
    this.#peers.start()
    if (this.#deps.collaboration !== undefined) this.#timer ??= setInterval(() => {
      for (const entry of this.#entries.values()) this.#scheduleSync(entry)
    }, 5_000)
  }

  async stopAll(): Promise<void> {
    clearInterval(this.#timer)
    this.#timer = undefined
    const peers = this.#peers.stop()
    await Promise.all([...this.#entries.values()].map(({ sidecar }) => sidecar.stop()))
    await Promise.all([peers, ...this.#syncs.values()])
  }

  #scheduleSync(entry: Entry): void {
    if (this.#timer === undefined || this.isRemoving(entry.record.id) || this.#entries.get(entry.record.id) !== entry || this.#syncs.has(entry)) return
    const pending = this.#sync(entry).then(() => {
      if (entry.collaborationProblem === undefined) return
      delete entry.collaborationProblem
      this.#deps.onChange()
    }).catch(() => {
      if (entry.collaborationProblem !== undefined) return
      entry.collaborationProblem = this.#deps.collaboration?.local.view.state === "attached"
        ? "Flybots is attached to another local engine. Start the Flybots-managed engine to connect its Agents over SSH."
        : !this.#deps.sidecar.env.VOXLOOM_PERSONAL_SSH_A2A_ORIGIN
          ? "The local SSH collaboration identity is missing. Check OpenSSL and restart Flybots."
          : "Some Agent Cards could not sync. Check both engines’ sign-in and VoxLoom versions, then reconnect the server."
      this.#deps.collaboration?.onError?.(entry.record.name)
      this.#deps.onChange()
    }).finally(() => this.#syncs.delete(entry))
    this.#syncs.set(entry, pending)
  }

  async #sync(entry: Entry, clear = false): Promise<void> {
    const { collaboration, registry, store, sidecar } = this.#deps
    const localOrigin = sidecar.env.VOXLOOM_PERSONAL_SSH_A2A_ORIGIN
    const remotePort = entry.record.collaborationPort
    if (collaboration === undefined || remotePort === undefined || entry.sidecar.view.state !== "running") return
    if (localOrigin === undefined) throw new Error("Missing local SSH collaboration identity.")
    if (collaboration.local.view.state === "attached") throw new Error("Attached engine has no Flybots-managed SSH listener.")
    if (collaboration.local.view.state !== "running" || !entry.sidecar.collaborationReady) return
    const remoteOrigin = `https://127.0.0.1:${remotePort}`
    const sync = (sourceId: string, targetId: string, origin: string, sourceKeys: KeyHolder, targetKeys: KeyHolder, machine: string) =>
      registry.call(sourceId, source => registry.call(targetId, async target => {
        const sourceOwner = sourceKeys.current()?.account.accountId
        const targetOwner = targetKeys.current()?.account.accountId
        if (sourceOwner === undefined || targetOwner === undefined) return
        const prefix = `${entry.record.id}|${sourceId}|${sourceOwner}|${targetOwner}|`
        const cards = Object.fromEntries(Object.entries(store.read().sshAgentCards).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]))
        await syncSshAgentCards({ source, target, sourceOwner, targetOwner, origin, cards, clear, machine,
          save: (ref, card) => {
            store.update(raw => {
              const updated = store.read().sshAgentCards
              if (card === undefined) delete updated[prefix + ref]
              else updated[prefix + ref] = card
              raw.sshAgentCards = updated
            })
            entry.cardsRevision++
            this.#deps.onChange()
          },
          importCard: (name, invite, receipt) => collaboration.transfer.importSshCard(targetId, name, invite, receipt),
          removeCard: async ref => { await collaboration.transfer.removeA2aAgent(targetId, ref) },
        })
      }))
    const results = await Promise.allSettled([
      sync(LOCAL_VOXLOOM_ID, entry.record.id, localOrigin, collaboration.keys, entry.keys, LOCAL_MACHINE_LABEL),
      sync(entry.record.id, LOCAL_VOXLOOM_ID, remoteOrigin, entry.keys, collaboration.keys, entry.record.name),
    ])
    if (results.some(result => result.status === "rejected")) throw new Error("Could not sync SSH Agent Cards.")
  }
}
