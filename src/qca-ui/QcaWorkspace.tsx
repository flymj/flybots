import type { ReactNode } from "react"
// The shared responsive workspace: Bots + Chat + Inspector on desktop, Bots +
// Chat with an on-demand inspector on tablet, one level at a time on phone.
// Layout follows the reducer's exact breakpoints; all data flows through the
// platform's gateway (QCA plus, when offered, the A2A surface). Imported A2A
// peers share the same Bots list and chat; their inspector is a plain peer card
// with retry / re-import / remove, never QCA settings. `streamFailure` lets an
// adapter report a stream it could not open — the UI never guesses one.
import { useEffect, useLayoutEffect, useState } from "react"
import type { A2aBot } from "./a2a-model.ts"
import { QcaModal } from "./AccountPanel.tsx"
import { AccountPanel } from "./AccountPanel.tsx"
import { BotInspector, type OpenCollaboration } from "./BotInspector.tsx"
import { BotList, credentialLabel } from "./BotList.tsx"
import type { ComposerDictation } from "./ComposerTools.tsx"
import { ConversationView } from "./ConversationView.tsx"
import { NewConversationDialog } from "./NewConversationDialog.tsx"
import { NewBotDialog } from "./NewBotDialog.tsx"
import { accentStyle } from "./BotList.tsx"
import { BotTile } from "./BotList.tsx"
import { a2aBotView, isoTime, layoutOf, relativeTime, useQcaWorkspace, visibleBotRows, type WorkspaceApi, type WorkspaceGateway } from "./useQcaWorkspace.ts"
import { outcomeDotClass } from "./BotList.tsx"

// On iOS, overflowing content can enlarge innerWidth beyond the layout viewport.
const viewportWidth = () => document.documentElement.clientWidth || window.innerWidth

/** The import sheet: Scan opens the native camera; Paste reads the clipboard in the trusted adapter. */
function A2aImportDialog({ api, onClose }: { api: WorkspaceApi; onClose: () => void }) {
  const held = api.state.a2a?.import
  const busy = held?.busy === true
  return (
    <QcaModal label="Import agent" busy={busy} onClose={onClose}>
      <h2>Import agent</h2>
      <p className="qdialog-sub">
        Import an A2A agent from its owner's Share card. The connection's key is stored by the app, never shown here.
      </p>
      {held?.error !== undefined && <div role="alert">{held.error}</div>}
      <div className="qdialog-actions">
        <button type="button" className="qbtn" disabled={busy} onClick={() => api.a2aImport?.("scan")}>{busy ? "Importing…" : "Scan QR"}</button>
        <button type="button" className="qbtn primary" disabled={busy} onClick={() => api.a2aImport?.("paste")}>{busy ? "Importing…" : "Paste connection"}</button>
      </div>
      <p className="qdialog-sub">
        On this computer, copy the connection from the owner's Share card and use Paste. Scanning uses the phone camera.
      </p>
    </QcaModal>
  )
}

