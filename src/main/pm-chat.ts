import type { Command, Snapshot, Task } from "../../vendor/pm-link/contracts.ts"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { PmChatInput, PmChatSnapshot, PmThread } from "../qca-ui/pm-chat-model.ts"

type Call = (command: Command) => Promise<Snapshot>
const states: Record<Task["state"],string> = {
  queued:"QUEUED", submitted:"SUBMITTED", working:"WORKING", input:"INPUT_REQUIRED",
  completed:"COMPLETED", cancelled:"CANCELED", rejected:"REJECTED", failed:"FAILED",
}

type HubChat = { listAsPmContacts(): PmChatSnapshot["contacts"]; chat(input: PmChatInput): Promise<PmChatSnapshot> }

/** The workspace never gets PM configuration, incoming requests, owner controls or execution handles. */
export async function workspacePmChat(call: Call | undefined, input: PmChatInput, pmHub?: HubChat): Promise<PmChatSnapshot> {
  const hubContacts = pmHub?.listAsPmContacts() ?? []
  if (input.contactId?.startsWith("hub:")) {
    if (!pmHub) throw new AgentApiError("unavailable", "Account PMs are unavailable.", 0)
    const hubSnap = await pmHub.chat(input)
    let linkContacts: PmChatSnapshot["contacts"] = []
    if (call) {
      try {
        const s = await call({ op: "status" })
        linkContacts = s.contacts.filter(c => c.direction === "out").map(({ id, name, fingerprint, state }) => ({
          id, name, fingerprint, state, status: state === "active" ? "Active" : state === "pending" ? "Waiting for owner approval" : "Revoked",
        }))
      } catch { /* ignore */ }
    }
    return { ...hubSnap, contacts: [...hubContacts, ...linkContacts] }
  }
  if (!call) {
    if (pmHub && input.op === "list") return { contacts: hubContacts }
    throw new AgentApiError("unavailable","Agent connections are unavailable.",0)
  }
  const { contactId, threadId } = input
  let snapshot = await call({op: input.op === "refresh" ? "sync" : "status"})
  if (input.op !== "list") {
    const contact = snapshot.contacts.find(c => c.direction === "out" && c.id === contactId)
    const task = snapshot.tasks.find(t => t.direction === "out" && t.contactId === contactId && t.id === threadId)
    if (!contact || (threadId && !task) || ((input.op === "cancel" || input.op === "send") && contact.state !== "active")) {
      throw new AgentApiError("not_granted","Check this Agent’s pairing before continuing.",0)
    }
    if (input.op === "cancel" && task) snapshot = await call({op:"cancel",taskId:task.id})
    if (input.op === "send" && input.submission && input.text) snapshot = await call({
      op:"send", contactId:contact.id, text:input.text, messageId:input.submission, ...(task ? {taskId:task.id} : {}),
    })
  }
  const contacts = [
    ...hubContacts,
    ...snapshot.contacts.filter(c => c.direction === "out").map(({id,name,fingerprint,state}) => ({
      id, name, fingerprint, state, status:state === "active" ? "Active" : state === "pending" ? "Waiting for owner approval" : "Revoked",
    })),
  ]
  if (!contactId) return { contacts }
  const threads = snapshot.tasks.filter(t => t.direction === "out" && t.contactId === contactId).map((t): PmThread => {
    const messages = t.messages.map((m): PmThread["messages"][number] => ({
      id:m.messageId, text:m.text, role:m.author === "requester" ? "ROLE_USER" : "ROLE_AGENT",
    }))
    const pending = t.delivery === "pending" ? messages.at(-1) : undefined
    const lastOwner = [...t.messages].reverse().find(m => m.author === "owner")?.text ?? ""
    const waitingOwner =
      t.state === "working" &&
      (/waiting for tool approval|waiting for an answer/i.test(lastOwner) ||
        t.execution?.state === "approval" ||
        t.execution?.state === "question")
    return {
      id: t.id,
      messages,
      state: states[t.state],
      cancelling: t.delivery === "cancelling",
      ...(waitingOwner ? { ownerApproval: "pending" as const } : {}),
      ...(pending ? { pending } : {}),
    }
  })
  const notice = snapshot.warning || (snapshot.connection === "online" ? "" : "Not connected. Pending messages stay on this Mac.")
  return { contacts, conversation:{ contactId, threads }, ...(notice ? {notice} : {}) }
}

/** The helper verifies the captured invitation. Open only the exact resulting outbound link. */
export async function acceptPmClipboard(text: string, accept?: (text: string) => Promise<Snapshot>) {
  if (!accept) throw new AgentApiError("unavailable", "此设备暂不支持 PM 邀请。", 0)
  if (text.length > 2048) throw new AgentApiError("invalid_request", "邀请无效，请向分享者索取新邀请。", 0)
  let contactId: unknown
  try { contactId = JSON.parse(Buffer.from(text.slice("fly.pm.v1.".length), "base64url").toString("utf8")).id } catch { /* invalid invitation */ }
  if (typeof contactId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(contactId)) throw new AgentApiError("invalid_request", "邀请无效，请向分享者索取新邀请。", 0)
  const snapshot = await accept(text)
  if (!snapshot.contacts.some(contact => contact.id === contactId && contact.direction === "out")) throw new AgentApiError("unavailable", "无法确认联系人，请刷新后重试。", 0)
  return contactId
}
