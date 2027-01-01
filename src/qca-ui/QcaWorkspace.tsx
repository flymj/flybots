// The shared responsive workspace: Bots + Chat + Inspector on desktop, Bots +
// Chat with an on-demand inspector on tablet, one level at a time on phone.
// Layout follows the reducer's exact breakpoints; all data flows through the
// platform's gateway (QCA plus, when offered, the A2A surface). Imported A2A
// peers share the same Bots list and chat; their inspector is a plain peer card
// with retry / re-import / remove, never QCA settings. `streamFailure` lets an
// adapter report a stream it could not open — the UI never guesses one.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { A2aImportDialog, A2aInspector } from "./A2aConnection.tsx"
import { QcaModal, AccountPanel } from "./AccountPanel.tsx"
import { BotInspector, type OpenCollaboration } from "./BotInspector.tsx"
import { BotList, accentStyle } from "./BotList.tsx"
import type { ComposerDictation } from "./ComposerTools.tsx"
import { ConversationView } from "./ConversationView.tsx"
import { NewConversationDialog } from "./NewConversationDialog.tsx"
import { NewBotDialog } from "./NewBotDialog.tsx"
import { a2aBotView, filterBotRows, layoutOf, useQcaWorkspace, visibleBotRows, type WorkspaceApi, type WorkspaceGateway } from "./useQcaWorkspace.ts"
import { conversationRows, hasUnsentWork, type ChatRow, type DirectoryTab } from "./directory.ts"
import { WorkspaceHome } from "./WorkspaceHome.tsx"
import { PmConversation } from "./pm-chat.tsx"
import { MessageCopy, type CopyText } from "./MessageCopy.tsx"
import { pmBot, PmSelectionError, type PmChatGateway } from "./pm-chat-model.ts"
import type { VoiceClient } from "./voice-client.ts"

// On iOS, overflowing content can enlarge innerWidth beyond the layout viewport.
const viewportWidth = () => document.documentElement.clientWidth || window.innerWidth

