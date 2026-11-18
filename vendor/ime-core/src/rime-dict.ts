// @ts-nocheck
import type { PinyinDictEntryInput } from "./pinyin-dict"

export interface ParseRimeDictionaryOptions {
  /** Weight used when the third column is absent or empty. Default 0. */
  defaultWeight?: number
}

export interface RimeDictionaryParseResult {
  entries: PinyinDictEntryInput[]
  /** YAML header fields `name:` and `version:` when present (strings, quotes stripped). */
  name?: string
  version?: string
  skipped: { malformed: number; invalidCode: number; invalidWeight: number }
}

const CODE_PATTERN = /^[a-z]+( [a-z]+)*$/
const WEIGHT_PATTERN = /^[0-9]+$/

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    if ((first === '"' || first === "'") && trimmed[trimmed.length - 1] === first) return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Parse the text of a Rime `*.dict.yaml` file. Only lines after the `...`
 * header terminator are entries (`text<TAB>code[<TAB>weight]`). Duplicates are
 * kept; the binary encoder collapses them.
 */
export function parseRimeDictionary(text: string, options: ParseRimeDictionaryOptions = {}): RimeDictionaryParseResult {
  const defaultWeight = options.defaultWeight ?? 0
  const result: RimeDictionaryParseResult = {
    entries: [],
    skipped: { malformed: 0, invalidCode: 0, invalidWeight: 0 },
  }
  const { entries, skipped } = result
  const length = text.length
  let inEntries = false
  let position = 0
  while (position < length) {
    let lineEnd = text.indexOf("\n", position)
    if (lineEnd < 0) lineEnd = length
    let end = lineEnd
    if (end > position && text.charCodeAt(end - 1) === 13) end -= 1
    const start = position
    position = lineEnd + 1
    if (end === start) continue

    if (!inEntries) {
      const line = text.slice(start, end)
      const trimmed = line.trim()
      if (trimmed === "...") {
        inEntries = true
        continue
      }
      const colon = line.indexOf(":")
      if (colon > 0 && line.charCodeAt(0) !== 32 && line.charCodeAt(0) !== 35) {
        const key = line.slice(0, colon).trim()
        if (key === "name") result.name = unquote(line.slice(colon + 1))
        else if (key === "version") result.version = unquote(line.slice(colon + 1))
      }
      continue
    }

    if (text.charCodeAt(start) === 35) continue
    const firstTab = text.indexOf("\t", start)
    if (firstTab < 0 || firstTab >= end) {
      if (text.slice(start, end).trim() !== "") skipped.malformed += 1
      continue
    }
    const entryText = text.slice(start, firstTab)
    let secondTab = text.indexOf("\t", firstTab + 1)
    if (secondTab < 0 || secondTab > end) secondTab = end
    const code = text.slice(firstTab + 1, secondTab).trim()
    if (!entryText || code === "") {
      skipped.malformed += 1
      continue
    }
    if (!CODE_PATTERN.test(code)) {
      skipped.invalidCode += 1
      continue
    }
    let weight = defaultWeight
    if (secondTab < end) {
      let weightEnd = text.indexOf("\t", secondTab + 1)
      if (weightEnd < 0 || weightEnd > end) weightEnd = end
      const rawWeight = text.slice(secondTab + 1, weightEnd).trim()
      if (rawWeight !== "") {
        if (!WEIGHT_PATTERN.test(rawWeight) || !Number.isSafeInteger(Number(rawWeight))) {
          skipped.invalidWeight += 1
          continue
        }
        weight = Number(rawWeight)
      }
    }
    entries.push({ syllables: code.split(" "), text: entryText, weight })
  }
  return result
}
