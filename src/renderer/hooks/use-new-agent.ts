// The effects of the New Agent dialog: the IPC calls and what happens when an Agent is complete. The state machine is in
// state/new-agent.ts. Which calls are made, in which order, and what is approved is decided in the main process.
import { useCallback, useReducer, useRef } from "react"
import type { NewAgentRef } from "../../shared/model.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { chosenEffort, chosenModel, newAgentReducer, tickedNames, type NewAgentState } from "../state/new-agent.ts"

const newSubmission = (): string => crypto.randomUUID()
/** After a model was added: how often, and how long apart, the model list is read again while it is still empty (about 20 s). */
const MODEL_WAIT_TRIES = 20
const MODEL_WAIT_MS = 1_000

export function useNewAgent(options: { dataDir: string | null; navigation(): number; onCreated(agent: NewAgentRef, botId: string, attached: string[], navigation: number): void }) {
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

  /** "Runs on": the Agent will be created on another machine's engine. Its models replace the list; the name and icon stay. */
  const setHost = useCallback((botId: string, canAddModel: boolean) => {
    if (latest.current === null || latest.current.botId === botId) return
    dispatch({ type: "host", botId, submission: newSubmission(), canAddModel })
    void loadModels(botId)
  }, [loadModels])

  /**
   * A model was added from this dialog: say so and read the list again until the model is there (the new model becomes a choice, and
   * Create works). VoxLoom puts a new provider into the account's catalog within seconds, not at once, so the list is read again a few
   * times; if it is still empty after that, the dialog keeps saying there is no model, which is then true.
   */
  const modelAdded = useCallback((message: string) => {
    const state = latest.current
    if (state === null) return
    dispatch({ type: "model_added", message })
    const botId = state.botId
    void (async () => {
      for (let attempt = 0; attempt < MODEL_WAIT_TRIES; attempt += 1) {
        if (latest.current?.botId !== botId) return
        const r = await window.flybots.listModels(botId)
        if (latest.current?.botId !== botId) return
        dispatch(r.ok ? { type: "models_loaded", outcome: r.value } : { type: "models_failed", error: r.error })
        if (!r.ok || r.value.status !== "listed" || r.value.models.length > 0) return
        await new Promise((resolve) => setTimeout(resolve, MODEL_WAIT_MS))
      }
    })()
  }, [])

  const settle = useCallback(async (r: Awaited<ReturnType<typeof window.flybots.createAgent>>, botId: string, onError: "create_failed" | "attach_failed", navigation: number) => {
    if (!r.ok) { dispatch({ type: onError, error: r.error }); return }
    // The icon is the app's own: it is kept as soon as the Agent exists, whatever becomes of its skills. Losing it only shows the default.
    const state = latest.current
    if (state !== null) await window.flybots.setAgentIcon(botId, r.value.agent.ref, builtinAgentIcon(state.icon, state.name.trim()))
    dispatch({ type: "outcome", outcome: r.value })
    if (r.value.status === "done") opts.current.onCreated(r.value.agent, botId, r.value.attached, navigation)
    else if (r.value.reason === "list_changed") void loadSkills(botId, true)
  }, [loadSkills])

  const create = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "form") return
    const navigation = opts.current.navigation()
    dispatch({ type: "create" })
    const purpose = state.purpose.trim()
    const model = chosenModel(state.models)
    const effort = chosenEffort(state)
    const r = await window.flybots.createAgent({ botId: state.botId, submission: state.submission, name: state.name.trim(), ...(purpose === "" ? {} : { purpose }), skills: tickedNames(state), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { thinkingEffort: effort }) })
    await settle(r, state.botId, "create_failed", navigation)
  }, [settle])

  const retryAttach = useCallback(async () => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    const skills = tickedNames(state)
    if (skills.length === 0) return
    const navigation = opts.current.navigation()
    dispatch({ type: "attach" })
    await settle(await window.flybots.attachSkills(state.botId, state.agent.ref, skills), state.botId, "attach_failed", navigation)
  }, [settle])

  /** The Agent stays as it is, without skills: never rolled back. */
  const continueWithout = useCallback(() => {
    const state = latest.current
    if (state === null || state.phase !== "half" || state.agent === null) return
    dispatch({ type: "close" })
    opts.current.onCreated(state.agent, state.botId, [], opts.current.navigation())
  }, [])

  return { dialog, dispatch, open, setHost, modelAdded, create, retryAttach, continueWithout, close: () => dispatch({ type: "close" }) }
}
