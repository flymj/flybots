import { useEffect, useState } from "react"
import type { ApprovalDecision, ApprovalDetail, RunViewModel } from "../../shared/model.ts"
import { approvalStandingOffer } from "../state/changes.ts"
import { StandingScopeLine } from "./ChangeCard.tsx"

interface Props {
  run: RunViewModel | null
  busy: boolean
  /** Fetches the run's current view (the list of pending approvals). Called once when the card appears. */
  onNeedView(): void
  onDecide(approvalId: string, decision: ApprovalDecision): Promise<{ consoleOnly: boolean }>
}

const LEVEL: Record<"write" | "high", string> = { write: "Changes data", high: "High impact" }
const WHY: Record<"destructive" | "external_send", string> = { destructive: "it can destroy data", external_send: "it sends something outside" }

/** What is being approved, from the server's typed fields: text only. */
function Detail({ detail }: { detail: ApprovalDetail }) {
  if (detail.kind === "mcp_tool") {
    return (
      <div className="approval-detail">
        <p className="card-text">{detail.agentName === "" ? "The Agent" : detail.agentName} wants to run <code>{detail.tool}</code> on <code>{detail.server}</code>.</p>
        {detail.args !== "" && <p className="muted">With: {detail.args}</p>}
        <p className="muted">{LEVEL[detail.level]}{detail.reason === undefined ? "" : `: ${WHY[detail.reason]}`}.</p>
      </div>
    )
  }
  return (
    <ul className="change-items">
      {detail.items.map((item, index) => (
        <li className="change-item" key={index}>
          <span className="change-label">{item.label}</span>
          {item.before !== "" && <div><span className="muted">Before: </span>{item.before}</div>}
          {item.after !== "" && <div><span className="muted">After: </span>{item.text ?? item.after}</div>}
        </li>
      ))}
    </ul>
  )
}

export function ApprovalCard({ run, busy, onNeedView, onDecide }: Props) {
  // Approvals an older server refused to take here (`confirmation_required`) need a newer VoxLoom (`voxloom update`).
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { onNeedView() }, [])
  if (run === null) return <div className="card approval"><p className="card-text">Loading the approval details…</p></div>
  const decidable = run.approvals.filter((item) => !item.consoleOnly && !refused.has(item.approvalId))
  const consoleOnly = run.approvals.filter((item) => item.consoleOnly || refused.has(item.approvalId))
  return (
    <div className="card approval" role="group" aria-label="Approval needed">
      <p className="card-title">The Agent needs your approval</p>
      {decidable.map((item) => {
        const standing = approvalStandingOffer(item)
        return (
          <div className="approval-item" key={item.approvalId}>
            {item.target !== undefined && <p className="card-text">{item.target}</p>}
            {item.effect !== undefined && <p className="muted">{item.effect}</p>}
            {item.detail !== undefined && <Detail detail={item.detail} />}
            {standing !== null && <StandingScopeLine scope={standing} />}
            <div className="choices">
              <button className="primary" disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "approve")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>Approve</button>
              <button disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "reject")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>Reject</button>
              {standing !== null && (
                <button disabled={busy} title="批准并以后同类自动批准" onClick={async () => { if ((await onDecide(item.approvalId, "approve_always")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>Approve &amp; always allow this kind</button>
              )}
            </div>
          </div>
        )
      })}
      {(consoleOnly.length > 0 || run.approvals.length === 0) && (
        <div className="approval-item">
          {consoleOnly.map((item) => <p className="card-text" key={item.approvalId}>{item.target ?? item.effect ?? "An approval"}</p>)}
          <p className="muted">This version of VoxLoom cannot accept this approval from Flybots (it changes the Agent itself or uses a write-capable tool). Update VoxLoom (<code>voxloom update</code>) to decide it directly in Flybots.</p>
        </div>
      )}
    </div>
  )
}
