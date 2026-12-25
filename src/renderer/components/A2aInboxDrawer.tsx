import { useState } from "react"
import type { A2aInboxExchangeStateView, A2aInboxExchangeView, A2aInboxSummaryView } from "../../shared/model.ts"
import type { A2aInboxApi } from "../hooks/use-a2a-inbox.ts"

function stateLabel(state: A2aInboxExchangeStateView): string {
  switch (state) {
    case "completed": return "已完成"
    case "working": return "处理中"
    case "submitted": return "已收到"
    case "waiting_for_input": return "等待补充"
    case "waiting_for_approval": return "等待审批"
    case "failed": return "失败"
    case "cancelled": return "已取消"
    case "rejected": return "已拒绝"
    default: return "未知状态"
  }
}

function ExchangeRow({
  item,
  full,
  loading,
  error,
  onExpand,
  onAskAgent,
}: {
  item: A2aInboxSummaryView
  full: A2aInboxExchangeView | undefined
  loading: boolean
  error: string | undefined
  onExpand(): void
  onAskAgent?: ((item: A2aInboxSummaryView) => void) | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const caller = item.callerLabel ?? "未命名外部调用方"
  const when = new Date(item.updatedAt || item.createdAt).toLocaleString()

  const toggleFull = (): void => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (full === undefined && !loading) onExpand()
  }

  return (
    <li className="memory-item a2a-inbox-item">
      <div className="memory-item-meta">
        <span className="chip memory-chip-confirmed">{caller}</span>
        <span className="chip">{stateLabel(item.state)}</span>
        <span className="muted">{when}</span>
      </div>

      {!expanded ? (
        <div className="a2a-inbox-preview">
          <p className="memory-item-text">
            <strong>收到（{item.requestChars} 字）：</strong>
            {item.requestExcerpt || "（空）"}
          </p>
          {item.answerExcerpt !== "" && (
            <p className="memory-item-text muted">
              <strong>回复（{item.answerChars} 字）：</strong>
              {item.answerExcerpt}
            </p>
          )}
        </div>
      ) : (
        <div className="a2a-inbox-full">
          {loading && full === undefined && <p className="muted">正在读取完整原文…</p>}
          {error !== undefined && <p className="note warn" role="alert">{error}</p>}
          {full !== undefined && (
            <>
              <div className="a2a-inbox-block">
                <strong className="muted">收到原文（{full.requestChars} 字）</strong>
                <pre className="a2a-inbox-pre">{full.requestText || "（空）"}</pre>
              </div>
              <div className="a2a-inbox-block">
                <strong className="muted">本 Agent 当时回复（{full.answerChars} 字）</strong>
                <pre className="a2a-inbox-pre">{full.answerText || "（无回复文本）"}</pre>
              </div>
              {full.truncated && (
                <p className="muted">提示：内容过长已按上限截断。</p>
              )}
            </>
          )}
        </div>
      )}

      <div className="memory-item-actions">
        <span className="muted memory-code" style={{ marginRight: "auto" }}>#{item.taskId.slice(0, 8)}</span>
        {onAskAgent !== undefined && (
          <button type="button" className="quiet" onClick={() => onAskAgent(item)}>
            问本 Agent
          </button>
        )}
        <button type="button" className="quiet" disabled={loading} onClick={toggleFull}>
          {expanded ? "收起全文" : loading ? "读取中…" : "展开全文"}
        </button>
      </div>
    </li>
  )
}

export function A2aInboxDrawer({
  api,
  agentName,
  onClose,
  onQuickFill,
}: {
  api: A2aInboxApi
  agentName: string
  onClose(): void
  onQuickFill?: ((prompt: string) => void) | undefined
}) {
  return (
    <section className="header-capabilities memory-drawer a2a-inbox-drawer card" aria-label="外部消息">
      <div className="memory-drawer-head">
        <strong>外部消息 · {agentName}</strong>
        <div className="memory-drawer-head-actions">
          <button type="button" className="quiet" disabled={api.loading} onClick={() => { void api.refresh() }}>
            {api.loading ? "刷新中…" : "刷新"}
          </button>
          <button type="button" className="quiet" onClick={onClose}>关闭</button>
        </div>
      </div>

      <div className="memory-drawer-body">
        <p className="muted" style={{ margin: 0, fontSize: "12.5px" }}>
          外部调用方通过 A2A 发给本 Agent 的消息记录。默认仅保存在收件箱（不再自动混入主对话），每个外部调用方拥有独立的持续记忆层，并由 Dream 将通用知识与经验蒸馏沉淀回主 Agent。可在「网络 → Active A2A invites」为调用方命名或按需开启上下文摘要 / 自动唤醒。
        </p>

        {api.error !== null && <p className="note warn" role="alert">{api.error}</p>}

        {api.loading && api.items.length === 0 && api.supported === null ? (
          <p className="muted">正在读取外部消息…</p>
        ) : api.supported === false ? (
          <p className="muted">{api.unsupportedReason ?? "当前引擎暂不支持外部消息记录。"}</p>
        ) : api.items.length === 0 ? (
          <p className="muted memory-empty">暂无外部 A2A 调用记录。</p>
        ) : (
          <>
            <ul className="memory-list">
              {api.items.map((item) => (
                <ExchangeRow
                  key={item.taskId}
                  item={item}
                  full={api.fullByTaskId[item.taskId]}
                  loading={api.loadingTaskId === item.taskId}
                  error={api.detailErrorByTaskId[item.taskId]}
                  onExpand={() => { void api.loadFull(item.taskId) }}
                  onAskAgent={onQuickFill === undefined ? undefined : (target) => {
                    const who = target.callerLabel ?? "外部调用方"
                    onQuickFill(`请读取外部动态里 ${who} 发来的完整记录（taskId: ${target.taskId}），并给我汇报完整内容和下一步建议。`)
                    onClose()
                  }}
                />
              ))}
            </ul>
            {api.nextCursor !== null && (
              <div className="memory-item-actions" style={{ justifyContent: "center" }}>
                <button type="button" className="quiet" disabled={api.loadingMore} onClick={() => { void api.loadMore() }}>
                  {api.loadingMore ? "加载中…" : "加载更早记录"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}
