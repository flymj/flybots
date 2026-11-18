// @ts-nocheck
import type { PinyinDictionary } from "./pinyin-dict"
import type { FuzzyRuleId } from "./pinyin-fuzzy"
import type { SentenceHypothesis } from "./pinyin-sentence"
import { type PinyinSegment, type PinyinSyllableInventory, segmentsAt } from "./pinyin-segment"

export const DEFAULT_MAX_EXPANSIONS = 20000
/** Exact entries kept per search state; entries are weight-sorted, so the head is what can reach the top. */
const EXACT_PER_STATE = 64
/** "Longer word" predictions kept per fully covering state. */
const EXTENSIONS_PER_STATE = 5
/** Each fuzzy segment on a path halves the candidate weight, so exact spellings win ties. */
export const FUZZY_WEIGHT_FACTOR = 0.5
const MAX_SCORED_CANDIDATES = 500

/** A node of the implicit trie over the sorted entry array. */
export interface SearchState {
  /** Buffer index of the next unconsumed character. */
  position: number
  /** Entries whose syllable ids start with this state's path, [lo, hi). */
  lo: number
  hi: number
  /** First entry in [lo, hi) that is longer than `depth`; [lo, exactEnd) are exact matches. */
  exactEnd: number
  depth: number
  /** Number of initial-only / partial segments on the path. */
  looseSegments: number
  /** Number of fuzzy-corrected segments on the path (also counted as loose). */
  fuzzySegments: number
  parent: SearchState | null
  segment: PinyinSegment | null
}

export interface RawCandidate {
  entry: number
  weight: number
  state: SearchState
  extension: boolean
}

export interface SmartPinyinCandidate {
  text: string
  /** Buffer characters (letters and apostrophes) removed when this candidate is committed. */
  consume: number
  /** Buffer slices of the path, for the segmented preedit. */
  pathSegments: string[]
  /** True for a whole-sentence candidate composed of two or more words. */
  sentence?: boolean
  /** Dictionary syllables of the candidate joined by a space ("ni hao"); a sentence joins all its words'. */
  key?: string
  /** For a sentence: each word with its own syllable key. */
  parts?: Array<{ text: string; key: string }>
  /** True for a user-created word injected from the learning store. */
  user?: boolean
}

/**
 * Ranking hook for user-frequency learning (P4). Returns an additive natural-log adjustment for a
 * candidate: the effective weight is multiplied by `exp(adjust)` and a sentence score gets `adjust` added.
 * `syllableKey` is the candidate's dictionary syllables joined by a space, for example "ni hao"
 * (a sentence joins all its words' syllables: "ni hao shi jie"). The default is no adjustment.
 */
export type ScoreAdjust = (text: string, syllableKey: string) => number

export interface RankOptions {
  /** Sentence hypotheses from `searchSentences`; used only when the best one has two or more words. */
  sentences?: readonly SentenceHypothesis[]
  scoreAdjust?: ScoreAdjust
}

export interface SearchResult {
  raw: RawCandidate[]
  expansions: number
}

/** First index in [from, to) whose syllable id at `depth` is >= target. */
function lowerBoundId(dictionary: PinyinDictionary, from: number, to: number, depth: number, target: number): number {
  let low = from
  let high = to
  while (low < high) {
    const middle = (low + high) >> 1
    if (dictionary.syllableIdAt(middle, depth) < target) low = middle + 1
    else high = middle
  }
  return low
}

/** First index in (k, to] whose id at `depth` differs from `id`, by galloping then bisecting. */
function endOfId(dictionary: PinyinDictionary, k: number, to: number, depth: number, id: number): number {
  let step = 1
  let low = k + 1
  let high = low
  while (high < to && dictionary.syllableIdAt(high, depth) === id) {
    low = high + 1
    high = Math.min(to, high + step)
    step *= 2
  }
  high = Math.min(high, to)
  while (low < high) {
    const middle = (low + high) >> 1
    if (dictionary.syllableIdAt(middle, depth) === id) low = middle + 1
    else high = middle
  }
  return low
}

/** First index in [lo, hi) whose entry is longer than `length` syllables (exact matches sort first). */
export function exactEndOf(dictionary: PinyinDictionary, lo: number, hi: number, length: number): number {
  let low = lo
  let high = hi
  while (low < high) {
    const middle = (low + high) >> 1
    if (dictionary.syllableCount(middle) <= length) low = middle + 1
    else high = middle
  }
  return low
}

