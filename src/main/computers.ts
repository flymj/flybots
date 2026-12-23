// This computer, as one the Agent on the main computer can work on.
//
// The Agent, its conversations and its memory live on the main computer (servers.ts). What differs from one computer to
// the next is only where the person is. So each Flybots keeps two small things:
//  - whether the main computer may work on THIS one: after a native confirmation it runs `voxloom computer-agent` here, which
//    reaches the main computer through the person's own ssh, or with this computer's sign-in (account.ts), and runs the commands it is asked for as this user. It lives as
//    long as Flybots does, and a server that is removed and added again has to be confirmed again;
//  - which computer the person means by "this one": normally the one they are typing on, or another they picked. It is told to
//    the main computer before every run, so a conversation continued on another computer moves there by itself.
import type { ChildProcess } from "node:child_process"
import { spawn as nodeSpawn } from "node:child_process"
import { hostname } from "node:os"
import { AgentApiError, supportsComputers, type AgentBackend, type ComputersResult } from "../../vendor/voxloom-agent-client/src/index.ts"
import { MAIN_COMPUTER, THIS_COMPUTER_CHOICE, type ComputersView } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import type { DesktopHooks } from "./desktop.ts"
import type { Spawn } from "./remote.ts"
import type { SettingsStore } from "./settings.ts"
import type { SidecarManager } from "./sidecar.ts"

export interface ComputersDeps {
  store: SettingsStore
  registry: Pick<BackendRegistry, "call">
  /** The main computer's engine. `local`: it is this computer's own. `account`: it is reached with a sign-in instead of ssh; `token` is null while that does not work. */
  home(): { botId: string; name: string; host: string; sidecar: Pick<SidecarManager, "view" | "cliCommand" | "isThisComputer">; local?: true; account?: { origin: string; computerId: string; token: string | null; endAccess(): Promise<void> } } | undefined
  /** The engine binary of this Flybots, once known. */
  binary(): string | null
  /** Where this computer's id is kept. */
  dataDir: string
  env: Readonly<Record<string, string | undefined>>
  desktop: Pick<DesktopHooks, "confirmComputerAccess">
  onChange(): void
  spawn?: Spawn
  name?: string
  pollMs?: number
  retryMs?: number
}

type Agent = { child: ChildProcess; key: string; token: string | null; id: string | null; state: "connecting" | "connected"; detail?: string }

export const computerName = (host: string): string => host.replace(/\.(?:local|lan|home)$/iu, "").trim().slice(0, 80) || "computer"

/** Whether an engine answers: one that Flybots started here runs, another is attached to. */
const ready = (home: { sidecar: Pick<SidecarManager, "view">; local?: true } | undefined): boolean => home !== undefined && (home.sidecar.view.state === "attached" || (home.local === true && home.sidecar.view.state === "running"))

/** The computer a run is on, for a choice and what is known right now; null is the main computer. A computer that is gone falls back to it, and the page shows that. */
export function currentComputer(choice: string | undefined, selfId: string | null, known: readonly { id: string }[]): string | null {
  const wanted = choice === undefined ? selfId : choice === MAIN_COMPUTER ? null : choice
  return wanted !== null && known.some(({ id }) => id === wanted) ? wanted : null
}

export class ComputersService {
  readonly #deps: ComputersDeps
  #running = false
  #botId: string | null = null
  #supported: boolean | null = null
  #isMain = false
  #known: ComputersResult["computers"] = []
  #agent: Agent | null = null
  /** This computer's id, kept while its agent restarts. */
  #selfId: string | null = null
  #failure: string | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  #refreshing: Promise<void> | null = null
  #shown = ""

