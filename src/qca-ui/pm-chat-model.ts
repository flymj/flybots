import type { A2aBot } from "./a2a-model.ts"

export type PmTraceItem = {
  id: string
  kind: "status" | "thinking" | "tool" | "plan" | "progress"
  label: string
  detail?: string
  status: "running" | "done" | "failed"
  at?: number
}

export type PmContact = { id: string; name: string; fingerprint: string; state: "active" | "pending" | "revoked" | "expired"; status: string; online?: boolean; hostname?: string }
export type PmMessage = { id: string; role: "ROLE_USER" | "ROLE_AGENT"; text: string; delivery?: "queued" | "sending" | "working" | "sent" | "failed"; error?: string; trace?: PmTraceItem[]; streaming?: boolean }
export type PmThread = { id: string; state: string; messages: PmMessage[]; pending?: PmMessage; cancelling: boolean; ownerApproval?: "pending" | "denied" | "resolved"; trace?: PmTraceItem[]; partialReply?: string; queuedCount?: number }
export type PmChatSnapshot = { contacts: PmContact[]; conversation?: { contactId: string; threads: PmThread[] }; notice?: string }
export type PmChatInput = { op: "list" | "open" | "refresh" | "send" | "cancel"; contactId?: string; text?: string; threadId?: string; submission?: string }
export interface PmChatGateway {
  pmChat(input: PmChatInput): Promise<PmChatSnapshot>
  onPmChatUpdate?: (contactId: string, listener: (snapshot: PmChatSnapshot) => void) => () => void
}

export function pmBot(contact: PmContact): A2aBot {
  return { id: `pm:${contact.id}`, kind: "a2a", pm: true, name: contact.name, host: contact.hostname ?? "", agentUrl: "",
    description: contact.status, streaming: false, state: "ready" }
}

/** A successful native selection can be followed by a failed contact read.
 * Never expose a native exception, URL or invitation in the directory. */
export class PmSelectionError extends Error {
  constructor() { super("Could not load the selected Agent. Refresh the list and try again. Your pairing is saved.") }
}
