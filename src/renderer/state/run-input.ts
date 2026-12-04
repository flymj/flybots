import { isTerminalStatus, type Result, type RunViewModel } from "../../shared/model.ts"
import type { CHANNELS, Responses } from "../../shared/ipc.ts"

export async function finishedAfterRejection(
  receipt: Result<Responses[typeof CHANNELS.runsSteer]>,
  readRun: () => Promise<Result<RunViewModel>>,
): Promise<RunViewModel | null> {
  if (!receipt.ok || (receipt.value !== "deferred" && receipt.value !== "unsupported")) return null
  // A deferred steer can race the terminal update. Give it a short window to settle.
  const attempts = receipt.value === "deferred" ? 4 : 1
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 300))
    const run = await readRun()
    if (!run.ok) return null
    if (isTerminalStatus(run.value.status)) return run.value
  }
  return null
}

/**
 * What a refused steer means for the message that was not taken.
 * - `reconciled`: the run did finish after all; its final view is the caller's to apply before sending the message anew.
 * - `superseded`: the engine says it did not take the message and the run is still not final (it belongs to another
 *   process, it is closing, or it is parked on a question). The page stops waiting on it and sends the message as a
 *   new run; if the engine still considers the conversation busy, `startRun` says so and the draft stays.
 * - `unknown`: delivery could not be confirmed. Never sent again from here: it may already have been delivered.
 */
export type SteerRecovery =
  | { kind: "reconciled"; run: RunViewModel }
  | { kind: "superseded" }
  | { kind: "unknown" }

export async function steerRecovery(
  receipt: Result<Responses[typeof CHANNELS.runsSteer]>,
  readRun: () => Promise<Result<RunViewModel>>,
): Promise<SteerRecovery> {
  // `deferred` and `unsupported` are the engine's own word that nothing was delivered; a failed call proves nothing.
  if (!receipt.ok) return { kind: "unknown" }
  if (receipt.value !== "deferred" && receipt.value !== "unsupported") return { kind: "unknown" }
  const finished = await finishedAfterRejection(receipt, readRun)
  return finished === null ? { kind: "superseded" } : { kind: "reconciled", run: finished }
}
