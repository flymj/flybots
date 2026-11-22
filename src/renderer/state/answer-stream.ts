// What a run's body events turn into on screen, as a pure reducer (the idea of Prism's `AnswerStream`, kept immutable).
//  - `body.delta` appends to the output's streaming text;
//  - `body.reset` retracts what streamed for that output;
//  - `body.commit` replaces the streamed text with the committed text. Whatever was streamed and is not a prefix of
//    the commit simply disappears: the committed text is canonical. A commit with `purpose: "progress"` becomes a dim
//    progress note, not part of the answer;
//  - the server re-commits the final answer under the result output id right after the model turn's own commit: the same
//    text twice in a row is shown once.
export interface CommittedBlock { outputId: string; text: string; progress: boolean; at?: number; readSeq?: number; startSeq?: number }
export interface PendingBody { outputId: string; text: string; startSeq?: number }
export interface AnswerState {
  /** Committed bodies in the order they arrived (duplicates already dropped). */
  blocks: readonly CommittedBlock[]
  /** Streaming text per output that has not been committed yet, in first-seen order. */
  pending: readonly PendingBody[]
  /** Every commit as it arrived, duplicates included: the terminal event names one of them by output id. */
  commits: readonly CommittedBlock[]
}

export const emptyAnswer: AnswerState = { blocks: [], pending: [], commits: [] }

export interface DisplayBlock { kind: "answer" | "progress"; text: string; streaming: boolean; key: string; at?: number }

function visibleCommit(block: CommittedBlock, previous: CommittedBlock | undefined, lastAnswer: CommittedBlock | undefined): boolean {
  if (block.text.trim() === "") return false
  return block.progress ? !(previous?.progress && previous.text === block.text) : lastAnswer?.text !== block.text
}

/** Apply the same echo rules afresh for each reply, including identical answers to different user messages. */
export function visibleCommits(commits: readonly CommittedBlock[]): CommittedBlock[] {
  const blocks: CommittedBlock[] = []
  let lastAnswer: CommittedBlock | undefined
  for (const block of commits) {
    if (!visibleCommit(block, blocks.at(-1), lastAnswer)) continue
    blocks.push(block)
    if (!block.progress) lastAnswer = block
  }
  return blocks
}

export function applyDelta(state: AnswerState, outputId: string, delta: string, readSeq?: number): AnswerState {
  const prior = state.pending.find(item => item.outputId === outputId)
  const startSeq = prior?.startSeq ?? readSeq
  const body = { outputId, text: (prior?.text ?? "") + delta, ...(startSeq === undefined ? {} : { startSeq }) }
  const pending = prior ? state.pending.map(item => item === prior ? body : item) : [...state.pending, body]
  return { ...state, pending }
}
export const applyReset = (state: AnswerState, outputId: string): AnswerState => ({ ...state, pending: state.pending.filter(item => item.outputId !== outputId) })

export function applyCommit(state: AnswerState, outputId: string, text: string, progress: boolean, at?: number, readSeq?: number): AnswerState {
  const startSeq = state.pending.find(item => item.outputId === outputId)?.startSeq
  const commit: CommittedBlock = { outputId, text, progress, ...(at === undefined ? {} : { at }), ...(readSeq === undefined ? {} : { readSeq }), ...(startSeq === undefined ? {} : { startSeq }) }
  const pending = state.pending.filter((item) => item.outputId !== outputId)
  // Conversation history seeds progress before the event stream replays it. Keep the full event in its place.
  const seeded = progress && readSeq !== undefined && state.commits.find(block => block.readSeq === undefined && block.progress && block.outputId === outputId && block.at === at)
  if (seeded) return { pending, blocks: state.blocks.map(block => block === seeded ? commit : block), commits: state.commits.map(block => block === seeded ? commit : block) }
  const lastAnswer = [...state.blocks].reverse().find((block) => !block.progress)
  const blocks = visibleCommit(commit, state.blocks.at(-1), lastAnswer) ? [...state.blocks, commit] : state.blocks
  return { blocks, pending, commits: [...state.commits, commit] }
}

/** What to draw: committed blocks, then whatever is still streaming. */
export function displayBlocks(state: Pick<AnswerState, "blocks" | "pending">): DisplayBlock[] {
  // A peer can report the same reply as both an artifact and a status message, in either order.
  // Compare complete committed bodies within this turn. Keep the original events for inspection.
  const comparable = (text: string) => text.replace(/\r\n/g, "\n").trimEnd()
  const answers = new Set(state.blocks.filter(block => !block.progress).map(block => comparable(block.text)))
  return [
    ...state.blocks.flatMap((block, index): DisplayBlock[] => {
      if (block.progress && answers.has(comparable(block.text))) return []
      return [{ kind: block.progress ? "progress" : "answer", text: block.text, streaming: false, key: `c${index}:${block.outputId}`, ...(block.at === undefined ? {} : { at: block.at }) }]
    }),
    ...state.pending.filter((item) => item.text !== "").map((item): DisplayBlock => ({ kind: "answer", text: item.text, streaming: true, key: `p:${item.outputId}` })),
  ]
}

/** The answer a finished run gave: the commit the terminal event names, else the last non-progress commit. */
export function finalText(state: AnswerState, resultOutputId?: string): string | undefined {
  const named = resultOutputId === undefined ? undefined : state.commits.find((commit) => commit.outputId === resultOutputId)
  return named?.text ?? [...state.commits].reverse().find((commit) => !commit.progress)?.text
}

export const hasAnswer = (state: AnswerState): boolean => state.blocks.some((block) => !block.progress) || state.pending.some((item) => item.text !== "")