  constructor(deps: ComputersDeps) { this.#deps = deps }

  start(): void {
    this.#running = true
    this.#timer ??= setInterval(() => { void this.#refresh() }, this.#deps.pollMs ?? 10_000)
    this.#timer.unref?.()
    this.sync()
  }

  stop(): void {
    this.#running = false
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#stopAgent()
  }

  /** The servers or their states changed. */
  sync(): void {
    const home = this.#deps.home()
    if ((home?.botId ?? null) !== this.#botId) {
      this.#botId = home?.botId ?? null
      this.#supported = null; this.#isMain = false; this.#known = []; this.#selfId = null
      this.#stopAgent()
    }
    if (this.#running && ready(home) && this.#supported === null) void this.#refresh()
    this.#reconcile()
  }

  /** Undefined while this computer is the main one and the only one: there is nothing to choose. */
  view(): ComputersView | undefined {
    const home = this.#deps.home()
    if (home === undefined || home.botId !== this.#botId || this.#supported === null) return undefined
    if (home.local === true && this.#known.length === 0) return undefined
    const { currentComputer: choice } = this.#deps.store.read()
    const agent = this.#agent
    return {
      supported: this.#supported,
      self: this.#isMain ? { state: "main" }
        : !this.#allowed(home.botId) ? { state: "off" }
        : { state: agent?.state ?? "connecting", ...((agent?.detail ?? this.#failure) === undefined ? {} : { detail: (agent?.detail ?? this.#failure)! }) },
      ...(this.#selfId === null ? {} : { selfId: this.#selfId }),
      computers: this.#known.map(({ id, name, platform, connected, access, signedIn, lastSeenAt }) => ({ id, name, platform, connected, access: access !== false, signedIn: signedIn === true, lastSeenAt: lastSeenAt ?? 0 })),
      choice: choice ?? THIS_COMPUTER_CHOICE,
      current: currentComputer(choice, this.#allowed(home.botId) ? this.#selfId : null, this.#known),
    }
  }

  #allowed(botId: string): boolean { return this.#deps.store.read().computerAccess === botId }

  #changed(): void {
    const shown = JSON.stringify(this.view() ?? null)
    if (shown === this.#shown) return
    this.#shown = shown
    this.#deps.onChange()
  }

  #refresh(): Promise<void> {
    return this.#refreshing ??= this.#read().catch(() => undefined).finally(() => { this.#refreshing = null })
  }

  /** What cannot be read leaves what is known as it is: the engine's own state says why it does not answer. */
  async #read(): Promise<void> {
    const home = this.#deps.home()
    if (home === undefined || !ready(home)) return
    const { botId } = home
    const read = await this.#deps.registry.call(botId, async (backend) => supportsComputers(await backend.meta()) ? await backend.computers!() : null)
    const isMain = this.#supported !== null ? this.#isMain : home.local === true || await home.sidecar.isThisComputer()
    if (this.#botId !== botId) return
    this.#supported = read !== null
    this.#isMain = isMain
    this.#known = read?.computers ?? []
    // Signed in, this computer is on the list whether the Agent may work here or not.
    if (home.account !== undefined) this.#selfId = home.account.computerId
    this.#reconcile()
  }

  // ---------------------------------------------------------------- the resident agent

  #reconcile(): void {
    const home = this.#deps.home()
    const account = home?.account
    const link = home === undefined || home.local === true || account !== undefined ? null : home.sidecar.cliCommand(["computer-link"])
    const reach = account !== undefined ? account.token === null ? null : ["--server", account.origin, "--id", account.computerId] : link === null ? null : ["--", link.file, ...link.args]
    const binary = this.#deps.binary()
    const wanted = this.#running && home !== undefined && this.#supported === true && !this.#isMain && this.#allowed(home.botId) && ready(home) && reach !== null && binary !== null
    if (!wanted) this.#stopAgent()
    else {
      const words = [binary, "--data-dir", this.#deps.dataDir, "computer-agent", "--name", this.#deps.name ?? computerName(hostname()), "--exit-with-parent", ...reach]
      const key = JSON.stringify(words)
      if (this.#agent !== null && this.#agent.key !== key) this.#stopAgent()
      if (this.#agent === null && this.#retry === undefined) this.#startAgent(key, words, account?.token ?? null)
      else if (this.#agent !== null && account !== undefined && this.#agent.token !== account.token) { this.#agent.token = account.token; this.#agent.child.stdin?.write(`${account.token}\n`) }
    }
    this.#changed()
  }

  /** `token`: the sign-in, given on standard input only. */
  #startAgent(key: string, [file, ...args]: string[], token: string | null): void {
    let child: ChildProcess
    try { child = (this.#deps.spawn ?? nodeSpawn)(file!, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...this.#deps.env } as NodeJS.ProcessEnv, windowsHide: true, shell: false }) }
    catch { this.#later("The agent for this computer could not be started."); return }
    const agent: Agent = { child, key, token, id: null, state: "connecting" }
    this.#agent = agent
    this.#failure = undefined
    child.stdin?.on("error", () => undefined)
    if (token !== null) child.stdin?.write(`${token}\n`)
    let buffer = "", stderr = ""
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      if (this.#agent !== agent) return
      const lines = (buffer + chunk).split("\n")
      buffer = lines.pop()!.slice(-16_384)
      for (const line of lines) this.#said(agent, line)
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2_048) })
    const ended = (): void => {
      if (this.#agent !== agent) return
      this.#agent = null
      this.#later(stderr.trim().split("\n")[0]?.slice(0, 300) || "The agent for this computer stopped.")
    }
    child.once("error", ended)
    child.once("close", ended)
  }

  #said(agent: Agent, line: string): void {
    let event: { event?: unknown; id?: unknown; detail?: unknown }
    try { event = JSON.parse(line) as typeof event } catch { return }
    if (event.event === "starting" && typeof event.id === "string") { agent.id = event.id; this.#selfId = event.id }
    else if (event.event === "connected") { agent.state = "connected"; delete agent.detail; void (this.#refreshing ?? Promise.resolve()).then(() => this.#refresh()) }
    else if (event.event === "disconnected") {
      agent.state = "connecting"
      if (typeof event.detail === "string") agent.detail = event.detail.slice(0, 300)
    }
    this.#changed()
  }

  #later(reason: string): void {
    this.#failure = reason
    this.#retry = setTimeout(() => { this.#retry = undefined; this.#reconcile() }, this.#deps.retryMs ?? 15_000)
    this.#retry.unref?.()
    this.#changed()
  }

  #stopAgent(): void {
    clearTimeout(this.#retry)
    this.#retry = undefined
    this.#failure = undefined
    const agent = this.#agent
    this.#agent = null
    if (agent === null) return
    agent.child.stdin?.end()
    agent.child.kill("SIGTERM")
  }

  // ---------------------------------------------------------------- what the person decides

  /** Lets the main computer work on this one, or stops that at once. */
  async setAccess(allowed: boolean): Promise<void> {
    const { store, desktop } = this.#deps
    const home = this.#deps.home()
    if (!allowed) {
      store.update((raw) => { delete raw.computerAccess })
      if (home?.account === undefined) this.#selfId = null
      this.#reconcile()
      await home?.account?.endAccess()
      return
    }
    if (home === undefined || this.#botId !== home.botId || this.#supported !== true || this.#isMain) throw new AgentApiError("unavailable", "The main computer cannot use this one right now.", 0)
    if (!(await (desktop.confirmComputerAccess?.({ host: home.host }) ?? false))) throw new AgentApiError("not_granted", "Access to this computer was not confirmed, so nothing changed.", 0)
    if (this.#deps.home()?.botId !== home.botId) throw new AgentApiError("invalid_request", "The main computer changed. Review it and try again.", 0)
    store.update((raw) => { raw.computerAccess = home.botId })
    this.#reconcile()
  }

  /** The computer the person is on: this one, the main one, or another that is known. */
  async choose(choice: string): Promise<void> {
    if (choice !== THIS_COMPUTER_CHOICE && choice !== MAIN_COMPUTER && !this.#known.some(({ id }) => id === choice)) throw new AgentApiError("not_found", "This computer is not connected to the main one any more.", 0)
    this.#deps.store.update((raw) => { if (choice === THIS_COMPUTER_CHOICE) delete raw.currentComputer; else raw.currentComputer = choice })
    this.#changed()
  }

  /** Takes a computer that is not used any more off the main computer's list. */
  async forget(id: string): Promise<void> {
    const botId = this.#botId
    if (botId === null || this.#supported !== true || !this.#known.some((computer) => computer.id === id)) throw new AgentApiError("not_found", "This computer is not on the list any more.", 0)
    const read = await this.#deps.registry.call(botId, async (backend: AgentBackend) => await backend.forgetComputer!(id))
    if (this.#botId !== botId) return
    this.#known = read.computers
    if (this.#deps.store.read().currentComputer === id) this.#deps.store.update((raw) => { delete raw.currentComputer })
    this.#changed()
  }

  /** Before a run: tells the main computer where the person is. A failure stops the run, which would otherwise work on the wrong computer. */
  async beforeRun(botId: string, conversation: string): Promise<void> {
    if (this.#deps.home()?.botId !== botId) return
    if (this.#supported === null || this.#botId !== botId) { this.sync(); await this.#refresh() }
    if (this.#supported !== true || (this.#deps.home()?.local === true && this.#known.length === 0)) return
    const computer = this.view()?.current ?? null
    await this.#deps.registry.call(botId, async (backend: AgentBackend) => { await backend.setConversationComputer!(conversation, computer) })
  }
}
