// The renderer's whole state and its reducer. Pure: effects (IPC calls, subscriptions) live in app.tsx.
import type { AgentView, AppStatus, BotView, ConversationView, IpcError } from "../../shared/model.ts"
import { activeTurn, chatReducer, emptyChat, type ChatAction, type ChatState } from "./chat.ts"

export interface Draft { id: string; agentRef: string; createdAt: number }

export interface AppState {
  status: AppStatus | null
  bots: BotView[]
  agents: AgentView[]
  agentsError: IpcError | null
  selectedAgentRef: string | null
  /** Conversations the server lists, all agents. */
  conversations: ConversationView[]
  /** Conversations started here that have no run on the server yet. */
  drafts: Draft[]
  selectedConversation: string | null
  chats: Record<string, ChatState>
}

export const initialState: AppState = { status: null, bots: [], agents: [], agentsError: null, selectedAgentRef: null, conversations: [], drafts: [], selectedConversation: null, chats: {} }

export type AppAction =
  | { type: "status"; status: AppStatus }
  | { type: "bots"; bots: BotView[] }
  | { type: "agents"; agents: AgentView[] }
  | { type: "agents_failed"; error: IpcError }
  | { type: "select_agent"; ref: string }
  | { type: "conversations"; conversations: ConversationView[] }
  | { type: "select_conversation"; id: string | null }
  | { type: "new_conversation"; id: string; agentRef: string; now: number }
  | { type: "chat"; conversationId: string; action: ChatAction }

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "status": return { ...state, status: action.status }
    case "bots": return { ...state, bots: action.bots }
    case "agents": {
      const callable = action.agents.filter((agent) => agent.callable)
      const keep = state.selectedAgentRef !== null && action.agents.some((agent) => agent.ref === state.selectedAgentRef)
      return { ...state, agents: action.agents, agentsError: null, selectedAgentRef: keep ? state.selectedAgentRef : (callable[0] ?? action.agents[0])?.ref ?? null }
    }
    case "agents_failed": return { ...state, agentsError: action.error, agents: [] }
    case "select_agent": return state.selectedAgentRef === action.ref ? state : { ...state, selectedAgentRef: action.ref, selectedConversation: null }
    case "conversations": {
      const onServer = new Set(action.conversations.map((conversation) => conversation.id))
      return { ...state, conversations: action.conversations, drafts: state.drafts.filter((draft) => !onServer.has(draft.id)) }
    }
    case "select_conversation": return { ...state, selectedConversation: action.id }
    case "new_conversation": return { ...state, drafts: [{ id: action.id, agentRef: action.agentRef, createdAt: action.now }, ...state.drafts], selectedConversation: action.id }
    case "chat": {
      const chat = chatReducer(state.chats[action.conversationId] ?? emptyChat, action.action)
      return { ...state, chats: { ...state.chats, [action.conversationId]: chat } }
    }
  }
}

export interface ConversationRow { id: string; title: string; lastActivityAt: number; busy: boolean; draft: boolean }

/** The selected Agent's conversations, newest activity first: server rows, then drafts, with local busy state merged in. */
export function conversationRows(state: AppState, now: number): ConversationRow[] {
  const agent = state.agents.find((candidate) => candidate.ref === state.selectedAgentRef)
  if (agent === undefined) return []
  const rows: ConversationRow[] = state.conversations
    .filter((conversation) => conversation.agent.ownerAccountId === agent.ownerAccountId && conversation.agent.agentId === agent.agentId)
    .map((conversation) => {
      const chat = state.chats[conversation.id]
      return { id: conversation.id, title: conversation.title || "Conversation", lastActivityAt: conversation.lastActivityAt, busy: conversation.busy || (chat !== undefined && activeTurn(chat) !== null), draft: false }
    })
  const known = new Set(rows.map((row) => row.id))
  for (const draft of state.drafts) {
    if (draft.agentRef !== agent.ref || known.has(draft.id)) continue
    const chat = state.chats[draft.id]
    const first = chat?.turns[0]
    rows.push({ id: draft.id, title: first === undefined ? "New conversation" : first.input.slice(0, 80), lastActivityAt: first === undefined ? draft.createdAt : now, busy: chat !== undefined && activeTurn(chat) !== null, draft: first === undefined })
  }
  return rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

export const selectedAgent = (state: AppState): AgentView | null => state.agents.find((agent) => agent.ref === state.selectedAgentRef) ?? null
