import type { WatchModeView, WatchViewModel } from "../../shared/model.ts"

import type { WatchAction, WatchFeedback } from "../state/watches.ts"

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
  pending: ReadonlyMap<string, WatchAction>
  feedback: ReadonlyMap<string, WatchFeedback>
  listError: string | null
  onCheckNow(watchId: string): void
  onCancel(watchId: string): void
  onRefresh(): void
  onDismiss(watchId: string): void
}

/**
 * Compact strip docked above the composer showing active background Watches for the current Agent.
 * Gives transparent visibility into zero-LLM MCP probes, MCP Tasks, push callbacks, and agent checks.
 */
export function WatchDock({ watches, now, pending, feedback, listError, onCheckNow, onCancel, onRefresh, onDismiss }: WatchDockProps) {
  const active = watches.filter((item) => item.status === "active")
  if (active.length === 0 && feedback.size === 0 && listError === null) return null

  return (
    <section className="watch-dock" aria-label="后台监控">
      {active.length > 0 && <p className="watch-dock-count muted">后台监控中（{active.length}）</p>}
      {listError !== null && (
        <div className="watch-item">
          <p className="warn-text" role="alert">无法读取后台监控列表。{listError}</p>
          <button type="button" className="quiet" onClick={onRefresh}>刷新监控列表</button>
        </div>
      )}
      {[...feedback].map(([watchId, outcome]) => (
        <div key={watchId} className="watch-item watch-line">
          <span className={outcome.kind === "error" ? "warn-text" : undefined} role={outcome.kind === "error" ? "alert" : "status"}>{outcome.text}</span>
          <div className="watch-actions">
            {outcome.kind === "error" && <button type="button" className="quiet" onClick={onRefresh}>刷新监控列表</button>}
            <button type="button" className="quiet" onClick={() => onDismiss(watchId)}>关闭提示</button>
          </div>
        </div>
      ))}
      {active.map((watch) => {
        const action = pending.get(watch.watchId)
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
                    disabled={action !== undefined}
                    onClick={() => onCheckNow(watch.watchId)}
                  >
                    {action === "check" ? "检查中…" : "立即检查"}
                  </button>
                )}
                <button
                  type="button"
                  className="quiet"
                  disabled={action !== undefined}
                  onClick={() => onCancel(watch.watchId)}
                >
                  {action === "cancel" ? "取消中…" : "取消"}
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
