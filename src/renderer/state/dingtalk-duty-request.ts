/** Open a group picker for an explicit request in this Agent's own conversation.
 * The text is a search term only. The owner still chooses the actual DWS group. */
interface DutySearch { query: string; queries?: string[] }

function groupNames(text: string): string[] {
  // Keep “和” inside a group name intact. It is a separator only between quoted names.
  const parts = text.split(/、|(?<=」)\s*(?:和|与|及)\s*(?=「)|(?<=”)\s*(?:和|与|及)\s*(?=“)/u)
  return [...new Set(parts.map(s => s.trim().replace(/^(?:「([^「」]+)」|“([^“”]+)”|"([^"]+)")$/u,
    (_m, a, b, c) => a ?? b ?? c)))]
}
function result(queries: string[]): DutySearch | null {
  if (queries.some(q => !q || q.length > 512)) return null
  return queries.length === 1 ? { query: queries[0]! } : { query: queries[0]!, queries }
}
export function dingTalkDutyRequest(input: string): DutySearch | null {
  const text = input.trim()
  if (/[\x00-\x1f\x7f-\x9f]/u.test(text)) return null
  const command = /^\/(?:值守|duty)(?:\s+(.+))?$/iu.exec(text)
  if (command) {
    const query = (command[1] ?? "").trim()
    return query ? result(groupNames(query)) : { query: "" }
  }
  // Stay out of questions, negations, requests about someone else and compound instructions.
  const request = text.replace(/^(?:请|麻烦)?\s*(?:帮我|替我)?\s*(?:你\s*)?/u, "").replace(/[。！!]$/u, "").trim()
  if (/[?？。！!，,；;\n]|不要|不想|别去|是否|能否|可以吗/u.test(request)) return null
  const group = /^(?:开始)?(?:值守|驻守|观察)\s*(?:(?:平芯钉|钉钉)(?:上|里)?的?\s*)?(.+)$/u.exec(request)?.[1]
    ?? /^(?:去|在)\s*(?:(?:平芯钉|钉钉)(?:上|里)?的?\s*)?(.+?)\s*(?:里|中)?(?:值守|驻群|(?:担任|担当|当)(?:数字员工|观察员|观察者))$/u.exec(request)?.[1]
  if (!group) return null
  const names = groupNames(group)
  // A bare imperative to “observe …” is also common in ordinary analysis requests.
  return names.every(name => /群$/u.test(name)) ? result(names) : null
}
