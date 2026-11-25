// The effects of the Dream card: read the Agent's report when its conversation opens and when the engine says a new one exists (a `dream` hint
// naming this Agent), decide candidates, say "not from this group again", and set which groups may read a confirmed memory. State: state/dream.ts.
import { useCallback, useEffect, useReducer, useRef } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { AccountHint, AgentTarget } from "../../shared/ipc.ts"
import { dreamReducer, emptyDream, type DreamState } from "../state/dream.ts"

export interface UseDreamOptions {
  botId: string | null
  /** One of YOUR Agents (the card is the owner's), or null. */
  agent: AgentTarget | null
  /** The engine offers group memory (`capabilities.groupMemory`). */
  enabled: boolean
  /** The conversation open: opening one reads the report again. */
  conversationId: string | null
}

export function useDream({ botId, agent, enabled, conversationId }: UseDreamOptions) {
  const key = enabled && botId !== null && agent !== null ? `${botId}\0${agent.ownerAccountId}\0${agent.agentId}` : ""
  const [state, dispatch] = useReducer(dreamReducer, key, emptyDream)
  const latest = useRef({ key, botId, agent, state })
  latest.current = { key, botId, agent, state }

  const read = useCallback(async (): Promise<void> => {
    const { key: k, botId: b, agent: a } = latest.current
    if (k === "" || b === null || a === null) return
    dispatch({ type: "loading", key: k })
    const result = await window.flybots.getDreamReport(b, a)
    if (result.ok) dispatch({ type: "loaded", key: k, report: result.value })
    else dispatch({ type: "failed", key: k, error: engineWords(result.error.message) })
  }, [])

  useEffect(() => {
    dispatch({ type: "reset", key })
    if (key !== "") void read()
  }, [key, conversationId, read])

  /** A `dream` hint naming this Agent. */
  const onHint = useCallback((hint: AccountHint): void => {
    const { botId: b, agent: a } = latest.current
    if (hint.kind !== "dream" || hint.botId !== b || a === null || hint.agent.ownerAccountId !== a.ownerAccountId || hint.agent.agentId !== a.agentId) return
    void read()
  }, [read])

  const decide = useCallback(async (input: { decisions: Array<{ candidateId: string; decision: "approve" | "reject" }>; groupPolicy?: "never"; groupId?: string }): Promise<void> => {
    const { key: k, botId: b, agent: a, state: s } = latest.current
    if (k === "" || b === null || a === null || s.report === null || s.busy) return
    dispatch({ type: "busy", key: k, busy: true })
    const result = await window.flybots.decideDream(b, a, { reportId: s.report.reportId, ...input })
    if (result.ok) dispatch({ type: "decided", key: k, report: result.value.report, results: result.value.results })
    else { dispatch({ type: "refused", key: k, error: engineWords(result.error.message) }); void read() }
  }, [read])

  const share = useCallback(async (entryId: string, shareable: string | null): Promise<void> => {
    const { botId: b, agent: a } = latest.current
    if (b === null || a === null) return
    const result = await window.flybots.setMemoryShareable(b, a, entryId, shareable)
    if (result.ok) dispatch({ type: "shared", entryId, shareable: result.value.shareable })
    else dispatch({ type: "share_failed", entryId, error: engineWords(result.error.message) })
  }, [])

  return {
    state: state as DreamState, onHint, decide, share,
    toggle: (groupId: string) => dispatch({ type: "toggle", groupId }),
    close: () => dispatch({ type: "close" }),
  }
}

export type DreamApi = ReturnType<typeof useDream>
