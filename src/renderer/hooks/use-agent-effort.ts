// The effects behind the header's thinking-effort choice. The levels come from the model list the model hook already fetched;
// this hook only asks and reports. The decision of what is approved is the main process's (agents.setEffort).
import { useCallback, useEffect, useState } from "react"
import type { AgentModelView, ModelChoiceView } from "../../shared/model.ts"
import { DEFAULT_EFFORT_VALUE, effectiveReasoning, effortChangeText, effortRefusalStale, effortSupported } from "../state/agent-effort.ts"

export function useAgentEffort(options: { botId: string | null; enabled: boolean; agentRef: string | null; onChanged(): Promise<void>; /** The offered levels were not what the control showed: read the model list again. */ onRefused?(): Promise<unknown> }) {
  const { botId, enabled, agentRef, onChanged, onRefused } = options
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A failure belongs to the Agent it happened on.
  useEffect(() => { setError(null) }, [agentRef])

  const pick = useCallback(async (ref: string, value: string) => {
    if (botId === null || !enabled) return
    setBusy(true)
    setError(null)
    const r = await window.flybots.setAgentEffort(botId, ref, value === DEFAULT_EFFORT_VALUE ? null : value)
    if (!r.ok) setError(effortChangeText(r.error))
    await onChanged()
    // The control must show the levels the model really offers, not the ones it was drawn with.
    if (!r.ok && effortRefusalStale(r.error)) await onRefused?.()
    setBusy(false)
  }, [botId, enabled, onChanged, onRefused])

  /** After a model change: an effort the new model does not offer goes back to the model default, so no run fails on it. */
  const clearIfUnsupported = useCallback(async (ref: string, effort: string | null, model: string | null, choices: readonly ModelChoiceView[]) => {
    if (effort === null || effort === "auto") return
    const current: AgentModelView = model === null ? { kind: "default" } : { kind: "pinned", id: model }
    if (effortSupported(effectiveReasoning(choices, current), effort)) return
    await pick(ref, DEFAULT_EFFORT_VALUE)
  }, [pick])

  return { busy, error, pick, clearIfUnsupported }
}