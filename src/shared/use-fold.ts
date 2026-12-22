import { createContext, useContext, useState } from "react"

/** True while the reader has scrolled away from the end of the conversation (provided by whoever owns the timeline). */
export const ReaderAway = createContext<() => boolean>(() => false)

export interface Fold {
  /** What the reader chose for this turn's process; null: not chosen, the turn's state decides. */
  choice: boolean | null
  /**
   * The turn became foldable while the reader was scrolled away from the end, or had its steps open: what they see stays,
   * and the summary line goes under it (above the answer), so nothing above the line moves. Ends when they use the line.
   */
  held: boolean
  choose(open: boolean): void
}

export function useFold(foldable: boolean): Fold {
  const away = useContext(ReaderAway)
  const [state, setState] = useState<{ choice: boolean | null; held: boolean; foldable: boolean }>({ choice: null, held: false, foldable })
  if (state.foldable !== foldable) {
    setState({ choice: state.choice, held: foldable && (state.choice === true || away()), foldable })
  }
  return { choice: state.choice, held: state.held, choose: (open) => setState((now) => ({ ...now, choice: open, held: false })) }
}
