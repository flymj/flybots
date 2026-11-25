// Which Qoder Cloud Agents this Flybots manages can join a group, and why one cannot. Pure: the facts are handed in.
//
// How the engine knows one (VoxLoom `qcaGroupTarget`, `qca_outbound_targets`): QcaOutboundWorker registers each MANAGED Qoder connection with the
// LOCAL engine under `agentId = the Flybots bot id`, and the ref the engine uses is `(ownerAccountId = the account the engine is signed in as,
// agentId)`. An Agent connected without collaboration is never registered; an engine without the `qcaOutbound` capability cannot take it; a
// registration the worker made more than REGISTERED_FRESH_MS ago has lapsed (it renews every 15 seconds).
import { isQcaCard } from "../shared/agent-url.ts"
import type { QcaGroupTargetView } from "../shared/groups.ts"
import type { BotRecord } from "./settings.ts"

/** The worker re-registers every 15 s; a registration this old is a worker that has stopped. */
export const REGISTERED_FRESH_MS = 45_000

export interface QcaGroupFacts {
  bots: readonly BotRecord[]
  /** The local engine accepts calls (its sidecar runs and its key is current). */
  engineReady: boolean
  /** The signed-in account of the local engine. */
  ownAccount: string | null
  /** The worker (absent where the desktop cannot confirm; null state: not created). */
  worker: { running: boolean; capable: boolean | null; registeredAt: ReadonlyMap<string, number> } | null
  now: number
}

export function qcaGroupTargets(facts: QcaGroupFacts): QcaGroupTargetView[] {
  return facts.bots.flatMap((bot): QcaGroupTargetView[] => {
    let card: URL
    try { card = new URL(bot.agentUrl) } catch { return [] }
    if (!isQcaCard(card)) return []
    const row = (state: QcaGroupTargetView["state"], agent: QcaGroupTargetView["agent"] = null): QcaGroupTargetView[] => [{ botId: bot.id, name: bot.name, state, agent }]
    if (bot.managedQca !== true) return row("not_managed")
    if (facts.worker === null || !facts.worker.running) return row("worker_not_running")
    if (!facts.engineReady || facts.ownAccount === null) return row("engine_not_ready")
    if (facts.worker.capable === false) return row("engine_too_old")
    if (facts.worker.capable === null) return row("engine_not_ready")
    const at = facts.worker.registeredAt.get(bot.id)
    if (at === undefined || facts.now - at > REGISTERED_FRESH_MS) return row("not_registered")
    return row("ready", { ownerAccountId: facts.ownAccount, agentId: bot.id })
  })
}
