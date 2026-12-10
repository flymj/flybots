import { useCallback, useEffect, useRef, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { A2aInboxExchangeView, A2aInboxSummaryView } from "../../shared/model.ts"

export interface UseA2aInboxOptions {
  botId: string | null
  agent: AgentTarget | null
  enabled: boolean
}

export interface A2aInboxApi {
  supported: boolean | null
  unsupportedReason: string | null
  items: A2aInboxSummaryView[]
  nextCursor: string | null
  loading: boolean
  loadingMore: boolean
  error: string | null
  fullByTaskId: Record<string, A2aInboxExchangeView>
  loadingTaskId: string | null
  detailErrorByTaskId: Record<string, string>
  refresh(): Promise<void>
  loadMore(): Promise<void>
  loadFull(taskId: string): Promise<A2aInboxExchangeView | null>
}

export function useA2aInbox({ botId, agent, enabled }: UseA2aInboxOptions): A2aInboxApi {
  const key = enabled && botId !== null && agent !== null ? `${botId}\0${agent.ownerAccountId}\0${agent.agentId}` : ""
  const [supported, setSupported] = useState<boolean | null>(null)
  const [unsupportedReason, setUnsupportedReason] = useState<string | null>(null)
  const [items, setItems] = useState<A2aInboxSummaryView[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fullByTaskId, setFullByTaskId] = useState<Record<string, A2aInboxExchangeView>>({})
  const [loadingTaskId, setLoadingTaskId] = useState<string | null>(null)
  const [detailErrorByTaskId, setDetailErrorByTaskId] = useState<Record<string, string>>({})

  const latest = useRef({ key, botId, agent, nextCursor })
  latest.current = { key, botId, agent, nextCursor }
  const generation = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    const result = await window.flybots.listA2aInbox(b, a, { limit: 20 })
    if (generation.current !== gen || latest.current.key !== k) return
    setLoading(false)
    if (!result.ok) {
      setError(engineWords(result.error.message))
      return
    }
    if (result.value.status === "unsupported") {
      setSupported(false)
      setUnsupportedReason(result.value.reason)
      setItems([])
      setNextCursor(null)
      return
    }
    setSupported(true)
    setUnsupportedReason(null)
    setItems(result.value.items)
    setNextCursor(result.value.nextCursor)
  }, [])

  useEffect(() => {
    generation.current += 1
    setSupported(null)
    setUnsupportedReason(null)
    setItems([])
    setNextCursor(null)
    setLoading(false)
    setLoadingMore(false)
    setError(null)
    setFullByTaskId({})
    setLoadingTaskId(null)
    setDetailErrorByTaskId({})
    if (key !== "") void refresh()
  }, [key, refresh])

  useEffect(() => {
    if (key === "" || botId === null) return
    return window.flybots.onAccountChanged((hint) => {
      if (hint.botId === botId && (hint.kind === "a2a_inbound" || hint.kind === "reset")) {
        void refresh()
      }
    })
  }, [key, botId, refresh])

  const loadMore = useCallback(async (): Promise<void> => {
    const { key: k, botId: b, agent: a, nextCursor: cursor } = latest.current
    if (k === "" || b === null || a === null || cursor === null) return
    const gen = generation.current
    setLoadingMore(true)
    setError(null)
    const result = await window.flybots.listA2aInbox(b, a, { limit: 20, after: cursor })
    if (generation.current !== gen || latest.current.key !== k) return
    setLoadingMore(false)
    if (!result.ok) {
      setError(engineWords(result.error.message))
      return
    }
    if (result.value.status !== "ok") return
    setItems((prev) => {
      const seen = new Set(prev.map((row) => row.taskId))
      const appended = result.value.status === "ok"
        ? result.value.items.filter((row) => !seen.has(row.taskId))
        : []
      return [...prev, ...appended]
    })
    setNextCursor(result.value.nextCursor)
  }, [])

  const loadFull = useCallback(async (taskId: string): Promise<A2aInboxExchangeView | null> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return null
    setLoadingTaskId(taskId)
    setDetailErrorByTaskId((prev) => {
      if (!(taskId in prev)) return prev
      const next = { ...prev }
      delete next[taskId]
      return next
    })
    const result = await window.flybots.getA2aInboxExchange(b, a, taskId)
    if (latest.current.key !== k) return null
    setLoadingTaskId((current) => (current === taskId ? null : current))
    if (!result.ok) {
      setDetailErrorByTaskId((prev) => ({ ...prev, [taskId]: engineWords(result.error.message) }))
      return null
    }
    setFullByTaskId((prev) => ({ ...prev, [taskId]: result.value }))
    return result.value
  }, [])

  return {
    supported,
    unsupportedReason,
    items,
    nextCursor,
    loading,
    loadingMore,
    error,
    fullByTaskId,
    loadingTaskId,
    detailErrorByTaskId,
    refresh,
    loadMore,
    loadFull,
  }
}
