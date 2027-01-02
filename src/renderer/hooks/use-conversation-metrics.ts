// Live + trace-backed runtime telemetry for the active conversation's right inspector panel.
import { useEffect, useMemo, useRef, useState } from "react"
import type { AgentModelView, ModelChoiceView, RunMetricsView } from "../../shared/model.ts"
import { activeTurn, type ChatState } from "../state/chat.ts"
import { deriveTelemetryView, estimateTokens, recentRunIds, resolveEffectiveModel, type TelemetryView } from "../state/run-metrics.ts"

const ACTIVE_POLL_MS = 2_500
const LIVE_MIN_ELAPSED_MS = 250
const LIVE_MIN_DELTA_TOKENS = 4

export function useConversationMetrics(options: {
  enabled: boolean
  botId: string | null
  ownerAccountId: string | null
  conversationId: string | null
  chat: ChatState
  choices: readonly ModelChoiceView[] | null
  agentModel: AgentModelView | undefined
}): TelemetryView {
  const { enabled, botId, ownerAccountId, conversationId, chat, choices, agentModel } = options
  const supported = botId === "voxloom"
  const scopeKey = `${botId ?? ""}\0${ownerAccountId ?? ""}\0${conversationId ?? ""}`
  const runIds = useMemo(() => recentRunIds(chat), [chat])
  const runIdsKey = runIds.join(",")
  const active = activeTurn(chat)
  const activeRunId = active?.runId ?? null
  const activeStatus = active?.status ?? null
  const activeRevision = active?.run?.revision ?? 0
  const commitCount = active?.answer.commits.length ?? 0
  const pendingText = active?.answer.pending.map((item) => item.text).join("") ?? ""
  const pendingKey = active === null ? "" : `${active.key}:${active.answer.pending.map((item) => item.outputId).join(",")}`
  const isStreaming = active !== null && pendingText.length > 0

  const [fetched, setFetched] = useState<{ scopeKey: string; value: RunMetricsView } | null>(null)
  const seqRef = useRef(0)

  // Live streaming output velocity (approximate tok/s from incremental body.delta growth).
  const streamRef = useRef<{
    key: string
    startedAt: number
    startTokens: number
    lastLen: number
  } | null>(null)
  const [liveSpeed, setLiveSpeed] = useState<{ scopeKey: string; rate: number | null }>({ scopeKey, rate: null })

  useEffect(() => {
    if (!enabled || !isStreaming) {
      streamRef.current = null
      setLiveSpeed((prev) => (prev.scopeKey === scopeKey && prev.rate === null ? prev : { scopeKey, rate: null }))
      return
    }
    const now = performance.now()
    const currentTokens = estimateTokens(pendingText)
    const prev = streamRef.current
    if (prev === null || prev.key !== pendingKey || pendingText.length < prev.lastLen) {
      streamRef.current = { key: pendingKey, startedAt: now, startTokens: currentTokens, lastLen: pendingText.length }
      setLiveSpeed({ scopeKey, rate: null })
      return
    }
    prev.lastLen = pendingText.length
    const elapsedMs = now - prev.startedAt
    const deltaTokens = currentTokens - prev.startTokens
    if (elapsedMs >= LIVE_MIN_ELAPSED_MS && deltaTokens >= LIVE_MIN_DELTA_TOKENS) {
      const rate = Math.round((deltaTokens / (elapsedMs / 1000)) * 10) / 10
      setLiveSpeed({ scopeKey, rate })
    }
  }, [enabled, isStreaming, pendingKey, pendingText, scopeKey])

  // Authoritative local trace metrics read via main-process IPC (bounded numeric projection only).
  useEffect(() => {
    if (!enabled || !supported || botId === null || ownerAccountId === null || runIds.length === 0) return
    let cancelled = false
    const read = async () => {
      const seq = (seqRef.current += 1)
      try {
        const res = await window.flybots.runMetrics(botId, ownerAccountId, runIds)
        if (cancelled || seq !== seqRef.current || !res.ok) return
        setFetched({ scopeKey, value: res.value })
      } catch {
        // Ignore transient IPC read errors; next trigger will refresh.
      }
    }
    void read()
    if (activeRunId === null) return () => { cancelled = true }
    const timer = setInterval(() => { void read() }, ACTIVE_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [enabled, supported, botId, ownerAccountId, scopeKey, runIdsKey, activeRunId, activeStatus, activeRevision, commitCount])

  const metrics = fetched !== null && fetched.scopeKey === scopeKey && runIds.length > 0 ? fetched.value : null
  const liveOutputTokPerSec = liveSpeed.scopeKey === scopeKey ? liveSpeed.rate : null
  const { label: modelLabel, contextWindow } = useMemo(
    () => resolveEffectiveModel(agentModel, choices),
    [agentModel, choices],
  )

  return useMemo(() => deriveTelemetryView({
    supported,
    metrics,
    modelLabel,
    contextWindow,
    streaming: isStreaming,
    liveOutputTokPerSec,
  }), [supported, metrics, modelLabel, contextWindow, isStreaming, liveOutputTokPerSec])
}
