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
