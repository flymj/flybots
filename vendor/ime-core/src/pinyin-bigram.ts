// @ts-nocheck
/**
 * Binary word-bigram language model ("aerie.pinyin-bigram.v1").
 *
 * Counts come from a word-segmented corpus; the codec is framework-free (no filesystem) so the
 * same bytes load in Bun and in a browser. Probabilities are Witten-Bell interpolated with a
 * caller-supplied unigram, so the model stores only counts.
 *
 * Layout (little-endian, every section 4-byte aligned):
 *
 *   header (48 bytes)
 *     0  magic "APBG"
 *     4  u32 format version (1)
 *     8  u32 word count (including the two sentinels)
 *     12 u32 pair count
 *     16 u32 title bytes (UTF-8)
 *     20 u32 text bytes (UTF-8)
 *     24 u32 text length (UTF-16 code units)
 *     28 f64 total tokens (training tokens, informational)
 *     36 reserved (zero) up to 48
 *   title         UTF-8
 *   textStart     u32[wordCount + 1]   offsets into the decoded text string
 *   wordCount     u32[wordCount]       c(a): occurrences as a predecessor, before pruning
 *   successors    u32[wordCount]       T(a): distinct successor types, before pruning
 *   pairStart     u32[wordCount + 1]   offsets into the pair arrays
 *   pairWord      u32[pairCount]       successor ids, ascending within each predecessor
 *   pairCount     u32[pairCount]       c(a, b)
 *   text          UTF-8, all word texts concatenated
 *
 * Words are sorted by text with JavaScript `<` order. Id 0 is the sentence start `<s>` (text
 * "\u0002") and id 1 the sentence end `</s>` (text "\u0003"); both sort before every real word.
 */

export const PINYIN_BIGRAM_MAGIC = "APBG"
export const PINYIN_BIGRAM_FORMAT_VERSION = 1
/** Text of the sentence-start sentinel (id 0). */
export const BIGRAM_START_TEXT = "\u0002"
/** Text of the sentence-end sentinel (id 1). */
export const BIGRAM_END_TEXT = "\u0003"

const HEADER_BYTES = 48
const MAX_U32 = 0xffffffff

export interface PinyinBigramModel {
  title?: string
  totalTokens: number
  /** `count` is c(a) and `successors` is T(a), both before pruning. Sentinels may be listed; missing ones are added. */
  words: Array<{ text: string; count: number; successors: number }>
  /** Surviving pairs; `a` and `b` are word texts (use the sentinel texts for `<s>` and `</s>`). */
  pairs: Array<{ a: string; b: string; count: number }>
}

function pad4(bytes: number): number {
  return (bytes + 3) & ~3
}

function u32(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) throw new Error(`Pinyin bigram ${what} must be a u32, got ${String(value)}`)
  return value
}

