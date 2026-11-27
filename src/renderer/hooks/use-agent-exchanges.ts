import { useEffect, useRef, type Dispatch } from "react"
import { LOCAL_ENGINE_ID } from "../../shared/groups.ts"
import { engineReady, type AgentExchangeView } from "../../shared/model.ts"
import type { AppAction, AppState } from "../state/app-state.ts"

const empty: AgentExchangeView[] = []

export function useAgentExchanges(state: AppState, dispatch: Dispatch<AppAction>): AgentExchangeView[] {
  // agents.exchanges is routed to the local engine by main.
  const bot = state.bots.find(candidate => candidate.id === LOCAL_ENGINE_ID)
  const enabled = bot?.capabilities?.chatTimeline === true && engineReady(state.status, LOCAL_ENGINE_ID)
  const targets = enabled ? (state.railGroups[LOCAL_ENGINE_ID]?.agents ?? []).filter(agent => agent.owned && agent.kind !== "a2a") : []
  const selected = state.selectedBotId === LOCAL_ENGINE_ID && state.view === "chat" && state.groups.selected === null
    ? targets.find(agent => agent.ref === state.selectedAgentRef)?.ref ?? null : null
  const latest = useRef({ targets, selected })
  latest.current = { targets, selected }
  const targetKey = JSON.stringify(targets.map(agent => agent.ref))
  useEffect(() => {
    if (targetKey === "[]") return
    let disposed = false
    const pending = new Set<string>()
    const read = (background: boolean) => {
      if (document.hidden) return
      const { targets, selected } = latest.current
      for (const agent of targets) {
        if ((!background && agent.ref !== selected) || pending.has(agent.ref)) continue
        pending.add(agent.ref)
        const { ownerAccountId, agentId } = agent
        void window.flybots.agentExchanges({ ownerAccountId, agentId }).then(response => {
          if (!disposed && response.ok) dispatch({ type: "agent_exchanges", botId: LOCAL_ENGINE_ID, agent, exchanges: response.value })
        }).catch(() => { /* Keep the last confirmed receipts until the desktop connection returns. */ })
          .finally(() => pending.delete(agent.ref))
      }
    }
    const refresh = () => read(true)
    refresh()
    const foregroundTimer = setInterval(() => read(false), 2_000)
    const backgroundTimer = setInterval(refresh, 15_000)
    document.addEventListener("visibilitychange", refresh)
    return () => { disposed = true; clearInterval(foregroundTimer); clearInterval(backgroundTimer); document.removeEventListener("visibilitychange", refresh) }
  }, [targetKey, dispatch])
  return selected === null ? empty : state.exchangeActivityByBot[LOCAL_ENGINE_ID]?.[selected] ?? empty
}
