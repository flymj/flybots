import { isTerminalStatus, type IpcError, type Result, type RunViewModel } from "../../shared/model.ts"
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
 * - `superseded`: the engine says it did not take the message (`deferred`) and the run is still not final (it belongs to
 *   another process, it is closing, or it is parked). The caller may try starting a new run, and ONLY mark the old turn
 *   superseded if the new run actually starts.
 * - `unsupported`: the backend explicitly does not accept mid-turn steering and the run is still active. The caller may
 *   attempt a new run only without stepping the active turn aside first; if the conversation is busy, the active turn
 *   (and its Stop control) stays intact.
 * - `unknown`: delivery could not be confirmed. Never sent again from here: it may already have been delivered.
 */
export type SteerRecovery =
  | { kind: "reconciled"; run: RunViewModel }
  | { kind: "superseded" }
  | { kind: "unsupported" }
  | { kind: "unknown" }

export async function steerRecovery(
  receipt: Result<Responses[typeof CHANNELS.runsSteer]>,
  readRun: () => Promise<Result<RunViewModel>>,
): Promise<SteerRecovery> {
  // `deferred` and `unsupported` are the engine's own word that nothing was delivered; a failed call proves nothing.
  if (!receipt.ok) return { kind: "unknown" }
  if (receipt.value !== "deferred" && receipt.value !== "unsupported") return { kind: "unknown" }
  const finished = await finishedAfterRejection(receipt, readRun)
  if (finished !== null) return { kind: "reconciled", run: finished }
  return receipt.value === "unsupported" ? { kind: "unsupported" } : { kind: "superseded" }
}

export type SteerFallbackOutcome =
  | { kind: "reconciled"; run: RunViewModel }
  | { kind: "superseded_started"; run: RunViewModel }
  | { kind: "still_busy"; reason: "unsupported" | "deferred" }
  | { kind: "start_failed"; error: IpcError }
  | { kind: "unknown" }

/**
 * Resolves a non-accepted steer without ever stranding the user in a superseded+busy trap:
 * the old turn is only marked superseded AFTER a replacement run actually starts.
 * If starting a replacement fails with `conversation_busy`, the old turn remains active
 * so its live stream and Stop button stay usable.
 */
export async function resolveRejectedSteer(
  receipt: Result<Responses[typeof CHANNELS.runsSteer]>,
  readRun: () => Promise<Result<RunViewModel>>,
  tryStartNewRun: () => Promise<Result<RunViewModel>>,
): Promise<SteerFallbackOutcome> {
  const recovery = await steerRecovery(receipt, readRun)
  if (recovery.kind === "unknown") return { kind: "unknown" }
  if (recovery.kind === "reconciled") return { kind: "reconciled", run: recovery.run }
  const started = await tryStartNewRun()
  if (started.ok) return { kind: "superseded_started", run: started.value }
  if (started.error.code === "conversation_busy") {
    return { kind: "still_busy", reason: recovery.kind === "unsupported" ? "unsupported" : "deferred" }
  }
  return { kind: "start_failed", error: started.error }
}
