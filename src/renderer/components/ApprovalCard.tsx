import { engineWords } from "../../shared/engine-words.ts"
import { useEffect, useState } from "react"
import type { ApprovalDecision, ApprovalDetail, ApprovalView, RunViewModel } from "../../shared/model.ts"
import type { PlaceChoice } from "../../shared/ipc.ts"
import { isShareApproval, shareApprovalText } from "../../shared/attachments.ts"
import { approvalStandingOffer, onlyChanges, placementChoice } from "../state/changes.ts"
import { PlacementButtons, PlacementLine, StandingScopeLine } from "./ChangeCard.tsx"

interface Props {
  /** Only approvals and the optional run status/revision are read: a group wait passes its own projection (no run id). */
  run: (Pick<RunViewModel, "approvals"> & Partial<Pick<RunViewModel, "status" | "revision">>) | null
  busy: boolean
  /** Fetches the run's current view (the list of pending approvals). Called on mount and whenever `refreshKey` changes. */
  onNeedView(): void | Promise<unknown>
  onDecide(approvalId: string, decision: ApprovalDecision, where?: PlaceChoice): Promise<{ consoleOnly: boolean }>
  /** Increments when a new `waiting_approval` event arrives while the card is already mounted (e.g. parallel write-tier MCP calls). */
  refreshKey?: number | undefined
  /** The proposing Agent's name, for "<Agent> asked to create this Agent on <machine>." */
  agentName?: string | undefined
  /** In the dock above the composer: one line and the buttons per approval, the rest behind "Details". */
  compact?: boolean
  /** Approvals shown by a Change's own card beside this one. The card stays in place without them, and so still reads what comes later. */
  asChanges?: ReadonlySet<string>
  /** Never offer "Always allow": standing approvals do not apply to a group turn. */
  noStanding?: boolean
}

const LEVEL: Record<"write" | "high", string> = { write: "Changes data", high: "High impact" }
const WHY: Record<"destructive" | "external_send", string> = { destructive: "it can destroy data", external_send: "it sends something outside" }

function isDwsGateApproval(server: string): boolean {
  return server === "dws"
}

