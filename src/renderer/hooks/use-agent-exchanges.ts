import { useCallback, useEffect, useRef, type Dispatch } from "react"
import { LOCAL_ENGINE_ID } from "../../shared/groups.ts"
import { engineReady, type AgentExchangeView, type AgentView } from "../../shared/model.ts"
import type { AppAction, AppState } from "../state/app-state.ts"

const empty: AgentExchangeView[] = []
type Target = { key: string; botId: string; agent: AgentView }

export function useAgentExchanges(state: AppState, dispatch: Dispatch<AppAction>): AgentExchangeView[] {
  const selectedBot = state.view === "chat" && state.groups.selected === null ? state.selectedBotId : null
  const targets = state.bots.flatMap(bot => {
    if (!bot.capabilities?.chatTimeline || bot.kind !== "voxloom" || !engineReady(state.status, bot.id)) return []
    return (state.railGroups[bot.id]?.agents ?? []).filter(agent => agent.owned && agent.kind !== "a2a"
      && (bot.id === LOCAL_ENGINE_ID || (bot.id === selectedBot && agent.ref === state.selectedAgentRef)))
      .map(agent => ({ agent, botId: bot.id, key: JSON.stringify([bot.id, agent.ref]) }))
  })
  const selected = targets.find(({ agent, botId }) => botId === selectedBot && agent.ref === state.selectedAgentRef)
  const latest = useRef({ targets, selected })
  latest.current = { targets, selected }
  const active = useRef(new Map<string, { pending: boolean }>())
  const read = useCallback(async ({ key, agent, botId }: Target) => {
    const slot = active.current.get(key)
    if (!slot || slot.pending || document.hidden) return
    slot.pending = true
    try {
      const { ownerAccountId, agentId } = agent
      const response = await window.flybots.agentExchanges({ ownerAccountId, agentId }, botId)
      if (slot === active.current.get(key) && response.ok) dispatch({ type: "agent_exchanges", botId, agent, exchanges: response.value })
    } catch { /* Keep the last confirmed receipts until the engine returns. */ }
    finally { slot.pending = false }
  }, [dispatch])

  useEffect(() => {
    const refresh = () => { for (const target of latest.current.targets) void read(target) }
    const foreground = setInterval(() => { if (latest.current.selected) void read(latest.current.selected) }, 2_000)
    const background = setInterval(refresh, 15_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      active.current.clear()
      clearInterval(foreground)
      clearInterval(background)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [read])

  const targetKey = JSON.stringify(targets.map(target => target.key))
  useEffect(() => {
    const current = latest.current.targets
    const keys = new Set(current.map(target => target.key))
    for (const key of active.current.keys()) if (!keys.has(key)) active.current.delete(key)
    for (const target of current) {
      if (active.current.has(target.key)) continue
      active.current.set(target.key, { pending: false })
      void read(target)
    }
  }, [targetKey, read])
  return selected ? state.exchangeActivityByBot[selected.botId]?.[selected.agent.ref] ?? empty : empty
}
