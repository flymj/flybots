import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LocalTraceMetricsReader, parseTraceMetrics, summarizeRunTurns, UNAVAILABLE_RUN_METRICS } from "../src/main/run-metrics.ts"
import { CHANNEL_SURFACES, CHANNELS, parsers } from "../src/shared/ipc.ts"
import { deriveTelemetryView, estimateTokens, formatCompactTokens, formatDuration, formatPercent, formatTokRate, recentRunIds, resolveEffectiveModel } from "../src/renderer/state/run-metrics.ts"
import { emptyChat, type ChatState, type Turn } from "../src/renderer/state/chat.ts"
import { emptyAnswer } from "../src/renderer/state/answer-stream.ts"
import { noActivity } from "../src/renderer/state/activity.ts"

const OWNER = "11111111-1111-4111-8111-111111111111"
const RUN_A = "22222222-2222-4222-8222-222222222222"
const RUN_B = "33333333-3333-4333-8333-333333333333"

describe("parseTraceMetrics and summarizeRunTurns", () => {
  test("parses OpenAI subset_of_input usage and refines rates with model.stop.model_ms", () => {
    const jsonl = [
      JSON.stringify({ kind: "run.started", at: 1000, detail: { prompt: "secret" } }),
      "{broken-json",
      JSON.stringify({ kind: "model.requested", at: 1000, detail: { turn: 1 } }),
      JSON.stringify({
        kind: "model.usage",
        at: 6200,
        detail: {
          status: "observed",
          input_tokens: 45573,
          output_tokens: 457,
          context_input_tokens: 45573,
          context_window_tokens: 46030,
          cache_status: "observed",
          cache_semantics: "subset_of_input",
          cache_read_tokens: 43520,
          cache_denominator_tokens: 45573,
          cache_hit_ratio: 43520 / 45573,
        },
      }),
      JSON.stringify({ kind: "model.stop", at: 6545, detail: { model_ms: 5545, reason: "tool_calls" } }),
    ].join("\n")

    const turns = parseTraceMetrics(jsonl)
    expect(turns).toHaveLength(1)
    const t = turns[0]!
    expect(t.inputTokens).toBe(45573)
    expect(t.outputTokens).toBe(457)
    expect(t.contextTokens).toBe(46030)
    expect(t.cacheReadTokens).toBe(43520)
    expect(t.cacheDenominatorTokens).toBe(45573)
    expect(t.cacheMissTokens).toBe(2053)
    expect(t.cacheHitRatio).toBeCloseTo(0.95495, 4)
    expect(t.modelMs).toBe(5545)
    expect(t.inputTokPerSec).toBeCloseTo(8218.8, 0)
    expect(t.outputTokPerSec).toBeCloseTo(82.4, 0)
  })

  test("handles Anthropic separate_from_input cache semantics and missing model.stop fallback", () => {
    const jsonl = [
      JSON.stringify({ kind: "model.requested", at: 10_000, detail: { turn: 1 } }),
      JSON.stringify({
        kind: "model.usage",
        at: 12_500,
        detail: {
          status: "observed",
          input_tokens: 500,
          output_tokens: 250,
          cache_status: "observed",
          cache_semantics: "separate_from_input",
          cache_read_tokens: 9000,
          cache_write_tokens: 500,
        },
      }),
    ].join("\n")

    const turns = parseTraceMetrics(jsonl)
    expect(turns).toHaveLength(1)
    expect(turns[0]!.inputTokens).toBe(10_000)
    expect(turns[0]!.contextTokens).toBe(10_250)
    expect(turns[0]!.cacheHitRatio).toBeCloseTo(0.9, 4)
    expect(turns[0]!.modelMs).toBe(2500)
    expect(turns[0]!.inputTokPerSec).toBe(4000)
    expect(turns[0]!.outputTokPerSec).toBe(100)
  })

  test("handles unobserved cache and aggregates across turns", () => {
    const jsonl = [
      JSON.stringify({ kind: "model.usage", at: 2000, detail: { status: "unavailable" } }),
      JSON.stringify({ kind: "model.requested", at: 3000 }),
      JSON.stringify({
        kind: "model.usage",
        at: 5000,
        detail: { status: "observed", input_tokens: 2000, output_tokens: 200, cache_status: "not_reported" },
      }),
      JSON.stringify({ kind: "model.stop", at: 5000, detail: { model_ms: 2000 } }),
      JSON.stringify({ kind: "model.requested", at: 6000 }),
      JSON.stringify({
        kind: "model.usage",
        at: 8000,
        detail: {
          status: "observed",
          input_tokens: 4000,
          output_tokens: 400,
          cache_status: "observed",
          cache_read_tokens: 3000,
          cache_denominator_tokens: 4000,
        },
      }),
      JSON.stringify({ kind: "model.stop", at: 8000, detail: { model_ms: 2000 } }),
    ].join("\n")

    const turns = parseTraceMetrics(jsonl)
    expect(turns).toHaveLength(2)
    expect(turns[0]!.cacheHitRatio).toBeNull()
    const summary = summarizeRunTurns(turns)
    expect(summary.status).toBe("observed")
    expect(summary.calls).toBe(2)
    expect(summary.latest?.inputTokens).toBe(4000)
    expect(summary.totals?.inputTokens).toBe(6000)
    expect(summary.totals?.outputTokens).toBe(600)
    expect(summary.totals?.cacheHitRatio).toBeCloseTo(0.75, 4)
    expect(summary.totals?.inputTokPerSec).toBe(1500)
    expect(summary.totals?.outputTokPerSec).toBe(150)
    expect(summarizeRunTurns([])).toEqual(UNAVAILABLE_RUN_METRICS)
  })
})

