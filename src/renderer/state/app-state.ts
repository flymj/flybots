// The chat window's whole state and its reducer. Pure: effects (IPC calls, subscriptions) live in app.tsx.
import type { AgentExchangeView, AgentView, AppStatus, BotView, ChangeView, ConversationView, IpcError, OpenTarget, Result } from "../../shared/model.ts"
import { activeTurn, chatReducer, emptyChat, type ChatAction, type ChatState } from "./chat.ts"
import { changesReducer, initialChanges, type ChangesAction, type ChangesState } from "./changes.ts"
import { agentThreadId, isAgentThread, isHomeBot, isInteractiveThread, isTopicThread } from "../../shared/agent-thread.ts"
import { hiddenCopies } from "../../shared/account-away.ts"
import type { GroupDetailView, GroupSummaryView } from "../../shared/groups.ts"
import { groupKey, groupsReducer, initialGroups, type GroupsAction, type GroupsState, type GroupTimeline } from "./groups.ts"

/** A conversation that exists only here so far. `remote`: it is known to exist on the peer (opened from quick ask), so its history is worth loading. */
export interface Draft { id: string; botId: string; agentRef: string; createdAt: number; remote?: boolean }

export type View = "chat" | "changes" | "models" | "extensions" | "contacts" | "network"

export interface AppState {
  status: AppStatus | null
  bots: BotView[]
  selectedBotId: string | null
  view: View
  settingsOpen: boolean
  navigation: number
  /** The selected bot's Agents. */
  agents: AgentView[]
  agentsError: IpcError | null
  railGroups: Record<string, { agents: AgentView[]; error: IpcError | null }>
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
  /** Conversations in setup mode, as the main process holds them (it attaches the interview note; the page only mirrors the list). */
  onboarding: string[]
  /** Latest seen long-term thread activity per bot -> agentRef, used to spot background/scheduled runs on unselected threads. */
  threadActivityByBot: Record<string, Record<string, ThreadActivity>>
  exchangeActivityByBot: Record<string, Record<string, AgentExchangeView[]>>
  /** Agent refs per bot with unread long-term thread activity. */
  unreadByBot: Record<string, string[]>
  /** Group chat: the groups of each bot, the selected one, and the timelines of the groups that were opened. */
  groups: GroupsState
}

export const initialState: AppState = {
  status: null, bots: [], selectedBotId: null, view: "chat", settingsOpen: false, navigation: 0, agents: [], agentsError: null, selectedAgentRef: null,
  conversations: [], drafts: [], selectedConversation: null, chats: {}, botOf: {}, pendingOpen: null, changes: initialChanges, onboarding: [],
  threadActivityByBot: {}, exchangeActivityByBot: {}, unreadByBot: {}, railGroups: {}, groups: initialGroups,
}

type ThreadActivity = Pick<ConversationView, "runCount" | "lastActivityAt" | "busy">

export function threadAdvanced(previous: ThreadActivity | undefined, current: ThreadActivity): boolean {
  return !current.busy && (previous === undefined ? current.runCount > 0 :
    previous.busy || current.runCount > previous.runCount || current.lastActivityAt > previous.lastActivityAt)
}

export type AppAction =
  | { type: "status"; status: AppStatus }
  | { type: "bots"; bots: BotView[] }
  | { type: "show_view"; view: View | "settings" }
  | { type: "close_settings" }
  | { type: "select_bot"; id: string }
  | { type: "agents_read"; botId: string; result: Result<AgentView[]> }
  | { type: "open_discovered_agent"; botId: string; ref: string; navigation: number; now: number }
  | { type: "bot_imported"; bot: BotView; navigation: number }
  | { type: "select_agent"; ref: string }
  | { type: "conversations"; botId?: string; conversations: ConversationView[] }
  | { type: "agent_exchanges"; botId: string; agent: AgentView; exchanges: AgentExchangeView[] }
  /** The engine woke this Agent (finished background work) in a conversation that is not open: its rail row shows the unread dot. */
  | { type: "wake_unread"; botId: string; agent: { ownerAccountId: string; agentId: string } }
  | { type: "select_conversation"; id: string | null }
  /** Back to the selected Agent's long-term conversation (from a topic or earlier conversation). */
  | { type: "open_thread"; now: number }
  /** Start a fresh interactive topic for the selected Agent (clean session and remote context). */
  | { type: "new_topic"; id: string; now: number }
  | { type: "open_target"; target: OpenTarget; now: number }
  | { type: "chat"; conversationId: string; action: ChatAction }
  | { type: "change"; action: ChangesAction }
  | { type: "onboarding"; conversations: string[] }
  | { type: "groups"; action: GroupsAction }
  /** The rail has one selection: choosing a group un-selects the Agent's conversation (and the other way round). */
  | { type: "select_group"; botId: string; groupId: string }

