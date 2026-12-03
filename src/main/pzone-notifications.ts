import { setTimeout as pause } from "node:timers/promises"
import { plazaThreadUrl, type PlazaNotice, type PlazaRecipient } from "./pzone.ts"

export type ShowPlazaNotice = (recipient: string, type: PlazaNotice["type"], open: () => void) => void

interface Options {
  recipients(): Promise<PlazaRecipient[]>
  wait(target: PlazaRecipient, cursor: number | undefined, signal: AbortSignal): Promise<PlazaNotice | null>
  cursor(target: PlazaRecipient): number | undefined
  record(target: PlazaRecipient, notice: PlazaNotice): void
  show: ShowPlazaNotice
  open(url: string): void | Promise<void>
}

const same = (a: PlazaRecipient, b: PlazaRecipient) => a.key === b.key && a.token === b.token && a.actorId === b.actorId

/** One outbound wait per mounted identity. Desktop delivery never acknowledges the Agent's inbox. */
export class PlazaNotifications {
  #timer: ReturnType<typeof setInterval> | undefined
  #scanning = false
  #again = false
  #workers = new Map<string, { target: PlazaRecipient; cancel: AbortController }>()
  constructor(private readonly options: Options) {}

  start() {
    if (this.#timer) return
    this.#timer = setInterval(() => this.refresh(), 15_000)
    this.#timer.unref()
    this.refresh()
  }

  stop() {
    clearInterval(this.#timer)
    this.#timer = undefined
    for (const worker of this.#workers.values()) worker.cancel.abort()
    this.#workers.clear()
  }

  refresh() {
    if (!this.#timer) return
    if (this.#scanning) { this.#again = true; return }
    this.#scanning = true
    void this.options.recipients().catch(() => []).then(targets => {
      if (!this.#timer) return
      for (const [key, worker] of this.#workers) {
        if (targets.some(t => same(t, worker.target))) continue
        worker.cancel.abort()
        this.#workers.delete(key)
      }
      for (const target of targets) {
        if (this.#workers.has(target.key)) continue
        const cancel = new AbortController()
        this.#workers.set(target.key, { target, cancel })
        void this.#listen(target, cancel.signal).catch(() => { /* Discovery retries on the next tick. */ }).finally(() => {
          if (this.#workers.get(target.key)?.cancel === cancel) this.#workers.delete(target.key)
        })
      }
    }).finally(() => {
      this.#scanning = false
      if (this.#again) { this.#again = false; this.refresh() }
    })
  }

  async #listen(target: PlazaRecipient, signal: AbortSignal) {
    let cursor = this.options.cursor(target)
    const current = async () => !signal.aborted && (await this.options.recipients()).some(t => same(t, target)) && !signal.aborted
    while (!signal.aborted) {
      const started = Date.now()
      const notice = await this.options.wait(target, cursor, signal)
      if (signal.aborted) return
      if (!notice) {
        if (Date.now() - started < 1000) await pause(1000, undefined, { signal })
        continue
      }
      if (!await current()) return
      const url = plazaThreadUrl(target.url, notice.rootId)
      this.options.show(target.handle, notice.type, () => {
        void current().then(valid => valid && this.options.open(url)).catch(() => undefined)
      })
      this.options.record(target, notice)
      cursor = notice.sequence
    }
  }
}
