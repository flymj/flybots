// The `@` mention picker of a group's composer, as pure functions: where a mention is being typed, which Agents match, what accepting one
// does to the text, and which Agents a finished text addresses. An Agent is mentioned by its exact handle (the engine's rule: `@` + the
// handle, followed by a delimiter), and handles may contain spaces ("Code Reviewer"), so the query is everything typed after the `@`.
import { GROUP_EVERYONE_TOKENS, type GroupDetailView, type GroupMemberView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"

export type AgentMember = Extract<GroupMemberView, { kind: "agent" }>
export const agentMembers = (detail: Pick<GroupDetailView, "members"> | undefined): AgentMember[] => (detail?.members ?? []).filter((member): member is AgentMember => member.kind === "agent")

export const MENTION_LIMIT = 8
const MAX_QUERY = 64
/** What may NOT stand right before an `@` for it to start a mention (an e-mail address, a path, a word): the engine's own rule. Chinese text has no spaces, so a character of any other kind is fine. */
const WORD_BEFORE = /[A-Za-z0-9_:@\\.%+-]/u
const DELIMITER_AFTER = /[\s.,!?;:，。！？；：、()[\]{}“”‘’（）【】《》「」『』"'…—]/u

/** The mention being typed at the caret: where its `@` is and what follows it, or null. A caret inside a finished word, a newline in the query or a query that is too long is not one. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  if (caret < 1 || caret > text.length) return null
  const before = text.slice(0, caret)
  const at = before.lastIndexOf("@")
  if (at < 0) return null
  if (at > 0 && WORD_BEFORE.test(before[at - 1]!)) return null
  const query = before.slice(at + 1)
  if (query.length > MAX_QUERY || /[\n\r\t]/u.test(query) || query.includes("@")) return null
  // A query that ends in a space is a handle with a space in it only if some Agent's handle goes on; the caller decides by what matches.
  return { start: at, query }
}

/** The Agents whose handle starts with the query (case-insensitive), then those that contain it; at most `MENTION_LIMIT`. An empty query lists them in order. */
export function mentionCandidates(members: readonly AgentMember[], query: string): AgentMember[] {
  const needle = query.toLocaleLowerCase()
  const starts: AgentMember[] = []
  const contains: AgentMember[] = []
  for (const member of members) {
    const handle = member.handle.toLocaleLowerCase()
    if (handle.startsWith(needle)) starts.push(member)
    else if (needle.length > 0 && !needle.endsWith(" ") && (handle.includes(needle) || member.name.toLocaleLowerCase().includes(needle))) contains.push(member)
  }
  return [...starts, ...contains].slice(0, MENTION_LIMIT)
}

// ---------------------------------------------------------------- `@all` (SDK 1.4.25, capability `groupOpenRouting`)

/** What the picker lists: the "everyone" row (first), or one Agent. */
export type MentionOption = { kind: "all"; word: string } | { kind: "agent"; member: AgentMember }
/** The text of the "everyone" row, shown after the word. */
export const EVERYONE_ROW = "every Agent in this group"

/**
 * The words that address every Agent in THIS group: the engine's list minus any a member's handle already is (case-insensitively, as the engine
 * compares): there the word means only that member. Empty when the engine cannot do it, so typing `@all` stays plain text and nothing offers it.
 */
export function everyoneWords(detail: Pick<GroupDetailView, "members" | "openRouting"> | undefined): string[] {
  if (detail === undefined || detail.openRouting !== true) return []
  const taken = new Set(detail.members.map((member) => member.handle.toLocaleLowerCase()))
  return GROUP_EVERYONE_TOKENS.filter((word) => !taken.has(word.toLocaleLowerCase()))
}

/** The picker's rows for a query: "all" first when the query is a prefix of one of the words that address everyone (`everyone`), then the Agents. */
export function mentionOptions(members: readonly AgentMember[], query: string, everyone: readonly string[]): MentionOption[] {
  const needle = query.toLocaleLowerCase()
  // The word offered (and inserted) is one that really addresses everyone here: normally "all"; another when a member's handle took it.
  const word = everyone.find((candidate) => candidate.toLocaleLowerCase().startsWith(needle))
  const all: MentionOption[] = word === undefined ? [] : [{ kind: "all", word }]
  return [...all, ...mentionCandidates(members, query).map((member): MentionOption => ({ kind: "agent", member }))].slice(0, MENTION_LIMIT + all.length)
}

/** Accepting the "everyone" row inserts `@all ` (or the other word, see `mentionOptions`). */
export const applyEveryone = (text: string, caret: number, start: number, word = "all"): { text: string; caret: number } => applyMention(text, caret, start, { handle: word })

/** Accepting a candidate: the typed `@query` becomes `@handle ` and the caret goes after the space. */
export function applyMention(text: string, caret: number, start: number, member: Pick<AgentMember, "handle">): { text: string; caret: number } {
  const inserted = `@${member.handle} `
  const rest = text.slice(caret)
  const tail = rest.startsWith(" ") ? rest.slice(1) : rest
  return { text: `${text.slice(0, start)}${inserted}${tail}`, caret: start + inserted.length }
}

/** The Agents a finished text addresses: an `@` that starts a word, then exactly a handle (the longest first), then a delimiter or the end. Code spans are ignored, as the engine does. */
export function mentionsIn(text: string, members: readonly AgentMember[]): AgentTarget[] {
  const visible = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, " ").replace(/(`+)[\s\S]*?\1/gu, " ")
  const byHandle = new Map<string, AgentMember | null>()
  for (const member of members) byHandle.set(member.handle, byHandle.has(member.handle) ? null : member)
  const handles = [...byHandle.keys()].filter(Boolean).sort((a, b) => b.length - a.length)
  const found = new Map<string, AgentTarget>()
  for (let at = visible.indexOf("@"); at !== -1; at = visible.indexOf("@", at + 1)) {
    if (at > 0 && /[A-Za-z0-9_:@\\.%+-]/u.test(visible[at - 1]!)) continue
    const handle = handles.find((value) => visible.startsWith(value, at + 1))
    if (handle === undefined) continue
    const end = at + 1 + handle.length
    if (end < visible.length && !DELIMITER_AFTER.test(String.fromCodePoint(visible.codePointAt(end) ?? 0))) { at = end - 1; continue }
    const member = byHandle.get(handle)
    if (member !== null && member !== undefined) found.set(`${member.agent.ownerAccountId}\u0001${member.agent.agentId}`, member.agent)
    at = end - 1
  }
  return [...found.values()]
}

/** Keyboard of the open picker: the new highlighted index, or an action. `isComposing`/229: an input method is composing, nothing is taken. */
export type PickerKey = { key: string; shiftKey?: boolean; isComposing: boolean; keyCode?: number }
export type PickerStep = { kind: "move"; index: number } | { kind: "accept" } | { kind: "close" } | { kind: "none" }
export function pickerStep(event: PickerKey, index: number, count: number): PickerStep {
  if (count === 0 || event.isComposing || event.keyCode === 229) return { kind: "none" }
  switch (event.key) {
    case "ArrowDown": return { kind: "move", index: (index + 1) % count }
    case "ArrowUp": return { kind: "move", index: (index - 1 + count) % count }
    case "Enter": return event.shiftKey === true ? { kind: "none" } : { kind: "accept" }
    case "Tab": return { kind: "accept" }
    case "Escape": return { kind: "close" }
    default: return { kind: "none" }
  }
}
