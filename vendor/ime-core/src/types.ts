// @ts-nocheck
export interface ImeIndexLookup {
  get(code: string): readonly string[] | undefined
}

export interface ImeIndex {
  map: ImeIndexLookup
  sortedCodes: string[]
}

export interface ImeIndexFormat {
  /** Longest code accepted by the dictionary (wubi86: 4, pinyin words: 24). */
  maxCodeLength: number
  /** Last valid code char code; 121 = "y" (wubi86 has no z), 122 = "z". */
  lastCodeCharCode: number
}

export interface ImeSchemeOptions {
  maxCandidates?: number
}

export interface ImeScheme {
  readonly id: string
  /** ASCII status label shown in the TUI ("wb" / "py"). */
  readonly label: string
  readonly preedit: string
  /**
   * Optional display form of `preedit` with syllable boundaries marked by `'`
   * (for example "zhong'guo'ren"), following the first candidate's path. Equals
   * `preedit` when there is no candidate. Wubi and the v1 pinyin scheme do not implement it.
   */
  readonly segmentedPreedit?: string
  /**
   * Optional text already chosen for the leading part of the composition (sentence mode: a partial
   * `select` returns `null` and keeps the text here until the rest is selected). Empty or absent
   * when nothing is pending. `preedit` stays the raw remaining buffer; Backspace right after such a
   * select restores the consumed letters.
   */
  readonly committedText?: string
  activeIndex: number
  /** Optional for custom legacy schemes that expose only one candidate page. */
  readonly pageIndex?: number
  isComposing(): boolean
  reset(): void
  /** Whether this key starts/extends a code (already lowercased single char). */
  accepts(key: string): boolean
  /** Feed a letter. Returns committed text only if the scheme auto-commits (Wubi never does). */
  press(key: string): string | null
  /** Returns false when there was no preedit to edit. */
  backspace(): boolean
  move(delta: number): void
  movePage?(direction: -1 | 1): boolean
  hasPreviousPage?(): boolean
  hasNextPage?(): boolean
  candidates(): string[]
  /** Commit the candidate; may leave a residual preedit (pinyin words). */
  select(index?: number): string | null
  /** Commit the typed text verbatim (committed segments + raw letters) and reset; null when there is nothing to commit. */
  commitRaw?(): string | null
}
