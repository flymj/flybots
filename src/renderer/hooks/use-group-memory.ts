// The effects of the Memory section: read the group's policy and the settings of YOUR Agents in it while the members panel is open, change
// them, and forget. The native confirmation of "forget everything" is the main process's, never the page's.
import { useCallback, useEffect, useReducer, useRef } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { ForgetView, GroupMemoryPolicy, OnLeaveSetting, PromoteSetting } from "../../shared/group-memory.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { emptyMemory, memoryReducer } from "../state/group-memory.ts"

export function useGroupMemory(botId: string | null, groupId: string | null, open: boolean) {
  const [state, dispatch] = useReducer(memoryReducer, emptyMemory)
  const latest = useRef({ botId, groupId })
  latest.current = { botId, groupId }

  const read = useCallback(async (): Promise<void> => {
    const { botId: b, groupId: g } = latest.current
    if (b === null || g === null) return
    dispatch({ type: "loading" })
    const result = await window.flybots.getGroupMemory(b, g)
    if (latest.current.groupId !== g) return
    if (result.ok) dispatch({ type: "loaded", overview: result.value })
    else dispatch({ type: "failed", error: engineWords(result.error.message) })
  }, [])
  useEffect(() => { if (open && botId !== null && groupId !== null) void read() }, [open, botId, groupId, read])

  /** Each answers the error to show, or null when it worked. */
  const change = useCallback(async (input: { policy: GroupMemoryPolicy } | { agent: AgentTarget; promote?: PromoteSetting; onLeave?: OnLeaveSetting }): Promise<string | null> => {
    const { botId: b, groupId: g } = latest.current
    if (b === null || g === null) return "No group is open."
    const result = await window.flybots.setGroupMemory(b, g, input)
    if (!result.ok) return engineWords(result.error.message)
    dispatch({ type: "loaded", overview: result.value })
    return null
  }, [])
  const forget = useCallback(async (agent: AgentTarget, alsoPromoted: boolean): Promise<{ error: string } | { result: ForgetView }> => {
    const { botId: b, groupId: g } = latest.current
    if (b === null || g === null) return { error: "No group is open." }
    const result = await window.flybots.forgetGroupMemory(b, g, agent, alsoPromoted)
    return result.ok ? { result: result.value } : { error: engineWords(result.error.message) }
  }, [])
  return { state, reload: read, change, forget }
}

export type GroupMemoryApi = ReturnType<typeof useGroupMemory>