export function QcaWorkspace({ dictation, voice, windowControl, gateway, streamFailure, a2aRefreshKey, onOpenLocal, onOpenPmLinks, onOpenCollaboration, onSecureEnded, copyText }: {
  windowControl?: ReactNode
  dictation?: ComposerDictation | undefined
  voice?: VoiceClient | undefined
  gateway: WorkspaceGateway
  streamFailure?: { sessionId: string; message: string }
  a2aRefreshKey?: number
  /** Desktop only: opens the complete local VoxLoom app through the typed page switch. */
  onOpenLocal?: () => void
  onOpenPmLinks?: () => Promise<{ contactId?: string } | void>
  onOpenCollaboration?: OpenCollaboration
  /** Desktop only: subscribe to the secure-input window closing, so a freshly stored Qoder token is picked up. Returns an unsubscribe. */
  onSecureEnded?: (listener: () => void) => () => void
  /** The platform's clipboard write for a whole message; the browser Clipboard API is the fallback. */
  copyText?: CopyText | undefined
}) {
  // Measured once, before the first render: a phone opens as phone, never as a
  // desktop frame that corrects itself after paint. The reducer stays DOM-free.
  const [initialWidth] = useState(viewportWidth)
  const api = useQcaWorkspace(gateway, initialWidth)
  const { state, dispatch } = api
  const [secureRevision, setSecureRevision] = useState(0)
  const [conversationDialog, setConversationDialog] = useState<{ botId: string; navigation: number }>()

  useLayoutEffect(() => {
    const measure = () => dispatch({ type: "viewport", width: viewportWidth() })
    measure()
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [dispatch])

  const layout = layoutOf(state.width)
  const [tab, setTab] = useState<DirectoryTab>("bots")
  const [hideDetails, setHideDetails] = useState(false)
  const owners = useMemo(() => visibleBotRows({ ...state, search: "" }),
    [state.sessionsByBot, state.catalog.view, state.a2a?.bots])
  const rows = useMemo(() => filterBotRows(owners, state.search), [owners, state.search])
  const chats = useMemo(() => conversationRows(state, owners),
    [owners, state.region, state.sessionsByBot, state.drafts, state.conversations])
  const openChat = ({ session }: ChatRow) => dispatch({ type: "openConversation", botId: session.botId, sessionId: session.id })
  const openLocal = onOpenLocal && (() => {
    if (!hasUnsentWork(state) || window.confirm("Switch to local agents? Unsent drafts and attachments in this workspace will be discarded.")) onOpenLocal()
  })
  // Only desktop changes pages. The iOS sheet keeps drafts and attachments in the current workspace.
  const openPmLinks = onOpenPmLinks && (async () => {
    if (!onOpenLocal || !hasUnsentWork(state) || window.confirm("Open Agent links? Unsent drafts and attachments in this workspace will be discarded.")) {
      const selected = await onOpenPmLinks()
      if (selected?.contactId) {
        const snapshot = await gateway.pmChat?.({ op: "list" }).catch(() => undefined)
        const contact = snapshot?.contacts.find(item => item.id === selected.contactId)
        if (!contact) {
          api.a2aRetry?.()
          throw new PmSelectionError()
        }
        dispatch({ type: "a2aImportOk", bot: pmBot(contact) })
        dispatch({ type: "selectBot", botId: `pm:${contact.id}` })
      }
      api.a2aRetry?.()
    }
  })
  useEffect(() => { setTab("bots") }, [state.region])
  useEffect(() => {
    if (!owners.length || state.newBot.open || (state.a2a?.import.open && tab !== "a2a")) setTab("bots")
  }, [owners.length, state.newBot.open, state.a2a?.import.open, tab])
  const a2aBot = state.a2a?.bots.find(candidate => candidate.id === state.selectedBotId)
  const bot = state.catalog.view?.bots.find(candidate => candidate.id === state.selectedBotId)
    ?? (a2aBot !== undefined ? a2aBotView(a2aBot) : undefined)
  const phoneChat = layout === "phone" && state.phoneScreen === "chat" && bot !== undefined
  const showBots = layout !== "phone" || !phoneChat
  const showChat = layout !== "phone" || phoneChat
  const closeInspector = () => dispatch({ type: "inspector", open: false })

  const newConversation = () => {
    if (!bot) return
    // An A2A conversation is created locally; there is no model choice to make.
    if (a2aBot !== undefined || gateway.sessionModels === undefined) api.createSession(bot.id)
    else setConversationDialog({ botId: bot.id, navigation: state.navigation })
  }

  useEffect(() => {
    if (state.inspectorOpen && layout === "desktop") {
      setHideDetails(false)
      dispatch({ type: "inspector", open: false })
    }
  }, [state.inspectorOpen, layout, dispatch])

  // A Qoder token stored in the secure-input window must be picked up without a restart.
  useEffect(() => {
    if (!onSecureEnded) return
    return onSecureEnded(() => { api.reloadCredentials(); setSecureRevision(value => value + 1) })
  }, [onSecureEnded, api.reloadCredentials])

  const lastA2aRefreshKeyRef = useRef(0)
  useEffect(() => {
    if (a2aRefreshKey === undefined || a2aRefreshKey <= lastA2aRefreshKeyRef.current) return
    lastA2aRefreshKeyRef.current = a2aRefreshKey
    api.a2aRetry?.()
  }, [a2aRefreshKey, api.a2aRetry])

  // Automatically recover a broken QCA live stream on focus/online or after a short backoff.
  const streamRetryRef = useRef({ sessionId: "", count: 0 })
  const conversationsRef = useRef(state.conversations)
  conversationsRef.current = state.conversations
  const activeStreamFailure = streamFailure !== undefined && streamFailure.sessionId === state.selectedSessionId ? streamFailure : undefined
  useEffect(() => {
    const selectedId = state.selectedSessionId ?? ""
    if (streamRetryRef.current.sessionId !== selectedId) {
      streamRetryRef.current = { sessionId: selectedId, count: 0 }
    }
    if (!activeStreamFailure) {
      if (streamRetryRef.current.count === 0) return
      // Keep the backoff count across the brief detach/attach cycle of a retry;
      // reset once the stream stays healthy.
      const settle = setTimeout(() => { streamRetryRef.current.count = 0 }, 10_000)
      return () => { clearTimeout(settle) }
    }
    const { sessionId } = activeStreamFailure
    const retryNow = () => {
      const entry = conversationsRef.current[sessionId]
      if (!entry || entry.load === "loading" || entry.sending !== undefined || entry.cancelling || entry.confirming) return
      dispatch({ type: "refresh", sessionId })
    }
    const delays = [4_000, 8_000, 15_000] as const
    const delay = streamRetryRef.current.count < delays.length ? delays[streamRetryRef.current.count] : undefined
    const timer = delay === undefined ? undefined : setTimeout(() => {
      streamRetryRef.current.count += 1
      retryNow()
    }, delay)
    const onOnline = () => { streamRetryRef.current.count = 0; retryNow() }
    window.addEventListener("online", onOnline)
    window.addEventListener("focus", retryNow)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      window.removeEventListener("online", onOnline)
      window.removeEventListener("focus", retryNow)
    }
  }, [activeStreamFailure, state.selectedSessionId, dispatch])

  const inspectorVisible = !!bot && !a2aBot?.pm && (layout === "desktop" ? !hideDetails : state.inspectorOpen)
  const inspector = inspectorVisible && bot && (a2aBot
    ? <A2aInspector key={a2aBot.id} api={api} bot={a2aBot} layout={layout} onNewConversation={newConversation} onClose={closeInspector} />
    : <BotInspector key={JSON.stringify([bot.region, bot.id])} api={api} bot={bot} gateway={gateway} secureRevision={secureRevision} layout={layout} onNewConversation={newConversation} onClose={closeInspector} onOpenCollaboration={onOpenCollaboration} />)

  return (
    <MessageCopy.Provider value={copyText ?? null}>
    <div className="qca" data-layout={layout} data-details={inspectorVisible} style={accentStyle(bot?.accent ?? "#3566d4")}>
      {showBots && (
        <BotList windowControl={windowControl}
          state={state} rows={rows} tab={tab} onTab={setTab} chats={chats} onOpenChat={openChat}
          onSelect={botId => dispatch({ type: "selectBot", botId })}
          onSearch={value => dispatch({ type: "search", value })}
          onNewBot={() => dispatch({ type: "newBot", open: true })}
          onAccount={() => dispatch({ type: "account", open: true })}
          onRetry={api.refreshCatalog}
          {...(openLocal && { onOpenLocal: openLocal })}
          {...(openPmLinks && { onOpenPmLinks: openPmLinks })}
          {...(api.a2aRetry && { onRefreshA2a: api.a2aRetry })}
          {...(api.a2aImport !== undefined ? { onImportA2a: () => dispatch({ type: "a2aImport", open: true }) } : {})}
          {...(api.accountSignIn && { onSignIn: api.accountSignIn })}
          {...(api.a2aRemove !== undefined ? { onDeleteA2a: api.a2aRemove } : {})}
        />
      )}
      {showChat && (bot && a2aBot?.pm && gateway.pmChat
        ? <PmConversation key={a2aBot.id} gateway={gateway as PmChatGateway} contactId={a2aBot.id.slice(3)} name={bot.name} voice={voice} onBack={() => dispatch({ type: layout === "phone" ? "back" : "home" })} />
        : bot
        ? (
          <ConversationView windowControl={layout === "phone" ? windowControl : undefined}
            api={api} bot={bot} a2a={a2aBot} layout={layout} dictation={dictation} voice={voice} loadModels={gateway.sessionModels}
            streamFailure={streamFailure && streamFailure.sessionId === state.selectedSessionId ? streamFailure.message : undefined}
            onBack={() => dispatch({ type: layout === "phone" ? "back" : "home" })}
            onNewConversation={newConversation}
            inspectorVisible={inspectorVisible}
            onToggleInspector={() => layout === "desktop" ? setHideDetails(hidden => !hidden) : dispatch({ type: "inspector", open: true })}
          />
        )
        : <WorkspaceHome api={api} chats={chats} onOpenChat={openChat} onOpenLocal={openLocal}
          onShowPeers={() => { dispatch({ type: "search", value: "" }); setTab("a2a") }} />)}
      {layout === "desktop" ? inspector : inspector && (
        <QcaModal label="Bot details" drawer onClose={closeInspector}>{inspector}</QcaModal>
      )}
      {bot && a2aBot === undefined && conversationDialog?.botId === bot.id && conversationDialog.navigation === state.navigation && gateway.sessionModels && (
        <NewConversationDialog key={bot.id} bot={bot} api={api} loadModels={gateway.sessionModels} onClose={() => setConversationDialog(undefined)} />
      )}
      {state.accountOpen && <AccountPanel api={api} gateway={gateway} voice={voice} secureRevision={secureRevision} onClose={() => dispatch({ type: "account", open: false })} />}
      {state.newBot.open && <NewBotDialog key={state.region} api={api} loadModels={gateway.botModels} onClose={() => dispatch({ type: "newBot", open: false })} />}
      {state.a2a?.import.open && <A2aImportDialog api={api} scan={!!gateway.a2aScan} paste={!!gateway.a2aPaste} onClose={() => dispatch({ type: "a2aImport", open: false })} />}
    </div>
    </MessageCopy.Provider>
  )
}