/** The A2A peer inspector: identity, connection health and the local conversations. No QCA settings exist here. */
function A2aInspector({ api, bot, layout, onClose, onNewConversation }: {
  api: WorkspaceApi
  bot: A2aBot
  layout: "phone" | "tablet" | "desktop"
  onClose: () => void
  onNewConversation: () => void
}) {
  const { state, dispatch } = api
  const view = a2aBotView(bot)
  const sessions = state.sessionsByBot[bot.id]
  const rows = [...(sessions?.rows ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const creation = state.sessionCreations[bot.id]
  const creating = creation?.status === "pending"
  return (
    <aside className="inspector" aria-label={`About ${bot.name}`}>
      <div className="inspector-head">
        <BotTile bot={view} size="large" />
        <div className="inspector-title">
          <h2 className="inspector-name">{bot.name}</h2>
          <span className="inspector-region">A2A · {bot.host}</span>
        </div>
        {layout !== "desktop" && (
          <button type="button" className="icon-btn plain" aria-label="Close details" onClick={onClose}>✕</button>
        )}
      </div>
      {bot.description !== "" && <p className="inspector-desc">{bot.description}</p>}
      {bot.state !== "ready" && (
        <div className="inspector-note">
          <div className="qnotice bad" role="alert">
            <div className="qnotice-body">{bot.problem ?? "The peer did not answer. Retry, or import the connection again."}</div>
            <button type="button" className="qbtn" onClick={() => api.a2aRetry?.()}>Retry</button>
            <button type="button" className="qbtn" onClick={() => dispatch({ type: "a2aImport", open: true })}>Re-import</button>
          </div>
        </div>
      )}
      <p className="inspector-note">{bot.streaming ? "Answers stream live while this conversation is open." : "Answers are fetched while this conversation is open."} History lives on this device only.</p>
      <div className="inspector-section">
        <h3>Conversations</h3>
        <button type="button" className="qbtn" onClick={onNewConversation} disabled={creating}>{creating ? "Creating…" : "New conversation"}</button>
      </div>
      {sessions?.load === "ready" && rows.length === 0 && (
        <p className="inspector-note">No conversations yet. Start one above.</p>
      )}
      <ul className="session-rows">
        {rows.map(row => (
          <li key={row.id}>
            <button
              type="button" className="session-row" data-selected={state.selectedSessionId === row.id}
              onClick={() => dispatch({ type: "selectSession", sessionId: row.id })}
            >
              <span className="session-row-top">
                <span className={outcomeDotClass(row.outcome)} aria-hidden="true" />
                <span className="session-row-title">{row.title || "Conversation"}</span>
                <time {...(isoTime(row.updatedAt) !== undefined ? { dateTime: isoTime(row.updatedAt) } : {})}>{relativeTime(row.updatedAt)}</time>
              </span>
              {row.preview !== "" && <span className="session-row-preview">{row.preview}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="inspector-note">
        <button type="button" className="qbtn danger" onClick={() => api.a2aRemove?.(bot.id)}>Remove agent</button>
        <p>Removes the imported connection, its stored key and its conversations from this device.</p>
      </div>
    </aside>
  )
}

export function QcaWorkspace({ dictation, windowControl, gateway, streamFailure, onOpenLocal, onOpenCollaboration, onSecureEnded }: {
  windowControl?: ReactNode
  dictation?: ComposerDictation | undefined
  gateway: WorkspaceGateway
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
          {state.a2a !== undefined && (
            <button type="button" className="qbtn" onClick={() => dispatch({ type: "a2aImport", open: true })}>Import an A2A agent</button>
          )}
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
          {...(state.a2a !== undefined ? { onImportA2a: () => dispatch({ type: "a2aImport", open: true }) } : {})}
          {...(api.a2aRemove !== undefined ? { onDeleteA2a: api.a2aRemove } : {})}
        />
      )}
      {showChat && (bot
        ? (
          <ConversationView windowControl={layout === "phone" ? windowControl : undefined}
            api={api} bot={bot} a2a={a2aBot} layout={layout} dictation={dictation} loadModels={gateway.sessionModels}
            streamFailure={streamFailure && streamFailure.sessionId === state.selectedSessionId ? streamFailure.message : undefined}
            onBack={() => dispatch({ type: "back" })}
            onNewConversation={newConversation}
            onToggleInspector={() => dispatch({ type: "inspector", open: true })}
          />
        )
        : placeholder)}
      {layout === "desktop" && (bot
        ? (a2aBot !== undefined
          ? <A2aInspector key={a2aBot.id} api={api} bot={a2aBot} layout={layout} onNewConversation={newConversation} onClose={closeInspector} />
          : <BotInspector key={JSON.stringify([bot.region, bot.id])} api={api} bot={bot} gateway={gateway} secureRevision={secureRevision} layout={layout} onNewConversation={newConversation} onClose={closeInspector} onOpenCollaboration={onOpenCollaboration} />)
        : <aside className="inspector" aria-label="Bot details"><p className="inspector-note">Pick a bot to see its conversations. QCA account: {credentialLabel(state)}.</p></aside>)}
      {layout !== "desktop" && bot && state.inspectorOpen && (
        <div className="inspector-drawer">
          <button type="button" className="scrim" aria-label="Close details" onClick={closeInspector} />
          {a2aBot !== undefined
            ? <A2aInspector key={a2aBot.id} api={api} bot={a2aBot} layout={layout} onNewConversation={newConversation} onClose={closeInspector} />
            : <BotInspector key={JSON.stringify([bot.region, bot.id])} api={api} bot={bot} gateway={gateway} secureRevision={secureRevision} layout={layout} onNewConversation={newConversation} onClose={closeInspector} onOpenCollaboration={onOpenCollaboration} />}
        </div>
      )}
      {bot && a2aBot === undefined && conversationDialog?.botId === bot.id && conversationDialog.navigation === state.navigation && gateway.sessionModels && (
        <NewConversationDialog key={bot.id} bot={bot} api={api} loadModels={gateway.sessionModels} onClose={() => setConversationDialog(undefined)} />
      )}
      {state.accountOpen && <AccountPanel api={api} gateway={gateway} secureRevision={secureRevision} onClose={() => dispatch({ type: "account", open: false })} />}
      {state.newBot.open && <NewBotDialog key={state.region} api={api} loadModels={gateway.botModels} onClose={() => dispatch({ type: "newBot", open: false })} />}
      {state.a2a?.import.open && <A2aImportDialog api={api} onClose={() => dispatch({ type: "a2aImport", open: false })} />}
    </div>
  )
}