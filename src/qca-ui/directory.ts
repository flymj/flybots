import type { QcaSession } from "./model.ts"
import type { WorkspaceBotRow, WorkspaceState } from "./useQcaWorkspace.ts"

export type DirectoryTab = "bots" | "recent" | "waiting" | "a2a"
export type ChatRow = { owner: WorkspaceBotRow; session: QcaSession; draft: boolean }

export function hasConversationDraft(state: WorkspaceState, sessionId: string): boolean {
  const entry = state.conversations[sessionId]
  return !!(state.drafts[sessionId]?.trim() || entry?.attachments?.length || entry?.a2a?.answerDraft?.trim())
}

/** Join only listed bots to their own sessions. Never index message bodies,
 * draft contents or anything from a previously selected region. */
export function conversationRows(state: WorkspaceState, owners: WorkspaceBotRow[]): ChatRow[] {
  const result: ChatRow[] = []
  for (const owner of owners) {
    const { bot, a2a } = owner
    if (!a2a && bot.region !== state.region) continue
    for (const session of state.sessionsByBot[bot.id]?.rows ?? []) {
      if (session.botId !== bot.id) continue
      const draft = hasConversationDraft(state, session.id)
      // An account agent's main chat is there before anything was said in it; it is no recent chat then.
      if (a2a?.kind === "account" && session.updatedAt <= 0 && !draft) continue
      result.push({ owner, session, draft })
    }
  }
  return result.sort((a, b) => b.session.updatedAt - a.session.updatedAt || a.session.id.localeCompare(b.session.id))
}

export function matchingChats(chats: ChatRow[], query: string): ChatRow[] {
  const words = query.toLowerCase().trim().split(/\s+/u)
  if (!words[0]) return chats
  return chats.filter(({ owner, session }) => {
    const haystack = [owner.bot.name, session.title, session.preview].join(" ").toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

export function hasUnsentWork(state: WorkspaceState): boolean {
  return Object.values(state.drafts).some(text => !!text.trim())
    || Object.values(state.parkedDrafts ?? {}).some(drafts => Object.values(drafts).some(text => !!text.trim()))
    || Object.values(state.conversations).some(entry =>
      entry.sending || entry.attachments?.length || entry.pickingAttachment || entry.a2a?.answerDraft?.trim())
}
