// The chat window's whole state and its reducer. Pure: effects (IPC calls, subscriptions) live in app.tsx.
import type { AgentView, AppStatus, BotView, ChangeView, ConversationView, IpcError, OpenTarget } from "../../shared/model.ts"
import { activeTurn, chatReducer, emptyChat, type ChatAction, type ChatState } from "./chat.ts"
import { changesReducer, initialChanges, type ChangesAction, type ChangesState } from "./changes.ts"
import { agentThreadId, isAgentThread } from "../../shared/agent-thread.ts"

/** A conversation that exists only here so far. `remote`: it is known to exist on the peer (opened from quick ask), so its history is worth loading. */
export interface Draft { id: string; botId: string; agentRef: string; createdAt: number; remote?: boolean }

export type View = "chat" | "changes" | "models" | "mcp" | "skills" | "bots" | "settings"

export interface AppState {
  status: AppStatus | null
  bots: BotView[]
  selectedBotId: string | null
  view: View
  /** The selected bot's Agents. */
  agents: AgentView[]
  agentsError: IpcError | null
  selectedAgentRef: string | null
  /** Conversations the selected bot lists (none for a bot with no shared session). */
  conversations: ConversationView[]
  /** Conversations started here that the bot does not list (yet, or ever: an A2A bot keeps none). */
  drafts: Draft[]
  selectedConversation: string | null
  chats: Record<string, ChatState>
  /** Which bot each conversation belongs to, so its run keeps streaming after another bot is selected. */
  botOf: Record<string, string>
  /** A conversation the quick-ask window asked to show, waiting for the Agents of its bot to load. */
  pendingOpen: OpenTarget | null
  /** Configuration Changes the server reported (on run views and in the inbox), by id. */
  changes: ChangesState
  /** Conversations whose management switch is off (default on). */
  managementOff: string[]
  /** Conversations in setup mode, as the main process holds them (it attaches the interview note; the page only mirrors the list). */
  onboarding: string[]
}

export const initialState: AppState = {
  status: null, bots: [], selectedBotId: null, view: "chat", agents: [], agentsError: null, selectedAgentRef: null,
  conversations: [], drafts: [], selectedConversation: null, chats: {}, botOf: {}, pendingOpen: null, changes: initialChanges, managementOff: [], onboarding: [],
}

export type AppAction =
  | { type: "status"; status: AppStatus }
  | { type: "bots"; bots: BotView[] }
  | { type: "show_view"; view: View }
  | { type: "select_bot"; id: string }
  | { type: "agents"; agents: AgentView[] }
  | { type: "agents_failed"; error: IpcError }
  | { type: "select_agent"; ref: string }
  | { type: "conversations"; conversations: ConversationView[] }
  | { type: "select_conversation"; id: string | null }
  /** Back to the selected Agent's long-term conversation (from an earlier conversation). */
  | { type: "open_thread"; now: number }
  | { type: "open_target"; target: OpenTarget; now: number }
  | { type: "chat"; conversationId: string; action: ChatAction }
  | { type: "change"; action: ChangesAction }
  | { type: "management_off"; off: string[] }
  | { type: "onboarding"; conversations: string[] }

const switchBot = (state: AppState, id: string): AppState =>
  state.selectedBotId === id ? state : { ...state, changes: { ...state.changes, inbox: [], inboxStatus: "idle", inboxError: null }, selectedBotId: id, agents: [], agentsError: null, selectedAgentRef: null, conversations: [], selectedConversation: null }

/** The agent a target names, and the state with its conversation selected (the conversation is added as a remote draft unless the bot already lists it). */
function resolveOpen(state: AppState, now: number): AppState {
  const target = state.pendingOpen
  if (target === null || target.botId !== state.selectedBotId) return state
  const agent = state.agents.find((candidate) => candidate.ownerAccountId === target.agent.ownerAccountId && candidate.agentId === target.agent.agentId)
  if (agent === undefined) return { ...state, pendingOpen: null }
  const listed = state.conversations.some((conversation) => conversation.id === target.conversationId)
  const known = state.drafts.some((draft) => draft.id === target.conversationId)
  const drafts = listed || known ? state.drafts : [{ id: target.conversationId, botId: target.botId, agentRef: agent.ref, createdAt: now, remote: true }, ...state.drafts]
  return { ...state, drafts, selectedAgentRef: agent.ref, selectedConversation: target.conversationId, botOf: { ...state.botOf, [target.conversationId]: target.botId }, pendingOpen: null }
}

/**
 * The selected Agent's long-term conversation (see shared/agent-thread.ts), selected when nothing else is: choosing an Agent is
 * choosing its conversation. It is a remote draft until the server lists it, so its history is asked for (none yet is empty).
 */