/** Calls `visit(childId, k, end)` for every distinct syllable id in [from, hi) at `depth` that lies in [idLow, idHigh). */
export function forEachChild(
  dictionary: PinyinDictionary,
  from: number,
  hi: number,
  depth: number,
  idLow: number,
  idHigh: number,
  visit: (id: number, start: number, end: number) => boolean,
) {
  let k = lowerBoundId(dictionary, from, hi, depth, idLow)
  while (k < hi) {
    const id = dictionary.syllableIdAt(k, depth)
    if (id >= idHigh) return
    const end = endOfId(dictionary, k, hi, depth, id)
    if (!visit(id, k, end)) return
    k = end
  }
}

/** Trie root for a word starting at buffer index `position`. */
export function createRootState(dictionary: PinyinDictionary, position: number): SearchState {
  return {
    position,
    lo: 0,
    hi: dictionary.entryCount,
    exactEnd: 0,
    depth: 0,
    looseSegments: 0,
    fuzzySegments: 0,
    parent: null,
    segment: null,
  }
}

/** Child of `state` along `segment` for the entries [start, end) that share the next syllable id. */
export function createChildState(dictionary: PinyinDictionary, state: SearchState, segment: PinyinSegment, start: number, end: number): SearchState {
  const depth = state.depth + 1
  return {
    position: segment.next,
    lo: start,
    hi: end,
    exactEnd: exactEndOf(dictionary, start, end, depth),
    depth,
    looseSegments: state.looseSegments + (segment.kind === "full" ? 0 : 1),
    fuzzySegments: state.fuzzySegments + (segment.kind === "fuzzy" ? 1 : 0),
    parent: state,
    segment,
  }
}

/**
 * Breadth-first expansion of the dictionary trie along every allowed segmentation of the buffer.
 * Raw candidates are exact entries of every reachable state (any buffer position, for fallback
 * coverage) plus "longer word" extensions for states that cover the whole buffer. Ranking is
 * deliberately separate: see `scoreCandidates`.
 */
export function searchCandidates(
  dictionary: PinyinDictionary,
  inventory: PinyinSyllableInventory,
  buffer: string,
  maxExpansions: number,
  rules: readonly FuzzyRuleId[] = [],
): SearchResult {
  const raw: RawCandidate[] = []
  if (!buffer || dictionary.entryCount === 0) return { raw, expansions: 0 }

  const segmentCache = new Map<number, PinyinSegment[]>()
  const segmentsFor = (position: number) => {
    let segments = segmentCache.get(position)
    if (!segments) {
      segments = segmentsAt(inventory, buffer, position, rules)
      segmentCache.set(position, segments)
    }
    return segments
  }

  const root = createRootState(dictionary, 0)
  const queue: SearchState[] = [root]
  let expansions = 0
  let exhausted = false

  for (let head = 0; head < queue.length && !exhausted; head += 1) {
    const state = queue[head]
    if (state.position >= buffer.length) continue
    for (const segment of segmentsFor(state.position)) {
      forEachChild(dictionary, state.exactEnd, state.hi, state.depth, segment.ids[0], segment.ids[1], (_id, start, end) => {
        if (expansions >= maxExpansions) {
          exhausted = true
          return false
        }
        expansions += 1
        const child = createChildState(dictionary, state, segment, start, end)
        queue.push(child)
        collect(dictionary, child, buffer.length, raw)
        return true
      })
      if (exhausted) break
    }
  }
  return { raw, expansions }
}

function collect(dictionary: PinyinDictionary, state: SearchState, bufferLength: number, raw: RawCandidate[]) {
  const exactStop = Math.min(state.exactEnd, state.lo + EXACT_PER_STATE)
  for (let entry = state.lo; entry < exactStop; entry += 1) {
    raw.push({ entry, weight: dictionary.weightOf(entry), state, extension: false })
  }
  if (state.position < bufferLength || state.exactEnd >= state.hi) return
  // Each child of a covering state starts with its exact (depth + 1) entries when it has any.
  const extensions: RawCandidate[] = []
  forEachChild(dictionary, state.exactEnd, state.hi, state.depth, 0, Number.MAX_SAFE_INTEGER, (_id, start, end) => {
    if (dictionary.syllableCount(start) !== state.depth + 1) return true
    const stop = Math.min(end, start + EXTENSIONS_PER_STATE)
    for (let entry = start; entry < stop && dictionary.syllableCount(entry) === state.depth + 1; entry += 1) {
      extensions.push({ entry, weight: dictionary.weightOf(entry), state, extension: true })
    }
    return true
  })
  extensions.sort((a, b) => b.weight - a.weight)
  for (let index = 0; index < Math.min(EXTENSIONS_PER_STATE, extensions.length); index += 1) raw.push(extensions[index])
}