function switchBot(state: AppState, id: string): AppState {
  if (state.selectedBotId === id) return state
  const group = state.railGroups[id] ?? { agents: [], error: null }
  return {
    ...state, selectedBotId: id, agents: group.agents, agentsError: group.error,
    changes: { ...state.changes, inbox: [], inboxStatus: "idle", inboxError: null },
    selectedAgentRef: null, conversations: [], selectedConversation: null, groups: { ...state.groups, selected: null },
  }
}

/** Choosing anything that is not a group leaves the group (the rail highlights exactly one thing). */
const leaveGroup = (state: AppState): AppState => (state.groups.selected === null ? state : { ...state, groups: { ...state.groups, selected: null } })

export function viewingAgentThread(state: AppState, botId: string, agent: AgentView): boolean {
  return !state.settingsOpen && state.view === "chat" && state.groups.selected === null && state.selectedBotId === botId &&
    state.selectedAgentRef === agent.ref && state.selectedConversation === agentThreadId(agent, botId)
}

function clearViewedUnread(state: AppState): AppState {
  const botId = state.selectedBotId
  const agent = selectedAgent(state)
  if (botId === null || agent === null || !viewingAgentThread(state, botId, agent)) return state
  const current = state.unreadByBot[botId]
  if (current === undefined || !current.includes(agent.ref)) return state
  return { ...state, unreadByBot: { ...state.unreadByBot, [botId]: current.filter((item) => item !== agent.ref) } }
}

