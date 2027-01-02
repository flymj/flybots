// Read-only numeric telemetry reader for local VoxLoom personal run traces.
// Reads `<dataDir>/traces/personal/<ownerAccountId>/<runId>.jsonl` inside the main process and projects ONLY bounded
// numeric usage/timing counters (hit ratio, context occupancy, input/output token rates). Never returns paths, prompts,
// tool arguments, model text, or identifiers beyond numeric metrics.
import { lstatSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { RunMetricsView, RunTurnMetricsView } from "../shared/model.ts"

const TRACE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const MAX_TRACE_BYTES = 8 * 1024 * 1024
const MAX_CACHE_ENTRIES = 64
export const MAX_METRICS_RUNS = 16

export const UNAVAILABLE_RUN_METRICS: RunMetricsView = Object.freeze({
  status: "unavailable",
  calls: 0,
  latest: null,
  totals: null,
})

const nonNegInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null

const nonNegFinite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null

const round1 = (value: number): number => Math.round(value * 10) / 10

function tokPerSec(tokens: number, ms: number | null): number | null {
  if (ms === null || ms < 50 || tokens < 0) return null
  const rate = tokens / (ms / 1000)
  return Number.isFinite(rate) ? round1(rate) : null
}

/**
 * Parses model usage and timing steps from one VoxLoom personal trace JSONL string.
 * Pure and tolerant: skips malformed lines and ignores all non-usage trace payloads.
 */
export function parseTraceMetrics(jsonl: string): RunTurnMetricsView[] {
  const turns: RunTurnMetricsView[] = []
  let pendingRequestedAt: number | null = null
  let pendingTurn: RunTurnMetricsView | null = null

  for (const line of jsonl.split("\n")) {
    if (line.length === 0 || !line.includes('"model.')) continue
    let raw: unknown
    try { raw = JSON.parse(line) } catch { continue }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    const step = raw as Record<string, unknown>
    const kind = step.kind
    const at = nonNegInt(step.at) ?? 0
    const detail = typeof step.detail === "object" && step.detail !== null && !Array.isArray(step.detail)
      ? step.detail as Record<string, unknown>
      : null

    if (kind === "model.requested") {
      pendingRequestedAt = at > 0 ? at : null
      pendingTurn = null
      continue
    }

    if (kind === "model.usage" && detail !== null) {
      if (detail.status !== "observed") continue
      const rawInput = nonNegInt(detail.input_tokens)
      const outputTokens = nonNegInt(detail.output_tokens)
      if (rawInput === null && outputTokens === null) continue
      const cacheObserved = detail.cache_status === "observed"
      const cacheReadRaw = cacheObserved ? nonNegInt(detail.cache_read_tokens ?? detail.cached_tokens) : null
      const cacheWriteRaw = cacheObserved ? (nonNegInt(detail.cache_write_tokens) ?? 0) : null
      const separate = detail.cache_semantics === "separate_from_input"
      const contextInputRaw = nonNegInt(detail.context_input_tokens)
      const inputTokens = contextInputRaw
        ?? (separate && rawInput !== null && cacheReadRaw !== null ? rawInput + cacheReadRaw + (cacheWriteRaw ?? 0) : rawInput ?? 0)
      const out = outputTokens ?? 0
      const contextWindowRaw = nonNegInt(detail.context_window_tokens)
      const contextTokens = contextWindowRaw !== null && contextWindowRaw >= inputTokens ? contextWindowRaw : inputTokens + out

      const cacheDenominatorRaw = cacheObserved ? (nonNegInt(detail.cache_denominator_tokens) ?? inputTokens) : null
      let cacheHitRatio: number | null = null
      let cacheReadTokens: number | null = null
      let cacheDenominatorTokens: number | null = null
      let cacheMissTokens: number | null = null
      if (cacheObserved && cacheReadRaw !== null && cacheDenominatorRaw !== null && cacheDenominatorRaw > 0) {
        const clampedRead = Math.min(cacheReadRaw, cacheDenominatorRaw)
        const reportedRatio = nonNegFinite(detail.cache_hit_ratio)
        cacheReadTokens = clampedRead
        cacheDenominatorTokens = cacheDenominatorRaw
        cacheMissTokens = Math.max(0, cacheDenominatorRaw - clampedRead)
        cacheHitRatio = reportedRatio !== null && reportedRatio <= 1 ? reportedRatio : clampedRead / cacheDenominatorRaw
      }

      const deltaMs = pendingRequestedAt !== null && at > pendingRequestedAt ? at - pendingRequestedAt : null
      const turn: RunTurnMetricsView = {
        inputTokens,
        outputTokens: out,
        contextTokens,
        cacheHitRatio,
        cacheReadTokens,
        cacheDenominatorTokens,
        cacheMissTokens,
        modelMs: deltaMs,
        inputTokPerSec: tokPerSec(inputTokens, deltaMs),
        outputTokPerSec: tokPerSec(out, deltaMs),
        at,
      }
      turns.push(turn)
      pendingTurn = turn
      continue
    }

    if (kind === "model.stop" && detail !== null && pendingTurn !== null) {
      const modelMs = nonNegFinite(detail.model_ms)
      if (modelMs !== null && modelMs > 0) {
        const roundedMs = Math.round(modelMs)
        pendingTurn.modelMs = roundedMs
        pendingTurn.inputTokPerSec = tokPerSec(pendingTurn.inputTokens, roundedMs)
        pendingTurn.outputTokPerSec = tokPerSec(pendingTurn.outputTokens, roundedMs)
      }
      pendingRequestedAt = null
      pendingTurn = null
    }
  }

  return turns
}

/** Combines observed model turns (oldest to newest) into one RunMetricsView summary. */
export function summarizeRunTurns(turns: readonly RunTurnMetricsView[]): RunMetricsView {
  if (turns.length === 0) return UNAVAILABLE_RUN_METRICS
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheDenominatorTokens = 0
  let timedModelMs = 0
  let timedInputTokens = 0
  let timedOutputTokens = 0

  for (const turn of turns) {
    inputTokens += turn.inputTokens
    outputTokens += turn.outputTokens
    if (turn.cacheReadTokens !== null && turn.cacheDenominatorTokens !== null && turn.cacheDenominatorTokens > 0) {
      cacheReadTokens += turn.cacheReadTokens
      cacheDenominatorTokens += turn.cacheDenominatorTokens
    }
    if (turn.modelMs !== null && turn.modelMs >= 50) {
      timedModelMs += turn.modelMs
      timedInputTokens += turn.inputTokens
      timedOutputTokens += turn.outputTokens
    }
  }

  const latest = turns[turns.length - 1]!
  return {
    status: "observed",
    calls: turns.length,
    latest,
    totals: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheDenominatorTokens,
      cacheHitRatio: cacheDenominatorTokens > 0 ? Math.min(1, cacheReadTokens / cacheDenominatorTokens) : null,
      modelMs: timedModelMs,
      inputTokPerSec: timedModelMs >= 50 ? tokPerSec(timedInputTokens, timedModelMs) : null,
      outputTokPerSec: timedModelMs >= 50 ? tokPerSec(timedOutputTokens, timedModelMs) : null,
    },
  }
}