function withThread(state: AppState, now: number): AppState {
  const agent = selectedAgent(state)
  if (agent === null || state.selectedBotId === null || state.selectedConversation !== null) return state
  const id = agentThreadId(agent, state.selectedBotId)
  const known = state.conversations.some((conversation) => conversation.id === id) || state.drafts.some((draft) => draft.id === id)
  const drafts = known ? state.drafts : [{ id, botId: state.selectedBotId, agentRef: agent.ref, createdAt: now, remote: true }, ...state.drafts]
  return { ...state, drafts, selectedConversation: id, botOf: { ...state.botOf, [id]: state.botOf[id] ?? state.selectedBotId } }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "status": return { ...state, status: action.status }
    case "bots": {
      const keep = state.selectedBotId !== null && action.bots.some((bot) => bot.id === state.selectedBotId)
      const next = { ...state, bots: action.bots }
      return keep ? next : switchBot(next, (action.bots.find((bot) => bot.kind === "voxloom") ?? action.bots[0])?.id ?? "")
    }
    case "show_view": return { ...state, view: action.view }
    case "select_bot": return { ...switchBot(state, action.id), view: "chat" }
    case "agents": {
      const callable = action.agents.filter((agent) => agent.callable)
      const keep = state.selectedAgentRef !== null && action.agents.some((agent) => agent.ref === state.selectedAgentRef)
      const next = { ...state, agents: action.agents, agentsError: null, selectedAgentRef: keep ? state.selectedAgentRef : (callable[0] ?? action.agents[0])?.ref ?? null }
      return withThread(resolveOpen(next, Date.now()), Date.now())
    }
    case "agents_failed": return { ...state, agentsError: action.error, agents: [] }
    // Choosing an Agent, even the selected one, is choosing its long-term conversation.
    case "select_agent": return withThread({ ...state, selectedAgentRef: action.ref, selectedConversation: null }, Date.now())
    case "conversations": {
      const onServer = new Set(action.conversations.map((conversation) => conversation.id))
      return { ...state, conversations: action.conversations, drafts: state.drafts.filter((draft) => !onServer.has(draft.id)) }
    }
    case "select_conversation": return { ...state, selectedConversation: action.id, botOf: action.id === null || state.selectedBotId === null ? state.botOf : { ...state.botOf, [action.id]: state.botOf[action.id] ?? state.selectedBotId } }
    case "open_thread": return withThread({ ...state, selectedConversation: null }, action.now)
    case "open_target": {
      const opened = { ...switchBot(state, action.target.botId), view: "chat" as const, pendingOpen: action.target }
      // Same bot and its Agents are already here: resolve at once; otherwise the `agents` action does it.
      return opened.agents.length > 0 ? resolveOpen(opened, action.now) : opened
    }
    case "chat": {
      const chat = chatReducer(state.chats[action.conversationId] ?? emptyChat, action.action)
      // Changes on a run view show on their turn and join the inbox: the store is where a card's latest state lives.
      const seen = changesIn(action.action)
      return { ...state, chats: { ...state.chats, [action.conversationId]: chat }, changes: seen.length === 0 ? state.changes : changesReducer(state.changes, { type: "seen", changes: seen }) }
    }
    case "change": return { ...state, changes: changesReducer(state.changes, action.action) }
    case "management_off": return { ...state, managementOff: action.off }
    case "onboarding": return { ...state, onboarding: action.conversations }
  }
}

/** The Changes a chat action carries on its run view(s). */
function changesIn(action: ChatAction): ChangeView[] {
  switch (action.type) {
    case "history": return action.turns.flatMap((turn) => turn.run.changes)
    case "started": case "run": return action.run.changes
    case "end": return action.run?.changes ?? []
    default: return []
  }
}

export interface ConversationRow { id: string; title: string; lastActivityAt: number; busy: boolean; draft: boolean }

/**
 * The selected Agent's EARLIER conversations, newest activity first: the ones from before the Agent had one long-term conversation
 * (or started elsewhere, e.g. an older quick ask). The long-term conversation itself is not a row: it is the Agent.
 */
export function conversationRows(state: AppState, now: number): ConversationRow[] {
  const agent = state.agents.find((candidate) => candidate.ref === state.selectedAgentRef)
  if (agent === undefined) return []
  const rows: ConversationRow[] = state.conversations
    .filter((conversation) => conversation.agent.ownerAccountId === agent.ownerAccountId && conversation.agent.agentId === agent.agentId && !isAgentThread(conversation.id))
    .map((conversation) => {
      const chat = state.chats[conversation.id]
      return { id: conversation.id, title: conversation.title || "Conversation", lastActivityAt: conversation.lastActivityAt, busy: conversation.busy || (chat !== undefined && activeTurn(chat) !== null), draft: false }
    })
  const known = new Set(rows.map((row) => row.id))
  for (const draft of state.drafts) {
    if (draft.agentRef !== agent.ref || draft.botId !== (state.selectedBotId ?? "") || known.has(draft.id) || isAgentThread(draft.id)) continue
    const chat = state.chats[draft.id]
    const first = chat?.turns[0]
    rows.push({ id: draft.id, title: first === undefined ? (draft.remote === true ? "Conversation" : "New conversation") : first.input.slice(0, 80), lastActivityAt: first === undefined ? draft.createdAt : now, busy: chat !== undefined && activeTurn(chat) !== null, draft: first === undefined })
  }
  return rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

export const selectedAgent = (state: AppState): AgentView | null => state.agents.find((agent) => agent.ref === state.selectedAgentRef) ?? null
/** Whether the selected conversation is an earlier one (read-only: the Agent is talked to in its long-term conversation). */
export const viewingEarlier = (state: AppState): boolean => state.selectedConversation !== null && !isAgentThread(state.selectedConversation)
export const selectedBot = (state: AppState): BotView | null => state.bots.find((bot) => bot.id === state.selectedBotId) ?? null
/** Whether the selected bot has a conversation list to ask for (a bot with no shared session does not). */
export const listsConversations = (bot: BotView | null): boolean => bot?.capabilities?.conversations === true
