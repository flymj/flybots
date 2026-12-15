import { useCallback, useEffect, useRef, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { PersonalMemoryDreamView, PersonalMemoryListView, PersonalMemoryScopeChoice, PersonalMemoryUse } from "../../shared/personal-memory.ts"

export interface UsePersonalMemoryOptions {
  botId: string | null
  agent: AgentTarget | null
  enabled: boolean
}

export interface PersonalMemoryApi {
  data: PersonalMemoryListView | null
  loading: boolean
  busyId: string | null
  adding: boolean
  batchBusy?: boolean
  dreaming?: boolean
  dreamNotice?: string | null
  error: string | null
  addError: string | null
  refresh(): Promise<void>
  remember(text: string, scope: PersonalMemoryScopeChoice): Promise<boolean>
  edit(candidateId: string, content: string, expectedRevision: number): Promise<boolean>
  confirm(candidateId: string, expectedRevision: number, use?: PersonalMemoryUse): Promise<boolean>
  forget(candidateId: string, expectedRevision: number): Promise<boolean>
  forgetMany?(items: ReadonlyArray<{ candidateId: string; expectedRevision: number }>): Promise<{ forgotten: number; failed: number }>
  dreamNow?(): Promise<PersonalMemoryDreamView | null>
  clearError(): void
}

export function usePersonalMemory({ botId, agent, enabled }: UsePersonalMemoryOptions): PersonalMemoryApi {
  const key = enabled && botId !== null && agent !== null ? `${botId}\0${agent.ownerAccountId}\0${agent.agentId}` : ""
  const [data, setData] = useState<PersonalMemoryListView | null>(null)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [dreaming, setDreaming] = useState(false)
  const [dreamNotice, setDreamNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const latest = useRef({ key, botId, agent })
  latest.current = { key, botId, agent }
  const generation = useRef(0)

  useEffect(() => {
    generation.current += 1
    setData(null)
    setLoading(false)
    setBusyId(null)
    setAdding(false)
    setBatchBusy(false)
    setDreaming(false)
    setDreamNotice(null)
    setError(null)
    setAddError(null)
  }, [key])

  const refresh = useCallback(async (): Promise<void> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    const result = await window.flybots.listPersonalMemory(b, a)
    if (generation.current !== gen || latest.current.key !== k) return
    setLoading(false)
    if (result.ok) setData(result.value)
    else setError(engineWords(result.error.message))
  }, [])

  const remember = useCallback(async (text: string, scope: PersonalMemoryScopeChoice): Promise<boolean> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return false
    setAdding(true)
    setAddError(null)
    const result = await window.flybots.rememberPersonalMemory(b, a, { text, scope })
    if (latest.current.key !== k) return false
    setAdding(false)
    if (result.ok) {
      setData(result.value.list)
      return true
    }
    setAddError(engineWords(result.error.message))
    return false
  }, [])

  const edit = useCallback(async (candidateId: string, content: string, expectedRevision: number): Promise<boolean> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return false
    setBusyId(candidateId)
    setError(null)
    const result = await window.flybots.editPersonalMemory(b, a, { candidateId, content, expectedRevision })
    if (latest.current.key !== k) return false
    setBusyId(null)
    if (result.ok) {
      setData(result.value.list)
      return true
    }
    setError(engineWords(result.error.message))
    return false
  }, [])

  const confirm = useCallback(async (candidateId: string, expectedRevision: number, use: PersonalMemoryUse = "profile"): Promise<boolean> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return false
    setBusyId(candidateId)
    setError(null)
    const result = await window.flybots.confirmPersonalMemory(b, a, { candidateId, expectedRevision, use })
    if (latest.current.key !== k) return false
    setBusyId(null)
    if (result.ok) {
      setData(result.value.list)
      return true
    }
    setError(engineWords(result.error.message))
    return false
  }, [])

  const forget = useCallback(async (candidateId: string, expectedRevision: number): Promise<boolean> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return false
    setBusyId(candidateId)
    setError(null)
    const result = await window.flybots.forgetPersonalMemory(b, a, { candidateId, expectedRevision })
    if (latest.current.key !== k) return false
    setBusyId(null)
    if (result.ok) {
      setData(result.value.list)
      return true
    }
    setError(engineWords(result.error.message))
    return false
  }, [])

  const forgetMany = useCallback(async (items: ReadonlyArray<{ candidateId: string; expectedRevision: number }>): Promise<{ forgotten: number; failed: number }> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null || items.length === 0) return { forgotten: 0, failed: 0 }
    setBatchBusy(true)
    setError(null)
    let forgotten = 0
    let failed = 0
    let lastList: PersonalMemoryListView | null = null
    let lastError: string | null = null
    for (const item of items) {
      if (latest.current.key !== k) break
      const result = await window.flybots.forgetPersonalMemory(b, a, item)
      if (latest.current.key !== k) break
      if (result.ok) {
        forgotten += 1
        lastList = result.value.list
      } else {
        failed += 1
        lastError = engineWords(result.error.message)
      }
    }
    if (latest.current.key === k) {
      setBatchBusy(false)
      if (lastList !== null) setData(lastList)
      if (failed > 0 && lastError !== null) setError(`已遗忘 ${forgotten} 条，另有 ${failed} 条失败：${lastError}`)
    }
    return { forgotten, failed }
  }, [])

  const dreamNow = useCallback(async (): Promise<PersonalMemoryDreamView | null> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return null
    setDreaming(true)
    setDreamNotice(null)
    setError(null)
    const result = await window.flybots.dreamPersonalMemory(b, a)
    if (latest.current.key !== k) return null
    setDreaming(false)
    if (result.ok) {
      const outcome = result.value
      if (outcome.state === "started") {
        setDreamNotice(`已启动记忆整理（今日第 ${outcome.used}/${outcome.limit} 次），稍后点击「刷新」查看结果。`)
      } else if (outcome.state === "already_running") {
        setDreamNotice("当前已有记忆整理任务正在进行中，请稍后刷新查看。")
      } else {
        setDreamNotice(`今日手动整理次数已达上限（${outcome.used}/${outcome.limit}），夜间仍会自动整理。`)
      }
      return outcome
    }
    setError(engineWords(result.error.message))
    return null
  }, [])

  const clearError = useCallback(() => { setError(null); setAddError(null); setDreamNotice(null) }, [])

  return { data, loading, busyId, adding, batchBusy, dreaming, dreamNotice, error, addError, refresh, remember, edit, confirm, forget, forgetMany, dreamNow, clearError }
}