export function encodePinyinBigram(model: PinyinBigramModel): Uint8Array {
  const byText = new Map<string, { text: string; count: number; successors: number }>()
  for (const word of model.words) {
    if (!word.text) throw new Error("Pinyin bigram word text must not be empty")
    if (byText.has(word.text)) throw new Error(`Duplicate pinyin bigram word ${JSON.stringify(word.text)}`)
    if (word.text !== BIGRAM_START_TEXT && word.text !== BIGRAM_END_TEXT && word.text < "\u0004") {
      throw new Error(`Pinyin bigram word ${JSON.stringify(word.text)} collides with the sentinel range`)
    }
    byText.set(word.text, word)
  }
  for (const text of [BIGRAM_START_TEXT, BIGRAM_END_TEXT]) {
    if (!byText.has(text)) byText.set(text, { text, count: 0, successors: 0 })
  }
  const words = [...byText.values()].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
  const idOf = new Map<string, number>()
  words.forEach((word, id) => idOf.set(word.text, id))

  const resolved: Array<{ a: number; b: number; count: number }> = []
  for (const pair of model.pairs) {
    const a = idOf.get(pair.a)
    const b = idOf.get(pair.b)
    if (a === undefined || b === undefined) throw new Error(`Pinyin bigram pair ${JSON.stringify(pair.a)} -> ${JSON.stringify(pair.b)} uses an unknown word`)
    if (a === 1) throw new Error("Pinyin bigram pairs must not start at the sentence end")
    if (b === 0) throw new Error("Pinyin bigram pairs must not end at the sentence start")
    if (!Number.isInteger(pair.count) || pair.count < 1) throw new Error("Pinyin bigram pair counts must be positive integers")
    resolved.push({ a, b, count: u32(pair.count, "pair count") })
  }
  resolved.sort((x, y) => x.a - y.a || x.b - y.b)
  for (let index = 1; index < resolved.length; index += 1) {
    if (resolved[index].a === resolved[index - 1].a && resolved[index].b === resolved[index - 1].b) throw new Error("Duplicate pinyin bigram pair")
  }

  const encoder = new TextEncoder()
  const titleBytes = encoder.encode(model.title ?? "")
  const allText = words.map((word) => word.text).join("")
  const textBytes = encoder.encode(allText)
  const wordTotal = words.length
  const pairTotal = resolved.length

  const titleOffset = HEADER_BYTES
  const textStartOffset = titleOffset + pad4(titleBytes.byteLength)
  const countOffset = textStartOffset + (wordTotal + 1) * 4
  const successorOffset = countOffset + wordTotal * 4
  const pairStartOffset = successorOffset + wordTotal * 4
  const pairWordOffset = pairStartOffset + (wordTotal + 1) * 4
  const pairCountOffset = pairWordOffset + pairTotal * 4
  const textOffset = pairCountOffset + pairTotal * 4
  const total = textOffset + pad4(textBytes.byteLength)

  const output = new Uint8Array(total)
  const view = new DataView(output.buffer)
  output.set(encoder.encode(PINYIN_BIGRAM_MAGIC), 0)
  view.setUint32(4, PINYIN_BIGRAM_FORMAT_VERSION, true)
  view.setUint32(8, wordTotal, true)
  view.setUint32(12, pairTotal, true)
  view.setUint32(16, titleBytes.byteLength, true)
  view.setUint32(20, textBytes.byteLength, true)
  view.setUint32(24, allText.length, true)
  view.setFloat64(28, model.totalTokens, true)
  output.set(titleBytes, titleOffset)

  const textStart = new Uint32Array(output.buffer, textStartOffset, wordTotal + 1)
  const counts = new Uint32Array(output.buffer, countOffset, wordTotal)
  const successors = new Uint32Array(output.buffer, successorOffset, wordTotal)
  const pairStart = new Uint32Array(output.buffer, pairStartOffset, wordTotal + 1)
  const pairWord = new Uint32Array(output.buffer, pairWordOffset, pairTotal)
  const pairCounts = new Uint32Array(output.buffer, pairCountOffset, pairTotal)
  let cursor = 0
  words.forEach((word, id) => {
    textStart[id] = cursor
    counts[id] = u32(word.count, "word count")
    successors[id] = u32(word.successors, "successor count")
    cursor += word.text.length
  })
  textStart[wordTotal] = cursor
  let pairCursor = 0
  for (let id = 0; id < wordTotal; id += 1) {
    pairStart[id] = pairCursor
    while (pairCursor < pairTotal && resolved[pairCursor].a === id) {
      pairWord[pairCursor] = resolved[pairCursor].b
      pairCounts[pairCursor] = resolved[pairCursor].count
      pairCursor += 1
    }
  }
  pairStart[wordTotal] = pairCursor
  output.set(textBytes, textOffset)
  return output
}

function toAlignedBuffer(input: ArrayBuffer | Uint8Array): { buffer: ArrayBuffer; byteOffset: number; byteLength: number } {
  if (input instanceof Uint8Array) {
    if (input.byteOffset % 4 === 0) return { buffer: input.buffer as ArrayBuffer, byteOffset: input.byteOffset, byteLength: input.byteLength }
    const copy = new Uint8Array(input.byteLength)
    copy.set(input)
    return { buffer: copy.buffer, byteOffset: 0, byteLength: copy.byteLength }
  }
  return { buffer: input, byteOffset: 0, byteLength: input.byteLength }
}

/** Read-only view over an encoded bigram model; the count arrays alias the input buffer. */
export class PinyinBigram {
  static readonly START = 0
  static readonly END = 1

  readonly title: string
  readonly wordCount: number
  readonly pairCount: number
  readonly totalTokens: number
  private readonly textStart: Uint32Array
  private readonly counts: Uint32Array
  private readonly successors: Uint32Array
  private readonly pairStart: Uint32Array
  private readonly pairWord: Uint32Array
  private readonly pairCounts: Uint32Array
  private readonly text: string

