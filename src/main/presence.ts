// The owner's presence, reported to every connected VoxLoom engine that offers `groupInvitations` (group chat phase G5, design section 3).
//
// What it says: `online` while a chat or quick window was focused or used in the last five minutes, `away` while the app runs without
// being used (tray, idle, hidden). It is a heartbeat with a time to live: nothing is sent when the app quits, the engine's own clock
// lapses the person to `offline`. "Appear offline in groups" is kept in settings.json and pushed to every engine with each beat (and at once
// when it changes). No presence is ever inferred for another person here: that is read from the group view (`presence.owners`).
// Electron-free; the clock and the timers are injected.
import { supportsGroupInvitations, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { EngineProbe } from "./account-events.ts"
import type { BackendRegistry } from "./backends.ts"
import { systemClock, type Clock } from "./sidecar.ts"

/** How long a focus or a use keeps the owner `online`. */
export const ONLINE_WINDOW_MS = 5 * 60_000
/** The heartbeat period and the time to live of each beat (the engine lapses to offline after the ttl: two lost beats are forgiven). */
export const HEARTBEAT_MS = 30_000
export const PRESENCE_TTL_SECONDS = 90

export interface PresenceOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "has">
  engines(): readonly EngineProbe[]
  appearOffline: { get(): boolean; set(value: boolean): void }
  clock?: Clock
  log?: (message: string, error: unknown) => void
}

/** What the owner's state is at `now` for the last time a window was used (`null`: never). */
export function presenceState(lastUsedAt: number | null, now: number): "online" | "away" {
  return lastUsedAt !== null && now - lastUsedAt <= ONLINE_WINDOW_MS ? "online" : "away"
}

export class PresenceService {
  readonly #o: PresenceOptions
  readonly #clock: Clock
  #lastUsedAt: number | null = null
  #timer: unknown = null
  #running = false
  /** Engines that answered a beat or refused it for lack of the capability, so a plain engine is not asked every 30 s. */
  readonly #capable = new Map<string, { generation: string; capable: boolean }>()
  #beating: Promise<void> = Promise.resolve()

  constructor(options: PresenceOptions) { this.#o = options; this.#clock = options.clock ?? systemClock }

  get appearOffline(): boolean { return this.#o.appearOffline.get() }
  /** The state the next beat reports (before "appear offline", which the engine applies). */
  get state(): "online" | "away" { return presenceState(this.#lastUsedAt, this.#clock.now()) }

  /** A chat or quick window was focused, shown or used: the owner is here. Reports at once when that changes the state. */
  used(): void {
    const before = this.state
    this.#lastUsedAt = this.#clock.now()
    if (this.#running && before !== "online") void this.beat()
  }

  /** "Appear offline in groups": stored, and pushed to every engine now. */
  setAppearOffline(value: boolean): Promise<void> {
    this.#o.appearOffline.set(value)
    return this.beat()
  }

  /** A new or restarted engine: it is told straight away instead of at the next beat. */
  engineChanged(): void { if (this.#running) void this.beat() }

  start(): void {
    if (this.#running) return
    this.#running = true
    void this.beat()
    this.#schedule()
  }

  /** The app quits: the heartbeat stops and nothing more is sent; the engines lapse the owner to offline when the last beat's time to live ends. */
  stop(): void {
    this.#running = false
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer)
    this.#timer = null
  }

  #schedule(): void {
    this.#timer = this.#clock.setTimeout(() => { if (!this.#running) return; void this.beat(); this.#schedule() }, HEARTBEAT_MS)
    ;(this.#timer as { unref?: () => void } | null)?.unref?.()
  }

  /** One report to every connected engine with the capability. A failure of one engine is its own; the others are still told. */
  beat(): Promise<void> {
    this.#beating = this.#beating.then(() => this.#beat()).catch(() => undefined)
    return this.#beating
  }

  async #beat(): Promise<void> {
    const state = this.state
    const appearOffline = this.#o.appearOffline.get()
    await Promise.all(this.#o.engines().map(async (engine) => {
      if (engine.generation === null || !this.#o.registry.has(engine.botId) || this.#o.registry.get(engine.botId)?.kind !== "voxloom") return
      const known = this.#capable.get(engine.botId)
      if (known !== undefined && known.generation === engine.generation && !known.capable) return
      try {
        await this.#o.registry.call(engine.botId, async (backend: AgentBackend) => {
          if (known?.generation !== engine.generation) {
            const capable = supportsGroupInvitations(await backend.meta()) && backend.putPresence !== undefined
            this.#capable.set(engine.botId, { generation: engine.generation!, capable })
            if (!capable) return
          }
          await backend.putPresence!({ state, ttlSeconds: PRESENCE_TTL_SECONDS, appearOffline })
        })
      } catch (error) {
        this.#capable.delete(engine.botId)
        this.#o.log?.(`presence: ${engine.botId} was not told`, error)
      }
    }))
  }
}
