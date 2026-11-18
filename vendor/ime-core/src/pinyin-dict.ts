// @ts-nocheck
/**
 * Binary Pinyin dictionary ("aerie.pinyin-dict.v2").
 *
 * Unlike the v1 `pinyin.index` text format, which collapses "zhong guo" into
 * "zhongguo" and keeps only the per-code candidate order, this format keeps
 * the syllable boundaries and the upstream weight of every entry. It is the
 * data source for syllable-aware composition (simplified/mixed spelling,
 * fuzzy syllables, sentence ranking); the codec itself has no filesystem or
 * host dependency so the same bytes load in Bun and in a browser.
 *
 * Layout (little-endian, every section 4-byte aligned):
 *
 *   header (40 bytes)
 *     0  magic "APYD"
 *     4  u32 format version (2)
 *     8  u32 entry count
 *     12 u32 syllable count
 *     16 u32 syllable sequence length (u16 units)
 *     20 u32 text length (UTF-16 code units)
 *     24 u32 title bytes (UTF-8)
 *     28 u32 syllable table bytes (UTF-8, names joined by "\n")
 *     32 u32 text bytes (UTF-8)
 *     36 u32 reserved (0)
 *   title            UTF-8
 *   syllable table   UTF-8
 *   seqStart         u32[entryCount + 1]   offsets into the syllable sequence
 *   textStart        u32[entryCount + 1]   offsets into the decoded text string
 *   weights          u32[entryCount]
 *   syllable seq     u16[seqLength]         syllable ids
 *   text             UTF-8, all entry texts concatenated
 *
 * Syllable ids follow the ASCII order of the syllable names, and entries are
 * sorted by their id sequence (a proper prefix sorts first). Entries with the
 * same syllable sequence sort by descending weight, then by text, so an exact
 * lookup range is already in candidate order. Every (syllables, text) pair is
 * unique.
 */

export const PINYIN_DICT_MAGIC = "APYD"
export const PINYIN_DICT_FORMAT_VERSION = 2
export const PINYIN_DICT_MAX_SYLLABLES_PER_ENTRY = 64

const HEADER_BYTES = 40
const MAX_U32 = 0xffffffff
const MAX_SYLLABLE_COUNT = 0xffff
const SYLLABLE_NAME = /^[a-z]+$/

export interface PinyinDictEntryInput {
  /** Syllables in order, lowercase ASCII, for example ["zhong", "guo"]. */
  syllables: readonly string[]
  text: string
  /** Non-negative integer weight; larger means more frequent. */
  weight: number
}

export interface PinyinDictEntry {
  syllables: string[]
  text: string
  weight: number
}

/** Half-open index range [start, end) over dictionary entries. */
export type EntryRange = readonly [start: number, end: number]

export interface EncodePinyinDictionaryOptions {
  /** Free-form dictionary name stored in the header, for example "rime-ice". */
  title?: string
}

interface PreparedEntry {
  ids: number[]
  text: string
  weight: number
}

function pad4(bytes: number): number {
  return (bytes + 3) & ~3
}

