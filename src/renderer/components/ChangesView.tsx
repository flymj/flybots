import { engineWords } from "../../shared/engine-words.ts"
import { useEffect } from "react"
import { useNow } from "../hooks/use-now.ts"
import type { TwinDraftsController } from "../hooks/use-twin-drafts.ts"
import type { BotView } from "../../shared/model.ts"
import { entryFor, type ChangesState } from "../state/changes.ts"
import { NEEDS_NEWER_VOXLOOM } from "../state/management.ts"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"
import { TwinDraftCard } from "./TwinDraftCard.tsx"

interface Props {
  bot: BotView | null
  changes: ChangesState
  actions: ChangeCardActions
  twinDrafts?: TwinDraftsController | undefined
  onRefresh(): void
  onClearSettled(): void
}

/** Every Change and Digital Twin reply draft waiting for the owner, wherever it was raised. */
export function ChangesView({ bot, changes, actions, twinDrafts, onRefresh, onClearSettled }: Props) {
  const now = useNow()
  useEffect(() => { onRefresh() }, [])
  const gated = bot?.capabilities?.changes === false
  const ids = changes.inbox
  const drafts = twinDrafts?.drafts ?? []
  const activeRuns = twinDrafts?.active ?? []
  const pendingDrafts = drafts.filter((d) => d.status === "awaiting_approval" && d.expiresAt > now)
  const recentDrafts = drafts.filter((d) => !(d.status === "awaiting_approval" && d.expiresAt > now)).slice(0, 10)
  const settledShown = ids.some((id) => changes.entries[id]?.change.state !== "pending")
  return (
    <section className="changes-view" aria-label="Changes waiting for you">
      <h2>Changes &amp; Approvals</h2>
      {gated && <p className="note warn" role="status">{engineWords(NEEDS_NEWER_VOXLOOM)}</p>}
      {!gated && (
        <>
          <div className="choices">
            <button onClick={onRefresh} disabled={changes.inboxStatus === "loading" || twinDrafts?.loading === true}>{changes.inboxStatus === "loading" || twinDrafts?.loading === true ? "Refreshing…" : "Refresh"}</button>
            {settledShown && <button className="quiet" onClick={onClearSettled}>Clear decided</button>}
          </div>
          {twinDrafts?.error !== null && twinDrafts?.error !== undefined && (
            <p className="note warn" role="alert">读取数字分身待审批回复失败：{twinDrafts.error}</p>
          )}
          {activeRuns.length > 0 && (
            <div className="twin-active-list">
              {activeRuns.map((run) => (
                <div key={run.taskId} className="twin-active-line" role="status">
                  <span className="twin-active-dot" aria-hidden="true" />
                  <span>{run.agentName} · 正在后台处理「{run.groupName}」的消息 · {run.stage}</span>
                </div>
              ))}
            </div>
          )}
          {pendingDrafts.length > 0 && (
            <div className="twin-drafts-section">
              <h3>数字分身待审批回复（{pendingDrafts.length}）</h3>
              {pendingDrafts.map((draft) => (
                <TwinDraftCard
                  key={draft.id}
                  draft={draft}
                  now={now}
                  busy={twinDrafts!.busyIds.has(draft.id)}
                  feedback={twinDrafts!.feedbackById[draft.id]}
                  onDecide={twinDrafts!.decide}
                />
              ))}
            </div>
          )}
          {changes.inboxStatus === "failed" && changes.inboxError !== null && (
            <p className="note warn" role="alert">Could not read the waiting Changes: {changes.inboxError.message} ({changes.inboxError.code})</p>
          )}
          {changes.inboxStatus === "ready" && ids.length === 0 && pendingDrafts.length === 0 && (
            <p className="empty">Nothing is waiting for you. Changes that an Agent proposes, Digital Twin replies awaiting approval, and actions that VoxLoom holds for you show up here.</p>
          )}
          {ids.map((id) => { const entry = changes.entries[id]; return entry === undefined ? null : <ChangeCard key={id} entry={entryFor(changes, entry.change)} now={now} actions={actions} /> })}
          {recentDrafts.length > 0 && (
            <details className="twin-drafts-history">
              <summary>最近已处理的数字分身回复（{recentDrafts.length}）</summary>
              {recentDrafts.map((draft) => (
                <TwinDraftCard
                  key={draft.id}
                  draft={draft}
                  now={now}
                  busy={twinDrafts!.busyIds.has(draft.id)}
                  feedback={twinDrafts!.feedbackById[draft.id]}
                  onDecide={twinDrafts!.decide}
                />
              ))}
            </details>
          )}
        </>
      )}
    </section>
  )
}
