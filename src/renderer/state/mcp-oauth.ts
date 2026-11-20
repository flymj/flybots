import type { IpcError, McpOAuthStartOutcome, McpOAuthStateView, McpOAuthStatusOutcome, McpOAuthStatusView, Result } from "../../shared/model.ts"

export interface McpOAuthEntry {
  status: McpOAuthStatusView | null
  busy: boolean
  error: string | null
}

export type EntriesUpdater = (prev: Record<string, McpOAuthEntry>) => Record<string, McpOAuthEntry>

export interface McpOAuthClient {
  startMcpOAuth(botId: string, serverId: string): Promise<Result<McpOAuthStartOutcome>>
  mcpOAuthStatus(botId: string, serverId: string): Promise<Result<McpOAuthStatusOutcome>>
}

/**
 * Advances pending-OAuth tracking synchronously outside React state updaters (which React 19 may defer).
 * Returns `true` iff `serverId` transitioned from `"pending"` to `"completed"`.
 */
export function stepOAuthPending(pending: Set<string>, serverId: string, nextStatus: McpOAuthStateView): boolean {
  const wasPending = pending.has(serverId)
  if (nextStatus === "pending") {
    pending.add(serverId)
    return false
  }
  pending.delete(serverId)
  return wasPending && nextStatus === "completed"
}

export interface McpOAuthRefreshDeps {
  targetBot: string
  serverId: string
  isCurrentBot(botId: string): boolean
  pending: Set<string>
  stopTimer(serverId: string): void
  setEntries(updater: EntriesUpdater): void
  api: McpOAuthClient
  onCompleted?: (() => void) | undefined
}

export async function performMcpOAuthRefresh(deps: McpOAuthRefreshDeps): Promise<void> {
  const r = await deps.api.mcpOAuthStatus(deps.targetBot, deps.serverId)
  if (!deps.isCurrentBot(deps.targetBot)) return
  if (!r.ok) {
    deps.pending.delete(deps.serverId)
    deps.stopTimer(deps.serverId)
    const msg = (r as { ok: false; error: IpcError }).error.message
    deps.setEntries((prev) => ({
      ...prev,
      [deps.serverId]: { status: prev[deps.serverId]?.status ?? null, busy: false, error: msg },
    }))
    return
  }
  if (r.value.status === "unsupported") {
    deps.pending.delete(deps.serverId)
    deps.stopTimer(deps.serverId)
    const reason = r.value.reason
    deps.setEntries((prev) => ({
      ...prev,
      [deps.serverId]: { status: prev[deps.serverId]?.status ?? null, busy: false, error: reason },
    }))
    return
  }
  const next = r.value.oauth
  const becameCompleted = stepOAuthPending(deps.pending, deps.serverId, next.status)
  deps.setEntries((prev) => ({
    ...prev,
    [deps.serverId]: { status: next, busy: false, error: next.error ?? null },
  }))
  if (next.status !== "pending") deps.stopTimer(deps.serverId)
  if (becameCompleted) deps.onCompleted?.()
}

export interface McpOAuthAuthorizeDeps {
  targetBot: string
  serverId: string
  isCurrentBot(botId: string): boolean
  pending: Set<string>
  startPolling(serverId: string, expiresAt: number): void
  setEntries(updater: EntriesUpdater): void
  api: McpOAuthClient
}

export async function performMcpOAuthAuthorize(deps: McpOAuthAuthorizeDeps): Promise<void> {
  deps.setEntries((prev) => ({
    ...prev,
    [deps.serverId]: { status: prev[deps.serverId]?.status ?? null, busy: true, error: null },
  }))
  const r = await deps.api.startMcpOAuth(deps.targetBot, deps.serverId)
  if (!deps.isCurrentBot(deps.targetBot)) return
  if (!r.ok) {
    const msg = (r as { ok: false; error: IpcError }).error.message
    deps.setEntries((prev) => ({
      ...prev,
      [deps.serverId]: { status: prev[deps.serverId]?.status ?? null, busy: false, error: msg },
    }))
    return
  }
  const started = r.value
  stepOAuthPending(deps.pending, started.serverId, "pending")
  deps.setEntries((prev) => ({
    ...prev,
    [started.serverId]: {
      status: { serverId: started.serverId, status: "pending", configured: false, expiresAt: started.expiresAt },
      busy: false,
      error: null,
    },
  }))
  deps.startPolling(started.serverId, started.expiresAt)
}
