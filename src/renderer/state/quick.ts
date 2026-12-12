// State of the quick-ask window and its transitions, as pure functions (tested without a DOM). It reuses the chat
// window's per-conversation reducer, so answers stream, retract and fail exactly the same way.
//
// Rules:
//  - quick ask talks to the Agent itself: its conversation is the Agent's one long-term conversation (shared/agent-thread.ts),
//    the same one the chat window shows, so nothing here invents or remembers a conversation id (an id saved by an older
//    version is ignored, and that conversation stays on the bot as an earlier one);
//  - the clipboard toggle is OFF by default, is switched off again once a send was accepted, on recipient changes and whenever the window is
//    shown, and is never part of what is saved. The page only ever learns the clipboard's character count;
//  - hiding the window changes nothing here: a run in progress keeps streaming into its chat.
import type { AgentView, AppStatus, BotView, IpcError, QuickPrefs } from "../../shared/model.ts"
import { activeTurn, chatReducer, composerGate, emptyChat, type ChatAction, type ChatState, type ComposerGate } from "./chat.ts"
import { agentThreadId } from "../../shared/agent-thread.ts"

export interface QuickOption { key: string; botId: string; botName: string; kind: BotView["kind"]; agent: AgentView }

export const optionKey = (botId: string, agentRef: string): string => `${botId}|${agentRef}`

export interface QuickState {
  status: AppStatus | null
  /** Prefs have been read from the main process (nothing is saved before that, so a slow start cannot erase them). */
  loaded: boolean
  options: QuickOption[]
  /** Why no option could be listed (the bot's reason), when there is none. */
  optionsError: string | null
  selectedKey: string | null
  /** The remembered selection from the previous session, used until the options confirm it exists. */
  rememberedKey: string | null
  /** `botId|agentRef` to conversation id, as saved by an older version; kept in the saved prefs, never used to choose a conversation. */
  conversations: Record<string, string>
  chats: Record<string, ChatState>
  clipboard: { on: boolean; chars: number | null }
}

export const initialQuick: QuickState = { status: null, loaded: false, options: [], optionsError: null, selectedKey: null, rememberedKey: null, conversations: {}, chats: {}, clipboard: { on: false, chars: null } }

export type QuickAction =
  | { type: "status"; status: AppStatus }
  | { type: "prefs"; prefs: QuickPrefs }
  | { type: "options"; options: QuickOption[]; error: string | null }
  | { type: "select"; key: string }
  | { type: "toggle_clipboard" }
  | { type: "clipboard_chars"; chars: number | null }
  | { type: "clipboard_consumed"; key?: string }
  | { type: "shown" }
  | { type: "chat"; conversationId: string; action: ChatAction }

/** The option to use: the one chosen, else the remembered one, else the local VoxLoom's first callable Agent, else the first callable one. */
export function defaultSelection(options: readonly QuickOption[], remembered: string | null): string | null {
  const callable = options.filter((option) => option.agent.callable)
  if (remembered !== null && callable.some((option) => option.key === remembered)) return remembered
  return (callable.find((option) => option.kind === "voxloom") ?? callable[0])?.key ?? null
}

