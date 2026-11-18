// @ts-nocheck
import { PinyinBigram } from "./pinyin-bigram"
import type { PinyinDictionary } from "./pinyin-dict"
import type { FuzzyRuleId } from "./pinyin-fuzzy"
import {
  createChildState,
  createRootState,
  DEFAULT_MAX_EXPANSIONS,
  forEachChild,
  FUZZY_WEIGHT_FACTOR,
  pathOf,
  type SearchState,
} from "./pinyin-lookup"
import { type PinyinSegment, type PinyinSyllableInventory, segmentsAt } from "./pinyin-segment"

/** Score penalty (natural log units) for every initial-only / partial segment that is not a fuzzy one. */
export const LOOSE_PENALTY = 1.0
const DEFAULT_BEAM_WIDTH = 64
const DEFAULT_TOP_K = 3

export interface SentenceWord {
  entry: number
  /** Buffer index where the word starts. */
  start: number
  /** Next unconsumed buffer index, including a consumed `'` separator. */
  end: number
}

export interface SentenceHypothesis {
  words: SentenceWord[]
  /** Sum of the unigram word scores (natural log; higher is better). */
  score: number
  text: string
  /**
   * One string per word: the typed syllable slices of that word joined by `'`
   * (for example ["ni'hao", "shi'jie"]), so the preedit can render word boundaries.
   */
  pathSegments: string[]
}

export interface SentenceSearchOptions {
  /** Open states kept per buffer position; default 64. */
  beamWidth?: number
  /** Hypotheses kept per position and returned; default 3. */
  topK?: number
  maxExpansions?: number
  /** Hypotheses kept per buffer position while searching (the best `topK` are returned); default `topK`. */
  positionTopK?: number
  /**
   * Homophone entries (heaviest first) tried per closing trie state; default `topK` without a bigram
   * and `BIGRAM_ENTRIES_PER_STATE` with one, because the right homophone is often not among the
   * heaviest few (held-out accuracy 44.5% at 3 entries, 51.8% at 10).
   */
  entriesPerState?: number
  /**
   * Word-bigram model. Each word is scored with `logTransition(previous word, word, unigram)` instead of
   * its unigram log probability; words the model does not know keep their unigram score.
   */
  bigram?: PinyinBigram
  /**
   * Unigram probability handed to the model for the sentence-end transition, charged once when the
   * hypothesis covers the whole buffer and its last word is known to the model. 0 (the default,
   * `DEFAULT_BIGRAM_END_PROBABILITY`) disables the end term. It is off because the composition buffer is usually a
   * fragment, not a finished sentence: with the end term on, a last word that often ends sentences wins over the
   * intended one (nihaoshijie -> 你好时节, womenyiqiqu -> 我们一起区 on the rime-ice model), and held-out
   * accuracy on complete sentences does not move (51.8% with 0.001, 51.5% off). A value like 0.001 is a
   * sensible choice for hosts that only compose complete sentences; the dictionary's own 1/(totalWeight+1)
   * would charge about -20 nats to every last word never seen before a sentence end.
   */
  bigramEndProbability?: number
}

/** Default homophone entries tried per state when a bigram is set. */
export const BIGRAM_ENTRIES_PER_STATE = 10

/** Default unigram back-off probability of the sentence end; 0 means no end term (see `SentenceSearchOptions.bigramEndProbability`). */
export const DEFAULT_BIGRAM_END_PROBABILITY = 0

const bigramIdCaches = new WeakMap<PinyinBigram, WeakMap<PinyinDictionary, Int32Array>>()

/** Per (model, dictionary) memo of dictionary entry -> model word id; -2 marks "not computed yet". */
function bigramIdCache(bigram: PinyinBigram, dictionary: PinyinDictionary): Int32Array {
  let byDictionary = bigramIdCaches.get(bigram)
  if (!byDictionary) {
    byDictionary = new WeakMap()
    bigramIdCaches.set(bigram, byDictionary)
  }
  let cache = byDictionary.get(dictionary)
  if (!cache) {
    cache = new Int32Array(dictionary.entryCount).fill(-2)
    byDictionary.set(dictionary, cache)
  }
  return cache
}

