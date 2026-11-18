// @ts-nocheck
import { MAX_PINYIN_BUFFER } from "./pinyin"
import type { PinyinBigram } from "./pinyin-bigram"
import type { PinyinDictionary } from "./pinyin-dict"
import { DEFAULT_MAX_EXPANSIONS, type ScoreAdjust, type SmartPinyinCandidate, scoreCandidates, searchCandidates } from "./pinyin-lookup"
import type { PinyinLearningStore } from "./pinyin-learning"
import { searchSentences } from "./pinyin-sentence"
import { type FuzzyRuleId, parseFuzzyRules } from "./pinyin-fuzzy"
import { type PinyinSegment, PinyinSyllableInventory, segmentsAt } from "./pinyin-segment"
import type { ImeScheme, ImeSchemeOptions } from "./types"

const DEFAULT_MAX_CANDIDATES = 9

export interface SmartPinyinOptions extends ImeSchemeOptions {
  /** Upper bound on trie states expanded per keystroke; default 20000. */
  maxExpansions?: number
  /** Fuzzy-syllable rules: a preset name, comma-separated ids or an array; default none. */
  fuzzy?: readonly FuzzyRuleId[] | string
  /** Sentence search beam: open states kept per buffer position; default 64. */
  beamWidth?: number
  /** Sentence hypotheses kept per position and offered as candidates; default 3. */
  sentenceTopK?: number
  /** Sentence search: hypotheses kept per buffer position (default `sentenceTopK`); a wider beam helps the bigram. */
  sentencePositionTopK?: number
  /** Sentence search: homophone entries tried per trie state (default `sentenceTopK`). */
  sentenceEntriesPerState?: number
  /** Ranking hook (user-frequency boost, P4); see `ScoreAdjust`. Default: no adjustment. */
  scoreAdjust?: ScoreAdjust
  /**
   * User learning (P4): selection frequency boost and user-created words. The store holds only
   * (syllable key, text, count, timestamp); the host decides where it is persisted.
   */
  learning?: PinyinLearningStore
  /**
   * Word-bigram language model (P5). Whole-sentence search then scores every word by its
   * Witten-Bell transition probability instead of the dictionary unigram. Default: none (unigram).
   */
  bigram?: PinyinBigram
  /** Unigram back-off probability of the sentence end when a bigram is set; see `SentenceSearchOptions`. */
  bigramEndProbability?: number
}

interface CommittedSegment {
  text: string
  /** Syllable key of the chosen candidate (empty when unknown). */
  key: string
  user: boolean
  parts?: Array<{ text: string; key: string }>
  /** Buffer characters (letters and separators) the segment consumed, restored on undo. */
  consumedChars: string
}

/**
 * Syllable-aware pinyin: full spelling, simplified spelling (initials), mixed spelling and the
 * `'` manual separator, driven by a v2 `PinyinDictionary`.
 */
export class SmartPinyinScheme implements ImeScheme {
  readonly id = "pinyin"
  readonly label = "py"
  activeIndex = 0
  pageIndex = 0
  /** Trie states expanded by the most recent candidate computation (diagnostics). */
  lastExpansions = 0
  /** Of `lastExpansions`, the part spent by the sentence search. */
  lastSentenceExpansions = 0
  private rules: readonly FuzzyRuleId[]
  private buffer = ""
  private committed: CommittedSegment[] = []
  private lastAction: "press" | "select" = "press"
  private cache: { buffer: string; revision: number; candidates: SmartPinyinCandidate[] } | null = null
  private readonly maxCandidates: number
  private readonly maxExpansions: number
  private readonly inventory: PinyinSyllableInventory
  private readonly beamWidth: number | undefined
  private readonly sentenceTopK: number | undefined
  private readonly sentencePositionTopK: number | undefined
  private readonly sentenceEntriesPerState: number | undefined
  private readonly scoreAdjust: ScoreAdjust | undefined
  readonly learning: PinyinLearningStore | null
  /** The bigram model used by the sentence search, or null for unigram-only ranking. */
  readonly bigram: PinyinBigram | null
  private readonly bigramEndProbability: number | undefined

