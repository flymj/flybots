import type { DisplayBlock } from "./answer-stream.ts"
import { MONOLOGUE_WINDOW } from "../../shared/monologue.ts"

// One turn reads as one message, not a stack of fragments: consecutive things the Agent wrote (its progress notes and its
// answer) share one Agent message. A progress note followed by an answer folds away behind one line, since the answer is
// what the reader came for; while the run is still working its rolling last 3-4 thoughts show as a formatted inner monologue
// and anything older folds away. Anything else in the timeline (a message to another Agent, the user steering the run) still
// stands on its own and starts a new message after it.

export const LIVE_MONOLOGUE_WINDOW = MONOLOGUE_WINDOW

export type GroupItem =
  | { kind: "answer"; block: DisplayBlock }
  | { kind: "note"; block: DisplayBlock }
  | { kind: "monologue"; key: string; notes: readonly DisplayBlock[] }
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
  // Notes with no answer after them: the run is still on its way to one (show the rolling last 4 as a monologue, fold older),
  // or it ended without one (show them all: they are the only account of what happened).
  if (!live) return [...items, ...notes.map((block): GroupItem => ({ kind: "note", block }))]
  const recent = notes.slice(-LIVE_MONOLOGUE_WINDOW)
  const earlier = notes.slice(0, -LIVE_MONOLOGUE_WINDOW)
  return [
    ...items,
    ...(earlier.length > 0 ? [{ kind: "fold" as const, key: `fold:${earlier[0]!.key}`, notes: earlier }] : []),
    { kind: "monologue" as const, key: `monologue:${recent[0]!.key}`, notes: recent },
  ]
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
