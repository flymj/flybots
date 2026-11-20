import { useCallback, useEffect, useRef, useState } from "react"
import { performMcpOAuthAuthorize, performMcpOAuthRefresh, type McpOAuthEntry } from "../state/mcp-oauth.ts"

export type { McpOAuthEntry }

const POLL_INTERVAL_MS = 1_500

/**
 * Tracks MCP OAuth loopback state per serverId for the selected VoxLoom bot.
 * Starting OAuth asks main to validate and open the external HTTPS URL in the system browser,
 * then polls `mcpOAuthStatus` (and checks on window focus) until loopback completes or expires.
 */
export function useMcpOAuth(options: {
  botId: string | null
  enabled: boolean
  onCompleted?: (() => void) | undefined
}): {
  entries: Readonly<Record<string, McpOAuthEntry>>
  authorize(serverId: string): Promise<void>
  refreshStatus(serverId: string): Promise<void>
  checkKnown(serverIds: readonly string[]): void
} {
  const { botId, enabled, onCompleted } = options
  const [entries, setEntries] = useState<Record<string, McpOAuthEntry>>({})
  const timers = useRef(new Map<string, ReturnType<typeof setInterval>>())
  const checked = useRef(new Set<string>())
  const pendingRef = useRef(new Set<string>())
  const botRef = useRef(botId)
  botRef.current = botId
  const onCompletedRef = useRef(onCompleted)
  onCompletedRef.current = onCompleted

  const stopTimer = useCallback((serverId: string): void => {
    const handle = timers.current.get(serverId)
    if (handle !== undefined) {
      clearInterval(handle)
      timers.current.delete(serverId)
    }
  }, [])

  const clearAllTimers = useCallback((): void => {
    for (const handle of timers.current.values()) clearInterval(handle)
    timers.current.clear()
  }, [])

  useEffect(() => {
    setEntries({})
    checked.current.clear()
    pendingRef.current.clear()
    clearAllTimers()
    return clearAllTimers
  }, [botId, enabled, clearAllTimers])

  const refreshStatus = useCallback(async (serverId: string): Promise<void> => {
    const targetBot = botId
    if (targetBot === null || !enabled) return
    await performMcpOAuthRefresh({
      targetBot,
      serverId,
      isCurrentBot: (id) => botRef.current === id,
      pending: pendingRef.current,
      stopTimer,
      setEntries,
      api: window.flybots,
      onCompleted: () => onCompletedRef.current?.(),
    })
  }, [botId, enabled, stopTimer])

  const startPolling = useCallback((serverId: string, expiresAt: number): void => {
    stopTimer(serverId)
    const handle = setInterval(() => {
      if (expiresAt > 0 && Date.now() > expiresAt + 5_000) {
        stopTimer(serverId)
      }
      void refreshStatus(serverId)
    }, POLL_INTERVAL_MS)
    timers.current.set(serverId, handle)
  }, [refreshStatus, stopTimer])

  useEffect(() => {
    if (botId === null || !enabled) return
    const onFocus = (): void => {
      for (const serverId of timers.current.keys()) void refreshStatus(serverId)
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [botId, enabled, refreshStatus])

  const authorize = useCallback(async (serverId: string): Promise<void> => {
    const targetBot = botId
    if (targetBot === null || !enabled) return
    await performMcpOAuthAuthorize({
      targetBot,
      serverId,
      isCurrentBot: (id) => botRef.current === id,
      pending: pendingRef.current,
      startPolling,
      setEntries,
      api: window.flybots,
    })
  }, [botId, enabled, startPolling])

  const checkKnown = useCallback((serverIds: readonly string[]): void => {
    if (botId === null || !enabled) return
    for (const id of serverIds) {
      if (checked.current.has(id)) continue
      checked.current.add(id)
      void refreshStatus(id)
    }
  }, [botId, enabled, refreshStatus])

  return { entries, authorize, refreshStatus, checkKnown }
}
