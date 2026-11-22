import type { DisplayBlock } from "./answer-stream.ts"

// One turn reads as one message, not a stack of fragments: consecutive things the Agent wrote (its progress notes and its
// answer) share one Agent message. A progress note followed by an answer folds away behind one line, since the answer is
// what the reader came for; while the run is still working only its latest note shows. Anything else in the timeline (a
// message to another Agent, the user steering the run) still stands on its own and starts a new message after it.

export type GroupItem =
  | { kind: "answer"; block: DisplayBlock }
  | { kind: "note"; block: DisplayBlock }
  | { kind: "fold"; key: string; notes: readonly DisplayBlock[] }

export interface AgentGroup { kind: "agent"; key: string; items: readonly GroupItem[] }

const isAgentBlock = (item: unknown): item is DisplayBlock =>
  typeof item === "object" && item !== null && "streaming" in item && ((item as DisplayBlock).kind === "answer" || (item as DisplayBlock).kind === "progress")

function groupItems(blocks: readonly DisplayBlock[], live: boolean, interrupted: boolean): GroupItem[] {
  const items: GroupItem[] = []
  let notes: DisplayBlock[] = []
  for (const block of blocks) {
    if (block.kind === "progress") { notes.push(block); continue }
    if (notes.length > 0) items.push({ kind: "fold", key: `fold:${notes[0]!.key}`, notes })
    notes = []
    items.push({ kind: "answer", block })
  }
  if (notes.length === 0) return items
  if (interrupted) return [...items, { kind: "fold", key: `fold:${notes[0]!.key}`, notes }]
  // Notes with no answer after them: the run is still on its way to one (show the latest, fold the rest), or it ended
  // without one (show them all: they are the only account of what happened).
  if (!live) return [...items, ...notes.map((block): GroupItem => ({ kind: "note", block }))]
  const latest = notes.at(-1)!
  const earlier = notes.slice(0, -1)
  return [...items, ...(earlier.length > 0 ? [{ kind: "fold" as const, key: `fold:${earlier[0]!.key}`, notes: earlier }] : []), { kind: "note", block: latest }]
}

/** Folds runs of consecutive Agent blocks into one group each. `live`: the run is still going (only its last group counts as live). */
export function groupTimeline<T>(timeline: ReadonlyArray<DisplayBlock | T>, live: boolean, interrupted = false): Array<AgentGroup | T> {
  const segments: Array<DisplayBlock[] | T> = []
  for (const item of timeline) {
    const last = segments.at(-1)
    if (isAgentBlock(item)) { if (Array.isArray(last)) last.push(item); else segments.push([item]) }
    else segments.push(item as T)
  }
  const lastGroup = segments.findLastIndex((segment) => Array.isArray(segment))
  return segments.map((segment, index) => Array.isArray(segment)
    ? { kind: "agent" as const, key: `g:${segment[0]!.key}`, items: groupItems(segment, live && index === lastGroup, interrupted) }
    : segment)
}

/** The one line a fold shows. */
export const foldSummary = (count: number): string => count === 1 ? "1 update while working" : `${count} updates while working`