interface CacheEntry { mtimeMs: number; size: number; turns: RunTurnMetricsView[] }

export class LocalTraceMetricsReader {
  readonly #cache = new Map<string, CacheEntry>()

  read(dataDir: string | undefined, ownerAccountId: string, runIds: readonly string[]): RunMetricsView {
    if (dataDir === undefined || dataDir === "" || !TRACE_UUID.test(ownerAccountId)) return UNAVAILABLE_RUN_METRICS
    const collected: RunTurnMetricsView[] = []
    for (const runId of runIds.slice(-MAX_METRICS_RUNS)) {
      if (!TRACE_UUID.test(runId)) continue
      const turns = this.#readFile(join(dataDir, "traces", "personal", ownerAccountId, `${runId}.jsonl`))
      if (turns.length > 0) collected.push(...turns)
    }
    return summarizeRunTurns(collected)
  }

  #readFile(path: string): RunTurnMetricsView[] {
    let stat: ReturnType<typeof lstatSync>
    try { stat = lstatSync(path) } catch { return [] }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > MAX_TRACE_BYTES) return []
    const cached = this.#cache.get(path)
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.turns
    }
    let text: string
    try { text = readFileSync(path, "utf8") } catch { return [] }
    const turns = parseTraceMetrics(text)
    if (this.#cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.#cache.keys().next().value
      if (oldest !== undefined) this.#cache.delete(oldest)
    }
    this.#cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, turns })
    return turns
  }
}

/** Resolves the local VoxLoom data directory for an active local sidecar (bundled/configured, or attached default). */
export function resolveLocalMetricsDataDir(sidecar: { dataDir?: string | undefined; view: { state: string } }, env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  if (sidecar.dataDir !== undefined && sidecar.dataDir !== "") return sidecar.dataDir
  if (sidecar.view.state === "attached" || sidecar.view.state === "running") {
    const fromEnv = env.VOXLOOM_DATA_DIR?.trim()
    return fromEnv ? fromEnv : join(homedir(), ".voxloom")
  }
  return undefined
}
