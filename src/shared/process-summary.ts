// The one line a finished turn's process folds to, for every surface that shows a turn (desktop chat, Qoder / A2A workspace,
// phone). Only what is actually known is said: a part that was not read is left out, never estimated. No Node or DOM APIs.

export function durationText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60), rest = seconds % 60
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
}

export const PROCESS_FALLBACK = "Run details"

export interface ProcessFacts {
  /** From the start of the turn to its end. */
  durationMs?: number | undefined
  /** Steps (one piece of progress prose and the work after it), only when all of the work was read. */
  steps?: number | undefined
  /** Pieces of progress prose: said instead of `steps` while the work was not read. */
  updates?: number | undefined
  asked?: readonly string[]
  filesChanged?: number
  failed?: number
}

export function processSummary({ durationMs, steps, updates, asked = [], filesChanged = 0, failed = 0 }: ProcessFacts): string {
  const parts: string[] = []
  if (durationMs !== undefined && durationMs >= 1000) parts.push(`Worked for ${durationText(durationMs)}`)
  if (steps !== undefined && steps > 0) parts.push(steps === 1 ? "1 step" : `${steps} steps`)
  else if (steps === undefined && updates !== undefined && updates > 0) parts.push(updates === 1 ? "1 update" : `${updates} updates`)
  const names = [...new Set(asked)]
  if (names.length > 0) parts.push(`asked ${names.slice(0, 3).join(", ")}${names.length > 3 ? " and others" : ""}`)
  if (filesChanged > 0) parts.push(filesChanged === 1 ? "1 file changed" : `${filesChanged} files changed`)
  if (failed > 0) parts.push(`${failed} failed`)
  if (parts.length === 0) return PROCESS_FALLBACK
  const [head, ...rest] = parts
  return [`${head!.charAt(0).toUpperCase()}${head!.slice(1)}`, ...rest].join(" · ")
}

/** Steps of a turn, given its prose and work in the order they happened. Work before any prose is a step of its own. */
export function stepCount(kinds: ReadonlyArray<"prose" | "work">): number {
  return kinds.filter((kind) => kind === "prose").length + (kinds[0] === "work" ? 1 : 0)
}
