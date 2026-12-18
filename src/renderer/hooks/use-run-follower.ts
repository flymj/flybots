import { useEffect, useRef } from "react"
import type { IpcError, LoggedRunEvent, Result, RunViewModel } from "../../shared/model.ts"
import { isTerminalStatus } from "../../shared/model.ts"
import { isTerminalTurn, runsAwaitingOutcome, runsToFollow, statusOfView, type ChatAction, type ChatState } from "../state/chat.ts"

const STATUS_CHECK_MS = 5_000
const AUTO_RETRY_DELAYS_MS = [1_000, 2_000, 3_500, 5_000, 8_000, 12_000] as const
const RECONNECT_PROBE_MS = 15_000

const isRetryableStreamError = (error: IpcError | null): boolean =>
  error !== null
  && error.code !== "not_found"
  && error.code !== "unauthorized"
  && error.code !== "not_granted"
  && error.code !== "unsupported"

interface RetryEntry {
  count: number
  timer: ReturnType<typeof setTimeout> | null
  lastProbeAt: number
}

/**
 * Keeps every unfinished run of every chat attached to its live stream: listen first, then attach, so the replay
 * cannot be missed. Automatically recovers from transient stream drops via bounded backoff and `getRun` reconciliation.
 * `botIdFor` says which bot a conversation belongs to. Shared by the chat and quick-ask windows.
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
  const retries = useRef(new Map<string, RetryEntry>())
  const verifyNowRef = useRef<((conversationId: string, botId: string, runId: string) => void) | null>(null)
  // The latest callbacks, without re-subscribing every render.
  const latest = useRef(options)
  latest.current = options

  const clearRetry = (runId: string) => {
    const existing = retries.current.get(runId)
    if (existing?.timer !== null && existing?.timer !== undefined) clearTimeout(existing.timer)
    retries.current.delete(runId)
  }

  useEffect(() => {
    const wanted = new Map<string, string>()
    for (const [id, chat] of Object.entries(chats)) for (const runId of runsToFollow(chat)) wanted.set(runId, id)

    const handleStreamEnd = (conversationId: string, botId: string, runId: string, run: RunViewModel | null, error: IpcError | null) => {
      followed.current.get(runId)?.()
      followed.current.delete(runId)
      const turn = latest.current.chats[conversationId]?.turns.find(candidate => candidate.runId === runId)
      const canRetry = run === null
        && isRetryableStreamError(error)
        && turn !== undefined
        && !isTerminalTurn(turn.status)
        && turn.superseded !== true
      const entry = retries.current.get(runId) ?? { count: 0, timer: null, lastProbeAt: 0 }
      const willAutoRetry = canRetry && entry.count < AUTO_RETRY_DELAYS_MS.length

      latest.current.dispatchChat(conversationId, { type: "end", runId, run, error })
      if (!willAutoRetry) {
        if (error === null) clearRetry(runId)
        latest.current.onEnd?.(conversationId, run)
        return
      }

      if (entry.timer !== null) clearTimeout(entry.timer)
      const delay = AUTO_RETRY_DELAYS_MS[entry.count]!
      latest.current.dispatchChat(conversationId, { type: "stream_reconnecting", runId })
      verifyNowRef.current?.(conversationId, botId, runId)
      const timer = setTimeout(() => {
        const current = retries.current.get(runId)
        if (current !== undefined) current.timer = null
        latest.current.dispatchChat(conversationId, { type: "stream_retry", runId })
      }, delay)
      retries.current.set(runId, { count: entry.count + 1, timer, lastProbeAt: Date.now() })
    }

    for (const [runId, conversationId] of wanted) {
      if (followed.current.has(runId)) continue
      const botId = latest.current.botIdFor(conversationId)
      if (botId === null) continue
      lastSignal.current.set(runId, Date.now())
      const off = window.flybots.onRun(runId, (message) => {
        lastSignal.current.set(runId, Date.now())
        if (message.type === "event") {
          clearRetry(runId)
          latest.current.dispatchChat(conversationId, { type: "event", runId, event: message.event })
          latest.current.onEvent?.(conversationId, runId, message.event)
        } else {
          handleStreamEnd(conversationId, botId, runId, message.run, message.error)
        }
      })
      followed.current.set(runId, off)
      void window.flybots.attachRun(botId, runId).then((r: Result<null>) => {
        if (!r.ok && followed.current.get(runId) === off) {
          handleStreamEnd(conversationId, botId, runId, null, r.error satisfies IpcError)
        }
      })
    }
    for (const [runId, off] of followed.current) {
      if (!wanted.has(runId)) {
        off()
        followed.current.delete(runId)
      }
    }
  }, [chats])

  // A silent event connection can still appear open after the server has finished,
  // and a broken connection can self-heal once `getRun` confirms the backend is reachable again.
  useEffect(() => {
    let closed = false
    const checking = new Set<string>()
    const verify = async (conversationId: string, botId: string, runId: string) => {
      if (checking.has(runId)) return
      checking.add(runId)
      try {
        const reply = await window.flybots.getRun(botId, runId)
        if (closed || !reply.ok) return
        const current = latest.current.chats[conversationId]?.turns.find(turn => turn.runId === runId)
        if (current === undefined || current.superseded === true || (isTerminalTurn(current.status) && current.streamEnded)) return
        if (isTerminalStatus(reply.value.status)) {
          clearRetry(runId)
          followed.current.get(runId)?.()
          followed.current.delete(runId)
          latest.current.dispatchChat(conversationId, { type: "reconciled", run: reply.value })
          latest.current.onEnd?.(conversationId, reply.value)
          return
        }
        if (current.run === null || reply.value.revision > current.run.revision || statusOfView(reply.value.status) !== current.status) {
          latest.current.dispatchChat(conversationId, { type: "run", run: reply.value })
        }
        if (current.streamEnded && isRetryableStreamError(current.streamError)) {
          const entry = retries.current.get(runId)
          if (!entry?.timer && Date.now() - (entry?.lastProbeAt ?? 0) >= RECONNECT_PROBE_MS) {
            retries.current.set(runId, { count: AUTO_RETRY_DELAYS_MS.length - 1, timer: null, lastProbeAt: Date.now() })
            latest.current.dispatchChat(conversationId, { type: "stream_retry", runId })
          }
        }
      } catch { /* A status read failing leaves the stream and next check available. */ }
      finally { checking.delete(runId) }
    }
    verifyNowRef.current = (conversationId, botId, runId) => { void verify(conversationId, botId, runId) }

    const settle = async (conversationId: string, botId: string, runId: string) => {
      if (checking.has(runId)) return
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

    const tick = (immediate = false) => {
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
          if (immediate && turn.streamEnded && isRetryableStreamError(turn.streamError)) {
            const entry = retries.current.get(runId)
            if (entry && !entry.timer) entry.lastProbeAt = 0
          }
          if (checking.has(runId) || (!immediate && now - (lastSignal.current.get(runId) ?? 0) < STATUS_CHECK_MS)) continue
          lastSignal.current.set(runId, now)
          void verify(conversationId, botId, runId)
        }
        // A turn the page stopped waiting on is not streamed any more: keep asking the engine for its final state.
        for (const runId of runsAwaitingOutcome(chat)) {
          active.add(runId)
          if (checking.has(runId) || (!immediate && now - (lastSignal.current.get(runId) ?? 0) < STATUS_CHECK_MS)) continue
          lastSignal.current.set(runId, now)
          void settle(conversationId, botId, runId)
        }
      }
      for (const runId of lastSignal.current.keys()) if (!active.has(runId)) lastSignal.current.delete(runId)
      for (const runId of retries.current.keys()) if (!active.has(runId)) clearRetry(runId)
    }

    const onWake = () => tick(true)
    const interval = setInterval(() => tick(false), STATUS_CHECK_MS)
    window.addEventListener("focus", onWake)
    window.addEventListener("online", onWake)
    return () => {
      closed = true
      verifyNowRef.current = null
      clearInterval(interval)
      window.removeEventListener("focus", onWake)
      window.removeEventListener("online", onWake)
      for (const off of followed.current.values()) off()
      followed.current.clear()
      for (const runId of [...retries.current.keys()]) clearRetry(runId)
      lastSignal.current.clear()
    }
  }, [])
}