function compareIdSequences(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return a.length - b.length
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Serialize dictionary entries. Duplicate (syllables, text) pairs collapse
 * into one entry carrying the largest weight. The result is deterministic for
 * the same multiset of inputs regardless of input order.
 */
export function encodePinyinDictionary(
  entries: Iterable<PinyinDictEntryInput>,
  options: EncodePinyinDictionaryOptions = {},
): Uint8Array {
  const title = options.title ?? ""
  const syllableSet = new Set<string>()
  const byKey = new Map<string, { syllables: readonly string[]; text: string; weight: number }>()
  for (const entry of entries) {
    if (entry.syllables.length === 0 || entry.syllables.length > PINYIN_DICT_MAX_SYLLABLES_PER_ENTRY) {
      throw new Error(`Pinyin entry ${JSON.stringify(entry.text)} must have 1..${PINYIN_DICT_MAX_SYLLABLES_PER_ENTRY} syllables`)
    }
    for (const syllable of entry.syllables) {
      if (!SYLLABLE_NAME.test(syllable)) throw new Error(`Invalid pinyin syllable ${JSON.stringify(syllable)}`)
      syllableSet.add(syllable)
    }
    if (!entry.text) throw new Error("Pinyin entry text must not be empty")
    if (!Number.isInteger(entry.weight) || entry.weight < 0 || entry.weight > MAX_U32) {
      throw new Error(`Pinyin entry ${JSON.stringify(entry.text)} has an invalid weight ${String(entry.weight)}`)
    }
    const key = `${entry.syllables.join(" ")}\t${entry.text}`
    const existing = byKey.get(key)
    if (!existing) byKey.set(key, { syllables: entry.syllables, text: entry.text, weight: entry.weight })
    else if (entry.weight > existing.weight) existing.weight = entry.weight
  }
  if (syllableSet.size > MAX_SYLLABLE_COUNT) throw new Error("Too many distinct pinyin syllables")

  const syllables = [...syllableSet].sort(compareText)
  const idOf = new Map<string, number>()
  syllables.forEach((syllable, id) => idOf.set(syllable, id))

  const prepared: PreparedEntry[] = []
  for (const entry of byKey.values()) {
    prepared.push({ ids: entry.syllables.map((syllable) => idOf.get(syllable) as number), text: entry.text, weight: entry.weight })
  }
  prepared.sort((a, b) => compareIdSequences(a.ids, b.ids) || b.weight - a.weight || compareText(a.text, b.text))
  if (prepared.length > MAX_U32 - 1) throw new Error("Too many pinyin entries")

  const encoder = new TextEncoder()
  const titleBytes = encoder.encode(title)
  const tableBytes = encoder.encode(syllables.join("\n"))
  let textUnits = 0
  let seqLength = 0
  for (const entry of prepared) {
    textUnits += entry.text.length
    seqLength += entry.ids.length
  }
  if (textUnits > MAX_U32 || seqLength > MAX_U32) throw new Error("Pinyin dictionary exceeds the format limits")

  const allText = prepared.map((entry) => entry.text).join("")
  const textBytes = encoder.encode(allText)

  const titleOffset = HEADER_BYTES
  const tableOffset = titleOffset + pad4(titleBytes.byteLength)
  const seqStartOffset = tableOffset + pad4(tableBytes.byteLength)
  const textStartOffset = seqStartOffset + (prepared.length + 1) * 4
  const weightsOffset = textStartOffset + (prepared.length + 1) * 4
  const seqOffset = weightsOffset + prepared.length * 4
  const textOffset = seqOffset + pad4(seqLength * 2)
  const total = textOffset + pad4(textBytes.byteLength)

  const output = new Uint8Array(total)
  const view = new DataView(output.buffer)
  output.set(encoder.encode(PINYIN_DICT_MAGIC), 0)
  view.setUint32(4, PINYIN_DICT_FORMAT_VERSION, true)
  view.setUint32(8, prepared.length, true)
  view.setUint32(12, syllables.length, true)
  view.setUint32(16, seqLength, true)
  view.setUint32(20, textUnits, true)
  view.setUint32(24, titleBytes.byteLength, true)
  view.setUint32(28, tableBytes.byteLength, true)
  view.setUint32(32, textBytes.byteLength, true)
  view.setUint32(36, 0, true)
  output.set(titleBytes, titleOffset)
  output.set(tableBytes, tableOffset)

  const seqStart = new Uint32Array(output.buffer, seqStartOffset, prepared.length + 1)
  const textStart = new Uint32Array(output.buffer, textStartOffset, prepared.length + 1)
  const weights = new Uint32Array(output.buffer, weightsOffset, prepared.length)
  const sequence = new Uint16Array(output.buffer, seqOffset, seqLength)
  let seqCursor = 0
  let textCursor = 0
  prepared.forEach((entry, index) => {
    seqStart[index] = seqCursor
    textStart[index] = textCursor
    weights[index] = entry.weight
    for (const id of entry.ids) sequence[seqCursor++] = id
    textCursor += entry.text.length
  })
  seqStart[prepared.length] = seqCursor
  textStart[prepared.length] = textCursor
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

/**
 * Read-only view over an encoded dictionary. Typed arrays alias the input
 * buffer; only the syllable table and the entry text are materialized as
 * JavaScript strings.
 */
export class PinyinDictionary {
  readonly title: string
  readonly syllables: readonly string[]
  readonly entryCount: number
  private readonly syllableIds: Map<string, number>
  private readonly seqStart: Uint32Array
  private readonly textStart: Uint32Array
  private readonly weights: Uint32Array
  private readonly sequence: Uint16Array
  private readonly text: string

  private constructor(buffer: ArrayBuffer, byteOffset: number, byteLength: number) {
    if (byteLength < HEADER_BYTES) throw new Error("Pinyin dictionary is truncated")
    const bytes = new Uint8Array(buffer, byteOffset, byteLength)
    const view = new DataView(buffer, byteOffset, byteLength)
    const decoder = new TextDecoder("utf-8", { fatal: true })
    if (decoder.decode(bytes.subarray(0, 4)) !== PINYIN_DICT_MAGIC) throw new Error("Not a pinyin dictionary (bad magic)")
    const version = view.getUint32(4, true)
    if (version !== PINYIN_DICT_FORMAT_VERSION) throw new Error(`Unsupported pinyin dictionary format version ${version}`)
    const entryCount = view.getUint32(8, true)
    const syllableCount = view.getUint32(12, true)
    const seqLength = view.getUint32(16, true)
    const textUnits = view.getUint32(20, true)
    const titleBytes = view.getUint32(24, true)
    const tableBytes = view.getUint32(28, true)
    const textBytes = view.getUint32(32, true)

    const titleOffset = HEADER_BYTES
    const tableOffset = titleOffset + pad4(titleBytes)
    const seqStartOffset = tableOffset + pad4(tableBytes)
    const textStartOffset = seqStartOffset + (entryCount + 1) * 4
    const weightsOffset = textStartOffset + (entryCount + 1) * 4
    const seqOffset = weightsOffset + entryCount * 4
    const textOffset = seqOffset + pad4(seqLength * 2)
    const total = textOffset + pad4(textBytes)
    if (total > byteLength) throw new Error("Pinyin dictionary is truncated")

    this.title = decoder.decode(bytes.subarray(titleOffset, titleOffset + titleBytes))
    const table = decoder.decode(bytes.subarray(tableOffset, tableOffset + tableBytes))
    this.syllables = tableBytes === 0 ? [] : table.split("\n")
    if (this.syllables.length !== syllableCount) throw new Error("Pinyin dictionary syllable table is inconsistent")
    this.syllableIds = new Map()
    this.syllables.forEach((syllable, id) => this.syllableIds.set(syllable, id))
    this.entryCount = entryCount
    this.seqStart = new Uint32Array(buffer, byteOffset + seqStartOffset, entryCount + 1)
    this.textStart = new Uint32Array(buffer, byteOffset + textStartOffset, entryCount + 1)
    this.weights = new Uint32Array(buffer, byteOffset + weightsOffset, entryCount)
    this.sequence = new Uint16Array(buffer, byteOffset + seqOffset, seqLength)
    this.text = decoder.decode(bytes.subarray(textOffset, textOffset + textBytes))
    if (this.text.length !== textUnits || this.seqStart[entryCount] !== seqLength || this.textStart[entryCount] !== textUnits) {
      throw new Error("Pinyin dictionary sections are inconsistent")
    }
  }

  static decode(input: ArrayBuffer | Uint8Array): PinyinDictionary {
    const aligned = toAlignedBuffer(input)
    return new PinyinDictionary(aligned.buffer, aligned.byteOffset, aligned.byteLength)
  }

  /** Id of a full syllable, or -1 when the dictionary never uses it. */
  syllableId(syllable: string): number {
    return this.syllableIds.get(syllable) ?? -1
  }

  /** Ids of every syllable starting with `prefix`, as a half-open range (names are sorted). */
  syllableIdsWithPrefix(prefix: string): EntryRange {
    const names = this.syllables
    let low = 0
    let high = names.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (names[middle] < prefix) low = middle + 1
      else high = middle
    }
    let end = low
    while (end < names.length && names[end].startsWith(prefix)) end += 1
    return [low, end]
  }

  syllableCount(index: number): number {
    return this.seqStart[index + 1] - this.seqStart[index]
  }

  /** Syllable ids of an entry as a view into the shared sequence array. */
  syllableIdsOf(index: number): Uint16Array {
    return this.sequence.subarray(this.seqStart[index], this.seqStart[index + 1])
  }

  /** Syllable id at `position` of an entry, or -1 past its end. Allocation-free alternative to `syllableIdsOf`. */
  syllableIdAt(index: number, position: number): number {
    const from = this.seqStart[index]
    return from + position < this.seqStart[index + 1] ? this.sequence[from + position] : -1
  }

  textOf(index: number): string {
    return this.text.slice(this.textStart[index], this.textStart[index + 1])
  }

  weightOf(index: number): number {
    return this.weights[index]
  }

  entry(index: number): PinyinDictEntry {
    if (index < 0 || index >= this.entryCount) throw new RangeError(`Pinyin entry ${index} is out of range`)
    const ids = this.syllableIdsOf(index)
    const syllables = new Array<string>(ids.length)
    for (let position = 0; position < ids.length; position += 1) syllables[position] = this.syllables[ids[position]]
    return { syllables, text: this.textOf(index), weight: this.weightOf(index) }
  }

  /**
   * Entries whose syllable sequence equals `ids`, sorted by descending weight.
   * Returns an empty range when nothing matches.
   */
  exactRange(ids: ArrayLike<number>): EntryRange {
    const start = this.lowerBound(ids, false)
    const end = this.upperBound(ids, false)
    return [start, end]
  }

  /** Entries whose syllable sequence starts with `ids` (including equal sequences). */
  prefixRange(ids: ArrayLike<number>): EntryRange {
    const start = this.lowerBound(ids, true)
    const end = this.upperBound(ids, true)
    return [start, end]
  }

  /** Convenience: resolve syllable names and return exact matches in candidate order. */
  lookup(syllables: readonly string[]): PinyinDictEntry[] {
    const ids = new Array<number>(syllables.length)
    for (let position = 0; position < syllables.length; position += 1) {
      const id = this.syllableId(syllables[position])
      if (id < 0) return []
      ids[position] = id
    }
    const [start, end] = this.exactRange(ids)
    const output: PinyinDictEntry[] = []
    for (let index = start; index < end; index += 1) output.push(this.entry(index))
    return output
  }

  /** <0 when entry sorts before ids, 0 when equal (or a prefix match in prefix mode), >0 after. */
  private compare(index: number, ids: ArrayLike<number>, prefix: boolean): number {
    const from = this.seqStart[index]
    const entryLength = this.seqStart[index + 1] - from
    const shared = Math.min(entryLength, ids.length)
    for (let position = 0; position < shared; position += 1) {
      const difference = this.sequence[from + position] - ids[position]
      if (difference !== 0) return difference
    }
    if (prefix) return entryLength < ids.length ? -1 : 0
    return entryLength - ids.length
  }

  private lowerBound(ids: ArrayLike<number>, prefix: boolean): number {
    let low = 0
    let high = this.entryCount
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.compare(middle, ids, prefix) < 0) low = middle + 1
      else high = middle
    }
    return low
  }

  private upperBound(ids: ArrayLike<number>, prefix: boolean): number {
    let low = 0
    let high = this.entryCount
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.compare(middle, ids, prefix) <= 0) low = middle + 1
      else high = middle
    }
    return low
  }
}
