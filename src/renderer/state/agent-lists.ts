import type { AgentView, Result } from "../../shared/model.ts"

type AgentResult = Result<AgentView[]>
interface Reading {
  started: boolean
  reportFailure: boolean
  result: Promise<AgentResult>
  trailing?: Promise<AgentResult>
}

/** Share a Bot's pending read. An invalidation during IPC queues one fresh read for that Bot. */
export class AgentLists {
  #readings = new Map<string, Reading>()

  constructor(
    private readonly fetch: (botId: string) => Promise<AgentResult>,
    private readonly publish: (botId: string, result: AgentResult) => void,
  ) {}

  read = (botId: string, reportFailure = false, fresh = false): Promise<AgentResult> => {
    const pending = this.#readings.get(botId)
    if (pending !== undefined) {
      pending.reportFailure ||= reportFailure
      if (!fresh || !pending.started) return pending.result
      pending.trailing ??= pending.result.then(() => this.read(botId, pending.reportFailure))
      return pending.trailing
    }
    const entry: Reading = {
      started: false, reportFailure,
      result: Promise.resolve().then(async () => {
        entry.started = true
        let result: AgentResult
        try { result = await this.fetch(botId) }
        catch { result = { ok: false, error: { code: "unavailable", message: "Could not read Agents. Try again." } } }
        if (result.ok || entry.reportFailure) this.publish(botId, result)
        return result
      }).finally(() => { this.#readings.delete(botId) }),
    }
    this.#readings.set(botId, entry)
    return entry.result
  }
}
