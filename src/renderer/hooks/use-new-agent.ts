// The effects of the New Agent dialog: the IPC calls and what happens when an Agent is complete. The state machine is in
// state/new-agent.ts. Which calls are made, in which order, and what is approved is decided in the main process.
import { useCallback, useReducer, useRef } from "react"
import type { NewAgentRef } from "../../shared/model.ts"
import { chosenModel, newAgentReducer, tickedNames, type NewAgentState } from "../state/new-agent.ts"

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

  /** The models the Agent can be given. The main process answers `unsupported` for a server that cannot list them. */
  const loadModels = useCallback(async (botId: string) => {
    const r = await window.flybots.listModels(botId)
    if (latest.current?.botId !== botId) return
    dispatch(r.ok ? { type: "models_loaded", outcome: r.value } : { type: "models_failed", error: r.error })
  }, [])

  const open = useCallback((botId: string, skills: boolean, canAddModel = false) => {
    dispatch({ type: "open", botId, submission: newSubmission(), dataDir: opts.current.dataDir, skills, canAddModel })
    if (skills) void loadSkills(botId, false)
    void loadModels(botId)
  }, [loadSkills, loadModels])

  /** A model was added from this dialog: say so and read the list again (the new model becomes a choice, and Create works). */
  const modelAdded = useCallback((message: string) => {
    const state = latest.current
    if (state === null) return
    dispatch({ type: "model_added", message })
    void loadModels(state.botId)
  }, [loadModels])

  const settle = useCallback(async (r: Awaited<ReturnType<typeof window.flybots.createAgent>>, botId: string, onError: "create_failed" | "attach_failed") => {
    if (!r.ok) { dispatch({ type: onError, error: r.error }); return }
    // The icon is the app's own: it is kept as soon as the Agent exists, whatever becomes of its skills. Losing it only shows the default.
    const icon = latest.current?.icon
    if (icon !== undefined) await window.flybots.setAgentIcon(botId, r.value.agent.ref, icon)
    dispatch({ type: "outcome", outcome: r.value })
    if (r.value.status === "done") opts.current.onCreated(r.value.agent, botId, r.value.attached)
    else if (r.value.reason === "list_changed") void loadSkills(botId, true)
  }, [loadSkills])

  const create = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "form") return
    dispatch({ type: "create" })
    const purpose = state.purpose.trim()
    const model = chosenModel(state.models)
    const r = await window.flybots.createAgent({ botId: state.botId, submission: state.submission, name: state.name.trim(), ...(purpose === "" ? {} : { purpose }), skills: tickedNames(state), ...(model === undefined ? {} : { model }) })
    await settle(r, state.botId, "create_failed")
  }, [settle])

  const retryAttach = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    const skills = tickedNames(state)
    if (skills.length === 0) return
    dispatch({ type: "attach" })
    await settle(await window.flybots.attachSkills(state.botId, state.agent.ref, skills), state.botId, "attach_failed")
  }, [settle])

  /** The Agent stays as it is, without skills: never rolled back. */
  const continueWithout = useCallback(() => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    dispatch({ type: "close" })
    opts.current.onCreated(state.agent, state.botId, [])
  }, [])

  return { dialog, dispatch, open, modelAdded, create, retryAttach, continueWithout, close: () => dispatch({ type: "close" }) }
}