  private constructor(buffer: ArrayBuffer, byteOffset: number, byteLength: number) {
    if (byteLength < HEADER_BYTES) throw new Error("Pinyin bigram is truncated")
    const bytes = new Uint8Array(buffer, byteOffset, byteLength)
    const view = new DataView(buffer, byteOffset, byteLength)
    const decoder = new TextDecoder("utf-8", { fatal: true })
    if (decoder.decode(bytes.subarray(0, 4)) !== PINYIN_BIGRAM_MAGIC) throw new Error("Not a pinyin bigram model (bad magic)")
    const version = view.getUint32(4, true)
    if (version !== PINYIN_BIGRAM_FORMAT_VERSION) throw new Error(`Unsupported pinyin bigram format version ${version}`)
    const wordTotal = view.getUint32(8, true)
    const pairTotal = view.getUint32(12, true)
    const titleBytes = view.getUint32(16, true)
    const textBytes = view.getUint32(20, true)
    const textUnits = view.getUint32(24, true)
    if (wordTotal < 2) throw new Error("Pinyin bigram is missing its sentinel words")

    const titleOffset = HEADER_BYTES
    const textStartOffset = titleOffset + pad4(titleBytes)
    const countOffset = textStartOffset + (wordTotal + 1) * 4
    const successorOffset = countOffset + wordTotal * 4
    const pairStartOffset = successorOffset + wordTotal * 4
    const pairWordOffset = pairStartOffset + (wordTotal + 1) * 4
    const pairCountOffset = pairWordOffset + pairTotal * 4
    const textOffset = pairCountOffset + pairTotal * 4
    const total = textOffset + pad4(textBytes)
    if (total > byteLength) throw new Error("Pinyin bigram is truncated")

    this.title = decoder.decode(bytes.subarray(titleOffset, titleOffset + titleBytes))
    this.totalTokens = view.getFloat64(28, true)
    this.wordCount = wordTotal
    this.pairCount = pairTotal
    this.textStart = new Uint32Array(buffer, byteOffset + textStartOffset, wordTotal + 1)
    this.counts = new Uint32Array(buffer, byteOffset + countOffset, wordTotal)
    this.successors = new Uint32Array(buffer, byteOffset + successorOffset, wordTotal)
    this.pairStart = new Uint32Array(buffer, byteOffset + pairStartOffset, wordTotal + 1)
    this.pairWord = new Uint32Array(buffer, byteOffset + pairWordOffset, pairTotal)
    this.pairCounts = new Uint32Array(buffer, byteOffset + pairCountOffset, pairTotal)
    this.text = decoder.decode(bytes.subarray(textOffset, textOffset + textBytes))
    if (this.text.length !== textUnits || this.textStart[wordTotal] !== textUnits || this.pairStart[wordTotal] !== pairTotal) {
      throw new Error("Pinyin bigram sections are inconsistent")
    }
    // Words must be strictly ascending in code-unit order (lookups binary-search them in place, no Map is built).
    for (let id = 0; id < wordTotal; id += 1) {
      if (this.textStart[id] > this.textStart[id + 1]) throw new Error("Pinyin bigram text offsets are inconsistent")
      if (id > 0 && this.compareAt(id - 1, this.text, this.textStart[id], this.textStart[id + 1]) >= 0) {
        throw new Error("Pinyin bigram words are inconsistent")
      }
    }
    if (this.wordId(BIGRAM_START_TEXT) !== 0 || this.wordId(BIGRAM_END_TEXT) !== 1) throw new Error("Pinyin bigram words are inconsistent")
  }

  /** Lexicographic code-unit comparison of word `id` against `other[from, to)`; no substring is allocated. */
  private compareAt(id: number, other: string, from: number, to: number): number {
    const start = this.textStart[id]
    const length = this.textStart[id + 1] - start
    const otherLength = to - from
    const shared = length < otherLength ? length : otherLength
    for (let index = 0; index < shared; index += 1) {
      const difference = this.text.charCodeAt(start + index) - other.charCodeAt(from + index)
      if (difference !== 0) return difference
    }
    return length - otherLength
  }

  static decode(input: ArrayBuffer | Uint8Array): PinyinBigram {
    const aligned = toAlignedBuffer(input)
    return new PinyinBigram(aligned.buffer, aligned.byteOffset, aligned.byteLength)
  }

  /** Id of a word, or -1 when the model does not know it. Binary search over the sorted word texts (about 19 probes). */
  wordId(text: string): number {
    let low = 0
    let high = this.wordCount
    while (low < high) {
      const middle = (low + high) >> 1
      const order = this.compareAt(middle, text, 0, text.length)
      if (order === 0) return middle
      if (order < 0) low = middle + 1
      else high = middle
    }
    return -1
  }

  textOf(id: number): string {
    return this.text.slice(this.textStart[id], this.textStart[id + 1])
  }

  /** c(a): occurrences of the word as a predecessor, before pruning. */
  countOf(id: number): number {
    return this.counts[id]
  }

  /** T(a): distinct successor types, before pruning. */
  successorTypes(id: number): number {
    return this.successors[id]
  }

  /** c(a, b) for a surviving pair, otherwise 0. */
  pairCountOf(prevId: number, nextId: number): number {
    if (prevId < 0 || prevId >= this.wordCount) return 0
    let low = this.pairStart[prevId]
    let high = this.pairStart[prevId + 1]
    while (low < high) {
      const middle = (low + high) >> 1
      const value = this.pairWord[middle]
      if (value < nextId) low = middle + 1
      else if (value > nextId) high = middle
      else return this.pairCounts[middle]
    }
    return 0
  }

  /**
   * Witten-Bell interpolated log P(b | a) with lambda(a) = c(a) / (c(a) + T(a)):
   * log(lambda * c(ab) / c(a) + (1 - lambda) * pUniB) when the pair survives,
   * log((1 - lambda) * pUniB) when `a` is known but the pair is not,
   * log(pUniB) when `a` is unknown (id < 0). `pUniB` is the caller's unigram probability (linear scale).
   */
  logTransition(prevId: number, nextId: number, pUniB: number): number {
    if (prevId < 0 || prevId >= this.wordCount) return Math.log(pUniB)
    const count = this.counts[prevId]
    const types = this.successors[prevId]
    const lambda = count + types > 0 ? count / (count + types) : 0
    const pair = nextId < 0 ? 0 : this.pairCountOf(prevId, nextId)
    if (pair > 0) return Math.log((lambda * pair) / count + (1 - lambda) * pUniB)
    return Math.log((1 - lambda) * pUniB)
  }
}
