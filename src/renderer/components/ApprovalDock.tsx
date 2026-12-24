import type { TwinActiveRunViewModel, TwinDraftViewModel } from "../../shared/model.ts"
import type { TwinDraftFeedback } from "../hooks/use-twin-drafts.ts"
import type { ChatState, Turn } from "../state/chat.ts"
import { onlyChanges, pendingAsks, type ChangesState } from "../state/changes.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"
import type { TurnActions } from "./Chat.tsx"
import { TwinDraftCard } from "./TwinDraftCard.tsx"

export interface DockTwinDrafts {
  drafts: TwinDraftViewModel[]
  active?: TwinActiveRunViewModel[] | undefined
  busyIds: ReadonlySet<string>
  feedbackById: Readonly<Record<string, TwinDraftFeedback>>
  onDecide(draft: TwinDraftViewModel, decision: "approve" | "reject", editedText?: string): Promise<void>
}

/**
 * What waits for the reader in this conversation, docked above the composer: one line and the buttons each, the particulars
 * behind "Details". The conversation itself keeps only a quiet line where the request was made and the trace of how it was
 * settled, so a long history is not a wall of cards. Nothing here is drawn from an Agent's message text (design D9).
 */
export function ApprovalDock({ chat, now, busyKeys, turnActions, changes, twinDrafts, decidesApprovals = true, agentName }: { agentName?: string | undefined; chat: ChatState; now: number; busyKeys: ReadonlySet<string>; turnActions: TurnActions; changes?: { state: ChangesState; actions: ChangeCardActions } | undefined; twinDrafts?: DockTwinDrafts | undefined; /** False for a bot whose approvals are given on its own side (A2A): Flybots cannot decide them, so the dock does not offer to. */ decidesApprovals?: boolean }) {
  const asks = pendingAsks(chat, changes?.state ?? null, now).filter((ask) => decidesApprovals || ask.kind !== "approval")
  const drafts = twinDrafts?.drafts ?? []
  const activeRuns = twinDrafts?.active ?? []
  const total = asks.filter((ask) => ask.kind !== "approval" || !onlyChanges(ask.turn.run?.approvals ?? [], ask.asChanges)).length + drafts.length
  if (total === 0 && activeRuns.length === 0) return null
  return (
    <section className="approval-dock" aria-label={total > 0 ? `Waiting for you (${total})` : "数字分身后台处理中"}>
      {activeRuns.map((run) => (
        <div key={`twin-active:${run.taskId}`} className="twin-active-line" role="status">
          <span className="twin-active-dot" aria-hidden="true" />
          <span>数字分身正在后台处理「{run.groupName}」的消息 · {run.stage}</span>
        </div>
      ))}
      {total > 1 && <p className="approval-dock-count muted">{total} things are waiting for you</p>}
      {drafts.map((draft) => (
        <TwinDraftCard
          key={`twin-draft:${draft.id}`}
          compact
          draft={draft}
          now={now}
          busy={twinDrafts!.busyIds.has(draft.id)}
          feedback={twinDrafts!.feedbackById[draft.id]}
          onDecide={twinDrafts!.onDecide}
        />
      ))}
      {asks.map((ask) => ask.kind === "approval"
        ? <ApprovalCard key={`approval:${ask.turn.key}`} compact asChanges={ask.asChanges} run={ask.turn.run} busy={busyKeys.has(ask.turn.key)} refreshKey={ask.turn.approvalSignal}
            onNeedView={() => turnActions.loadApprovals(ask.turn as Turn)} onDecide={(id, decision, where) => turnActions.decide(ask.turn as Turn, id, decision, where)} agentName={agentName} />
        : changes === undefined ? null : <ChangeCard key={`change:${ask.entry.change.changeId}`} compact entry={ask.entry} now={now} actions={changes.actions} />)}
    </section>
  )
}
