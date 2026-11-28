import type { ChatState, Turn } from "../state/chat.ts"
import { pendingAsks, type ChangesState } from "../state/changes.ts"
import { ApprovalCard } from "./ApprovalCard.tsx"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"
import type { TurnActions } from "./Chat.tsx"

/**
 * What waits for the reader in this conversation, docked above the composer: one line and the buttons each, the particulars
 * behind "Details". The conversation itself keeps only a quiet line where the request was made and the trace of how it was
 * settled, so a long history is not a wall of cards. Nothing here is drawn from an Agent's message text (design D9).
 */
export function ApprovalDock({ chat, now, busyKeys, turnActions, changes, decidesApprovals = true, agentName }: { agentName?: string | undefined; chat: ChatState; now: number; busyKeys: ReadonlySet<string>; turnActions: TurnActions; changes?: { state: ChangesState; actions: ChangeCardActions } | undefined; /** False for a bot whose approvals are given on its own side (A2A): Flybots cannot decide them, so the dock does not offer to. */ decidesApprovals?: boolean }) {
  const asks = pendingAsks(chat, changes?.state ?? null, now).filter((ask) => decidesApprovals || ask.kind !== "approval")
  if (asks.length === 0) return null
  return (
    <section className="approval-dock" aria-label={`Waiting for you (${asks.length})`}>
      {asks.length > 1 && <p className="approval-dock-count muted">{asks.length} things are waiting for you</p>}
      {asks.map((ask) => ask.kind === "approval"
        ? <ApprovalCard key={`approval:${ask.turn.key}`} compact run={ask.turn.run} busy={busyKeys.has(ask.turn.key)} refreshKey={ask.turn.approvalSignal}
            onNeedView={() => turnActions.loadApprovals(ask.turn as Turn)} onDecide={(id, decision, where) => turnActions.decide(ask.turn as Turn, id, decision, where)} agentName={agentName} />
        : changes === undefined ? null : <ChangeCard key={`change:${ask.entry.change.changeId}`} compact entry={ask.entry} now={now} actions={changes.actions} />)}
    </section>
  )
}
