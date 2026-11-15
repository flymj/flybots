// The effects of the New Agent dialog: the IPC calls and what happens when an Agent is complete. The state machine is in
// state/new-agent.ts. Which calls are made, in which order, and what is approved is decided in the main process.
import { useCallback, useReducer, useRef } from "react"
import type { NewAgentRef } from "../../shared/model.ts"
import { newAgentReducer, tickedNames, type NewAgentState } from "../state/new-agent.ts"

const newSubmission = (): string => crypto.randomUUID()

export function useNewAgent(options: { dataDir: string | null; onCreated(agent: NewAgentRef, botId: string, attached: string[]): void }) {
  const [dialog, dispatch] = useReducer(newAgentReducer, null)
  const latest = useRef<NewAgentState>(null)
  latest.current = dialog
  const opts = useRef(options)
  opts.current = options

  const loadSkills = useCallback(async (botId: string, reload: boolean) => {
    const r = await window.flybots.librarySkills(botId)
    dispatch(r.ok ? { type: "skills_loaded", outcome: r.value, reload } : { type: "skills_failed", error: r.error })
  }, [])

  const open = useCallback((botId: string, skills: boolean, canAddModel = false) => {
    dispatch({ type: "open", botId, submission: newSubmission(), dataDir: opts.current.dataDir, skills, canAddModel })
    if (skills) void loadSkills(botId, false)
  }, [loadSkills])

  const settle = useCallback((r: Awaited<ReturnType<typeof window.flybots.createAgent>>, botId: string, onError: "create_failed" | "attach_failed") => {
    if (!r.ok) { dispatch({ type: onError, error: r.error }); return }
    dispatch({ type: "outcome", outcome: r.value })
    if (r.value.status === "done") opts.current.onCreated(r.value.agent, botId, r.value.attached)
    else if (r.value.reason === "list_changed") void loadSkills(botId, true)
  }, [loadSkills])

  const create = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "form") return
    dispatch({ type: "create" })
    const purpose = state.purpose.trim()
    const r = await window.flybots.createAgent({ botId: state.botId, submission: state.submission, name: state.name.trim(), ...(purpose === "" ? {} : { purpose }), skills: tickedNames(state) })
    settle(r, state.botId, "create_failed")
  }, [settle])

  const retryAttach = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    const skills = tickedNames(state)
    if (skills.length === 0) return
    dispatch({ type: "attach" })
    settle(await window.flybots.attachSkills(state.botId, state.agent.ref, skills), state.botId, "attach_failed")
  }, [settle])

  /** The Agent stays as it is, without skills: never rolled back. */
  const continueWithout = useCallback(() => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    dispatch({ type: "close" })
    opts.current.onCreated(state.agent, state.botId, [])
  }, [])

  return { dialog, dispatch, open, create, retryAttach, continueWithout, close: () => dispatch({ type: "close" }) }
}
