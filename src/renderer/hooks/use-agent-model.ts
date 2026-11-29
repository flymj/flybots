// The effects behind the header's model choice: the models a VoxLoom bot lists, and changing one Agent's model. The decision of what
// is approved is the main process's (agents.setModel); this hook only asks and reports.
import { useCallback, useEffect, useRef, useState } from "react"
import type { ModelChoiceView } from "../../shared/model.ts"
import { FOLLOW_DEFAULT_VALUE, modelChangeText } from "../state/agent-model.ts"
import { modelsLoading } from "../state/models-loading.ts"

export function useAgentModel(options: { botId: string | null; enabled: boolean; agentRef: string | null; onChanged(): Promise<void>; afterPick?(info: { ref: string; model: string | null; choices: ModelChoiceView[] }): Promise<void> }) {
  const { botId, enabled, agentRef, onChanged, afterPick } = options
  const [catalog, setCatalog] = useState<{ botId: string; choices: ModelChoiceView[] | null } | null>(null)
  const choices = enabled && catalog !== null && catalog.botId === botId ? catalog.choices : null
  /** The engine says its executor has not read the current model configuration yet. */
  const [executorLoading, setExecutorLoading] = useState(false)
  const [loading, setLoading] = useState(enabled && botId !== null)
  const key = JSON.stringify([botId, agentRef])
  const activeScope = useRef({ key })
  if (activeScope.current.key !== key) activeScope.current = { key }
  const scope = activeScope.current
  const [outcome, setOutcome] = useState<{ scope: typeof scope; busy: boolean; error: string | null } | null>(null)
  const busy = outcome?.scope === scope && outcome.busy
  const error = outcome?.scope === scope ? outcome.error : null
  const epoch = useRef(0)

  const reload = useCallback(async (): Promise<ModelChoiceView[] | null> => {
    const seq = (epoch.current += 1)
    if (botId === null || !enabled) {
      setCatalog(null)
      setLoading(false)
      return null
    }
    setLoading(true)
    const r = await window.flybots.listModels(botId)
    if (epoch.current !== seq) return null
    const listed = r.ok && r.value.status === "listed" ? r.value.models : null
    setCatalog({ botId, choices: listed })
    setExecutorLoading(r.ok && modelsLoading(r.value))
    setLoading(false)
    return listed
  }, [botId, enabled])
  useEffect(() => { void reload() }, [reload])

  /** After a model was added: VoxLoom lists it within seconds, so read again (about 20 s at most) until the list is not empty. */
  const waitForModels = useCallback(async () => {
    if (botId === null || !enabled) return
    const seq = (epoch.current += 1)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const r = await window.flybots.listModels(botId)
      if (epoch.current !== seq) return
      const listed = r.ok && r.value.status === "listed" ? r.value.models : null
      setCatalog({ botId, choices: listed })
      setExecutorLoading(r.ok && modelsLoading(r.value))
      setLoading(false)
      if (listed === null || listed.length > 0) return
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }, [botId, enabled])
  useEffect(() => { setOutcome(null) }, [scope])

  const pick = useCallback(async (ref: string, value: string) => {
    if (botId === null) return
    setOutcome({ scope, busy: true, error: null })
    let failure: string | null = null
    try {
      const model = value === FOLLOW_DEFAULT_VALUE ? null : value
      const r = await window.flybots.setAgentModel(botId, ref, model)
      if (!r.ok) failure = modelChangeText(r.error)
      await onChanged()
      const fresh = activeScope.current === scope ? await reload() : null
      // Finish the confirmed model's follow-up for its original Agent even when the view moved on.
      if (r.ok && afterPick !== undefined) await afterPick({ ref, model, choices: fresh ?? choices ?? [] })
    } catch {
      failure = "Could not confirm the model change. Refresh the Agent and check the selected model before trying again."
    } finally {
      if (activeScope.current === scope) setOutcome({ scope, busy: false, error: failure })
    }
  }, [botId, scope, onChanged, reload, afterPick, choices])

  return { choices, loading, executorLoading, busy, error, reload, waitForModels, pick }
}
