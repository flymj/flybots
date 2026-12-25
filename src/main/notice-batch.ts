/**
 * Finished background tasks, told without interrupting again and again: the first one at once, and whatever finishes in the minute after it
 * in one notice when that minute is over. Approvals never come here: they are shown at once.
 */
export class NoticeBatch<T> {
  #waiting: T[] = []
  #timer: ReturnType<typeof setTimeout> | null = null
  constructor(private readonly show: (items: readonly T[]) => void, private readonly windowMs = 60_000) {}

  add(item: T): void {
    if (this.#timer === null) { this.show([item]); this.#open(); return }
    this.#waiting.push(item)
  }

  /** The person is looking at the window: nothing is owed any more. */
  clear(): void { this.#waiting = [] }

  dispose(): void { this.clear(); if (this.#timer !== null) clearTimeout(this.#timer); this.#timer = null }

  #open(): void {
    this.#timer = setTimeout(() => {
      this.#timer = null
      const items = this.#waiting
      this.#waiting = []
      if (items.length === 0) return
      this.show(items)
      this.#open()
    }, this.windowMs)
    this.#timer.unref?.()
  }
}
