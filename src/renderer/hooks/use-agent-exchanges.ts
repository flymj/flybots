import { useEffect, useState } from "react"
import type { AgentExchangeView } from "../../shared/model.ts"

const empty: AgentExchangeView[] = []

/** Only the open Agent's own conversation polls its message receipts. */
export function useAgentExchanges(ownerAccountId: string | undefined, agentId: string | undefined, enabled: boolean): AgentExchangeView[] {
  const key = enabled && ownerAccountId !== undefined && agentId !== undefined ? `${ownerAccountId}/${agentId}` : null
  const [snapshot, setSnapshot] = useState<{ key: string; items: AgentExchangeView[]; content: string } | null>(null)
  useEffect(() => {
    if (key === null || ownerAccountId === undefined || agentId === undefined) return
    let disposed = false
    let busy = false
    const read = async () => {
      if (busy || document.visibilityState === "hidden") return
      busy = true
      try {
        const response = await window.flybots.agentExchanges({ ownerAccountId, agentId })
        if (disposed || !response.ok) return
        const content = JSON.stringify(response.value)
        setSnapshot(previous => previous?.key === key && previous.content === content ? previous : { key, content, items: response.value })
      } catch { /* Keep the last confirmed receipts until the desktop connection returns. */ }
      finally { busy = false }
    }
    void read()
    const timer = setInterval(() => void read(), 2_000)
    document.addEventListener("visibilitychange", read)
    return () => { disposed = true; clearInterval(timer); document.removeEventListener("visibilitychange", read) }
  }, [key, ownerAccountId, agentId])
  return snapshot?.key === key ? snapshot.items : empty
}
