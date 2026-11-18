// @ts-nocheck
export const FUZZY_RULE_IDS = ["z-zh", "c-ch", "s-sh", "n-l", "f-h", "r-l", "an-ang", "en-eng", "in-ing"] as const
export type FuzzyRuleId = (typeof FUZZY_RULE_IDS)[number]

export const FUZZY_PRESETS = {
  off: [],
  common: ["z-zh", "c-ch", "s-sh", "n-l", "an-ang", "en-eng", "in-ing"],
  all: [...FUZZY_RULE_IDS],
} as const

const INITIAL_RULES: Partial<Record<FuzzyRuleId, readonly [string, string]>> = {
  "z-zh": ["z", "zh"],
  "c-ch": ["c", "ch"],
  "s-sh": ["s", "sh"],
  "n-l": ["n", "l"],
  "f-h": ["f", "h"],
  "r-l": ["r", "l"],
}
const CONSONANTS = "bpmfdtnlgkhjqxrzcsyw"
const RULE_SET: ReadonlySet<string> = new Set(FUZZY_RULE_IDS)

/** Accepts a preset name, a comma-separated string, or an array; unknown ids are dropped; returns a sorted, deduped array. */
export function parseFuzzyRules(value: unknown): FuzzyRuleId[] {
  const tokens: string[] = []
  const add = (item: unknown) => {
    if (typeof item === "string") tokens.push(...item.split(/[\s,]+/))
  }
  if (Array.isArray(value)) value.forEach(add)
  else add(value)
  const found = new Set<FuzzyRuleId>()
  for (const raw of tokens) {
    const token = raw.trim().toLowerCase()
    if (Object.prototype.hasOwnProperty.call(FUZZY_PRESETS, token)) {
      for (const id of FUZZY_PRESETS[token as keyof typeof FUZZY_PRESETS]) found.add(id)
    } else if (RULE_SET.has(token)) found.add(token as FuzzyRuleId)
  }
  return [...found].sort()
}

/** Syllable -> {initial, final}; initial is "zh"/"ch"/"sh" or one consonant letter or "" (for a/o/e/ai/... syllables). */
export function splitSyllable(syllable: string): { initial: string; final: string } {
  const head = syllable.slice(0, 2)
  const length = head === "zh" || head === "ch" || head === "sh" ? 2 : syllable.length > 0 && CONSONANTS.includes(syllable.charAt(0)) ? 1 : 0
  return { initial: syllable.slice(0, length), final: syllable.slice(length) }
}

/** Initials an initial can be swapped to by one enabled rule (excluding itself). */
export function fuzzyInitials(initial: string, rules: readonly FuzzyRuleId[]): string[] {
  const output: string[] = []
  if (!initial) return output
  for (const rule of rules) {
    const pair = INITIAL_RULES[rule]
    if (!pair) continue
    const other = initial === pair[0] ? pair[1] : initial === pair[1] ? pair[0] : null
    if (other && !output.includes(other)) output.push(other)
  }
  return output
}

function fuzzyFinals(final: string, rules: readonly FuzzyRuleId[]): string[] {
  const output: string[] = []
  const add = (value: string) => {
    if (value !== final && !output.includes(value)) output.push(value)
  }
  for (const rule of rules) {
    if (rule === "an-ang") {
      if (final.endsWith("ang")) add(final.slice(0, -1))
      else if (final.endsWith("an")) add(`${final}g`)
    } else if (rule === "en-eng") {
      if (final === "en") add("eng")
      else if (final === "eng") add("en")
    } else if (rule === "in-ing") {
      if (final === "in") add("ing")
      else if (final === "ing") add("in")
    }
  }
  return output
}

/** All fuzzy spellings of a syllable under the enabled rules (excluding itself), deduped. */
export function fuzzyVariants(syllable: string, rules: readonly FuzzyRuleId[]): string[] {
  if (rules.length === 0 || !syllable) return []
  const { initial, final } = splitSyllable(syllable)
  const initials = [initial, ...fuzzyInitials(initial, rules)]
  const finals = [final, ...fuzzyFinals(final, rules)]
  const output: string[] = []
  for (const i of initials) {
    for (const f of finals) {
      const variant = i + f
      if (variant !== syllable && !output.includes(variant)) output.push(variant)
    }
  }
  return output
}
