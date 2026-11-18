// @ts-nocheck
import { lowerBound } from "./index-format"
import type { ImeIndex, ImeScheme, ImeSchemeOptions } from "./types"

export const MAX_WUBI_CODE_LENGTH = 4
export const DEFAULT_MAX_CANDIDATES = 9

export class WubiScheme implements ImeScheme {
  readonly id = "wubi86"
  readonly label = "wb"
  activeIndex = 0
  pageIndex = 0
  private code = ""
  private readonly maxCandidates: number

  constructor(
    private readonly index: ImeIndex,
    options?: ImeSchemeOptions,
  ) {
    this.maxCandidates = Math.max(1, Math.floor(options?.maxCandidates ?? DEFAULT_MAX_CANDIDATES))
  }

  get preedit() {
    return this.code
  }

  isComposing() {
    return this.code.length > 0
  }

  reset() {
    this.code = ""
    this.activeIndex = 0
    this.pageIndex = 0
  }

  accepts(key: string) {
    return /^[a-y]$/.test(key)
  }

  candidates(): string[] {
    const start = this.pageIndex * this.maxCandidates
    const end = start + this.maxCandidates
    return this.candidatePrefix(end).slice(start, end)
  }

  private candidatePrefix(limit: number): string[] {
    if (!this.code) return []
    const exact = this.index.map.get(this.code) || []
    const output = exact.slice(0, limit)
    if (output.length >= limit) return output
    const seen = new Set(exact)
    const start = lowerBound(this.index.sortedCodes, this.code)
    for (let index = start; index < this.index.sortedCodes.length; index += 1) {
      if (output.length >= limit) break
      const key = this.index.sortedCodes[index]
      if (!key.startsWith(this.code)) break
      if (key === this.code) continue
      for (const candidate of this.index.map.get(key) || []) {
        if (output.length >= limit) break
        if (!seen.has(candidate)) {
          seen.add(candidate)
          output.push(candidate)
        }
      }
    }
    return output
  }

  press(key: string): string | null {
    const normalized = key.toLowerCase()
    if (!this.accepts(normalized) || this.code.length >= MAX_WUBI_CODE_LENGTH) return null
    this.code += normalized
    this.activeIndex = 0
    this.pageIndex = 0
    return null
  }

  backspace(): boolean {
    if (!this.code) return false
    this.code = this.code.slice(0, -1)
    this.activeIndex = 0
    this.pageIndex = 0
    return true
  }

  move(delta: number) {
    const count = this.candidates().length
    if (count) this.activeIndex = (this.activeIndex + delta + count) % count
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
    return this.candidatePrefix(end + 1).length > end
  }

  select(index = this.activeIndex): string | null {
    const candidate = this.candidates()[index]
    if (!candidate) return null
    this.reset()
    return candidate
  }
}