/** The agent a target names, and the state with its conversation selected (the conversation is added as a remote draft unless the bot already lists it). */
function resolveOpen(state: AppState, now: number): AppState {
  const target = state.pendingOpen
  if (target === null || target.botId !== state.selectedBotId) return state
  const agent = state.agents.find((candidate) => candidate.ownerAccountId === target.agent.ownerAccountId && candidate.agentId === target.agent.agentId)
  if (agent === undefined) return { ...state, pendingOpen: null }
  const listed = state.conversations.some((conversation) => conversation.id === target.conversationId)
  const known = state.drafts.some((draft) => draft.id === target.conversationId)
  const drafts = listed || known ? state.drafts : [{ id: target.conversationId, botId: target.botId, agentRef: agent.ref, createdAt: now, remote: true }, ...state.drafts]
  return clearViewedUnread({ ...state, drafts, selectedAgentRef: agent.ref, selectedConversation: target.conversationId, botOf: { ...state.botOf, [target.conversationId]: target.botId }, pendingOpen: null })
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

/** Explicit navigation takes precedence over an older asynchronous open intent. */
export function navigates(action: AppAction): boolean {
  switch (action.type) {
    case "show_view": case "select_bot": case "select_agent": case "select_group":
    case "select_conversation": case "open_thread": case "new_topic": case "open_target": return true
    default: return false
  }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  if (navigates(action)) state = { ...state, navigation: state.navigation + 1, pendingOpen: null }
  switch (action.type) {
    case "status": return { ...state, status: action.status }
    case "bots": {
      const keep = state.selectedBotId !== null && action.bots.some((bot) => bot.id === state.selectedBotId)
      const next = { ...state, bots: action.bots }
      return keep ? next : switchBot(next, (action.bots.find((bot) => bot.kind === "voxloom") ?? action.bots[0])?.id ?? "")
    }
    case "show_view": return action.view === "settings"
      ? { ...state, settingsOpen: true }
      : clearViewedUnread({ ...state, view: action.view, settingsOpen: false })
    case "close_settings": return clearViewedUnread({ ...state, settingsOpen: false })
    case "select_bot": return { ...switchBot(state, action.id), view: "chat", settingsOpen: false }
    case "agents_read": {
      const { botId, result } = action
      if (!state.bots.some(bot => bot.id === botId)) return state
      const selected = state.selectedBotId === botId
      const previous = selected ? state.agents : state.railGroups[botId]?.agents ?? []
      const agents = result.ok ? result.value : previous
      const error = result.ok ? null : result.error
      const railGroups = { ...state.railGroups, [botId]: { agents, error } }
      if (!selected) return { ...state, railGroups }
      if (!result.ok) return { ...state, railGroups, agentsError: error }
      const keep = state.selectedAgentRef !== null && agents.some(agent => agent.ref === state.selectedAgentRef)
      // A copy of an Agent of the account is not where the person starts while the account can be used.
      const hidden = botId === "voxloom" ? hiddenCopies(state.status) : null
      const offered = agents.filter(agent => hidden?.has(agent.agentId) !== true)
      const ref = keep ? state.selectedAgentRef : (offered.find(agent => agent.callable) ?? offered[0])?.ref ?? null
      const next = {
        ...state, railGroups, agents, agentsError: null, selectedAgentRef: ref,
        selectedConversation: ref === state.selectedAgentRef ? state.selectedConversation : null,
      }
      return clearViewedUnread(withThread(resolveOpen(next, Date.now()), Date.now()))
    }
    case "open_discovered_agent": {
      if (action.navigation !== state.navigation || !state.bots.some(bot => bot.id === action.botId)) return state
      const target = switchBot(state, action.botId)
      if (!target.agents.some(agent => agent.ref === action.ref)) return state
      return clearViewedUnread(withThread({
        ...leaveGroup(target), view: "chat", settingsOpen: false, selectedAgentRef: action.ref, selectedConversation: null,
      }, action.now))
    }
    case "bot_imported": {
      const bots = state.bots.some(bot => bot.id === action.bot.id)
        ? state.bots.map(bot => bot.id === action.bot.id ? action.bot : bot)
        : [...state.bots, action.bot]
      const next = { ...state, bots }
      return action.navigation === state.navigation
        ? { ...leaveGroup(switchBot(next, action.bot.id)), view: "chat", settingsOpen: false }
        : next
    }
    // Choosing an Agent, even the selected one, is choosing its long-term conversation.
    case "select_agent": return clearViewedUnread(withThread({ ...leaveGroup(state), selectedAgentRef: action.ref, selectedConversation: null }, Date.now()))
    case "conversations": {
      const botId = action.botId ?? state.selectedBotId
      const isSelected = botId === state.selectedBotId
      const onServer = new Set(action.conversations.map((conversation) => conversation.id))
      const next = isSelected ? { ...state, conversations: action.conversations, drafts: state.drafts.filter((draft) => draft.botId !== botId || !onServer.has(draft.id)) } : state
      if (botId === null) return next
      const agents = isSelected ? state.agents : state.railGroups[botId]?.agents
      if (agents === undefined || agents.length === 0) return next
      const prevBotSnap = state.threadActivityByBot[botId]
      const nextBotSnap = { ...prevBotSnap }
      const unread = new Set(state.unreadByBot[botId] ?? [])
      // What a merge brought into the account was read where it came from.
      const mergedAt = state.status?.merge?.botId === botId ? state.status.merge.startedAt : 0
      for (const conv of action.conversations) {
        if (!isAgentThread(conv.id)) continue
        const agent = agents.find((candidate) => candidate.ownerAccountId === conv.agent.ownerAccountId && candidate.agentId === conv.agent.agentId)
        if (agent === undefined) continue
        if (conv.id !== agentThreadId(agent, botId)) continue
        if (prevBotSnap !== undefined && conv.lastActivityAt >= mergedAt && threadAdvanced(prevBotSnap[agent.ref], conv) && !viewingAgentThread(state, botId, agent)) unread.add(agent.ref)
        nextBotSnap[agent.ref] = { runCount: conv.runCount, lastActivityAt: conv.lastActivityAt, busy: conv.busy }
      }
      return {
        ...next,
        threadActivityByBot: { ...state.threadActivityByBot, [botId]: nextBotSnap },
        unreadByBot: { ...state.unreadByBot, [botId]: [...unread] },
      }
    }
    case "wake_unread": {
      const agents = action.botId === state.selectedBotId ? state.agents : state.railGroups[action.botId]?.agents
      const agent = agents?.find((candidate) => candidate.ownerAccountId === action.agent.ownerAccountId && candidate.agentId === action.agent.agentId)
      const unread = state.unreadByBot[action.botId] ?? []
      if (agent === undefined || unread.includes(agent.ref)) return state
      return { ...state, unreadByBot: { ...state.unreadByBot, [action.botId]: [...unread, agent.ref] } }
    }
    case "agent_exchanges": {
      const { botId, agent } = action
      const thread = agentThreadId(agent, botId)
      const exchanges = action.exchanges
      const botSnapshots = state.exchangeActivityByBot[botId]
      const previous = botSnapshots?.[agent.ref]
      if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(exchanges)) return state
      const unread = state.unreadByBot[botId] ?? []
      const byId = new Map(previous?.map(item => [item.id, item]))
      const advanced = previous !== undefined && exchanges.some(item => {
        if (item.conversationId !== null && item.conversationId !== thread) return false
        const seen = byId.get(item.id)
        return seen === undefined || (seen.conversationId !== null && seen.conversationId !== thread) ||
          item.count > seen.count || item.lastAt > seen.lastAt || item.state !== seen.state
      })
      return {
        ...state,
        exchangeActivityByBot: { ...state.exchangeActivityByBot, [botId]: { ...botSnapshots, [agent.ref]: exchanges } },
        unreadByBot: advanced && !unread.includes(agent.ref) && !viewingAgentThread(state, botId, agent)
          ? { ...state.unreadByBot, [botId]: [...unread, agent.ref] } : state.unreadByBot,
      }
    }
    case "select_conversation": {
      const next = { ...leaveGroup(state), selectedConversation: action.id, botOf: action.id === null || state.selectedBotId === null ? state.botOf : { ...state.botOf, [action.id]: state.botOf[action.id] ?? state.selectedBotId } }
      return clearViewedUnread(next)
    }
    case "open_thread": {
      const next = withThread({ ...leaveGroup(state), selectedConversation: null }, action.now)
      return clearViewedUnread(next)
    }
    case "new_topic": {
      const agent = selectedAgent(state)
      if (agent === null || state.selectedBotId === null) return state
      const known = state.conversations.some((conversation) => conversation.id === action.id) || state.drafts.some((draft) => draft.id === action.id)
      const drafts = known ? state.drafts : [{ id: action.id, botId: state.selectedBotId, agentRef: agent.ref, createdAt: action.now }, ...state.drafts]
      return { ...leaveGroup(state), drafts, selectedConversation: action.id, botOf: { ...state.botOf, [action.id]: state.selectedBotId } }
    }
    case "open_target": {
      const opened = { ...leaveGroup(switchBot(state, action.target.botId)), view: "chat" as const, settingsOpen: false, pendingOpen: action.target }
      // Same bot and its Agents are already here: resolve at once; otherwise the `agents` action does it.
      return opened.agents.length > 0 ? resolveOpen(opened, action.now) : opened
    }
    case "chat": {
      const before = state.chats[action.conversationId] ?? emptyChat
      const chat = chatReducer(before, action.action)
      if (chat === before) return state
      // Changes on an accepted run view show on the turn and join the inbox.
      const seen = changesIn(action.action, before, chat)
      return { ...state, chats: { ...state.chats, [action.conversationId]: chat }, changes: seen.length === 0 ? state.changes : changesReducer(state.changes, { type: "seen", changes: seen }) }
    }
    case "change": return { ...state, changes: changesReducer(state.changes, action.action) }
    case "onboarding": return { ...state, onboarding: action.conversations }
    case "groups": return { ...state, groups: groupsReducer(state.groups, action.action) }
    case "select_group": {
      // Groups belong to the person: choosing one does not change the selected bot (the Agents rail stays as it is).
      const opened = state
      const row = opened.groups.list.rows.find((candidate) => candidate.groupId === action.groupId)
      const selected = { ...opened.groups, selected: action.groupId }
      return { ...opened, view: "chat", settingsOpen: false, groups: row === undefined ? selected : groupsReducer(selected, { type: "read", botId: action.botId, groupId: action.groupId, readSeq: row.headSeq, unread: 0 }) }
    }
  }
}

