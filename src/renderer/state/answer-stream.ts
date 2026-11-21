// What a run's body events turn into on screen, as a pure reducer (the idea of Prism's `AnswerStream`, kept immutable).
//  - `body.delta` appends to the output's streaming text;
//  - `body.reset` retracts what streamed for that output;
//  - `body.commit` replaces the streamed text with the committed text. Whatever was streamed and is not a prefix of
//    the commit simply disappears: the committed text is canonical. A commit with `purpose: "progress"` becomes a dim
//    progress note, not part of the answer;
//  - the server re-commits the final answer under the result output id right after the model turn's own commit: the same
//    text twice in a row is shown once.
export interface CommittedBlock { outputId: string; text: string; progress: boolean; /** When the commit was logged (Unix milliseconds), when the event said. */ at?: number }
export interface AnswerState {
  /** Committed bodies in the order they arrived (duplicates already dropped). */
  blocks: readonly CommittedBlock[]
  /** Streaming text per output that has not been committed yet, in first-seen order. */
  pending: ReadonlyArray<{ outputId: string; text: string }>
  /** Every commit as it arrived, duplicates included: the terminal event names one of them by output id. */
  commits: readonly CommittedBlock[]
}

export const emptyAnswer: AnswerState = { blocks: [], pending: [], commits: [] }

export interface DisplayBlock { kind: "answer" | "progress"; text: string; streaming: boolean; key: string; at?: number }

function setPending(state: AnswerState, outputId: string, update: (text: string) => string): AnswerState {
  const found = state.pending.some((item) => item.outputId === outputId)
  const pending = found
    ? state.pending.map((item) => (item.outputId === outputId ? { outputId, text: update(item.text) } : item))
    : [...state.pending, { outputId, text: update("") }]
  return { ...state, pending }
}

export const applyDelta = (state: AnswerState, outputId: string, delta: string): AnswerState => setPending(state, outputId, (text) => text + delta)
export const applyReset = (state: AnswerState, outputId: string): AnswerState => setPending(state, outputId, () => "")

export function applyCommit(state: AnswerState, outputId: string, text: string, progress: boolean, at?: number): AnswerState {
  const commit: CommittedBlock = { outputId, text, progress, ...(at === undefined ? {} : { at }) }
  const pending = state.pending.filter((item) => item.outputId !== outputId)
  const lastAnswer = [...state.blocks].reverse().find((block) => !block.progress)
  const previousProgress = state.blocks.at(-1)
  const duplicate = progress ? previousProgress?.progress === true && previousProgress.text === text : lastAnswer?.text === text
  const blocks = duplicate || text.trim() === "" ? state.blocks : [...state.blocks, commit]
  return { blocks, pending, commits: [...state.commits, commit] }
}

/** What to draw: committed blocks, then whatever is still streaming. */
export function displayBlocks(state: AnswerState): DisplayBlock[] {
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
