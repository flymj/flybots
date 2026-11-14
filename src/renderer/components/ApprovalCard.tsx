import { useEffect, useState } from "react"
import type { RunViewModel } from "../../shared/model.ts"

interface Props {
  run: RunViewModel | null
  busy: boolean
  consoleAvailable: boolean
  /** Fetches the run's current view (the list of pending approvals). Called once when the card appears. */
  onNeedView(): void
  onDecide(approvalId: string, decision: "approve" | "reject"): Promise<{ consoleOnly: boolean }>
  onOpenConsole(): void
}

export function ApprovalCard({ run, busy, consoleAvailable, onNeedView, onDecide, onOpenConsole }: Props) {
  // Approvals the server refused to take here (`confirmation_required`) are shown like the console-only ones.
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { onNeedView() }, [])
  if (run === null) return <div className="card approval"><p className="card-text">Loading the approval details…</p></div>
  const decidable = run.approvals.filter((item) => !item.consoleOnly && !refused.has(item.approvalId))
  const consoleOnly = run.approvals.filter((item) => item.consoleOnly || refused.has(item.approvalId))
  return (
    <div className="card approval" role="group" aria-label="Approval needed">
      <p className="card-title">The Agent needs your approval</p>
      {decidable.map((item) => (
        <div className="approval-item" key={item.approvalId}>
          {item.target !== undefined && <p className="card-text">{item.target}</p>}
          {item.effect !== undefined && <p className="muted">{item.effect}</p>}
          <div className="choices">
            <button className="primary" disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "approve")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>Approve</button>
            <button disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "reject")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>Reject</button>
          </div>
        </div>
      ))}
      {(consoleOnly.length > 0 || run.approvals.length === 0) && (
        <div className="approval-item">
          {consoleOnly.map((item) => <p className="card-text" key={item.approvalId}>{item.target ?? item.effect ?? "An approval"}</p>)}
          <p className="muted">This approval can only be given in the VoxLoom Console (it changes the Agent itself or uses a write-capable tool).</p>
          {consoleAvailable ? <button onClick={onOpenConsole}>Open the Console</button> : <p className="muted">Open the VoxLoom Console to decide it.</p>}
        </div>
      )}
    </div>
  )
}
