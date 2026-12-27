import { useCallback, useEffect, useRef, useState } from "react"
import type { Command, Snapshot } from "../../../vendor/pm-link/contracts.ts"
import { activeLinkedTasks, linkedAgents, LinkedSubmissions } from "../state/linked-chat.ts"

export function useLinkedAgents(selected: string | null, managing: boolean) {
  const bridge = window.flybots.pmLink
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submissions] = useState(() => new LinkedSubmissions())
  const tail = useRef(Promise.resolve())
  const call = useCallback((command: Command) => {
    const request = tail.current.then(async () => {
      if (!bridge) throw new Error("当前设备无法连接。")
      const response = await bridge(command)
      if (!response.ok) throw new Error(response.error.message)
      const value = response.value as Partial<Snapshot> | null | undefined
      if (!value || !Array.isArray(value.contacts) || !Array.isArray(value.tasks)) {
        throw new Error("当前设备暂不支持此连接。")
      }
      setSnapshot(response.value)
      setError(null)
      return response.value
    })
    tail.current = request.then(() => {}, () => {})
    return request
  }, [bridge])
  const contacts = linkedAgents(snapshot)
  const waiting = contacts.some(c => c.state === "pending") ||
    activeLinkedTasks(snapshot?.tasks ?? []).some(t => t.direction === "out")
  const hasContacts = contacts.length > 0
  useEffect(() => {
    if (!bridge || managing) return
    let alive = true
    let reading = false
    const refresh = async (sync: boolean) => {
      if (document.hidden || reading) return
      reading = true
      try { await call({op: sync ? "sync" : "status"}) }
      catch { if (alive) setError("暂时无法读取远程 Agent，请检查连接后重试。") }
      finally { reading = false }
    }
    // First paint is local, even if the peer is asleep. The native helper
    // reconciles idle contacts independently of the reader.
    void refresh(false)
    const focused = () => { void refresh(!!selected || waiting) }
    const timer = waiting || selected || hasContacts
      ? setInterval(() => { void refresh(waiting) }, waiting ? 4000 : 15000) : undefined
    document.addEventListener("visibilitychange", focused)
    window.addEventListener("focus", focused)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener("visibilitychange", focused)
      window.removeEventListener("focus", focused)
    }
  }, [bridge, managing, selected, waiting, hasContacts, call])
  return { snapshot, error, call, contacts, submissions }
}
