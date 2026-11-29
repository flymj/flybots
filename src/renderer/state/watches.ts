import type { FlybotsApi } from "../../shared/ipc.ts"
import type { WatchStatusView, WatchViewModel } from "../../shared/model.ts"

export type WatchAction = "check" | "cancel"
export interface WatchFeedback { kind: "success" | "error"; text: string }

export interface WatchScopeState {
  rows: readonly WatchViewModel[]
  pending: ReadonlyMap<string, WatchAction>
  feedback: ReadonlyMap<string, WatchFeedback>
  listError: string | null
}

export const emptyWatchScope: WatchScopeState = { rows: [], pending: new Map(), feedback: new Map(), listError: null }

const STATUS_LABELS: Record<WatchStatusView, string> = {
  active: "监控仍在运行",
  triggered: "监控已触发",
  completed: "监控已完成",
  expired: "监控已过期",
  cancelled: "监控已取消",
  failed: "监控已失败",
}

function watchKey(botId: string, agentId: string): string {
  return JSON.stringify([botId, agentId])
}

type WatchBridge = Pick<FlybotsApi, "listWatches" | "checkWatch" | "cancelWatch">

function applyWatchResult(rows: readonly WatchViewModel[], result: WatchViewModel): readonly WatchViewModel[] {
  const row = rows.find((item) => item.watchId === result.watchId)
  if (row === undefined) return rows
  // Terminal states are irreversible. For active rows, the probe count advances even
  // when the engine records a timestamp from before an overlapping probe.
  if (result.status !== "active") return rows.filter((item) => item.watchId !== result.watchId)
  if (row.checksRun > result.checksRun || (row.checksRun === result.checksRun && row.updatedAt > result.updatedAt)) return rows
  return rows.map((item) => item.watchId === result.watchId ? result : item)
}

export class Watches {
  #scopes = new Map<string, WatchScopeState>()
  #reads = new Map<string, Map<string, WatchViewModel>>()
  #listeners = new Set<() => void>()

  constructor(private readonly bridge: WatchBridge) {}

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  view(botId: string, agentId: string): WatchScopeState {
    return this.#scopes.get(watchKey(botId, agentId)) ?? emptyWatchScope
  }

  #update(key: string, change: (state: WatchScopeState) => WatchScopeState): void {
    this.#scopes.set(key, change(this.#scopes.get(key) ?? emptyWatchScope))
    for (const listener of this.#listeners) listener()
  }

  async refresh(botId: string, agentId: string): Promise<void> {
    const key = watchKey(botId, agentId)
    const request = new Map<string, WatchViewModel>()
    this.#reads.set(key, request)
    try {
      const result = await this.bridge.listWatches(botId, { agentId, status: "active" })
      if (this.#reads.get(key) !== request) return
      if (!result.ok) {
        const listError = result.error.message
        this.#update(key, (state) => ({ ...state, listError }))
      } else {
        const outcome = result.value
        if (outcome.status === "unsupported") {
          this.#update(key, (state) => ({ ...state, rows: [], listError: outcome.reason }))
        } else {
          // Reconcile actions that finished during this read without dropping unrelated list updates.
          let rows: readonly WatchViewModel[] = outcome.watches
          for (const watch of request.values()) rows = applyWatchResult(rows, watch)
          this.#update(key, (state) => ({ ...state, rows, listError: null }))
        }
      }
    } catch {
      if (this.#reads.get(key) !== request) return
      this.#update(key, (state) => ({ ...state, listError: "应用无法与后台监控服务通信。" }))
    } finally {
      if (this.#reads.get(key) === request) this.#reads.delete(key)
    }
  }

  async act(botId: string, agentId: string, watchId: string, action: WatchAction): Promise<void> {
    const state = this.view(botId, agentId)
    const row = state.rows.find((item) => item.watchId === watchId && item.status === "active")
    if (row === undefined || state.pending.has(watchId) || (action === "check" && row.mode === "event")) return

    const key = watchKey(botId, agentId)
    this.#update(key, (current) => {
      const feedback = new Map(current.feedback)
      feedback.delete(watchId)
      return { ...current, feedback, pending: new Map(current.pending).set(watchId, action) }
    })

    const verb = action === "check" ? "检查" : "取消"
    const refused = (reason: string): WatchFeedback => ({
      kind: "error",
      text: `${row.title}：${verb}失败。${reason} 请刷新监控列表后重试。`,
    })
    let feedback: WatchFeedback
    let updated: WatchViewModel | undefined
    try {
      const result = await (action === "check" ? this.bridge.checkWatch(botId, watchId) : this.bridge.cancelWatch(botId, watchId))
      if (result.ok) {
        updated = result.value
        if (updated.status === "failed") {
          feedback = { kind: "error", text: `${row.title}：监控已失败。${updated.lastError ?? "后台服务未提供详细原因。"} 请查看监控配置后重新创建。` }
        } else if (action === "check" && updated.status === "active" && updated.lastError !== null && updated.checksRun > row.checksRun) {
          feedback = refused(updated.lastError)
        } else {
          const outcome = action === "check" && updated.status === "active" ? "已请求立即检查" : STATUS_LABELS[updated.status]
          feedback = { kind: "success", text: `${row.title}：${outcome}。` }
        }
        this.#reads.get(key)?.set(watchId, updated)
      } else {
        feedback = refused(result.error.message)
      }
    } catch {
      feedback = refused("应用无法与后台监控服务通信。")
    }

    this.#update(key, (current) => {
      const pending = new Map(current.pending)
      pending.delete(watchId)
      return {
        ...current,
        rows: updated === undefined ? current.rows : applyWatchResult(current.rows, updated),
        pending,
        feedback: new Map(current.feedback).set(watchId, feedback),
      }
    })
  }

  dismiss(botId: string, agentId: string, watchId: string): void {
    this.#update(watchKey(botId, agentId), (current) => {
      const feedback = new Map(current.feedback)
      feedback.delete(watchId)
      return { ...current, feedback }
    })
  }
}
