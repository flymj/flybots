import { useEffect, useRef } from "react"
import type { IpcError, LoggedRunEvent, Result, RunViewModel } from "../../shared/model.ts"
import { isTerminalStatus } from "../../shared/model.ts"
import { isTerminalTurn, runsAwaitingOutcome, runsToFollow, type ChatAction, type ChatState } from "../state/chat.ts"

const STATUS_CHECK_MS = 5_000

/**
 * Keeps every unfinished run of every chat attached to its live stream: listen first, then attach, so the replay
 * cannot be missed. `botIdFor` says which bot a conversation belongs to. Shared by the chat and quick-ask windows.
 */
export function useRunFollower(options: {
  chats: Record<string, ChatState>
  botIdFor(conversationId: string): string | null
  dispatchChat(conversationId: string, action: ChatAction): void
  onEnd?(conversationId: string, run: RunViewModel | null): void
  /** Every event of a followed run, after it was applied to the chat. */
  onEvent?(conversationId: string, runId: string, event: LoggedRunEvent): void
}): void {
  const { chats } = options
  const followed = useRef(new Map<string, () => void>())
  const lastSignal = useRef(new Map<string, number>())
  // The latest callbacks, without re-subscribing every render.
  const latest = useRef(options)
  latest.current = options
  useEffect(() => {
    const wanted = new Map<string, string>()
    for (const [id, chat] of Object.entries(chats)) for (const runId of runsToFollow(chat)) wanted.set(runId, id)
    for (const [runId, conversationId] of wanted) {
      if (followed.current.has(runId)) continue
      const botId = latest.current.botIdFor(conversationId)
      if (botId === null) continue
      lastSignal.current.set(runId, Date.now())
      const off = window.flybots.onRun(runId, (message) => {
        if (message.type === "event") { latest.current.dispatchChat(conversationId, { type: "event", runId, event: message.event }); latest.current.onEvent?.(conversationId, runId, message.event) }
        else { latest.current.dispatchChat(conversationId, { type: "end", runId, run: message.run, error: message.error }); latest.current.onEnd?.(conversationId, message.run) }
      })
      followed.current.set(runId, off)
      void window.flybots.attachRun(botId, runId).then((r: Result<null>) => {
        if (!r.ok && followed.current.get(runId) === off) latest.current.dispatchChat(conversationId, { type: "end", runId, run: null, error: r.error satisfies IpcError })
      })
    }
    for (const [runId, off] of followed.current) if (!wanted.has(runId)) { off(); followed.current.delete(runId) }
  }, [chats])
  // A silent event connection can still appear open after the server has finished.
  useEffect(() => {
    let closed = false
    const checking = new Set<string>()
    const verify = async (conversationId: string, botId: string, runId: string) => {
      checking.add(runId)
      try {
        const reply = await window.flybots.getRun(botId, runId)
        if (closed || !reply.ok || !isTerminalStatus(reply.value.status)) return
        const current = latest.current.chats[conversationId]?.turns.find(turn => turn.runId === runId)
        if (current === undefined || (isTerminalTurn(current.status) && current.streamEnded)) return
        followed.current.get(runId)?.()
        followed.current.delete(runId)
        latest.current.dispatchChat(conversationId, { type: "reconciled", run: reply.value })
        latest.current.onEnd?.(conversationId, reply.value)
      } catch { /* A status read failing leaves the stream and next check available. */ }
      finally { checking.delete(runId) }
    }
    const settle = async (conversationId: string, botId: string, runId: string) => {
      checking.add(runId)
      try {
        const reply = await window.flybots.getRun(botId, runId)
        if (closed || !reply.ok || !isTerminalStatus(reply.value.status)) return
        const current = latest.current.chats[conversationId]?.turns.find(turn => turn.runId === runId)
        if (current === undefined || current.superseded !== true) return
        latest.current.dispatchChat(conversationId, { type: "settled", runId, run: reply.value })
        latest.current.onEnd?.(conversationId, reply.value)
      } catch { /* A status read failing leaves the next check available. */ }
      finally { checking.delete(runId) }
    }
    const tick = () => {
      const { chats, botIdFor } = latest.current
      const now = Date.now()
      const active = new Set<string>()
      for (const [conversationId, chat] of Object.entries(chats)) {
        const botId = botIdFor(conversationId)
        if (botId === null) continue
        for (const turn of chat.turns) {
          const runId = turn.runId
          if (runId === null || turn.superseded === true || (isTerminalTurn(turn.status) && turn.streamEnded)) continue
          active.add(runId)
          if (checking.has(runId) || now - (lastSignal.current.get(runId) ?? 0) < STATUS_CHECK_MS) continue
          lastSignal.current.set(runId, now)
          void verify(conversationId, botId, runId)
        }
        // A turn the page stopped waiting on is not streamed any more: keep asking the engine for its final state.
        for (const runId of runsAwaitingOutcome(chat)) {
          active.add(runId)
          if (checking.has(runId) || now - (lastSignal.current.get(runId) ?? 0) < STATUS_CHECK_MS) continue
          lastSignal.current.set(runId, now)
          void settle(conversationId, botId, runId)
        }
      }
      for (const runId of lastSignal.current.keys()) if (!active.has(runId)) lastSignal.current.delete(runId)
    }
    const interval = setInterval(tick, STATUS_CHECK_MS)
    window.addEventListener("focus", tick)
    return () => {
      closed = true
      clearInterval(interval)
      window.removeEventListener("focus", tick)
      for (const off of followed.current.values()) off()
      followed.current.clear()
      lastSignal.current.clear()
    }
  }, [])
}
