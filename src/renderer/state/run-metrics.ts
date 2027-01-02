// Pure projection and formatting for conversation runtime telemetry (cache hit ratio, context occupancy, token speeds).
import type { AgentModelView, ModelChoiceView, RunMetricsView } from "../../shared/model.ts"
import { visibleTurns, type ChatState } from "./chat.ts"

export const MAX_TELEMETRY_RUNS = 16

export type ContextLevel = "idle" | "normal" | "warn" | "high"
export type CacheLevel = "idle" | "low" | "mid" | "good"

export interface TelemetryView {
  supported: boolean
  streaming: boolean
  modelLabel: string | null
  calls: number
  context: {
    used: number | null
    window: number | null
    ratio: number | null
    pct: number
    level: ContextLevel
  }
  cache: {
    ratio: number | null
    pct: number
    read: number | null
    denom: number | null
    miss: number | null
    level: CacheLevel
  }
  upstream: {
    rate: number | null
    tokens: number | null
    isAvg: boolean
  }
  downstream: {
    rate: number | null
    approx: boolean
    tokens: number | null
    modelMs: number | null
    isAvg: boolean
  }
  totals: {
    calls: number
    inputTokens: number
    outputTokens: number
    cacheHitRatio: number | null
    inputTokPerSec: number | null
    outputTokPerSec: number | null
  } | null
}

/** Resolves the Agent's active model label and declared context window from the engine's model catalog. */
export function resolveEffectiveModel(
  current: AgentModelView | undefined,
  choices: readonly ModelChoiceView[] | null,
): { label: string | null; contextWindow: number | null } {
  if (choices !== null && choices.length > 0) {
    const matched = current?.kind === "pinned"
      ? choices.find((choice) => choice.id === current.id)
      : choices.find((choice) => choice.isDefault)
    if (matched !== undefined) {
      return {
        label: matched.label,
        contextWindow: typeof matched.contextWindow === "number" && matched.contextWindow > 0 ? matched.contextWindow : null,
      }
    }
  }
  if (current?.kind === "pinned") return { label: current.id, contextWindow: null }
  return { label: null, contextWindow: null }
}

/** Collects up to `max` newest non-null run ids in chronological order (oldest first) for telemetry aggregation. */
export function recentRunIds(chat: ChatState, max = MAX_TELEMETRY_RUNS): string[] {
  const seen = new Set<string>()
  const collected: string[] = []
  const turns = visibleTurns(chat)
  for (let i = turns.length - 1; i >= 0 && collected.length < max; i -= 1) {
    const id = turns[i]!.runId
    if (id === null || seen.has(id)) continue
    seen.add(id)
    collected.push(id)
  }
  collected.reverse()
  return collected
}

/** CJK-aware lightweight token estimate used only for live streaming decode speed (`~`) before provider usage lands. */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if ((code >= 0x3000 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff)) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return cjk * 0.8 + other / 3.8
}

export function formatCompactTokens(tokens: number | null): string {
  if (tokens === null || !Number.isFinite(tokens) || tokens < 0) return "—"
  if (tokens < 1_000) return `${Math.round(tokens)}`
  if (tokens < 100_000) return `${(tokens / 1_000).toFixed(1).replace(/\.0$/u, "")}k`
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`
  return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/u, "")}M`
}

export function formatTokRate(rate: number | null, approx = false): string {
  if (rate === null || !Number.isFinite(rate) || rate < 0) return "—"
  const prefix = approx ? "~" : ""
  if (rate >= 10_000) return `${prefix}${(rate / 1_000).toFixed(1).replace(/\.0$/u, "")}k/s`
  if (rate >= 1_000) return `${prefix}${(rate / 1_000).toFixed(2).replace(/\.?0+$/u, "")}k/s`
  if (rate >= 100) return `${prefix}${Math.round(rate)}/s`
  return `${prefix}${rate.toFixed(1)}/s`
}

