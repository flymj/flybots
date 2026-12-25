import { Icon } from "../shared/Icon.tsx"
import { peerStatus } from "./a2a-model.ts"
import { BotTile, ChatLink } from "./BotList.tsx"
import type { ChatRow } from "./directory.ts"
import { a2aBotView, type WorkspaceApi } from "./useQcaWorkspace.ts"

/** Landing view for windows with room beside the directory. A phone starts
 * directly in the directory. Direct agents can also be opened before their first chat. */
export function WorkspaceHome({ api, chats, onOpenChat, onOpenLocal, onShowPeers }: {
  api: WorkspaceApi
  chats: ChatRow[]
  onOpenChat: (row: ChatRow) => void
  onShowPeers?: () => void
  onOpenLocal?: (() => void) | undefined
}) {
  const { state, dispatch } = api
  const credential = state.credentials[state.region]
  const connected = credential?.state === "connected"
  const loading = !credential || (connected && state.catalog.load === "loading" && !state.catalog.view)
  const waiting = chats.filter(row => row.session.outcome === "waiting").slice(0, 3)
  const recent = chats.filter(row => row.session.outcome !== "waiting").slice(0, 5 - waiting.length)
  const peers = state.a2a?.bots ?? []
  // Give the remaining space to agents without a shortcut above, especially
  // those that need a new Share card. Avoid duplicating a healthy recent chat.
  const shown = new Set([...waiting, ...recent].map(row => row.owner.bot.id))
  const shortcuts = [...peers.filter(bot => bot.state !== "ready"),
    ...peers.filter(bot => bot.state === "ready" && !shown.has(bot.id))].slice(0, 3)
  const account = state.a2a?.account?.view
  const hasBots = !!state.catalog.view?.bots.length || !!state.a2a?.bots.length
  const hasChats = chats.length > 0
  const heading = hasChats ? "Your conversations" : hasBots ? "Start a conversation" : "Welcome to Flybots"
  return <main className="workspace-home">
    <div className="home-content">
      <h2>{heading}</h2>
      {!hasChats && <p>{hasBots ? "Choose a bot to open its latest chat." : "Choose where you want to work."}</p>}
      {([["Waiting for you", waiting], ["Recent", recent]] as const).map(([title, items]) => items.length > 0 && (
        <section key={title} className="home-section">
          <h3><Icon name={items === waiting ? "inbox" : "clock"} size={16} />{title}</h3>
          {items.map(row => <ChatLink key={row.session.id} row={row} selected={false} onOpen={onOpenChat} />)}
        </section>
      ))}
      {shortcuts.length > 0 && <section className="home-section">
        <h3><Icon name="network" size={16} />Shared agents{peers.some(peer => peer.kind === "a2a") && " · A2A"}
          {onShowPeers && peers.some(peer => peer.kind === "a2a") && peers.length > shortcuts.length && <button type="button" className="qbtn quiet" onClick={onShowPeers}>Show all ({peers.length})</button>}
        </h3>
        <div className="peer-shortcuts">
          {shortcuts.map(peer => <button key={peer.id} type="button"
            onClick={() => dispatch({ type: "selectBot", botId: peer.id })}>
            <BotTile bot={a2aBotView(peer)} size="small" />
            <span className="bot-row-body">
              <span className="bot-name">{peer.name}</span>
              <span className="bot-row-preview" data-warning={peer.state !== "ready"}>{peerStatus(peer)}</span>
            </span>
          </button>)}
        </div>
      </section>}
      {loading && <p role="status">Loading your bots…</p>}
      {connected && state.catalog.error && <div className="qnotice bad" role="alert">
        <span className="qnotice-body">{state.catalog.error}</span>
        <button type="button" className="qbtn" onClick={api.refreshCatalog}>Retry</button>
      </div>}
      <div className="home-actions">
        {onOpenLocal && <button type="button" onClick={onOpenLocal}>
          <Icon name="monitor" /><span>Local agents{!hasChats && <small>Open your agents, groups and servers.</small>}</span><Icon name="chevron-right" size={16} />
        </button>}
        {api.accountSignIn && account && account.state !== "signed_in" && <button type="button" disabled={state.a2a?.account?.busy} onClick={api.accountSignIn}>
          <Icon name="monitor" /><span>{account.state === "expired" ? "Sign in to Flybots again" : "Sign in to Flybots"}
            {!hasChats && <small>Chat with the agents on your computer.</small>}</span><Icon name="chevron-right" size={16} />
        </button>}
        {!loading && (!connected || state.catalog.view) && <button type="button"
          onClick={() => dispatch({ type: connected ? "newBot" : "account", open: true })}>
          <Icon name={connected ? "plus" : "cloud"} />
          <span>{connected ? "New bot" : credential?.state === "invalid" ? "Reconnect Qoder" : "Connect Qoder"}
            {!hasChats && <small>{connected ? "Create a Qoder cloud agent." : credential?.detail ?? "Choose your account region and sign in."}</small>}
          </span><Icon name="chevron-right" size={16} />
        </button>}
        {api.a2aImport && <button type="button" onClick={() => dispatch({ type: "a2aImport", open: true })}>
          <Icon name="download" /><span>Import agent{!hasChats && <small>Use a shared A2A connection.</small>}</span><Icon name="chevron-right" size={16} />
        </button>}
      </div>
    </div>
  </main>
}
