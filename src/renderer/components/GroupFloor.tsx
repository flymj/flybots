import { useId, useReducer, useState } from "react"
import { flowHelp, flowHelpReducer } from "../state/flow-help.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { FREE_CONVERSATION, FREE_CONVERSATION_HELP, NO_LIMITS, NO_LIMITS_HELP, ONE_AGENT_FLOW_NOTE, type GroupDetailView, type GroupRoutingView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { flowSwitch, floorWords, toggleFree, toggleNoLimits, type Floor } from "../state/group-flow.ts"

/**
 * The switch for free conversation, in the group view itself: "Free conversation" and, while it is on, "No limits". An admin changes it; others
 * see it as it is, with the reason. While a save is in flight the boxes are busy and show the routing being saved; a refusal shows the engine's
 * reason and the boxes go back to what is saved.
 */
export function GroupFlowControl({ detail, onRouting, helpOpen = false }: { detail: GroupDetailView; onRouting(routing: GroupRoutingView): Promise<string | null>; /** Start with the help open (what pressing "?" shows; for tests). */ helpOpen?: boolean }) {
  const [saving, setSaving] = useState<GroupRoutingView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [help, dispatchHelp] = useReducer(flowHelpReducer, helpOpen, flowHelp)
  const helpId = useId()
  const shown = saving ?? detail.routing
  const view = flowSwitch(detail, shown, saving !== null)
  const oneAgent = detail.members.filter((member) => member.kind === "agent").length === 1
  const save = async (routing: GroupRoutingView, free?: boolean): Promise<void> => {
    if (free !== undefined) dispatchHelp({ type: "free", on: free })
    setSaving(routing); setError(null)
    try { setError(await onRouting(routing)) } finally { setSaving(null) }
  }
  // Disabled boxes say why in their title; otherwise the title is what the box means.
  const reason = view.reason === null ? null : engineWords(view.reason)
  return (
    <div className="group-flow" role="group" aria-label="Free conversation" aria-busy={saving !== null} onKeyDown={(event) => { if (event.key === "Escape" && help.open) { event.stopPropagation(); dispatchHelp({ type: "close" }) } }}>
      <div className="group-flow-row">
        <label className="group-flow-check" title={reason ?? FREE_CONVERSATION_HELP}>
          <input type="checkbox" checked={view.on} disabled={!view.freeEnabled} onChange={(event) => { void save(toggleFree(detail, event.target.checked), event.target.checked) }} />
          <span>{FREE_CONVERSATION}</span>
        </label>
        <label className="group-flow-check" title={reason ?? NO_LIMITS_HELP}>
          <input type="checkbox" checked={view.noLimits} disabled={!view.limitsEnabled} onChange={(event) => { void save(toggleNoLimits(event.target.checked)) }} />
          <span>{NO_LIMITS}</span>
        </label>
        {saving !== null && <span className="muted" role="status">Saving…</span>}
        {reason !== null && <span className="group-flow-reason" role="status" title={reason}>{reason}</span>}
        <button type="button" className="group-flow-more" aria-label="About free conversation" aria-expanded={help.open} aria-controls={helpId} title="About free conversation" onClick={() => dispatchHelp({ type: "toggle" })}>?</button>
      </div>
      {help.open && <p id={helpId} className="group-flow-help" role="note">{FREE_CONVERSATION_HELP}{view.on ? ` ${NO_LIMITS_HELP}` : ""}{oneAgent && view.on ? ` ${ONE_AGENT_FLOW_NOTE}` : ""}</p>}
      {error !== null && <p className="note warn" role="alert">{engineWords(error)}</p>}
    </div>
  )
}

/**
 * The line shown while something runs in the group: who has the floor, the Stop button and the other way to end it. Pressing Stop is disabled
 * while it is in flight and while the turns it ended are still finishing; a failure shows the reason; a stop handed to an away home says so.
 */
export function GroupFloorBar({ floor, nameOf, canStop, everyone, onStop }: { floor: Floor; nameOf(agent: AgentTarget): string; canStop: boolean; everyone: boolean; onStop(): Promise<{ error: string | null; note: string | null }> }) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: "warn" | "info"; text: string } | null>(null)
  if (floor.state === "quiet" && outcome === null) return null
  const stopping = floor.state === "running" && floor.stopping
  const press = async (): Promise<void> => {
    setBusy(true); setOutcome(null)
    try {
      const result = await onStop()
      if (result.error !== null) setOutcome({ tone: "warn", text: `Could not stop the conversation: ${engineWords(result.error)}` })
      else if (result.note !== null) setOutcome({ tone: "info", text: result.note })
    } finally { setBusy(false) }
  }
  const words = floorWords(floor, nameOf)
  return (
    <div className="group-floor" data-floor={floor.state === "quiet" ? "quiet" : stopping ? "stopping" : "running"}>
      {words !== null && (
        <div className="group-floor-row">
          <span className="group-floor-dot" aria-hidden="true" />
          <span className="group-floor-words" role="status">{words}</span>
          {canStop && <button type="button" className="danger group-stop" disabled={busy || stopping} onClick={() => { void press() }}>{busy || stopping ? "Stopping…" : "Stop"}</button>}
          <span className="muted group-floor-hint">{everyone ? "Press Stop, or address the Agents with @ (for example @all), to end it." : "Press Stop to end it."}</span>
        </div>
      )}
      {outcome !== null && <p className={`note ${outcome.tone === "warn" ? "warn" : ""} group-floor-note`} role={outcome.tone === "warn" ? "alert" : "status"}>{outcome.text} <button type="button" className="quiet" onClick={() => setOutcome(null)}>Dismiss</button></p>}
    </div>
  )
}
