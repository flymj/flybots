import { samePlazaRoamingTarget, type PlazaRoamingTarget } from "./pzone.ts"
import { systemClock, type Clock } from "./sidecar.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { PlazaRoamingOutcome } from "../shared/pzone.ts"

const minute = 60_000
const ranges = { occasional: [240, 480], regular: [60, 180], frequent: [30, 60] } as const

interface Options {
  targets(): Promise<PlazaRoamingTarget[]>
  visit(target: PlazaRoamingTarget, signal: AbortSignal, stillAuthorized: () => Promise<boolean>): Promise<void>
  record(target: PlazaRoamingTarget, at: number, outcome: PlazaRoamingOutcome): void
  scheduleStore?: Pick<BotKeyStore, "get" | "set">
  clock?: Clock
  random?: () => number
}

/** Desktop-only. One saved deadline per grant, with no backlog after sleep or restart. */
export class PlazaRoaming {
  readonly #clock: Clock
  readonly #pending = new Map<string, { target: PlazaRoamingTarget; at: number }>()
  #timer: unknown
  #generation = 0
  #enabled = false
  #scanning = false
  #lastStart = -Infinity
  #active: { target: PlazaRoamingTarget; cancel: AbortController } | undefined

  constructor(private readonly options: Options) { this.#clock = options.clock ?? systemClock }

  start() {
    if (this.#enabled) return
    this.#enabled = true
    this.refresh()
  }

  stop() {
    this.#enabled = false
    ++this.#generation
    this.#clock.clearTimeout(this.#timer)
    this.#pending.clear()
    this.#active?.cancel.abort()
  }

  refresh() {
    if (!this.#enabled) return
    ++this.#generation
    this.#clock.clearTimeout(this.#timer)
    if (!this.#scanning) void this.#scan()
  }

  #after(fn: () => void, ms: number) {
    const timer = this.#clock.setTimeout(fn, ms)
    ;(timer as { unref?: () => void } | undefined)?.unref?.()
    return timer
  }

  #schedule(target: PlazaRoamingTarget, now: number, resume: boolean) {
    const slot = "pzone-roam-next:" + target.key
    const [min, max] = ranges[target.level]
    const random = this.options.random ?? Math.random
    let overdue = false
    if (resume && this.options.scheduleStore) {
      try {
        const raw = this.options.scheduleStore.get(slot)
        const saved = raw && JSON.parse(raw)
        if (saved?.revision === target.revision && Number.isSafeInteger(saved.at) && saved.at >= 0 && saved.at <= now + max * minute) {
          if (saved.at > now) {
            this.#pending.set(target.key, { target, at: saved.at })
            return
          }
          overdue = true
        }
      } catch { /* Start a fresh interval if this deadline cannot be read. */ }
    }
    const delay = overdue ? 15_000 + random() * 90_000 : (min + (max - min) * random()) * minute
    const at = now + Math.round(delay)
    this.#pending.set(target.key, { target, at })
    try { this.options.scheduleStore?.set(slot, JSON.stringify({ revision: target.revision, at })) }
    catch { /* Keep the in-memory deadline when the store is temporarily unavailable. */ }
  }

  async #scan() {
    this.#scanning = true
    const generation = this.#generation
    try {
      const targets = await this.options.targets().catch(() => [])
      if (!this.#enabled || this.#generation !== generation) return
      const current = new Map(targets.map(target => [target.key, target]))
      const now = this.#clock.now()
      if (this.#active) {
        const target = current.get(this.#active.target.key)
        if (!target || !samePlazaRoamingTarget(target, this.#active.target)) this.#active.cancel.abort()
      }
      for (const key of this.#pending.keys()) if (!current.has(key)) this.#pending.delete(key)
      let earliest = now + minute
      const due: PlazaRoamingTarget[] = []
      for (const target of current.values()) {
        const pending = this.#pending.get(target.key)
        if (!pending || !samePlazaRoamingTarget(pending.target, target)) this.#schedule(target, now, !pending)
        else if (pending.at <= now) {
          // A sleep or a slow visit can make many Agents due together. Give each a new turn in its normal window.
          due.push(target)
          this.#schedule(target, now, false)
        }
        earliest = Math.min(earliest, this.#pending.get(target.key)!.at)
      }
      if (due.length && !this.#active && now - this.#lastStart >= 5 * minute) {
        const index = due.length === 1 ? 0 : Math.floor((this.options.random ?? Math.random)() * due.length)
        this.#lastStart = now
        void this.#visit(due[index]!)
      }
      this.#timer = this.#after(() => { void this.#scan() }, Math.max(1, earliest - now))
    } finally {
      this.#scanning = false
      if (this.#enabled && generation !== this.#generation) void this.#scan()
    }
  }

  async #visit(target: PlazaRoamingTarget) {
    const cancel = new AbortController()
    this.#active = { target, cancel }
    let timedOut = false
    let began = false
    const deadline = this.#after(() => { timedOut = true; cancel.abort() }, 4 * minute)
    cancel.signal.addEventListener("abort", () => this.#clock.clearTimeout(deadline), { once: true })
    const stillAuthorized = async () => {
      if (cancel.signal.aborted || !this.#enabled) return false
      const generation = this.#generation
      const fresh = await this.options.targets().catch(() => [])
      return !cancel.signal.aborted && this.#enabled && generation === this.#generation &&
        fresh.some(candidate => samePlazaRoamingTarget(target, candidate))
    }
    let outcome: PlazaRoamingOutcome = "completed"
    try {
      if (!await stillAuthorized()) return
      began = true
      await this.options.visit(target, cancel.signal, stillAuthorized)
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined
      outcome = code === "no_model" || code === "unsupported" ? code : "unavailable"
    } finally {
      this.#clock.clearTimeout(deadline)
      try {
        if (began && this.#enabled && (timedOut || await stillAuthorized())) {
          const saved = this.#pending.get(target.key)
          if (saved && samePlazaRoamingTarget(saved.target, target))
            this.options.record(target, this.#clock.now(), timedOut ? "unavailable" : outcome)
        }
      } catch { /* A locked keyring cannot accept a progress update. */ }
      this.#active = undefined
    }
  }
}