  constructor(
    private readonly dictionary: PinyinDictionary,
    options?: SmartPinyinOptions,
  ) {
    this.maxCandidates = Math.max(1, Math.floor(options?.maxCandidates ?? DEFAULT_MAX_CANDIDATES))
    this.maxExpansions = Math.max(1, Math.floor(options?.maxExpansions ?? DEFAULT_MAX_EXPANSIONS))
    this.inventory = PinyinSyllableInventory.of(dictionary)
    this.rules = parseFuzzyRules(options?.fuzzy ?? [])
    this.beamWidth = options?.beamWidth
    this.sentenceTopK = options?.sentenceTopK
    this.sentencePositionTopK = options?.sentencePositionTopK
    this.sentenceEntriesPerState = options?.sentenceEntriesPerState
    this.learning = options?.learning ?? null
    this.bigram = options?.bigram ?? null
    this.bigramEndProbability = options?.bigramEndProbability
    const learning = this.learning
    const custom = options?.scoreAdjust
    this.scoreAdjust =
      learning && custom
        ? (text, key) => custom(text, key) + learning.adjust(text, key)
        : learning
          ? (text, key) => learning.adjust(text, key)
          : custom
  }

  get fuzzyRules(): readonly FuzzyRuleId[] {
    return this.rules
  }

  /** Re-parses the rules and drops cached candidates; the buffer is kept. */
  setFuzzyRules(rules: readonly FuzzyRuleId[] | string) {
    this.rules = parseFuzzyRules(rules)
    this.cache = null
    this.activeIndex = 0
    this.pageIndex = 0
  }

  get preedit() {
    return this.buffer
  }

  /** Text of the segments already chosen while the rest of the buffer is still being composed. */
  get committedText() {
    return this.committed.map((segment) => segment.text).join("")
  }

  get segmentedPreedit() {
    const first = this.all()[0]
    let output = this.buffer
    if (first) {
      output = first.pathSegments.join("'")
      const rest = this.buffer.slice(first.consume)
      if (rest) output += `'${rest}`
      else if (this.buffer.endsWith("'")) output += "'"
    }
    const committed = this.committedText
    return committed ? `${committed}'${output}` : output
  }

  /** Whether the first candidate is a whole-sentence composition (diagnostics). */
  get topIsSentence() {
    return this.all()[0]?.sentence === true
  }

  isComposing() {
    return this.buffer.length > 0 || this.committed.length > 0
  }

  reset() {
    this.cache = null
    this.buffer = ""
    this.committed = []
    this.lastAction = "press"
    this.activeIndex = 0
    this.pageIndex = 0
  }

  /**
   * Commits the typed text as-is: chosen segments followed by the raw buffer (apostrophes included).
   * Nothing is recorded in the learning store because the user did not choose any candidate.
   */
  commitRaw(): string | null {
    if (!this.isComposing()) return null
    const text = this.committedText + this.buffer
    this.reset()
    return text
  }

