import { waitingText, type GroupWaitingView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { ApprovalDecision } from "../../shared/model.ts"
import type { DockRow } from "../state/group-waiting.ts"
import type { WaitingTurn } from "../state/groups.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { QuestionCard } from "./QuestionCard.tsx"

interface Props {
  rows: readonly DockRow[]
  nameOf(agent: AgentTarget): string
  onDecide(wait: WaitingTurn, approvalId: string, decision: ApprovalDecision): Promise<{ consoleOnly: boolean }>
  onReply(wait: WaitingTurn, message: string): void
}

const asRun = (view: GroupWaitingView): { approvals: GroupWaitingView["approvals"] } => ({ approvals: view.approvals })

/**
 * The turns of the group parked for you, docked above the composer like an Agent's own approvals: the same compact approval line and the
 * same question card, for the owner of the waiting Agent. There is no "Always allow": a group run takes no standing approval (the
 * projection carries none and the call has no such decision). What happens next is the log's: `turn.ended` follows.
 */
export function GroupWaitingDock({ rows, nameOf, onDecide, onReply }: Props) {
  if (rows.length === 0) return null
  return (
    <section className="approval-dock group-wait-dock" aria-label={`Waiting for you (${rows.length})`}>
      {rows.map((row) => {
        const name = nameOf(row.wait.agent)
        const key = `${row.wait.grantSeq}`
        const failure = row.kind === "loading" ? undefined : row.entry.error
        return (
          <div key={key} className="group-wait-item" data-wait={row.wait.kind}>
            <p className="approval-dock-count muted">{waitingText(name, row.wait.kind)}</p>
            {row.kind === "loading" && <p className="muted" role="status">Reading what {name} is waiting for…</p>}
            {row.kind === "failed" && <p className="note warn" role="alert">{row.entry.error?.message ?? "This could not be read."}</p>}
            {row.kind === "sent" && <p className="muted" role="status">Sent. Waiting for {name} to carry on…</p>}
            {row.kind === "approval" && row.entry.view !== undefined && (
              <ApprovalCard compact noStanding run={asRun(row.entry.view)} busy={row.entry.busy} agentName={name}
                onNeedView={() => undefined} onDecide={(id, decision) => onDecide(row.wait, id, decision)} />
            )}
            {row.kind === "question" && (
              <QuestionCard text={row.text === "" ? `${name} asked you a question.` : row.text} choices={[]} busy={row.entry.busy} onReply={(message) => onReply(row.wait, message)} />
            )}
            {failure !== undefined && row.kind !== "failed" && <p className="note warn" role="alert">{failure.message}</p>}
          </div>
        )
      })}
    </section>
  )
}