/** What is being approved, from the server's typed fields: text only. */
function Detail({ detail }: { detail: ApprovalDetail }) {
  if (detail.kind === "mcp_tool") {
    // An Agent's `group_share` (phase G4): in words, with who, which file and how big. It is always "high": the owner decides, no standing approval.
    const share = isShareApproval(detail.server, detail.tool) ? shareApprovalText(detail.agentName, detail.args) : null
    if (share !== null) {
      return (
        <div className="approval-detail share-approval">
          <p className="card-text">{share.headline}</p>
          <p className="muted">{share.group === null ? "Everyone in the group can then see it." : `Everyone in “${share.group}” can then see it.`} It is a copy: the Agent keeps its own file. {LEVEL[detail.level]}.</p>
        </div>
      )
    }
    if (isDwsGateApproval(detail.server)) {
      return (
        <div className="approval-detail dws-gate-approval">
          <p className="card-text">「{detail.agentName === "" ? "Agent" : detail.agentName}」请求通过本机 <code>dws</code> 执行外部发送或高风险操作（<code>{detail.tool}</code>）。</p>
          {detail.args !== "" && <p className="twin-draft-body">{detail.args}</p>}
          <p className="muted">DWS 物理发送门禁 · 每次均需你亲自批准后才会真正发出（不会自动放行）。</p>
        </div>
      )
    }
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

/** What one approval is about, in one line: the server's own target, or the typed detail in words. */
function headline(item: ApprovalView): string {
  if (item.target !== undefined) return item.target
  const detail = item.detail
  if (detail?.kind === "mcp_tool" && isShareApproval(detail.server, detail.tool)) { const share = shareApprovalText(detail.agentName, detail.args); if (share !== null) return share.headline }
  if (detail?.kind === "mcp_tool" && isDwsGateApproval(detail.server)) {
    const who = detail.agentName === "" ? "Agent" : detail.agentName
    return detail.args !== "" ? `${who} · dws ${detail.tool}（${detail.args}）` : `${who} 请求执行 dws ${detail.tool}`
  }
  if (detail?.kind === "mcp_tool") return `${detail.agentName === "" ? "The Agent" : detail.agentName} wants to run ${detail.tool} on ${detail.server}`
  if (detail !== undefined && detail.items.length > 0) return detail.items.map((row) => row.label).join(", ")
  return item.effect ?? "An approval"
}

const NONE: ReadonlySet<string> = new Set()

export function ApprovalCard({ run: whole, busy, onNeedView, onDecide, refreshKey, compact = false, agentName, asChanges = NONE, noStanding = false }: Props) {
  // Approvals an older server refused to take here (`confirmation_required`) need a newer VoxLoom (`voxloom update`).
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set())
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let alive = true
    setLoading(true)
    void Promise.resolve(onNeedView()).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [refreshKey, whole?.revision])
  if (whole !== null && onlyChanges(whole.approvals, asChanges)) return null
  const run = whole === null || asChanges.size === 0 ? whole : { ...whole, approvals: whole.approvals.filter((item) => !asChanges.has(item.approvalId)) }
  const stale = run !== null && run.approvals.length === 0 && (loading || (run.status !== undefined && run.status !== "waiting_for_approval"))
  if (run === null || stale) return <div className={compact ? "ask approval" : "card approval"}><p className="card-text">Loading the approval details…</p></div>
  const decidable = run.approvals.filter((item) => !item.consoleOnly && !refused.has(item.approvalId))
  const consoleOnly = run.approvals.filter((item) => item.consoleOnly || refused.has(item.approvalId))
  const decide = async (approvalId: string, decision: ApprovalDecision, where?: PlaceChoice): Promise<void> => { if ((await onDecide(approvalId, decision, where)).consoleOnly) setRefused(new Set([...refused, approvalId])) }
  if (compact) {
    return (
      <div className="ask approval" role="group" aria-label="Approval needed">
        {decidable.map((item) => {
          const choice = placementChoice(item.placement)
          const standing = choice === null && !noStanding ? approvalStandingOffer(item) : null
          const more = item.effect !== undefined || item.detail !== undefined || standing !== null
          const isDws = item.detail?.kind === "mcp_tool" && isDwsGateApproval(item.detail.server)
          return (
            <div className="approval-item" key={item.approvalId}>
              <div className="ask-line">
                <span className="ask-title">{isDws ? "DWS 发送门禁" : "Needs your approval"}</span>
                <span className="ask-summary" title={headline(item)}>{headline(item)}</span>
                <span className="ask-actions">
                  {choice === null
                    ? <button className="primary" disabled={busy} onClick={() => { void decide(item.approvalId, "approve") }}>{isDws ? "批准发送" : "Approve"}</button>
                    : <PlacementButtons choice={choice} busy={busy} decide={(where) => { void decide(item.approvalId, "approve", where) }} />}
                  <button disabled={busy} onClick={() => { void decide(item.approvalId, "reject") }}>{isDws ? "拒绝" : "Reject"}</button>
                  {standing !== null && <button className="quiet" disabled={busy} title={`批准并以后同类自动批准 · Always allow ${standing.toolClass} (${standing.label}) for ${standing.agentName ?? standing.agentId} only. Revoke any time in Settings → Standing approvals.`} onClick={() => { void decide(item.approvalId, "approve_always") }}>Always allow</button>}
                </span>
              </div>
              {isDws && item.detail?.kind === "mcp_tool" && item.detail.args !== "" && (
                <div className="twin-draft-body">{item.detail.args}</div>
              )}
              {choice !== null && <PlacementLine placement={item.placement} agentName={agentName} />}
              {more && (
                <details className="ask-details">
                  <summary>Details</summary>
                  {item.effect !== undefined && <p className="muted">{item.effect}</p>}
                  {item.detail !== undefined && <Detail detail={item.detail} />}
                  {standing !== null && <StandingScopeLine scope={standing} />}
                </details>
              )}
            </div>
          )
        })}
        {(consoleOnly.length > 0 || run.approvals.length === 0) && (
          <div className="approval-item">
            {consoleOnly.map((item) => <p className="card-text" key={item.approvalId}>{item.target ?? item.effect ?? "An approval"}</p>)}
            <p className="muted">This version of VoxLoom cannot accept this approval from Flybots (it changes the Agent itself or uses a write-capable tool). {engineWords("Update VoxLoom (voxloom update) to decide it directly in Flybots.")}</p>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="card approval" role="group" aria-label="Approval needed">
      <p className="card-title">The Agent needs your approval</p>
      {decidable.map((item) => {
        const choice = placementChoice(item.placement)
        const isDws = item.detail?.kind === "mcp_tool" && isDwsGateApproval(item.detail.server)
        const standing = choice === null && !noStanding && !isDws ? approvalStandingOffer(item) : null
        return (
          <div className="approval-item" key={item.approvalId}>
            {item.target !== undefined && <p className="card-text">{item.target}</p>}
            {choice !== null && <PlacementLine placement={item.placement} agentName={agentName} />}
            {item.effect !== undefined && <p className="muted">{item.effect}</p>}
            {item.detail !== undefined && <Detail detail={item.detail} />}
            {standing !== null && <StandingScopeLine scope={standing} />}
            <div className="choices">
              {choice === null
                ? <button className="primary" disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "approve")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>{isDws ? "批准发送" : "Approve"}</button>
                : <PlacementButtons choice={choice} busy={busy} decide={(where) => { void decide(item.approvalId, "approve", where) }} />}
              <button disabled={busy} onClick={async () => { if ((await onDecide(item.approvalId, "reject")).consoleOnly) setRefused(new Set([...refused, item.approvalId])) }}>{isDws ? "拒绝" : "Reject"}</button>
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
          <p className="muted">This version of VoxLoom cannot accept this approval from Flybots (it changes the Agent itself or uses a write-capable tool). {engineWords("Update VoxLoom (voxloom update) to decide it directly in Flybots.")}</p>
        </div>
      )}
    </div>
  )
}