export function pathOf(buffer: string, state: SearchState): string[] {
  const path: string[] = []
  for (let node: SearchState | null = state; node?.segment; node = node.parent) {
    path.push(buffer.slice(node.segment.start, node.segment.end))
  }
  return path.reverse()
}

export function syllableKeyOf(dictionary: PinyinDictionary, entry: number): string {
  const ids = dictionary.syllableIdsOf(entry)
  let key = ""
  for (let index = 0; index < ids.length; index += 1) key += (index > 0 ? " " : "") + dictionary.syllables[ids[index]]
  return key
}

/**
 * Candidate order per keystroke:
 * 1. whole-sentence hypotheses (only when the best one has two or more words), best first, skipping texts
 *    that a dictionary word already provides;
 * 2. `rankWords`: full-coverage words incl. extensions, then shorter coverage by effective weight.
 * The `scoreAdjust` hook is the single place a user-frequency boost enters both stages.
 */
export function scoreCandidates(
  dictionary: PinyinDictionary,
  buffer: string,
  raw: readonly RawCandidate[],
  options: RankOptions = {},
): SmartPinyinCandidate[] {
  const words = rankWords(dictionary, buffer, raw, options.scoreAdjust)
  const sentences = options.sentences
  if (!sentences || sentences.length === 0 || sentences[0].words.length < 2) return words
  const adjust = options.scoreAdjust
  const scored = sentences
    .filter((hypothesis) => hypothesis.words.length >= 2)
    .map((hypothesis) => {
      let boost = 0
      if (adjust) boost = adjust(hypothesis.text, hypothesis.words.map((word) => syllableKeyOf(dictionary, word.entry)).join(" "))
      return { hypothesis, score: hypothesis.score + boost }
    })
    .sort((a, b) => b.score - a.score)
  const wordTexts = new Set(words.map((candidate) => candidate.text))
  const output: SmartPinyinCandidate[] = []
  for (const { hypothesis } of scored) {
    if (wordTexts.has(hypothesis.text)) continue
    const parts = hypothesis.words.map((word) => ({ text: dictionary.textOf(word.entry), key: syllableKeyOf(dictionary, word.entry) }))
    output.push({
      text: hypothesis.text,
      consume: buffer.length,
      pathSegments: hypothesis.pathSegments,
      sentence: true,
      key: parts.map((part) => part.key).join(" "),
      parts,
    })
  }
  return output.concat(words)
}

/**
 * P1/P2 word ranking: group by consumed buffer length (full coverage first); inside a group exact matches
 * by effective weight (weight halved per fuzzy segment) (fewer loose segments wins ties) before extensions; first occurrence of a text wins.
 */
export function rankWords(dictionary: PinyinDictionary, buffer: string, raw: readonly RawCandidate[], scoreAdjust?: ScoreAdjust): SmartPinyinCandidate[] {
  const effective = new Map<RawCandidate, number>()
  for (const candidate of raw) {
    let value = candidate.weight * FUZZY_WEIGHT_FACTOR ** candidate.state.fuzzySegments
    if (scoreAdjust) value *= Math.exp(scoreAdjust(dictionary.textOf(candidate.entry), syllableKeyOf(dictionary, candidate.entry)))
    effective.set(candidate, value)
  }
  const sorted = raw.slice().sort(
    (a, b) =>
      b.state.position - a.state.position ||
      Number(a.extension) - Number(b.extension) ||
      (effective.get(b) as number) - (effective.get(a) as number) ||
      a.state.looseSegments - b.state.looseSegments ||
      a.entry - b.entry,
  )
  const seen = new Set<string>()
  const output: SmartPinyinCandidate[] = []
  const paths = new Map<SearchState, string[]>()
  for (const candidate of sorted) {
    const text = dictionary.textOf(candidate.entry)
    if (seen.has(text)) continue
    seen.add(text)
    let pathSegments = paths.get(candidate.state)
    if (!pathSegments) {
      pathSegments = pathOf(buffer, candidate.state)
      paths.set(candidate.state, pathSegments)
    }
    output.push({ text, consume: candidate.state.position, pathSegments, key: syllableKeyOf(dictionary, candidate.entry) })
    if (output.length >= MAX_SCORED_CANDIDATES) break
  }
  return output
}
