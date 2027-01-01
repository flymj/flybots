import type { Contact, Snapshot, Task } from "../../../vendor/pm-link/contracts.ts"
import type { ComposerGate } from "./chat.ts"

export function linkedAgents(snapshot: Snapshot | null): Contact[] {
  // A pairing is a capability. Never combine two histories or redirect an old
  // conversation on the strength of the same display name or device key.
  return Array.isArray(snapshot?.contacts)
    ? snapshot.contacts.filter(c => c.direction === "out" && c.state !== "revoked")
        .sort((a,b) => Number(b.state === "active") - Number(a.state === "active"))
    : []
}

export function linkedHistory(snapshot: Snapshot, id: string) {
  // The ledger reads newest first. Keep each task's messages in protocol order.
  return Array.isArray(snapshot?.tasks)
    ? snapshot.tasks.filter(t => t.direction === "out" && t.contactId === id).reverse()
    : []
}

export function linkedStatus(task: Task): string | null {
  if (task.delivery === "cancelling") return "正在取消…"
  if (task.delivery === "pending" || task.state === "queued") return "已保存在本机，等待送达…"
  switch (task.state) {
    case "submitted": return "已送达，等待对方处理"
    case "working": {
      const lastOwner = [...task.messages].reverse().find(m => m.author === "owner")?.text ?? ""
      if (/waiting for tool approval|waiting for an answer/i.test(lastOwner)) {
        return "正在等待对方在 Mac 上审批或回复"
      }
      return "对方 PM 正在处理中…"
    }
    case "input": return "等待你的回复"
    case "rejected": return "对方拒绝了这条消息"
    case "failed": return "执行失败"
    case "cancelled": return "已取消"
    case "completed": return null
  }
}

export function activeLinkedTasks(history: Task[]) {
  return history.filter(t => !["completed","failed","cancelled","rejected"].includes(t.state))
}

export function linkedGate(contact: Contact, task?: Task): ComposerGate {
  if (contact.state !== "active" || contact.direction !== "out") {
    return { enabled: false, canCancel: false, reason: contact.state === "pending" ? "已添加，等待对方在设备上批准配对。" : "已撤销授权，只能查看历史消息。" }
  }
  return { enabled: !task || (task.state === "input" && !task.delivery), reason: null,
    canCancel: !!task && task.delivery !== "cancelling", cancelling: task?.delivery === "cancelling" }
}

/** Keep the submission key across a lost IPC response, including a view change. */
export class LinkedSubmissions {
  private readonly pending = new Map<string, { text: string; messageId: string }>()
  prepare(contactId: string, taskId: string | undefined, text: string) {
    const key = JSON.stringify([contactId, taskId])
    const previous = this.pending.get(key)
    const entry = previous?.text === text ? previous : { text, messageId: crypto.randomUUID() }
    this.pending.set(key, entry)
    return {
      command: { op:"send" as const, contactId, ...entry, ...(taskId ? {taskId} : {}) },
      accepted: () => { if (this.pending.get(key) === entry) this.pending.delete(key) },
    }
  }
}