export function formatPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio) || ratio < 0) return "—"
  const pct = ratio * 100
  if (pct >= 99.95) return "100%"
  if (pct >= 10) return `${pct.toFixed(1)}%`
  return `${pct.toFixed(1)}%`
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return ""
  if (ms < 1_000) return `${Math.round(ms)}ms`
  const sec = ms / 1_000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec - min * 60)
  return `${min}m${rem}s`
}

function clampPct(ratio: number | null): number {
  if (ratio === null || !Number.isFinite(ratio)) return 0
  return Math.min(100, Math.max(0, Math.round(ratio * 1000) / 10))
}

export function deriveTelemetryView(input: {
  supported: boolean
  metrics: RunMetricsView | null
  modelLabel: string | null
  contextWindow: number | null
  streaming: boolean
  liveOutputTokPerSec: number | null
}): TelemetryView {
  const { supported, metrics, modelLabel, contextWindow, streaming, liveOutputTokPerSec } = input
  const observed = supported && metrics !== null && metrics.status === "observed" && metrics.latest !== null
  const latest = observed ? metrics.latest! : null
  const totals = observed ? metrics.totals : null

  const used = latest?.contextTokens ?? null
  const contextRatio = used !== null && contextWindow !== null && contextWindow > 0 ? used / contextWindow : null
  const contextLevel: ContextLevel = contextRatio === null
    ? "idle"
    : contextRatio >= 0.88 ? "high"
    : contextRatio >= 0.7 ? "warn"
    : "normal"

  const cacheRatio = latest?.cacheHitRatio ?? totals?.cacheHitRatio ?? null
  const cacheLevel: CacheLevel = cacheRatio === null
    ? "idle"
    : cacheRatio >= 0.7 ? "good"
    : cacheRatio >= 0.3 ? "mid"
    : "low"

  const latestUp = latest?.inputTokPerSec ?? null
  const avgUp = totals?.inputTokPerSec ?? null
  const upstreamRate = latestUp ?? avgUp

  const useLiveDown = streaming && liveOutputTokPerSec !== null
  const latestDown = latest?.outputTokPerSec ?? null
  const avgDown = totals?.outputTokPerSec ?? null
  const downstreamRate = useLiveDown ? liveOutputTokPerSec : (latestDown ?? avgDown)

  return {
    supported,
    streaming,
    modelLabel,
    calls: observed ? metrics.calls : 0,
    context: {
      used,
      window: contextWindow,
      ratio: contextRatio,
      pct: clampPct(contextRatio),
      level: contextLevel,
    },
    cache: {
      ratio: cacheRatio,
      pct: clampPct(cacheRatio),
      read: latest?.cacheReadTokens ?? (totals && totals.cacheDenominatorTokens > 0 ? totals.cacheReadTokens : null),
      denom: latest?.cacheDenominatorTokens ?? (totals && totals.cacheDenominatorTokens > 0 ? totals.cacheDenominatorTokens : null),
      miss: latest?.cacheMissTokens ?? (totals && totals.cacheDenominatorTokens > 0 ? Math.max(0, totals.cacheDenominatorTokens - totals.cacheReadTokens) : null),
      level: cacheLevel,
    },
    upstream: {
      rate: upstreamRate,
      tokens: latest?.inputTokens ?? null,
      isAvg: latestUp === null && avgUp !== null,
    },
    downstream: {
      rate: downstreamRate,
      approx: useLiveDown,
      tokens: latest?.outputTokens ?? null,
      modelMs: latest?.modelMs ?? null,
      isAvg: !useLiveDown && latestDown === null && avgDown !== null,
    },
    totals: observed && totals !== null ? {
      calls: metrics.calls,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheHitRatio: totals.cacheHitRatio,
      inputTokPerSec: totals.inputTokPerSec,
      outputTokPerSec: totals.outputTokPerSec,
    } : null,
  }
}