describe("LocalTraceMetricsReader security and caching", () => {
  test("reads valid trace files, caches by stat, and blocks traversal or symlinks", () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-metrics-"))
    try {
      const ownerDir = join(dir, "traces", "personal", OWNER)
      mkdirSync(ownerDir, { recursive: true })
      const line1 = JSON.stringify({
        kind: "model.usage",
        at: 2000,
        detail: { status: "observed", input_tokens: 1000, output_tokens: 100, cache_status: "observed", cache_read_tokens: 800, cache_denominator_tokens: 1000 },
      }) + "\n" + JSON.stringify({ kind: "model.stop", at: 2000, detail: { model_ms: 1000 } }) + "\n"
      writeFileSync(join(ownerDir, `${RUN_A}.jsonl`), line1, "utf8")

      // Symlinked run file must be ignored.
      const secretPath = join(dir, "secret.jsonl")
      writeFileSync(secretPath, line1, "utf8")
      symlinkSync(secretPath, join(ownerDir, `${RUN_B}.jsonl`))

      const reader = new LocalTraceMetricsReader()
      const first = reader.read(dir, OWNER, [RUN_A, RUN_B])
      expect(first.status).toBe("observed")
      expect(first.calls).toBe(1)
      expect(first.latest?.inputTokens).toBe(1000)

      // Path traversal and non-UUID identifiers are rejected cleanly.
      expect(reader.read(dir, "../etc", [RUN_A])).toEqual(UNAVAILABLE_RUN_METRICS)
      expect(reader.read(dir, OWNER, ["../../secret"])).toEqual(UNAVAILABLE_RUN_METRICS)
      expect(reader.read(undefined, OWNER, [RUN_A])).toEqual(UNAVAILABLE_RUN_METRICS)

      // Updating the file invalidates cache (size changes).
      writeFileSync(join(ownerDir, `${RUN_A}.jsonl`), line1 + line1, "utf8")
      const second = reader.read(dir, OWNER, [RUN_A])
      expect(second.calls).toBe(2)
      expect(second.totals?.inputTokens).toBe(2000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("runs.metrics IPC contract", () => {
  test("stays main-window only and enforces bounded runIds", () => {
    expect(CHANNEL_SURFACES[CHANNELS.runsMetrics]).toEqual(["main"])
    expect(parsers[CHANNELS.runsMetrics]({ botId: "voxloom", ownerAccountId: OWNER, runIds: [RUN_A] })).toEqual({
      botId: "voxloom",
      ownerAccountId: OWNER,
      runIds: [RUN_A],
    })
    expect(() => parsers[CHANNELS.runsMetrics]({ botId: "voxloom", ownerAccountId: OWNER, runIds: [] })).toThrow()
    expect(() => parsers[CHANNELS.runsMetrics]({
      botId: "voxloom",
      ownerAccountId: OWNER,
      runIds: Array.from({ length: 17 }, (_, i) => `run-${i}`),
    })).toThrow()
    expect(() => parsers[CHANNELS.runsMetrics]({ botId: "voxloom", ownerAccountId: OWNER, runIds: [RUN_A], extra: true })).toThrow()
  })
})

describe("renderer telemetry helpers", () => {
  test("resolves effective model context window, formats numbers, and derives alert levels", () => {
    const choices = [
      { id: "m1", label: "Qwen 4 Max", isDefault: true, contextWindow: 256_000 },
      { id: "m2", label: "Claude Sonnet", isDefault: false, contextWindow: 200_000 },
    ]
    expect(resolveEffectiveModel({ kind: "default" }, choices)).toEqual({ label: "Qwen 4 Max", contextWindow: 256_000 })
    expect(resolveEffectiveModel({ kind: "pinned", id: "m2" }, choices)).toEqual({ label: "Claude Sonnet", contextWindow: 200_000 })
    expect(resolveEffectiveModel({ kind: "pinned", id: "missing" }, choices)).toEqual({ label: "missing", contextWindow: null })

    expect(formatCompactTokens(840)).toBe("840")
    expect(formatCompactTokens(45_620)).toBe("45.6k")
    expect(formatCompactTokens(256_000)).toBe("256k")
    expect(formatCompactTokens(1_125_000)).toBe("1.13M")
    expect(formatTokRate(82.4)).toBe("82.4/s")
    expect(formatTokRate(42.1, true)).toBe("~42.1/s")
    expect(formatTokRate(18_240)).toBe("18.2k/s")
    expect(formatPercent(0.9842)).toBe("98.4%")
    expect(formatDuration(14_230)).toBe("14.2s")
    expect(estimateTokens("你好世界 hello world")).toBeGreaterThan(5)

    const turn = (runId: string | null, silent = false): Turn => ({
      key: runId ?? "local",
      runId,
      input: "hi",
      answer: emptyAnswer,
      status: "completed",
      phase: null,
      question: null,
      failure: null,
      streamError: null,
      streamEnded: true,
      run: runId === null ? null : {
        runId,
        title: "Test",
        input: "hi",
        status: "completed",
        revision: 1,
        cancellationRequested: false,
        conversation: "conv-1",
        createdAt: 1,
        question: null,
        resultText: silent ? null : "ok",
        approvals: [],
        changes: [],
        ...(silent ? { outcomeKind: "silent" as const } : {}),
      },
      activity: noActivity,
    })
    const chat: ChatState = {
      ...emptyChat,
      turns: [turn("r1"), turn(null), turn("r2", true), turn("r3"), turn("r3")],
    }
    expect(recentRunIds(chat)).toEqual(["r1", "r3"])

    const highView = deriveTelemetryView({
      supported: true,
      metrics: {
        status: "observed",
        calls: 3,
        latest: {
          inputTokens: 230_000,
          outputTokens: 2_000,
          contextTokens: 232_000,
          cacheHitRatio: 0.92,
          cacheReadTokens: 211_600,
          cacheDenominatorTokens: 230_000,
          cacheMissTokens: 18_400,
          modelMs: 10_000,
          inputTokPerSec: 23_000,
          outputTokPerSec: 200,
          at: 10_000,
        },
        totals: {
          inputTokens: 500_000,
          outputTokens: 4_000,
          cacheReadTokens: 450_000,
          cacheDenominatorTokens: 500_000,
          cacheHitRatio: 0.9,
          modelMs: 25_000,
          inputTokPerSec: 20_000,
          outputTokPerSec: 160,
        },
      },
      modelLabel: "Qwen 4 Max",
      contextWindow: 256_000,
      streaming: true,
      liveOutputTokPerSec: 64.5,
    })
    expect(highView.context.level).toBe("high")
    expect(highView.cache.level).toBe("good")
    expect(highView.downstream.approx).toBe(true)
    expect(highView.downstream.rate).toBe(64.5)
    expect(highView.upstream.rate).toBe(23_000)
  })
})