export function quickReducer(state: QuickState, action: QuickAction): QuickState {
  switch (action.type) {
    case "status": return { ...state, status: action.status }
    case "prefs": {
      const remembered = action.prefs.selection === null ? null : optionKey(action.prefs.selection.botId, action.prefs.selection.agentRef)
      return { ...state, loaded: true, rememberedKey: remembered, conversations: { ...action.prefs.conversations, ...state.conversations }, selectedKey: state.selectedKey ?? defaultSelection(state.options, remembered) }
    }
    case "options": {
      const keep = state.selectedKey !== null && action.options.some((option) => option.key === state.selectedKey && option.agent.callable)
      const selectedKey = keep ? state.selectedKey : (state.loaded ? defaultSelection(action.options, state.rememberedKey) : null)
      return { ...state, options: action.options, optionsError: action.error, selectedKey,
        clipboard: selectedKey === state.selectedKey ? state.clipboard : initialQuick.clipboard }
    }
    case "select": return state.options.some((option) => option.key === action.key)
      ? { ...state, selectedKey: action.key, rememberedKey: action.key, clipboard: action.key === state.selectedKey ? state.clipboard : initialQuick.clipboard }
      : state
    case "toggle_clipboard": return { ...state, clipboard: { on: !state.clipboard.on, chars: null } }
    case "clipboard_chars": return state.clipboard.on ? { ...state, clipboard: { on: true, chars: action.chars } } : state
    case "clipboard_consumed": return state.clipboard.on && (action.key === undefined || action.key === state.selectedKey) ? { ...state, clipboard: initialQuick.clipboard } : state
    // The window was (re)shown: the toggle never carries over; chats, runs and the selection stay.
    case "shown": return state.clipboard.on ? { ...state, clipboard: { on: false, chars: null } } : state
    case "chat": return { ...state, chats: { ...state.chats, [action.conversationId]: chatReducer(state.chats[action.conversationId] ?? emptyChat, action.action) } }
  }
}

export const selectedOption = (state: QuickState): QuickOption | null => state.options.find((option) => option.key === state.selectedKey) ?? null
/** The selected Agent's long-term conversation. */
export const currentConversationId = (state: QuickState): string | null => { const option = selectedOption(state); return option === null ? null : agentThreadId(option.agent, option.botId) }
export const currentChat = (state: QuickState): ChatState => { const id = currentConversationId(state); return id === null ? emptyChat : state.chats[id] ?? emptyChat }
export const quickGate = (state: QuickState): ComposerGate => composerGate(currentChat(state))
/** The bot a conversation of this window belongs to (for following its runs): the bot whose Agent it is the long-term conversation of. */
export function botOfConversation(state: QuickState, conversationId: string): string | null {
  return state.options.find((option) => agentThreadId(option.agent, option.botId) === conversationId)?.botId ?? null
}
/** The interactive run in progress in the current conversation, for the Cancel control. */
export const hasRunningTurn = (state: QuickState): boolean => activeTurn(currentChat(state)) !== null

/** What gets saved: the selection and the conversation ids. The clipboard toggle is deliberately not part of it. */
export function toPrefs(state: QuickState): QuickPrefs {
  const key = state.selectedKey ?? state.rememberedKey
  // The key is `botId|agentRef` (a bot id never contains "|"), so the remembered choice survives a start where its bot is not reachable yet.
  const at = key === null ? -1 : key.indexOf("|")
  return { selection: key === null || at < 1 ? null : { botId: key.slice(0, at), agentRef: key.slice(at + 1) }, conversations: state.conversations }
}

export interface StartRequest { botId: string; agent: { ownerAccountId: string; agentId: string }; input: string; conversation: string; attachClipboard?: true }

/** The `runs.start` call for a send, or null when nothing can be sent. */
export function startRequest(state: QuickState, text: string): StartRequest | null {
  const option = selectedOption(state)
  const input = text.trim()
  if (option === null || input === "" || !quickGate(state).enabled) return null
  return {
    botId: option.botId, agent: { ownerAccountId: option.agent.ownerAccountId, agentId: option.agent.agentId }, input,
    conversation: agentThreadId(option.agent, option.botId),
    ...(state.clipboard.on ? { attachClipboard: true as const } : {}),
  }
}

/** The empty-state text when the selected bot cannot be asked: the same reason the status line gives. */
export function quickBlocked(state: QuickState, statusText: string): string | null {
  const option = selectedOption(state)
  if (option !== null) return null
  if (state.options.length > 0) return "No Agent you can ask is available."
  return state.optionsError ?? statusText
}

export const refusalText = (error: IpcError): string => `${error.message} (${error.code})`