  accepts(key: string) {
    if (!/^[a-z']$/.test(key)) return false
    return key !== "'" || (this.buffer.length > 0 && !this.buffer.endsWith("'"))
  }

  press(key: string): string | null {
    const normalized = key.toLowerCase()
    if (!this.accepts(normalized)) return null
    if (normalized !== "'" && this.letterCount() >= MAX_PINYIN_BUFFER) return null
    this.buffer += normalized
    this.lastAction = "press"
    this.activeIndex = 0
    this.pageIndex = 0
    return null
  }

  /** Right after a partial select this undoes that selection; otherwise it deletes the last buffer character. */
  backspace(): boolean {
    if (!this.buffer && this.committed.length === 0) return false
    if ((this.lastAction === "select" || !this.buffer) && this.committed.length > 0) {
      const segment = this.committed.pop() as CommittedSegment
      this.buffer = segment.consumedChars + this.buffer
      if (this.committed.length === 0) this.lastAction = "press"
    } else {
      this.buffer = this.buffer.slice(0, -1)
    }
    this.activeIndex = 0
    this.pageIndex = 0
    return true
  }

  move(delta: number) {
    const count = this.candidates().length
    if (count) this.activeIndex = (this.activeIndex + delta + count) % count
  }

  candidates(): string[] {
    const start = this.pageIndex * this.maxCandidates
    return this.all()
      .slice(start, start + this.maxCandidates)
      .map((candidate) => candidate.text)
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
    return this.all().length > (this.pageIndex + 1) * this.maxCandidates
  }

  /**
   * Sentence mode: a candidate covering the whole buffer commits everything chosen so far and returns it;
   * a partial candidate is only remembered (see `committedText`) and `null` is returned.
   */
  select(index = this.activeIndex): string | null {
    const candidate = this.all()[this.pageIndex * this.maxCandidates + index]
    if (!candidate || index < 0 || index >= this.maxCandidates) return null
    this.activeIndex = 0
    this.pageIndex = 0
    if (candidate.consume >= this.buffer.length) {
      const text = this.committedText + candidate.text
      const units = [...this.committed, this.unitOf(candidate, "")]
      this.buffer = ""
      this.committed = []
      this.lastAction = "press"
      this.learn(units)
      return text
    }
    this.committed.push({ ...this.unitOf(candidate, this.buffer.slice(0, candidate.consume)) })
    this.buffer = this.buffer.slice(candidate.consume)
    this.lastAction = "select"
    return null
  }

  private unitOf(candidate: SmartPinyinCandidate, consumedChars: string): CommittedSegment {
    return { text: candidate.text, consumedChars, key: candidate.key ?? "", user: candidate.user === true, parts: candidate.parts }
  }

  /** Records a finished composition into the learning store. */
  private learn(units: readonly CommittedSegment[]) {
    const learning = this.learning
    if (!learning) return
    for (const unit of units) {
      if (!unit.key) continue
      learning.recordSelection(unit.key, unit.text)
      for (const part of unit.parts ?? []) learning.recordSelection(part.key, part.text)
      if (unit.user || (unit.parts && unit.parts.length >= 2)) learning.recordWord(unit.key, unit.text)
    }
    if (units.length < 2 || units.some((unit) => !unit.key)) return
    const key = units.map((unit) => unit.key).join(" ")
    const text = units.map((unit) => unit.text).join("")
    if (this.dictionary.lookup(key.split(" ")).some((entry) => entry.text === text)) return
    learning.recordWord(key, text)
  }

  /** User words whose syllables match the whole buffer, most used first. */
  private userWordCandidates(): SmartPinyinCandidate[] {
    const learning = this.learning
    if (!learning || learning.size === 0) return []
    const buffer = this.buffer
    const segmentCache = new Map<number, PinyinSegment[]>()
    const segmentsFor = (position: number) => {
      let segments = segmentCache.get(position)
      if (!segments) {
        segments = segmentsAt(this.inventory, buffer, position, this.rules)
        segmentCache.set(position, segments)
      }
      return segments
    }
    const output: SmartPinyinCandidate[] = []
    for (const word of learning.allWords()) {
      const syllables = word.key.split(" ")
      const ids = syllables.map((syllable) => this.dictionary.syllableId(syllable))
      if (ids.some((id) => id < 0) || syllables.length > buffer.length) continue
      const slices: string[] = []
      const match = (index: number, position: number): boolean => {
        if (index === ids.length) return position >= buffer.length
        for (const segment of segmentsFor(position)) {
          if (ids[index] < segment.ids[0] || ids[index] >= segment.ids[1]) continue
          slices.push(buffer.slice(segment.start, segment.end))
          if (match(index + 1, segment.next)) return true
          slices.pop()
        }
        return false
      }
      if (!match(0, 0)) continue
      output.push({ text: word.text, consume: buffer.length, pathSegments: slices.slice(), key: word.key, user: true })
    }
    return output
  }

  private letterCount() {
    let count = 0
    for (const char of this.buffer) if (char !== "'") count += 1
    return count
  }

  /** Ranked candidates for the current buffer, recomputed only when the buffer changes. */
  private all(): SmartPinyinCandidate[] {
    if (!this.buffer) return []
    const revision = this.learning?.revision ?? 0
    if (this.cache?.buffer === this.buffer && this.cache.revision === revision) return this.cache.candidates
    const { raw, expansions } = searchCandidates(this.dictionary, this.inventory, this.buffer, this.maxExpansions, this.rules)
    const sentence = searchSentences(this.dictionary, this.inventory, this.buffer, this.rules, {
      beamWidth: this.beamWidth,
      topK: this.sentenceTopK,
      positionTopK: this.sentencePositionTopK,
      entriesPerState: this.sentenceEntriesPerState,
      maxExpansions: this.maxExpansions,
      bigram: this.bigram ?? undefined,
      bigramEndProbability: this.bigramEndProbability,
    })
    this.lastExpansions = expansions + sentence.expansions
    this.lastSentenceExpansions = sentence.expansions
    let candidates = scoreCandidates(this.dictionary, this.buffer, raw, { sentences: sentence.hypotheses, scoreAdjust: this.scoreAdjust })
    const userWords = this.userWordCandidates()
    if (userWords.length > 0) {
      const full = this.buffer.length
      const dictionaryTexts = new Set(candidates.filter((candidate) => candidate.consume >= full && !candidate.sentence).map((candidate) => candidate.text))
      const added = userWords.filter((word) => !dictionaryTexts.has(word.text))
      const addedTexts = new Set(added.map((word) => word.text))
      candidates = added.concat(candidates.filter((candidate) => !(candidate.sentence && addedTexts.has(candidate.text))))
    }
    this.cache = { buffer: this.buffer, revision, candidates }
    return candidates
  }
}
