import { useEffect, useState } from "react"
import type { TwinDraftStatusView, TwinDraftViewModel } from "../../shared/model.ts"
import type { TwinDraftFeedback } from "../hooks/use-twin-drafts.ts"

export interface TwinDraftCardProps {
  draft: TwinDraftViewModel
  now: number
  busy: boolean
  feedback?: TwinDraftFeedback | undefined
  compact?: boolean
  onDecide(draft: TwinDraftViewModel, decision: "approve" | "reject", editedText?: string): Promise<void>
}

const STATUS_LABEL: Record<TwinDraftStatusView, string> = {
  awaiting_approval: "待你确认发送",
  pending: "准备发送",
  sending: "发送中…",
  accepted: "已发到钉钉群",
  sent: "已发到钉钉群",
  rejected: "已拒绝",
  cancelled: "已取消",
  expired: "已过期",
  failed: "发送失败",
  unknown: "发送结果待确认",
}

function formatRemaining(expiresAt: number, now: number): string {
  const diff = expiresAt - now
  if (diff <= 0) return "已过期"
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `剩余 ${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return `剩余 ${hours} 小时`
}

export function TwinDraftCard({ draft, now, busy, feedback, compact = false, onDecide }: TwinDraftCardProps) {
  const [editing, setEditing] = useState(false)
  const [editedText, setEditedText] = useState(draft.text)

  useEffect(() => {
    setEditedText(draft.text)
    if (draft.status !== "awaiting_approval") setEditing(false)
  }, [draft.id, draft.revision, draft.text, draft.status])

  const expired = draft.status === "awaiting_approval" && draft.expiresAt <= now
  const pending = draft.status === "awaiting_approval" && !expired
  const canEdit = pending && draft.kind !== "resource_notice"
  const statusText = expired ? "已过期" : STATUS_LABEL[draft.status]
  const previewOneLine = draft.text.replace(/\s+/gu, " ").trim()

  const handleConfirmEdit = () => {
    if (editedText.trim() === "") return
    void onDecide(draft, "approve", editedText)
  }

  if (compact) {
    return (
      <div className="ask approval twin-draft-card" role="group" aria-label={`数字分身回复待确认：${draft.groupName}`}>
        <div className="ask-line">
          <span className="ask-title">数字分身待审批</span>
          <span className="ask-summary" title={`${draft.agentName} → 钉钉群「${draft.groupName}」：${previewOneLine}`}>
            <strong>{draft.agentName}</strong> → 钉钉群「{draft.groupName}」
          </span>
          <span className="twin-draft-meta muted">{pending ? formatRemaining(draft.expiresAt, now) : statusText}</span>
          {pending && !editing && (
            <span className="ask-actions">
              <button className="primary" disabled={busy} onClick={() => { void onDecide(draft, "approve") }}>批准发送</button>
              {canEdit && <button disabled={busy} onClick={() => { setEditedText(draft.text); setEditing(true) }}>修改后发送</button>}
              <button disabled={busy} onClick={() => { void onDecide(draft, "reject") }}>拒绝</button>
            </span>
          )}
        </div>
        {!editing && (
          <div className="twin-draft-body">{draft.text}</div>
        )}
        {editing && (
          <div className="twin-draft-editor">
            <textarea
              rows={4}
              value={editedText}
              disabled={busy}
              onChange={(e) => setEditedText(e.target.value)}
              aria-label="修改数字分身回复内容"
            />
            <div className="choices">
              <button className="primary" disabled={busy || editedText.trim() === ""} onClick={handleConfirmEdit}>确认修改并发送</button>
              <button disabled={busy} onClick={() => { setEditing(false); setEditedText(draft.text) }}>取消编辑</button>
            </div>
          </div>
        )}
        {feedback !== undefined && (
          <p className={feedback.error ? "note warn" : "muted"} role={feedback.error ? "alert" : "status"}>{feedback.message}</p>
        )}
      </div>
    )
  }

  return (
    <div className={`card ${pending ? "approval" : ""} twin-draft-card`} role="group" aria-label={`数字分身回复：${draft.groupName}`}>
      <div className="ask-line">
        <span className="card-title">数字分身回复 · 钉钉群「{draft.groupName}」</span>
        <span className="watch-badge">{statusText}</span>
        {pending && <span className="muted twin-draft-meta">{formatRemaining(draft.expiresAt, now)}</span>}
      </div>
      <p className="muted twin-draft-sub">分身：{draft.agentName}{draft.twinName && draft.twinName !== draft.agentName ? `（${draft.twinName}）` : ""}</p>
      {!editing && <div className="twin-draft-body">{draft.text}</div>}
      {editing && (
        <div className="twin-draft-editor">
          <textarea
            rows={5}
            value={editedText}
            disabled={busy}
            onChange={(e) => setEditedText(e.target.value)}
            aria-label="修改数字分身回复内容"
          />
          <div className="choices">
            <button className="primary" disabled={busy || editedText.trim() === ""} onClick={handleConfirmEdit}>确认修改并发送</button>
            <button disabled={busy} onClick={() => { setEditing(false); setEditedText(draft.text) }}>取消编辑</button>
          </div>
        </div>
      )}
      {pending && !editing && (
        <div className="choices">
          <button className="primary" disabled={busy} onClick={() => { void onDecide(draft, "approve") }}>批准发送</button>
          {canEdit && <button disabled={busy} onClick={() => { setEditedText(draft.text); setEditing(true) }}>修改后发送</button>}
          <button disabled={busy} onClick={() => { void onDecide(draft, "reject") }}>拒绝</button>
        </div>
      )}
      {feedback !== undefined && (
        <p className={feedback.error ? "note warn" : "muted"} role={feedback.error ? "alert" : "status"}>{feedback.message}</p>
      )}
    </div>
  )
}