interface Node {
  prev: Node | null
  /** Bigram id of the last word: `<s>` for the empty hypothesis, -1 when the model does not know the word. */
  lastId: number
  entry: number
  start: number
  end: number
  state: SearchState | null
  score: number
  text: string
}

interface OpenState {
  state: SearchState
  wordStart: number
  rank: number
}

/** Unigram score of one word: log probability, minus the fuzzy and loose-spelling penalties. */
export function wordScore(dictionary: PinyinDictionary, totalWeight: number, entry: number, state: SearchState): number {
  return (
    Math.log(dictionary.weightOf(entry) + 1) -
    Math.log(totalWeight + 1) +
    Math.log(FUZZY_WEIGHT_FACTOR) * state.fuzzySegments -
    LOOSE_PENALTY * (state.looseSegments - state.fuzzySegments)
  )
}

/** The fuzzy and loose-spelling penalties of a word (zero for an exact spelling). */
export function wordPenalty(state: SearchState): number {
  return Math.log(FUZZY_WEIGHT_FACTOR) * state.fuzzySegments - LOOSE_PENALTY * (state.looseSegments - state.fuzzySegments)
}

/**
 * Offers a node to a bounded list of the `keep` best nodes with distinct texts, best first. Equivalent to
 * sorting everything by score (stable) and keeping the first `keep` distinct texts, without building
 * the text or the node of a candidate that cannot make the list.
 */
function offer(list: Node[], keep: number, prev: Node, word: string, lastId: number, entry: number, start: number, end: number, state: SearchState, score: number) {
  const last = list.length - 1
  if (list.length >= keep && score <= list[last].score) return
  const text = prev.text + word
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].text !== text) continue
    if (score <= list[index].score) return
    list.splice(index, 1)
    break
  }
  let at = 0
  while (at < list.length && list[at].score >= score) at += 1
  list.splice(at, 0, { prev, lastId, entry, start, end, state, score, text })
  if (list.length > keep) list.pop()
}

/**
 * Whole-sentence search: a forward dynamic programme over buffer positions. `closed[p]` holds
 * the best hypotheses whose last word ends at `p`; a word starts wherever `closed` is non-empty.
 * Words are walked with the same implicit trie as `searchCandidates`, with a beam per position.
 */
