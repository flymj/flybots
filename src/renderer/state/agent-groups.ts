import type { DisplayBlock } from "./answer-stream.ts"
import type { NoteInput } from "./activity.ts"
import type { Turn } from "./chat.ts"

// One reply reads as one message: the progress prose the Agent wrote on the way (its process) and then what it answered.

/** `at`: prose without a time of its own takes the one before it, so it keeps its place among the steps. */
export function splitReply(blocks: readonly DisplayBlock[], startedAt = 0): { notes: NoteInput[]; answers: DisplayBlock[] } {
  const notes: NoteInput[] = [], answers: DisplayBlock[] = []
  let at = Number.isFinite(startedAt) ? startedAt : 0
  for (const block of blocks) {
    if (block.kind === "answer") { answers.push(block); continue }
    at = block.at ?? at
    notes.push({ key: block.key, at, text: block.text })
  }
  return { notes, answers }
}

/** Outcomes that are not an answer to read past: the run asks for a decision, or says itself it did not get there. */
const OPEN_OUTCOMES: ReadonlySet<string> = new Set(["needs_decision", "failed", "uncertain"])

/** Only a turn that completed with an answer folds. Failed, cancelled, partial, waiting and unanswered turns stay open. */
export const processFoldable = (turn: Pick<Turn, "status" | "run" | "superseded">, answered: boolean): boolean =>
  answered && turn.status === "completed" && turn.superseded !== true && !OPEN_OUTCOMES.has(turn.run?.outcomeKind ?? "")
