import type { AccountHint } from "../../shared/ipc.ts"

export interface A2aApprovalItem { botId: string; taskId: string; count: number }

export function upsertA2aApproval(items: readonly A2aApprovalItem[], hint: Extract<AccountHint, { kind: "a2a_approval" }>): A2aApprovalItem[] {
  const item: A2aApprovalItem = { botId: hint.botId, taskId: hint.taskId, count: hint.count }
  return items.some((i) => i.botId === item.botId && i.taskId === item.taskId)
    ? items.map((i) => i.botId === item.botId && i.taskId === item.taskId ? item : i)
    : [...items, item]
}

export function A2aApprovalBanner({ items, botName, onDismiss }: { items: readonly A2aApprovalItem[]; botName?: (botId: string) => string | null; onDismiss: (item: A2aApprovalItem) => void }) {
  if (items.length === 0) return null
  return (
    <>
      {items.map((item) => (
        <div role="alert" className="note warn" key={`${item.botId}\u0000${item.taskId}`} data-task={item.taskId}>
          {botName?.(item.botId) ?? item.botId}：外部 A2A 任务有 {item.count} 个调用等待你的审批，请在该引擎的 Console 中裁决。
          <button type="button" className="quiet" onClick={() => onDismiss(item)}>Dismiss</button>
        </div>
      ))}
    </>
  )
}