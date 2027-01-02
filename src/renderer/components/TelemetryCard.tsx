// Compact runtime telemetry summary card for the right Agent sidebar:
// context occupancy, cache hit ratio, upstream/downstream token speed, and cumulative session totals.
import { formatCompactTokens, formatDuration, formatPercent, formatTokRate, type TelemetryView } from "../state/run-metrics.ts"

export function TelemetryCard({ view }: { view: TelemetryView }) {
  const ctxUsed = formatCompactTokens(view.context.used)
  const ctxWin = formatCompactTokens(view.context.window)
  const ctxSub = view.context.used !== null && view.context.window !== null
    ? `${ctxUsed} / ${ctxWin}`
    : view.context.used !== null
      ? `${ctxUsed} tok`
      : view.context.window !== null
        ? `窗口 ${ctxWin}`
        : "窗口未知"

  const cacheSub = view.cache.read !== null && view.cache.denom !== null
    ? `${formatCompactTokens(view.cache.read)} / ${formatCompactTokens(view.cache.denom)}`
    : view.calls > 0
      ? "未上报缓存"
      : "暂无样本"

  const upSub = view.upstream.tokens !== null
    ? `${view.upstream.isAvg ? "均速 · " : ""}入 ${formatCompactTokens(view.upstream.tokens)}`
    : "等待调用"

  const downLatency = formatDuration(view.downstream.modelMs)
  const downSub = view.downstream.approx
    ? "实时估算"
    : view.downstream.tokens !== null
      ? `${view.downstream.isAvg ? "均速 · " : ""}出 ${formatCompactTokens(view.downstream.tokens)}${downLatency !== "" ? ` · ${downLatency}` : ""}`
      : "等待调用"

  const ctxTitle = view.context.used !== null && view.context.window !== null
    ? `上下文占用：${view.context.used.toLocaleString("en-US")} / ${view.context.window.toLocaleString("en-US")} tokens (${formatPercent(view.context.ratio)})`
    : "上下文占用（最新一次模型调用）"

  const cacheTitle = view.cache.read !== null && view.cache.denom !== null
    ? `缓存命中：${view.cache.read.toLocaleString("en-US")} / ${view.cache.denom.toLocaleString("en-US")} tokens` + (view.cache.miss !== null ? `（未命中 ${view.cache.miss.toLocaleString("en-US")}）` : "")
    : "Prompt 缓存命中率"

  return (
    <section className="inspector-card telemetry-card" aria-label="运行指标">
      <div className="telemetry-head">
        <span className="telemetry-title">
          {view.streaming && <span className="telemetry-live-dot" aria-hidden="true" />}
          <span>运行指标</span>
        </span>
        <span className="telemetry-model" title={view.modelLabel ?? undefined}>
          {view.streaming ? "生成中" : (view.modelLabel ?? (view.calls > 0 ? `${view.calls} 次调用` : "待机"))}
        </span>
      </div>

      <div className="telemetry-gauges">
        <div className="telemetry-metric" title={ctxTitle}>
          <div className="telemetry-row">
            <span className="telemetry-label">上下文</span>
            <span className={`telemetry-val is-${view.context.level}`}>
              {view.context.ratio !== null ? formatPercent(view.context.ratio) : (view.context.used !== null ? ctxUsed : "—")}
            </span>
          </div>
          <progress
            className="telemetry-bar"
            data-level={view.context.level}
            value={view.context.pct}
            max={100}
            aria-label="上下文占用率"
          />
          <span className="telemetry-sub">{ctxSub}</span>
        </div>

        <div className="telemetry-metric" title={cacheTitle}>
          <div className="telemetry-row">
            <span className="telemetry-label">命中率</span>
            <span className={`telemetry-val is-${view.cache.level}`}>
              {formatPercent(view.cache.ratio)}
            </span>
          </div>
          <progress
            className="telemetry-bar"
            data-level={view.cache.level}
            value={view.cache.pct}
            max={100}
            aria-label="缓存命中率"
          />
          <span className="telemetry-sub">{cacheSub}</span>
        </div>
      </div>

      <div className="telemetry-speeds">
        <div className="telemetry-speed" title="最近一次模型调用的输入吞吐（Input tokens / 模型耗时）">
          <div className="telemetry-row">
            <span className="telemetry-label">↑ 上行</span>
            <span className="telemetry-val">{formatTokRate(view.upstream.rate)}</span>
          </div>
          <span className="telemetry-sub">{upSub}</span>
        </div>

        <div className="telemetry-speed" title={view.downstream.approx ? "流式输出实时估算速率" : "最近一次模型调用的输出吞吐（Output tokens / 模型耗时）"}>
          <div className="telemetry-row">
            <span className="telemetry-label">↓ 下行</span>
            <span className={`telemetry-val${view.downstream.approx ? " is-live" : ""}`}>
              {formatTokRate(view.downstream.rate, view.downstream.approx)}
            </span>
          </div>
          <span className="telemetry-sub">{downSub}</span>
        </div>
      </div>

      {view.totals !== null ? (
        <div className="telemetry-foot" title="当前对话最近轮次累计用量">
          <span>{view.totals.calls} 次</span>
          <span>↑ {formatCompactTokens(view.totals.inputTokens)}</span>
          <span>↓ {formatCompactTokens(view.totals.outputTokens)}</span>
          {view.totals.cacheHitRatio !== null && <span>均命中 {formatPercent(view.totals.cacheHitRatio)}</span>}
        </div>
      ) : (
        <div className="telemetry-foot is-muted">
          <span>{view.supported ? "发送消息后显示命中率与速率" : "远端引擎暂不提供本机用量明细"}</span>
        </div>
      )}
    </section>
  )
}
