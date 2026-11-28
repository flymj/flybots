import type { WatchModeView, WatchViewModel } from "../../shared/model.ts"

const MODE_LABELS: Record<WatchModeView, string> = {
  mcp_tool: "自动轮询",
  mcp_task: "MCP 任务",
  event: "等待回调",
  agent_check: "后台巡检",
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1_000))
  if (sec < 60) return `${sec}秒`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return rem === 0 ? `${min}分` : `${min}分${rem}秒`
  const hrs = Math.floor(min / 60)
  const remMin = min % 60
  return remMin === 0 ? `${hrs}小时` : `${hrs}小时${remMin}分`
}

export interface WatchDockProps {
  watches: readonly WatchViewModel[]
  now: number
  busyIds: ReadonlySet<string>
  onCheckNow(watchId: string): void
  onCancel(watchId: string): void
}

/**
 * Compact strip docked above the composer showing active background Watches for the current Agent.
 * Gives transparent visibility into zero-LLM MCP probes, MCP Tasks, push callbacks, and agent checks.
 */
export function WatchDock({ watches, now, busyIds, onCheckNow, onCancel }: WatchDockProps) {
  const active = watches.filter((item) => item.status === "active")
  if (active.length === 0) return null

  return (
    <section className="watch-dock" aria-label={`后台监控中（${active.length}）`}>
      <p className="watch-dock-count muted">后台监控中（{active.length}）</p>
      {active.map((watch) => {
        const busy = busyIds.has(watch.watchId)
        const elapsed = formatDuration(Math.max(0, now - watch.createdAt))
        const nextIn = watch.nextCheckAt === null
          ? watch.mode === "event" ? "等待外部推送" : null
          : watch.nextCheckAt <= now
            ? "即将复检"
            : `${formatDuration(watch.nextCheckAt - now)}后复检`
        return (
          <div key={watch.watchId} className="watch-item">
            <div className="watch-line">
              <span className="watch-dot" aria-hidden="true" />
              <span className="watch-title">{watch.title}</span>
              <span className="watch-badge">{MODE_LABELS[watch.mode]}</span>
              <span className="watch-meta muted">
                已等 {elapsed}
                {watch.checksRun > 0 ? ` · 已检 ${watch.checksRun}/${watch.maxChecks}` : ""}
                {nextIn !== null ? ` · ${nextIn}` : ""}
              </span>
              <div className="watch-actions">
                {watch.mode !== "event" && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => onCheckNow(watch.watchId)}
                  >
                    {busy ? "检查中…" : "立即检查"}
                  </button>
                )}
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => onCancel(watch.watchId)}
                >
                  取消
                </button>
              </div>
            </div>
            {(watch.lastProbeSummary !== null || watch.lastError !== null) && (
              <p className={`watch-summary ${watch.lastError !== null ? "warn-text" : "muted"}`}>
                {watch.lastError !== null ? `异常：${watch.lastError}` : watch.lastProbeSummary}
              </p>
            )}
          </div>
        )
      })}
    </section>
  )
}
