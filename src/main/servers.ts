// Servers: machines the user added so that bots can run there instead of on this computer (the machine with the
// display is often not the machine with the code). Each server gets its own engine, started over the user's own
// password-less ssh by a sidecar manager in remote mode (src/main/remote.ts), and shows up as one more VoxLoom-kind
// bot: same API, same capabilities, its own Agents and its own model. Nothing has to be installed there by hand.
//
// Rules:
//  - a server is added only after a native confirmation the page cannot give: adding one makes this app sign in to
//    that machine with the user's ssh identity and run a program there;
//  - an engine on a server is always one this app started (it is never attached to), so it is always stopped on quit
//    or removal: closing the ssh connection closes its stdin, and `--exit-with-parent` ends it;
//  - nothing is contacted when a record is loaded; `startAll()` does that, and a failure is that server's state, with
//    its reason, never an error of the app.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { BotView, ServerStatus } from "../shared/model.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../shared/remote-host.ts"
import { LocalVoxloomBot, type BackendRegistry } from "./backends.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { Runs } from "./runs.ts"
import { MAX_SERVERS, type ServerRecord, type SettingsStore } from "./settings.ts"
import { SidecarManager, type SidecarConfig, type SidecarDeps } from "./sidecar.ts"
import { KeyHolder, type KeyHolderOptions } from "./voxloom-key.ts"

export interface ServersDeps {
  store: SettingsStore
  registry: BackendRegistry
  runs: Runs
  desktop: Pick<DesktopHooks, "confirmServer">
  /** The local sidecar's configuration: the same binary (setting, environment, bundled, PATH) is what gets copied to a server. */
  sidecar: SidecarConfig
  sidecarDeps?: SidecarDeps
  keys?: Pick<KeyHolderOptions, "timeoutMs" | "execFile">
  /** A server's engine or login state changed. */
  onChange(): void
}

interface Entry { record: ServerRecord; sidecar: SidecarManager; keys: KeyHolder; bot: LocalVoxloomBot }

export class ServersService {
  readonly #deps: ServersDeps
  readonly #entries = new Map<string, Entry>()

  constructor(deps: ServersDeps) {
    this.#deps = deps
    for (const record of deps.store.read().servers) this.#create(record)
  }

  #create(record: ServerRecord): Entry {
    const { sidecar: config, sidecarDeps, registry, onChange } = this.#deps
    // The local data directory means nothing on the server: its engine keeps its data in its own default place there.
    const sidecar = new SidecarManager({ ...config, dataDir: undefined, remoteHost: record.host }, sidecarDeps)
    const keys = new KeyHolder({ command: (words) => sidecar.cliCommand(words), env: config.env, ...this.#deps.keys })
    const bot = new LocalVoxloomBot({ sidecar, keys, server: record })
    sidecar.onChange((view) => {
      onChange()
      if (view.state === "running") void keys.refresh().catch(() => undefined)
    })
    keys.onChange(onChange)
    const entry = { record, sidecar, keys, bot }
    this.#entries.set(record.id, entry)
    registry.add(bot)
    return entry
  }

  has(botId: string): boolean { return this.#entries.has(botId) }
  /** The engine behind a bot on a server (its sidecar manager and key holder), or undefined for every other bot. */
  engine(botId: string): { sidecar: SidecarManager; keys: KeyHolder } | undefined { return this.#entries.get(botId) }

  /** By bot id; undefined when no server was added. */
  statuses(): Record<string, ServerStatus> | undefined {
    if (this.#entries.size === 0) return undefined
    return Object.fromEntries([...this.#entries].map(([id, { sidecar, keys }]) => [id, { sidecar: sidecar.view, login: keys.login, consoleAvailable: sidecar.origin !== null }]))
  }

  async add(input: { host: string; name?: string }): Promise<BotView> {
    const { store, desktop } = this.#deps
    const host = parseRemoteHost(input.host)
    if (host === null) throw new AgentApiError("invalid_request", REMOTE_HOST_HINT, 0)
    const servers = store.read().servers
    if (servers.length >= MAX_SERVERS) throw new AgentApiError("invalid_request", `At most ${MAX_SERVERS} servers can be added. Remove one first.`, 0)
    const existing = servers.find((server) => server.host === host)
    if (existing !== undefined) throw new AgentApiError("invalid_request", `This server is already added as "${existing.name}".`, 0)
    if (!(await desktop.confirmServer(host))) throw new AgentApiError("not_granted", "The server was not confirmed, so it was not added.", 0)
    const record: ServerRecord = { id: `srv-${crypto.randomUUID()}`, name: input.name?.trim() || host, host }
    store.update((raw) => { raw.servers = [...store.read().servers, record] })
    const entry = this.#create(record)
    void entry.sidecar.start()
    return await entry.bot.describe()
  }

  /** Stops the engine there and forgets the server. What its bots know stays on the server and comes back if it is added again. */
  async remove(botId: string): Promise<void> {
    const { store, registry, runs } = this.#deps
    const entry = this.#entries.get(botId)
    if (entry === undefined) throw new AgentApiError("not_found", "No such server.", 404)
    this.#entries.delete(botId)
    registry.remove(botId)
    runs.stopBot(botId)
    store.update((raw) => {
      const current = store.read()
      raw.servers = current.servers.filter((record) => record.id !== botId)
      const quick = current.quickAsk
      const conversations = Object.fromEntries(Object.entries(quick.conversations).filter(([key]) => !key.startsWith(`${botId}|`)))
      raw.quickAsk = { selection: quick.selection?.botId === botId ? null : quick.selection, conversations }
      raw.agentIcons = Object.fromEntries(Object.entries(current.agentIcons).filter(([key]) => !key.startsWith(`${botId}|`)))
    })
    await entry.sidecar.stop()
    entry.keys.clear()
    this.#deps.onChange()
  }

  /** Begins connecting to every server; does not wait (a slow or dead server must not hold the app's start up). */
  startAll(): void { for (const { sidecar } of this.#entries.values()) void sidecar.start() }
  async stopAll(): Promise<void> { await Promise.all([...this.#entries.values()].map(({ sidecar }) => sidecar.stop())) }
}
