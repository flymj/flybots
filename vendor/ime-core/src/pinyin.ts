// @ts-nocheck
import { lowerBound } from "./index-format"
import type { ImeIndex, ImeScheme, ImeSchemeOptions } from "./types"

export const MAX_PINYIN_BUFFER = 24
const DEFAULT_MAX_CANDIDATES = 9

interface PinyinCandidate {
  text: string
  /** How many preedit letters committing this candidate consumes. */
  consume: number
}

export class PinyinScheme implements ImeScheme {
  readonly id = "pinyin"
  readonly label = "py"
  activeIndex = 0
  pageIndex = 0
  private buffer = ""
  private readonly maxCandidates: number

  constructor(
    private readonly index: ImeIndex,
    options?: ImeSchemeOptions,
  ) {
    this.maxCandidates = Math.max(1, Math.floor(options?.maxCandidates ?? DEFAULT_MAX_CANDIDATES))
  }

  get preedit() {
    return this.buffer
  }

  isComposing() {
    return this.buffer.length > 0
  }

  reset() {
    this.buffer = ""
    this.activeIndex = 0
    this.pageIndex = 0
  }

  accepts(key: string) {
    return /^[a-z]$/.test(key)
  }

  press(key: string): string | null {
    const normalized = key.toLowerCase()
    if (!this.accepts(normalized) || this.buffer.length >= MAX_PINYIN_BUFFER) return null
    this.buffer += normalized
    this.activeIndex = 0
    this.pageIndex = 0
    return null
  }

  backspace(): boolean {
    if (!this.buffer) return false
    this.buffer = this.buffer.slice(0, -1)
    this.activeIndex = 0
    this.pageIndex = 0
    return true
  }

  move(delta: number) {
    const count = this.pageEntries().length
    if (count) this.activeIndex = (this.activeIndex + delta + count) % count
  }

  candidates(): string[] {
    return this.pageEntries().map((entry) => entry.text)
  }

  movePage(direction: -1 | 1): boolean {
    if (direction < 0) {
      if (!this.hasPreviousPage()) return false
      this.pageIndex -= 1
    } else {
      if (!this.hasNextPage()) return false
      this.pageIndex += 1
    }
    this.activeIndex = 0
    return true
  }

  hasPreviousPage(): boolean {
    return this.pageIndex > 0
  }

  hasNextPage(): boolean {
    const end = (this.pageIndex + 1) * this.maxCandidates
    return this.entries(end + 1).length > end
  }

  select(index = this.activeIndex): string | null {
    const entry = this.pageEntries()[index]
    if (!entry) return null
    this.buffer = this.buffer.slice(entry.consume)
    this.activeIndex = 0
    this.pageIndex = 0
    return entry.text
  }

  private pageEntries(): PinyinCandidate[] {
    const start = this.pageIndex * this.maxCandidates
    const end = start + this.maxCandidates
    return this.entries(end).slice(start, end)
  }

  private entries(limit: number): PinyinCandidate[] {
    if (!this.buffer) return []
    const output: PinyinCandidate[] = []
    const seen = new Set<string>()
    // Longest exact dictionary prefix; committing consumes that many letters.
    for (let end = this.buffer.length; end >= 1; end -= 1) {
      const exact = this.index.map.get(this.buffer.slice(0, end))
      if (!exact) continue
      for (const text of exact) {
        if (seen.has(text)) continue
        seen.add(text)
        output.push({ text, consume: end })
        if (output.length >= limit) return output
      }
      break
    }
    // Prefix predictions extend the whole buffer; committing consumes all of it.
    const start = lowerBound(this.index.sortedCodes, this.buffer)
    for (let index = start; index < this.index.sortedCodes.length; index += 1) {
      const key = this.index.sortedCodes[index]
      if (!key.startsWith(this.buffer)) break
      if (key === this.buffer) continue
      for (const text of this.index.map.get(key) || []) {
        if (seen.has(text)) continue
        seen.add(text)
        output.push({ text, consume: this.buffer.length })
        if (output.length >= limit) return output
      }
    }
    return output
  }
}
