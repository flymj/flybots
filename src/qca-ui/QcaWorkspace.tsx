import type { ReactNode } from "react"
// The shared responsive workspace: Bots + Chat + Inspector on desktop, Bots +
// Chat with an on-demand inspector on tablet, one level at a time on phone.
// Layout follows the reducer's exact breakpoints; all data flows through the
// platform's QcaGateway. `streamFailure` lets an adapter report a stream it
// could not open — the UI never guesses one.
import { useEffect, useLayoutEffect, useState } from "react"
import type { QcaGateway } from "./gateway.ts"
import { AccountPanel } from "./AccountPanel.tsx"
import { BotInspector, type OpenCollaboration } from "./BotInspector.tsx"
import { BotList, credentialLabel } from "./BotList.tsx"
import type { ComposerDictation } from "./ComposerTools.tsx"
import { ConversationView } from "./ConversationView.tsx"
import { NewConversationDialog } from "./NewConversationDialog.tsx"
import { NewBotDialog } from "./NewBotDialog.tsx"
import { accentStyle } from "./BotList.tsx"
import { layoutOf, useQcaWorkspace, visibleBotRows } from "./useQcaWorkspace.ts"

// On iOS, overflowing content can enlarge innerWidth beyond the layout viewport.
const viewportWidth = () => document.documentElement.clientWidth || window.innerWidth

export function QcaWorkspace({ dictation, windowControl, gateway, streamFailure, onOpenLocal, onOpenCollaboration, onSecureEnded }: {
  windowControl?: ReactNode
  dictation?: ComposerDictation | undefined
  gateway: QcaGateway
  streamFailure?: { sessionId: string; message: string }
  /** Desktop only: opens the complete local VoxLoom app through the typed page switch. */
  onOpenLocal?: () => void
  onOpenCollaboration?: OpenCollaboration
  /** Desktop only: subscribe to the secure-input window closing, so a freshly stored Qoder token is picked up. Returns an unsubscribe. */
  onSecureEnded?: (listener: () => void) => () => void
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
  const rows = visibleBotRows(state)
  const bot = state.catalog.view?.bots.find(candidate => candidate.id === state.selectedBotId)
  const phoneChat = layout === "phone" && state.phoneScreen === "chat" && bot !== undefined
  const showBots = layout !== "phone" || !phoneChat
  const showChat = layout !== "phone" || phoneChat
  const closeInspector = () => dispatch({ type: "inspector", open: false })

  const newConversation = () => {
    if (!bot) return
    if (gateway.sessionModels === undefined) api.createSession(bot.id)
    else setConversationDialog({ botId: bot.id, navigation: state.navigation })
  }

  useEffect(() => {
    if (!state.inspectorOpen || layout === "desktop") return
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeInspector() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [state.inspectorOpen, layout])

  // A Qoder token stored in the secure-input window must be picked up without a restart.
  useEffect(() => {
    if (!onSecureEnded) return
    return onSecureEnded(() => { api.reloadCredentials(); setSecureRevision(value => value + 1) })
  }, [onSecureEnded, api.reloadCredentials])

  const credential = state.credentials[state.region]
  const placeholder = (
    <div className="qca-placeholder">
      {state.catalog.load === "loading" && (
        <><span className="spinner" aria-hidden="true" /><p>Loading your bots…</p></>
      )}
      {state.catalog.load !== "loading" && credential && credential.state !== "connected" && (
        <>
          <h2>Connect Qoder</h2>
          <p>{credential.detail ?? "Flybots needs your Qoder account to list and talk to your bots. The token is entered in a secure window."}</p>
          <button type="button" className="qbtn primary" onClick={() => api.connect(state.region)} disabled={state.credentialBusy === state.region}>
            {state.credentialBusy === state.region ? "Opening…" : "Connect Qoder"}
          </button>
        </>
      )}
      {state.catalog.load !== "loading" && (!credential || credential.state === "connected") && state.catalog.error !== undefined && (
        <>
          <h2>Bots did not load</h2>
          <p>{state.catalog.error}</p>
          <button type="button" className="qbtn" onClick={api.refreshCatalog}>Retry</button>
        </>
      )}
      {state.catalog.load !== "loading" && (!credential || credential.state === "connected") && state.catalog.error === undefined && (
        <>
          <h2>Pick a bot</h2>
          <p>Choose a bot to open its latest conversation, or create a new one.</p>
          <button type="button" className="qbtn primary" onClick={() => dispatch({ type: "newBot", open: true })}>New bot</button>
        </>
      )}
    </div>
  )

  return (
    <div className="qca" data-layout={layout} style={accentStyle(bot?.accent ?? "#3b6fb6")}>
      {showBots && (
        <BotList windowControl={windowControl}
          state={state} rows={rows}
          onSelect={botId => dispatch({ type: "selectBot", botId })}
          onSearch={value => dispatch({ type: "search", value })}
          onNewBot={() => dispatch({ type: "newBot", open: true })}
          onAccount={() => dispatch({ type: "account", open: true })}
          onRetry={api.refreshCatalog}
          {...(onOpenLocal !== undefined ? { onOpenLocal } : {})}
        />
      )}
      {showChat && (bot
        ? (
          <ConversationView windowControl={layout === "phone" ? windowControl : undefined}
            api={api} bot={bot} layout={layout} dictation={dictation} loadModels={gateway.sessionModels}
            streamFailure={streamFailure && streamFailure.sessionId === state.selectedSessionId ? streamFailure.message : undefined}
            onBack={() => dispatch({ type: "back" })}
            onNewConversation={newConversation}
            onToggleInspector={() => dispatch({ type: "inspector", open: true })}
          />
        )
        : placeholder)}
      {layout === "desktop" && (bot
        ? <BotInspector key={JSON.stringify([bot.region, bot.id])} api={api} bot={bot} gateway={gateway} secureRevision={secureRevision} layout={layout} onNewConversation={newConversation} onClose={closeInspector} onOpenCollaboration={onOpenCollaboration} />
        : <aside className="inspector" aria-label="Bot details"><p className="inspector-note">Pick a bot to see its conversations. QCA account: {credentialLabel(state)}.</p></aside>)}
      {layout !== "desktop" && bot && state.inspectorOpen && (
        <div className="inspector-drawer">
          <button type="button" className="scrim" aria-label="Close details" onClick={closeInspector} />
          <BotInspector key={JSON.stringify([bot.region, bot.id])} api={api} bot={bot} gateway={gateway} secureRevision={secureRevision} layout={layout} onNewConversation={newConversation} onClose={closeInspector} onOpenCollaboration={onOpenCollaboration} />
        </div>
      )}
      {bot && conversationDialog?.botId === bot.id && conversationDialog.navigation === state.navigation && gateway.sessionModels && (
        <NewConversationDialog key={bot.id} bot={bot} api={api} loadModels={gateway.sessionModels} onClose={() => setConversationDialog(undefined)} />
      )}
      {state.accountOpen && <AccountPanel api={api} gateway={gateway} secureRevision={secureRevision} onClose={() => dispatch({ type: "account", open: false })} />}
      {state.newBot.open && <NewBotDialog key={state.region} api={api} loadModels={gateway.botModels} onClose={() => dispatch({ type: "newBot", open: false })} />}
    </div>
  )
}