/** The Changes a chat action carries on its run view(s). */
function changesIn(action: ChatAction, before: ChatState, after: ChatState): ChangeView[] {
  switch (action.type) {
    case "history": {
      const held = new Set(before.turns.map(turn => turn.run))
      return after.turns.flatMap(turn => turn.run === null || held.has(turn.run) ? [] : turn.run.changes)
    }
    case "continued": return [...action.previous.changes, ...action.run.changes]
    case "started": case "run": return action.run.changes
    case "end": return action.run?.changes ?? []
    default: return []
  }
}

export interface ConversationRow { id: string; title: string; lastActivityAt: number; busy: boolean; draft: boolean }

/**
 * An Agent's conversation from before its engine became the main computer's: the id named this Flybots' own record of the server then
 * (shared/agent-thread.ts). It is offered as an earlier one, or it could not be found again.
 */
const formerThread = (state: AppState, agent: AgentView, id: string): boolean =>
  state.selectedBotId !== null && isHomeBot(state.selectedBotId) && isAgentThread(id) && id !== agentThreadId(agent, state.selectedBotId)

/**
 * The selected Agent's EARLIER conversations, newest activity first: the ones from before the Agent had one long-term conversation
 * (or started elsewhere, e.g. an older quick ask). The long-term conversation itself is not a row: it is the Agent.
 */
