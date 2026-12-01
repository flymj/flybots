import { A2A_LINE } from "../../shared/groups.ts"

/** "A2A": an Agent its owner imported over A2A, answered by its provider. The disclosure is its title; rows show the line beside it too. */
export function A2aChip() {
  return <span className="chip a2a-chip" title={A2A_LINE}>A2A</span>
}
