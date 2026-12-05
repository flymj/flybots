/** Search requests are read-only hints. Only a candidate returned for the selected account can be bound. */
export interface DutySearchTerm { query: string; profileHint?: string }
export interface DutySearch extends DutySearchTerm { queries?: string[]; targets?: DutySearchTerm[] }

/** The qualifier is a label to resolve against this engine, never a CLI selector. */
function scope(term: string): { group: string; hint?: string | null } {
  const explicit = /^\[([^\[\]]{1,256})\]\s+(.+)$/u.exec(term)
  if (explicit && explicit[1]!.trim()) return { hint: explicit[1]!.trim(), group: explicit[2]!.trim() }
  // Quoted group names make an arbitrary organization qualifier unambiguous.
  const quoted = /^([^「」“”"\[\]、]{1,256}?)(?:上|里)?的\s*([「“"].+)$/u.exec(term)
  if (quoted) return {hint: quoted[1]!.trim() === "钉钉" ? null : quoted[1]!.trim(), group: quoted[2]!.trim()}
  const qualified = /^([^「」“”"\[\]、]{1,64}?钉(?:钉)?|钉钉)(?:上|里)?的\s*(.+)$/u.exec(term)
  if (qualified) {
    const label = qualified[1]!.trim()
    return { hint: label === "钉钉" ? null : label, group: qualified[2]!.trim() }
  }
  return { group: term }
}

function splitTerms(text: string): string[] {
  const parts: string[] = []
  const endOfQuote: Record<string,string> = { "「":"」", "“":"”", '"':'"', "[":"]" }
  let end = "", start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (end) { if (c === end) end = ""; continue }
    if (endOfQuote[c]) { end = endOfQuote[c]!; continue }
    if (c === "、" || (/[和与及]/u.test(c) && /(?:[」”"]|群)\s*$/u.test(text.slice(start,i)) &&
      /^\s*(?:[「“"\[]|[^「」“”"\[\]、和与及]{1,256}?(?:钉(?:钉)?(?:上|里)?的|(?:上|里)?的\s*[「“"]))/u.test(text.slice(i+1)))) {
      parts.push(text.slice(start,i)); start = i+1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function searchRequest(text: string, requireGroupSuffix: boolean): DutySearch | null {
  let hint: string | undefined
  const terms: DutySearchTerm[] = []
  const seen = new Set<string>()
  for (const raw of splitTerms(text)) {
    const part = scope(raw.trim())
    // A qualifier applies to subsequent names until another explicit organization (or generic 钉钉) is named.
    if (part.hint !== undefined) hint = part.hint ?? undefined
    const query = part.group.replace(/^(?:「([^「」]+)」|“([^“”]+)”|"([^"]+)")$/u, (_m,a,b,c) => a ?? b ?? c).trim()
    if (!query || query.length > 512 || (requireGroupSuffix && !query.endsWith("群"))) return null
    const key = JSON.stringify([query, hint])
    if (!seen.has(key)) { seen.add(key); terms.push({ query, ...(hint ? { profileHint: hint } : {}) }) }
  }
  const first = terms[0]
  if (!first) return null
  if (terms.length === 1) return first
  return terms.every(t => t.profileHint === first.profileHint)
    ? {...first, queries: terms.map(t => t.query)} : {...first, targets: terms}
}

export function dingTalkDutyRequest(input: string): DutySearch | null {
  const text = input.trim()
  if (/[\x00-\x1f\x7f-\x9f]/u.test(text)) return null
  const command = /^\/(?:值守|duty)(?:\s+(.+))?$/iu.exec(text)
  if (command) return command[1]?.trim() ? searchRequest(command[1].trim(), false) : {query:""}
  const request = text.replace(/^(?:请|麻烦)?\s*(?:帮我|替我)?\s*(?:你\s*)?/u, "").replace(/[。！!]$/u, "").trim()
  if (/[?？。！!，,；;\n]|不要|不想|别去|是否|能否|可以吗/u.test(request)) return null
  const group = /^(?:开始)?(?:值守|驻守|观察)\s*(.+)$/u.exec(request)?.[1]
    ?? /^(?:去|在)\s*(.+?)\s*(?:里|中)?(?:值守|驻群|(?:担任|担当|当)(?:数字员工|观察员|观察者))$/u.exec(request)?.[1]
  return group ? searchRequest(group, true) : null
}