export function conversationRows(state: AppState, now: number): ConversationRow[] {
  const agent = state.agents.find((candidate) => candidate.ref === state.selectedAgentRef)
  if (agent === undefined) return []
  const rows: ConversationRow[] = state.conversations
    .filter((conversation) => conversation.agent.ownerAccountId === agent.ownerAccountId && conversation.agent.agentId === agent.agentId && (!isAgentThread(conversation.id) || formerThread(state, agent, conversation.id)))
    .map((conversation) => {
      const chat = state.chats[conversation.id]
      return { id: conversation.id, title: conversation.title || "Conversation", lastActivityAt: conversation.lastActivityAt, busy: conversation.busy || (chat !== undefined && activeTurn(chat) !== null), draft: false }
    })
  const known = new Set(rows.map((row) => row.id))
  for (const draft of state.drafts) {
    if (draft.agentRef !== agent.ref || draft.botId !== (state.selectedBotId ?? "") || known.has(draft.id) || isAgentThread(draft.id)) continue
    const chat = state.chats[draft.id]
    const first = chat?.turns[0]
    rows.push({ id: draft.id, title: first === undefined ? (draft.remote === true ? "Conversation" : "New conversation") : (first.input.slice(0, 80) || "Conversation"), lastActivityAt: first === undefined ? draft.createdAt : now, busy: chat !== undefined && activeTurn(chat) !== null, draft: first === undefined })
  }
  return rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

export const selectedAgent = (state: AppState): AgentView | null => state.agents.find((agent) => agent.ref === state.selectedAgentRef) ?? null
/** Whether the selected conversation is a legacy earlier one (read-only; main thread `agent.*` and user topics `topic.*` are interactive). */
export const viewingEarlier = (state: AppState): boolean => {
  const agent = selectedAgent(state)
  return state.selectedConversation !== null && (!isInteractiveThread(state.selectedConversation) || (agent !== null && formerThread(state, agent, state.selectedConversation)))
}
/** Whether the selected conversation is a user-started fresh topic (`topic.*`) rather than the Agent's main long-term thread. */
export const viewingTopic = (state: AppState): boolean => state.selectedConversation !== null && isTopicThread(state.selectedConversation)
export const selectedBot = (state: AppState): BotView | null => state.bots.find((bot) => bot.id === state.selectedBotId) ?? null
/** Agent refs with unread background/scheduled runs on the currently selected bot. */
export const unreadAgentsOf = (state: AppState): ReadonlySet<string> => new Set(state.selectedBotId === null ? [] : (state.unreadByBot[state.selectedBotId] ?? []))
/** Whether the selected bot has a conversation list to ask for (a bot with no shared session does not). */
export const listsConversations = (bot: BotView | null): boolean => bot?.capabilities?.conversations === true

/** The selected group as the list knows it. Groups belong to the person: nothing here depends on which bot is selected. */
export const selectedGroup = (state: AppState): GroupSummaryView | null =>
  state.groups.selected === null ? null : state.groups.list.rows.find((row) => row.groupId === state.groups.selected) ?? null
export const selectedGroupDetail = (state: AppState): GroupDetailView | undefined =>
  state.groups.selected === null ? undefined : state.groups.details[groupKey("", state.groups.selected)]
export const selectedTimeline = (state: AppState): GroupTimeline | undefined =>
  state.groups.selected === null ? undefined : state.groups.timelines[groupKey("", state.groups.selected)]
/** The bot a call about the selected group names: where the app last read it (a hint; the main process routes by group id). */
export const selectedGroupBot = (state: AppState): string | null => {
  const groupId = state.groups.selected
  if (groupId === null) return null
  return state.groups.details[groupKey("", groupId)]?.botId ?? state.groups.list.rows.find((row) => row.groupId === groupId)?.botId ?? state.selectedBotId
}
/** A group is what the chat view shows (the Agent's conversation, header controls and approval dock do not apply). */
export const showsGroup = (state: AppState): boolean => state.view === "chat" && state.groups.selected !== null
