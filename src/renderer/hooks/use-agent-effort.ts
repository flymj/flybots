// The effects behind the header's thinking-effort choice. The levels come from the model list the model hook already fetched;
// this hook only asks and reports. The decision of what is approved is the main process's (agents.setEffort).
import { useCallback, useEffect, useRef, useState } from "react"
import type { AgentModelView, ModelChoiceView } from "../../shared/model.ts"
import { DEFAULT_EFFORT_VALUE, effectiveReasoning, effortChangeText, effortRefusalStale, effortSupported } from "../state/agent-effort.ts"

export function useAgentEffort(options: { botId: string | null; enabled: boolean; agentRef: string | null; onChanged(): Promise<void>; /** The offered levels were not what the control showed: read the model list again. */ onRefused?(): Promise<unknown> }) {
  const { botId, enabled, agentRef, onChanged, onRefused } = options
  const key = JSON.stringify([botId, agentRef])
  const activeScope = useRef({ key })
  if (activeScope.current.key !== key) activeScope.current = { key }
  const scope = activeScope.current
  const [outcome, setOutcome] = useState<{ scope: typeof scope; busy: boolean; error: string | null } | null>(null)
  const busy = outcome?.scope === scope && outcome.busy
  const error = outcome?.scope === scope ? outcome.error : null
  useEffect(() => { setOutcome(null) }, [scope])

  const pick = useCallback(async (ref: string, value: string) => {
    if (botId === null || !enabled) return
    if (activeScope.current === scope) setOutcome({ scope, busy: true, error: null })
    let failure: string | null = null
    try {
      const r = await window.flybots.setAgentEffort(botId, ref, value === DEFAULT_EFFORT_VALUE ? null : value)
      if (!r.ok) failure = effortChangeText(r.error)
      await onChanged()
      if (activeScope.current === scope && !r.ok && effortRefusalStale(r.error)) await onRefused?.()
    } catch {
      failure = "Could not confirm the thinking change. Refresh the Agent and check its thinking effort before trying again."
    } finally {
      if (activeScope.current === scope) setOutcome({ scope, busy: false, error: failure })
    }
  }, [botId, enabled, scope, onChanged, onRefused])

  /** After a model change: an effort the new model does not offer goes back to the model default, so no run fails on it. */
  const clearIfUnsupported = useCallback(async (ref: string, effort: string | null, model: string | null, choices: readonly ModelChoiceView[]) => {
    if (effort === null || effort === "auto") return
    const current: AgentModelView = model === null ? { kind: "default" } : { kind: "pinned", id: model }
    if (effortSupported(effectiveReasoning(choices, current), effort)) return
    await pick(ref, DEFAULT_EFFORT_VALUE)
  }, [pick])

  return { busy, error, pick, clearIfUnsupported }
}