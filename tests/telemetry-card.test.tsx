import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TelemetryCard } from "../src/renderer/components/TelemetryCard.tsx"
import { ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
import { deriveTelemetryView } from "../src/renderer/state/run-metrics.ts"

describe("TelemetryCard and compact ConversationSidebar", () => {
  test("renders context occupancy, cache hit ratio, token speeds, and totals without inline styles", () => {
    const view = deriveTelemetryView({
      supported: true,
      metrics: {
        status: "observed",
        calls: 12,
        latest: {
          inputTokens: 105_600,
          outputTokens: 1_230,
          contextTokens: 106_830,
          cacheHitRatio: 0.984,
          cacheReadTokens: 103_910,
          cacheDenominatorTokens: 105_600,
          cacheMissTokens: 1_690,
          modelMs: 14_200,
          inputTokPerSec: 7_436.6,
          outputTokPerSec: 86.6,
          at: 1_700_000_000_000,
        },
        totals: {
          inputTokens: 1_120_000,
          outputTokens: 9_800,
          cacheReadTokens: 1_055_040,
          cacheDenominatorTokens: 1_120_000,
          cacheHitRatio: 0.942,
          modelMs: 120_000,
          inputTokPerSec: 9_333.3,
          outputTokPerSec: 81.7,
        },
      },
      modelLabel: "Qwen 4 Max",
      contextWindow: 256_000,
      streaming: false,
      liveOutputTokPerSec: null,
    })

    const html = renderToStaticMarkup(createElement(ConversationSidebar, {
      agentName: "flyclaw",
      agentRef: "o/a1",
      onClose: () => undefined,
      telemetry: view,
      schedules: [],
      schedulesSupported: true,
      schedulesError: null,
    }))

    expect(html).toContain("sidebar-head")
    expect(html).toContain('aria-label="运行指标"')
    expect(html).toContain("上下文")
    expect(html).toContain("41.7%")
    expect(html).toContain("107k / 256k")
    expect(html).toContain("命中率")
    expect(html).toContain("98.4%")
    expect(html).toContain("↑ 上行")
    expect(html).toContain("7.44k/s")
    expect(html).toContain("↓ 下行")
    expect(html).toContain("86.6/s")
    expect(html).toContain("12 次")
    expect(html).toContain("均命中 94.2%")
    // Strict CSP invariant: never emit inline style attributes.
    expect(html).not.toContain("style=")
  })

  test("renders live streaming estimate and honest remote fallback cleanly", () => {
    const liveHtml = renderToStaticMarkup(createElement(TelemetryCard, {
      view: deriveTelemetryView({
        supported: true,
        metrics: null,
        modelLabel: "Qwen 4 Max",
        contextWindow: 256_000,
        streaming: true,
        liveOutputTokPerSec: 53.2,
      }),
    }))
    expect(liveHtml).toContain("生成中")
    expect(liveHtml).toContain("~53.2/s")
    expect(liveHtml).toContain("实时估算")
    expect(liveHtml).toContain("窗口 256k")
    expect(liveHtml).not.toContain("style=")

    const remoteHtml = renderToStaticMarkup(createElement(TelemetryCard, {
      view: deriveTelemetryView({
        supported: false,
        metrics: null,
        modelLabel: null,
        contextWindow: null,
        streaming: false,
        liveOutputTokPerSec: null,
      }),
    }))
    expect(remoteHtml).toContain("远端引擎暂不提供本机用量明细")
    expect(remoteHtml).not.toContain("style=")
  })
})
