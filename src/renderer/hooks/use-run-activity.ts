import { useEffect, useRef } from "react"
import { activityRunIds } from "../state/activity.ts"
import { isTerminalTurn, turnsWantingActivity, type ChatAction, type ChatState, type Turn } from "../state/chat.ts"

const TICK_MS = 1_000
/** Pages read for one run in one pass; a longer backlog is caught up over the next passes. */
const PAGES_PER_PASS = 4
/** Consecutive failed passes after which a turn's steps are given up (the reason is shown). */
const MAX_FAILURES = 5

/**
 * Reads what the runs of the chats did (thinking, tools, calls to other Agents) while they run, and once more after they finish.
 * Only for a bot whose capabilities say it reports that (`supports`); the answer itself still comes from the run's event stream.
 * One pass per turn at a time: the turn's own run, then the runs of the Agents it called (found in an earlier pass).
 */
export function useRunActivity(options: {
  chats: Record<string, ChatState>
  botIdFor(conversationId: string): string | null
  supports(botId: string): boolean
  dispatchChat(conversationId: string, action: ChatAction): void
}): void {
  const latest = useRef(options)
  latest.current = options
  const inFlight = useRef(new Set<string>())
  const failures = useRef(new Map<string, number>())

  const pending = Object.entries(options.chats).flatMap(([id, chat]) => {
    const botId = options.botIdFor(id)
    return botId === null || !options.supports(botId) ? [] : turnsWantingActivity(chat).map((turn) => turn.runId!)
  })
  const pendingKey = pending.join(" ")

  useEffect(() => {
    if (pendingKey === "") return
    const pass = async (conversationId: string, botId: string, turn: Turn): Promise<void> => {
      const root = turn.runId!
      const { dispatchChat } = latest.current
      // Finished before this pass began: when the pass finds nothing left to read, it was the last one.
      const finished = isTerminalTurn(turn.status)
      const ids = activityRunIds(turn.activity, root)
      let more = false
      for (const id of ids) {
        const known = turn.activity.runs[id]
        if (known?.unreadable === true) continue
        let after = known?.after ?? 0
        for (let page = 0; page < PAGES_PER_PASS; page += 1) {
          const r = await window.flybots.runActivity(botId, id, after)
          if (!r.ok) {
            // A called Agent's run that is not this account's is simply not shown; a failure of the turn's own run is counted.
            if (id !== root) { dispatchChat(conversationId, { type: "activity_unreadable", runId: root, target: id }); break }
            const count = (failures.current.get(root) ?? 0) + 1
            failures.current.set(root, count)
            const final = r.error.code === "unsupported" || r.error.code === "scope_required" || r.error.code === "not_found" || r.error.code === "not_granted"
            if (final || count >= MAX_FAILURES) dispatchChat(conversationId, { type: "activity_done", runId: root, error: final && r.error.code === "scope_required" ? "This VoxLoom sign-in cannot read a run's steps (it is a usage key, not the owner's login)." : r.error.message })
            return
          }
          if (id === root) failures.current.delete(root)
          dispatchChat(conversationId, { type: "activity_page", runId: root, target: id, page: r.value })
          after = r.value.nextAfter
          // A called Agent that this pass did not know yet is read in the next one.
          if (r.value.agentCalls.some((call) => call.childRunId !== null && !ids.includes(call.childRunId))) more = true
          if (!r.value.hasMore) break
          if (page === PAGES_PER_PASS - 1) more = true
        }
      }
      if (finished && !more) dispatchChat(conversationId, { type: "activity_done", runId: root })
    }
    const tick = (): void => {
      const { chats, botIdFor, supports } = latest.current
      for (const [conversationId, chat] of Object.entries(chats)) {
        const botId = botIdFor(conversationId)
        if (botId === null || !supports(botId)) continue
        for (const turn of turnsWantingActivity(chat)) {
          const root = turn.runId!
          if (inFlight.current.has(root)) continue
          inFlight.current.add(root)
          void pass(conversationId, botId, turn).catch(() => undefined).finally(() => { inFlight.current.delete(root) })
        }
      }
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    return () => clearInterval(timer)
  }, [pendingKey])
}