export function searchSentences(
  dictionary: PinyinDictionary,
  inventory: PinyinSyllableInventory,
  buffer: string,
  rules: readonly FuzzyRuleId[] = [],
  options: SentenceSearchOptions = {},
): { hypotheses: SentenceHypothesis[]; expansions: number } {
  const beamWidth = Math.max(1, Math.floor(options.beamWidth ?? DEFAULT_BEAM_WIDTH))
  const topK = Math.max(1, Math.floor(options.topK ?? DEFAULT_TOP_K))
  const keepPerPosition = Math.max(topK, Math.floor(options.positionTopK ?? topK))
  const entriesPerState = Math.max(1, Math.floor(options.entriesPerState ?? (options.bigram ? Math.max(topK, BIGRAM_ENTRIES_PER_STATE) : topK)))
  const maxExpansions = options.maxExpansions ?? DEFAULT_MAX_EXPANSIONS
  const length = buffer.length
  if (!length || dictionary.entryCount === 0) return { hypotheses: [], expansions: 0 }

  const totalWeight = inventory.totalWeight
  const bigram = options.bigram
  const idCache = bigram ? bigramIdCache(bigram, dictionary) : null
  const endProbability = options.bigramEndProbability ?? DEFAULT_BIGRAM_END_PROBABILITY
  const closed: Node[][] = Array.from({ length: length + 1 }, () => [])
  closed[0] = [{ prev: null, lastId: 0, entry: -1, start: 0, end: 0, state: null, score: 0, text: "" }]
  const open: OpenState[][] = Array.from({ length: length + 1 }, () => [])
  const segmentCache = new Map<number, PinyinSegment[]>()
  let expansions = 0
  let exhausted = false

  const expand = (state: SearchState, wordStart: number, base: number) => {
    if (state.position >= length) return
    let segments = segmentCache.get(state.position)
    if (!segments) {
      segments = segmentsAt(inventory, buffer, state.position, rules)
      segmentCache.set(state.position, segments)
    }
    for (const segment of segments) {
      forEachChild(dictionary, state.exactEnd, state.hi, state.depth, segment.ids[0], segment.ids[1], (_id, start, end) => {
        if (expansions >= maxExpansions) {
          exhausted = true
          return false
        }
        expansions += 1
        const child = createChildState(dictionary, state, segment, start, end)
        open[child.position].push({ state: child, wordStart, rank: base + Math.log(dictionary.weightOf(start) + 1) })
        return true
      })
      if (exhausted) return
    }
  }

  for (let position = 0; position <= length; position += 1) {
    // Beam: only the best open states at this position survive; they close words and expand further.
    const states = open[position]
    if (states.length > beamWidth) {
      states.sort((a, b) => b.rank - a.rank)
      states.length = beamWidth
    }
    const arrived: Node[] = []
    for (const { state, wordStart } of states) {
      if (state.exactEnd <= state.lo) continue
      const stop = Math.min(state.exactEnd, state.lo + entriesPerState)
      for (let entry = state.lo; entry < stop; entry += 1) {
        const text = dictionary.textOf(entry)
        if (!bigram) {
          const gain = wordScore(dictionary, totalWeight, entry, state)
          for (const prev of closed[wordStart]) {
            offer(arrived, keepPerPosition, prev, text, -1, entry, wordStart, position, state, prev.score + gain)
          }
          continue
        }
        let id = (idCache as Int32Array)[entry]
        if (id === -2) {
          id = bigram.wordId(text)
          ;(idCache as Int32Array)[entry] = id
        }
        const penalty = wordPenalty(state)
        const unigram = (dictionary.weightOf(entry) + 1) / (totalWeight + 1)
        // A word unknown to the model keeps its plain unigram score; it is never punished beyond that.
        const unigramGain = id < 0 ? Math.log(unigram) + penalty : 0
        // The sentence end is only charged when the whole buffer is covered and the last word is known.
        const endGain = id >= 0 && position === length && endProbability > 0 ? bigram.logTransition(id, PinyinBigram.END, endProbability) : 0
        for (const prev of closed[wordStart]) {
          const gain = id < 0 ? unigramGain : bigram.logTransition(prev.lastId, id, unigram) + penalty + endGain
          offer(arrived, keepPerPosition, prev, text, id, entry, wordStart, position, state, prev.score + gain)
        }
      }
    }
    closed[position] = position === 0 ? closed[0] : arrived
    if (position >= length || exhausted) continue

    for (const { state, wordStart } of states) expand(state, wordStart, bestScore(closed[wordStart]))
    if (!exhausted && closed[position].length > 0 && buffer[position] !== "'") {
      expand(createRootState(dictionary, position), position, closed[position][0].score)
    }
  }

  const hypotheses = closed[length].slice(0, topK).map((node) => {
    const words: SentenceWord[] = []
    const pathSegments: string[] = []
    for (let current: Node | null = node; current?.state; current = current.prev) {
      words.push({ entry: current.entry, start: current.start, end: current.end })
      pathSegments.push(pathOf(buffer, current.state).join("'"))
    }
    words.reverse()
    pathSegments.reverse()
    return { words, score: node.score, text: node.text, pathSegments }
  })
  return { hypotheses, expansions }
}

function bestScore(nodes: readonly Node[]): number {
  return nodes.length > 0 ? nodes[0].score : 0
}
