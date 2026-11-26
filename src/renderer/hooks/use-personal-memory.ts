import { useCallback, useEffect, useRef, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { PersonalMemoryListView, PersonalMemoryScopeChoice, PersonalMemoryUse } from "../../shared/personal-memory.ts"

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
  error: string | null
  addError: string | null
  refresh(): Promise<void>
  remember(text: string, scope: PersonalMemoryScopeChoice): Promise<boolean>
  edit(candidateId: string, content: string, expectedRevision: number): Promise<boolean>
  confirm(candidateId: string, expectedRevision: number, use?: PersonalMemoryUse): Promise<boolean>
  forget(candidateId: string, expectedRevision: number): Promise<boolean>
  clearError(): void
}

export function usePersonalMemory({ botId, agent, enabled }: UsePersonalMemoryOptions): PersonalMemoryApi {
  const key = enabled && botId !== null && agent !== null ? `${botId}\0${agent.ownerAccountId}\0${agent.agentId}` : ""
  const [data, setData] = useState<PersonalMemoryListView | null>(null)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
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

  const clearError = useCallback(() => { setError(null); setAddError(null) }, [])

  return { data, loading, busyId, adding, error, addError, refresh, remember, edit, confirm, forget, clearError }
}
