import { PmSelectionError } from "./pm-chat-model.ts"
import { useEffect, useRef, useState, type ReactNode } from "react"
// The home surface: a compact, recency-ordered list of Bots with their latest
// conversation, not a task dashboard. Also exports the small shared atoms
// (identity tile, outcome dot/label) the other workspace surfaces reuse.
// Imported A2A peers share the same rows, marked with a kind badge; a peer that
// is invalid or unreachable says why, so the owner can retry or re-import.
import { Icon } from "../shared/Icon.tsx"
import { hasConversationDraft, matchingChats, type ChatRow, type DirectoryTab } from "./directory.ts"
import type { QcaBot, QcaOutcome } from "./model.ts"
import { peerKind, peerStatus } from "./a2a-model.ts"
import { accentStyle } from "./accent.ts"
import { isoTime, relativeTime, type WorkspaceBotRow, type WorkspaceState } from "./useQcaWorkspace.ts"

export { accentInk, accentStyle } from "./accent.ts"

/** The Bot's identity block: its accent, its initial. Color is the identity. */
export function BotTile({ bot, size }: { bot: QcaBot; size?: "small" | "large" }) {
  const initial = Array.from(bot.name.trim())[0]?.toUpperCase() || "B"
  return (
    <span className={`bot-tile${size ? ` ${size}` : ""}`} style={accentStyle(bot.accent)} aria-hidden="true">{initial}</span>
  )
}

export function outcomeDotClass(outcome: QcaOutcome | undefined): string {
  switch (outcome) {
    case "running": return "qdot running"
    case "waiting": return "qdot waiting"
    case "complete": return "qdot ok"
    case "failed": return "qdot bad"
    case "cancelled": return "qdot"
    case "unavailable": return "qdot bad"
    default: return "qdot"
  }
}

export function outcomeLabel(outcome: QcaOutcome | undefined): string {
  switch (outcome) {
    case "running": return "Working"
    case "waiting": return "Needs your decision"
    case "complete": return "Ready"
    case "failed": return "Turn failed"
    case "cancelled": return "Cancelled"
    case "unavailable": return "Unavailable"
    case "unknown": return "State unclear"
    default: return "No activity yet"
  }
}

export function credentialLabel(state: WorkspaceState): string {
  const credential = state.credentials[state.region]
  if (!credential) return "Checking…"
  switch (credential.state) {
    case "connected": return "Connected"
    case "missing": return "Connect Qoder"
    case "invalid": return "Reconnect Qoder"
    default: return "Unavailable"
  }
}

export function credentialDotClass(state: WorkspaceState): string {
  const credential = state.credentials[state.region]
  if (!credential) return "qdot"
  switch (credential.state) {
    case "connected": return "qdot ok"
    case "missing": return "qdot warn"
    case "invalid": return "qdot bad"
    default: return "qdot bad"
  }
}

/** How far a swipe drags the row, and how far past the middle it must go to rest open. */
export const SWIPE_REACH = 96
export const SWIPE_THRESHOLD = 56

/** Where a released swipe rests: past the threshold the row stays open (Delete shown), otherwise it snaps shut. */
export function swipeRestOffset(offset: number): number {
  if (offset >= SWIPE_THRESHOLD) return SWIPE_REACH
  if (offset <= -SWIPE_THRESHOLD) return -SWIPE_REACH
  return 0
}

/** An imported A2A row that can be swiped aside (either direction) to reveal Delete.
 * Deleting takes two taps: the first arms ("Confirm?"), the second removes the connection,
 * its key and its conversations through the same path as the inspector's Remove agent. */
function SwipeDeleteRow({ botId, name, open, onOpen, onDelete, children }: {
  botId: string
  name: string
  open: boolean
  onOpen: (botId: string | null) => void
  onDelete: (botId: string) => void
  children: ReactNode
}) {
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [armed, setArmed] = useState(false)
  const drag = useRef<{ x: number; y: number; horizontal: boolean } | null>(null)
  const suppressClick = useRef(false)
  // Another row opened (or the list closed us): snap shut and disarm, synchronously
  // during render so the closed row never paints one frame still open.
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (!open) { setOffset(0); setArmed(false) }
  }
  const close = () => { setOffset(0); setArmed(false); if (open) onOpen(null) }
  return (
    <div
      className="bot-row-swipe" data-swipe-row={botId} data-dragging={dragging || undefined}
      onPointerDown={event => {
        if (event.pointerType === "mouse" && event.button !== 0) return
        drag.current = { x: event.clientX, y: event.clientY, horizontal: false }
      }}
      onPointerMove={event => {
        const start = drag.current
        if (start === null) return
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        if (!start.horizontal) {
          // A vertical drag belongs to the list's scroll, not to the row.
          if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy)) return
          start.horizontal = true
          suppressClick.current = true
          setDragging(true)
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        setOffset(Math.max(-SWIPE_REACH, Math.min(SWIPE_REACH, dx)))
      }}
      onPointerUp={() => {
        const start = drag.current
        drag.current = null
        if (start === null || !start.horizontal) return
        setDragging(false)
        const rest = swipeRestOffset(offset)
        setOffset(rest)
        setArmed(false)
        if (rest !== 0) onOpen(botId)
        else if (open) onOpen(null)
      }}
      onPointerCancel={() => { drag.current = null; setDragging(false); setOffset(open ? (offset >= 0 ? SWIPE_REACH : -SWIPE_REACH) : 0) }}
      onClickCapture={event => {
        if ((event.target as HTMLElement).closest(".bot-row-delete") !== null) return
        // The click that ends a drag is swallowed whole: it must neither select the bot
        // nor close the row the drag just opened.
        if (suppressClick.current) {
          event.preventDefault()
          event.stopPropagation()
          suppressClick.current = false
          return
        }
        // A fresh tap on an open row closes it instead of selecting.
        if (offset !== 0) {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}
    >
      {offset !== 0 && (
        <button
          type="button" className="bot-row-delete" data-side={offset > 0 ? "left" : "right"}
          aria-label={armed ? `Confirm removing ${name}` : `Remove ${name}`}
          onClick={() => { if (armed) onDelete(botId); else setArmed(true) }}
        >{armed ? "Confirm?" : "Delete"}</button>
      )}
      <div className="bot-row-slide" style={{ transform: `translateX(${offset}px)` }}>
        {children}
      </div>
    </div>
  )
}

export function ChatLink({ row, selected, onOpen }: {
  row: ChatRow
  selected: boolean
  onOpen: (row: ChatRow) => void
}) {
  const { owner, session, draft } = row
  const time = isoTime(session.updatedAt)
  const waiting = session.outcome === "waiting"
  return <button type="button" className="chat-link" data-selected={selected} aria-current={selected || undefined} onClick={() => onOpen(row)}>
    <BotTile bot={owner.bot} />
    <span className="bot-row-body">
      <span className="bot-row-top">
        <span className="bot-name">{session.title || session.preview || "Conversation"}</span>
        <time dateTime={time}>{relativeTime(session.updatedAt)}</time>
      </span>
      <span className="bot-row-preview">
        {draft && <strong className="draft-indicator">Draft · </strong>}
        {owner.bot.name}{owner.a2a && ` · ${peerKind(owner.a2a)}`}
        {session.preview && session.title && ` · ${session.preview}`}
      </span>
    </span>
    {session.outcome !== "complete" && <span className={outcomeDotClass(session.outcome)} role="img"
      title={waiting ? "Waiting for you" : outcomeLabel(session.outcome)} aria-label={outcomeLabel(session.outcome)} />}
  </button>
}

export function BotList({ windowControl, state, rows, tab = "bots", onTab, chats = [], onOpenChat, onSelect, onSearch, onNewBot, onAccount, onRetry, onOpenLocal, onOpenPmLinks, onImportA2a, onDeleteA2a, onRefreshA2a, onSignIn }: {
  windowControl?: ReactNode
  state: WorkspaceState
  rows: WorkspaceBotRow[]
  tab?: DirectoryTab
  onTab?: (tab: DirectoryTab) => void
  chats?: ChatRow[]
  onOpenChat?: (row: ChatRow) => void
  onSelect: (botId: string) => void
  onSearch: (value: string) => void
  onNewBot: () => void
  onAccount: () => void
  onRetry: () => void
  onRefreshA2a?: () => void
  /** Present when the platform can sign in to a Flybots account. */
  onSignIn?: () => void
  /** Desktop only: opens the complete local VoxLoom app. Absent on mobile, where there is no local page. */
  onOpenLocal?: () => void
  onOpenPmLinks?: () => Promise<void>
  /** Present when the platform offers A2A import (QR scan / paste). */
  onImportA2a?: () => void
  /** Present when the platform can remove an imported A2A connection: its rows can be swiped aside to delete. */
  onDeleteA2a?: (botId: string) => void
}) {
  const view = state.catalog.view
  const searching = state.search.trim() !== ""
  const credential = state.credentials[state.region]
  const disconnected = credential && credential.state !== "connected"
  const [linksState, setLinksState] = useState<"idle" | "opening" | { error: string }>("idle")
  const empty = !view?.bots.length && !state.a2a?.bots.length
  const [openSwipeId, setOpenSwipeId] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const waiting = chats.filter(row => row.session.outcome === "waiting")
  const peersOnly = tab === "a2a"
  const tabs: DirectoryTab[] = ["bots", "recent", "waiting"]
  if (state.a2a) tabs.push("a2a")
  const botRows = peersOnly ? rows.filter(row => row.a2a?.kind === "a2a") : rows
  const results = matchingChats(peersOnly ? chats.filter(row => row.owner.a2a?.kind === "a2a") : tab === "waiting" ? waiting : chats, state.search)
  const showBots = tab === "bots" || peersOnly
  const showChats = !!onOpenChat && (!showBots || searching)
  const showSetup = disconnected && empty
  const account = state.a2a?.account
  const accountView = account?.view
  const signedIn = accountView?.state === "signed_in"
  const signInAgain = accountView?.state === "expired"
  const refreshing = peersOnly ? state.a2a?.load === "loading" : state.catalog.load === "loading"
  const failedLists = peersOnly ? [] : view?.bots.filter(bot => !!state.sessionsByBot[bot.id]?.error) ?? []
  const pendingLists = !peersOnly && view?.bots.some(bot => !state.sessionsByBot[bot.id] || state.sessionsByBot[bot.id]?.load === "loading")
  const region = state.region === "cn" ? "China" : "Global"
  const targets = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>(".bot-row, .chat-link") ?? [])
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!event.isComposing && event.keyCode !== 229 && search.current && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !document.querySelector('[aria-modal="true"]')) {
        event.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    document.addEventListener("keydown", focusSearch)
    return () => document.removeEventListener("keydown", focusSearch)
  }, [])
  useEffect(() => {
    setOpenSwipeId(null)
    if (list.current) list.current.scrollTop = 0
  }, [tab, state.search, state.region])
  return (
    <section className="botlist" aria-label="Bots">
      <header className="botlist-head">
        {windowControl}
        <h1>Bots</h1>
        <button type="button" className="icon-btn plain" aria-label="Refresh bots" title="Refresh bots and conversations" disabled={refreshing} onClick={peersOnly ? onRefreshA2a ?? onRetry : onRetry}>
          <Icon name="refresh" />
        </button>
        {onImportA2a && (
          <button type="button" className="icon-btn plain" aria-label="Import agent" title="Import an A2A agent" onClick={onImportA2a}>
            <Icon name={onOpenLocal ? "download" : "scan"} size={20} />
          </button>
        )}
        <button type="button" className="icon-btn add-bot" aria-label="New bot" title={disconnected ? "Connect Qoder to create a bot" : "New bot"}
          disabled={!view && !disconnected} onClick={disconnected ? onAccount : onNewBot}><Icon name="plus" size={21} /></button>
      </header>
      {!showSetup && <div className="botlist-search">
        <Icon name="search" size={17} />
        <input ref={search} type="search" aria-label="Search bots" placeholder={peersOnly ? "Search A2A agents and chats" : "Search bots and chats"} aria-keyshortcuts="Meta+k Control+k"
          value={state.search} onChange={event => onSearch(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === "Escape") { event.preventDefault(); onSearch(""); search.current?.blur() }
            if (event.key === "ArrowDown") { event.preventDefault(); targets()[0]?.focus() }
            if (event.key === "Enter" && !event.repeat) { event.preventDefault(); targets()[0]?.click() }
          }}
        />
        {!searching && onOpenLocal && <kbd aria-hidden="true">⌘K</kbd>}
      </div>}
      {!empty && onTab && <div className="directory-tabs" role="group" aria-label="Show">
        {tabs.map(key => <button type="button" key={key}
          aria-pressed={tab === key} onClick={() => onTab(key)}>
          {key === "bots" ? "Bots" : key === "recent" ? "Recent" : key === "a2a" ? "A2A" : "Waiting"}
          {key === "waiting" && waiting.length > 0 && <span>{waiting.length}</span>}
        </button>)}
      </div>}
      <ul
        className="bot-rows" ref={list} aria-label="Workspace results"
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); search.current?.focus(); return }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
          const buttons = targets()
          const index = buttons.indexOf(event.target as HTMLButtonElement)
          if (index < 0) return
          event.preventDefault()
          if (index === 0 && event.key === "ArrowUp") search.current?.focus()
          else buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus()
        }}
        onPointerDownCapture={event => {
          if (openSwipeId !== null && (event.target as Element).closest("[data-swipe-row]")?.getAttribute("data-swipe-row") !== openSwipeId) setOpenSwipeId(null)
        }}
      >
        {showSetup && <li className="botlist-empty setup">
          <Icon name={onSignIn ? "monitor" : "cloud"} size={34} />
          {onSignIn
            ? signedIn
              ? <><h2>No agents yet</h2><p>{accountView.problem ?? `${accountView.server} has no agent for this account. Create one in Flybots on a computer.`}</p>
                <button type="button" className="qbtn" onClick={onRetry}>Refresh</button></>
              : <><h2>{signInAgain ? "Sign in again" : "Welcome to Flybots"}</h2>
                <p>{account?.error ?? "Scan a sign-in code on your computer to see its agents and chats here."}</p>
                <button type="button" className="qbtn primary" disabled={account?.busy} onClick={onSignIn}>{account?.busy ? "Opening…" : "Sign in to Flybots"}</button></>
            : <><h2>{credentialLabel(state)}</h2>
              <p>{credential.detail ?? "Choose your region and connect to use your cloud bots."}</p></>}
          <button type="button" className={onSignIn ? "qbtn" : "qbtn primary"} onClick={onAccount}>{onSignIn ? "Connect Qoder" : "Choose account"}</button>
          {onImportA2a && <button type="button" className="qbtn" onClick={onImportA2a}>Import an A2A agent</button>}
        </li>}
        {peersOnly && <li className="peer-directory">
          <span>Shared agents</span>
          {onImportA2a && <button type="button" className="qbtn quiet" onClick={onImportA2a}><Icon name="plus" size={15} />Import</button>}
        </li>}
        {!peersOnly && !showSetup && onSignIn && (signInAgain || accountView?.problem || account?.error) && <li className="botlist-note">
          <div className="qnotice warn" role="alert">
            <div className="qnotice-body">{signInAgain ? "Your Flybots sign-in on this device has ended." : account?.error ?? accountView?.problem}</div>
            <button type="button" className="qbtn" disabled={account?.busy || account?.load === "loading"} onClick={signInAgain ? onSignIn : onRetry}>{signInAgain ? "Sign in" : "Retry"}</button>
          </div>
        </li>}
        {!peersOnly && !showSetup && !signedIn && disconnected && <li className="botlist-note">
          <button type="button" className="qbtn" onClick={onAccount}>{credentialLabel(state)} · {region}</button>
        </li>}
        {!peersOnly && !disconnected && state.catalog.error !== undefined && (
          <li className="botlist-note">
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body">{state.catalog.error}</div>
              <button type="button" className="qbtn" onClick={onRetry}>Retry</button>
            </div>
          </li>
        )}
        {!peersOnly && !disconnected && !showSetup && refreshing && !view && (
          <li className="botlist-note" role="status"><span className="spinner" aria-hidden="true" /> Loading your bots…</li>
        )}
        {state.a2a?.error !== undefined && (
          <li className="botlist-note">
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body">{state.a2a.error}</div>
              <button type="button" className="qbtn" disabled={state.a2a.load === "loading"} onClick={onRefreshA2a ?? onRetry}>Retry</button>
            </div>
          </li>
        )}
        {view && empty && !refreshing && !showSetup && (
          <li className="botlist-empty">
            <p>No bots yet. Create one in your {region} account.</p>
            <button type="button" className="qbtn primary" onClick={onNewBot}>Create a bot</button>
          </li>
        )}
        {failedLists.length > 0 && <li className="botlist-note" role="alert">
          Chats for {failedLists.map(bot => bot.name).join(", ")} may be missing. {state.sessionsByBot[failedLists[0]!.id]?.error}
          <button type="button" className="qbtn" onClick={onRetry}>Retry</button>
        </li>}
        {!empty && !(peersOnly && state.a2a?.error) && !(showBots && botRows.length) && !(showChats && results.length) && <li className="botlist-empty" role="status">
          <p>{pendingLists || refreshing ? "Loading chats…" : searching ? "No matches in this view." : failedLists.length ? "No other chats to show."
            : peersOnly ? "Import a Share card to chat with an agent directly."
            : tab === "waiting" ? "No chats are waiting for you." : "Open a bot to start a conversation."}</p>
          {searching && <button type="button" className="qbtn" onClick={() => onSearch("")}>Clear search</button>}
        </li>}
        {showBots && botRows.map(row => {
          const hasDraft = state.sessionsByBot[row.bot.id]?.rows.some(session => hasConversationDraft(state, session.id))
          const rowButton = (
            <button
              type="button" className="bot-row" style={accentStyle(row.bot.accent)}
              data-selected={state.selectedBotId === row.bot.id} aria-current={state.selectedBotId === row.bot.id || undefined}
              onClick={() => onSelect(row.bot.id)}
            >
              <BotTile bot={row.bot} />
              <span className="bot-row-body">
                <span className="bot-row-top">
                  <span className="bot-name">{row.bot.name}</span>
                  {row.a2a && <span className="bot-kind approval-kind">{peerKind(row.a2a)}</span>}
                  {row.latest && row.latest.updatedAt > 0 && <time {...(isoTime(row.latest.updatedAt) !== undefined ? { dateTime: isoTime(row.latest.updatedAt) } : {})}>{relativeTime(row.latest.updatedAt)}</time>}
                </span>
                <span className="bot-row-preview">{!!hasDraft && <strong className="draft-indicator">Draft · </strong>}{row.a2a && row.a2a.state !== "ready"
                  ? peerStatus(row.a2a)
                  : row.latest?.preview || row.bot.description || (row.a2a ? peerStatus(row.a2a) : "No conversations yet")}</span>
              </span>
              {row.a2a && row.a2a.state !== "ready" && <span className="qdot warn" role="img" aria-label="Needs attention" title="Needs attention" />}
              {row.latest?.outcome === "running" && <span className="qdot running" role="img" aria-label="Running" title="Running" />}
              {row.latest?.outcome === "waiting" && <span className="qdot waiting" role="img" aria-label="Waiting for you" title="Waiting for you" />}
            </button>
          )
          return (
            <li key={row.bot.id}>
              {row.a2a?.kind === "a2a" && !row.a2a.pm && onDeleteA2a
                ? (
                  <SwipeDeleteRow
                    botId={row.bot.id} name={row.bot.name} open={openSwipeId === row.bot.id}
                    onOpen={setOpenSwipeId} onDelete={onDeleteA2a}
                  >{rowButton}</SwipeDeleteRow>
                )
                : rowButton}
            </li>
          )
        })}
        {showChats && results.length > 0 && showBots && <li className="directory-label">Conversations</li>}
        {showChats && results.map(row => <li key={JSON.stringify([row.owner.bot.id, row.session.id])}>
          <ChatLink row={row} selected={state.selectedBotId === row.owner.bot.id && state.selectedSessionId === row.session.id} onOpen={onOpenChat} />
        </li>)}
      </ul>
      <footer className="botlist-foot">
        {onOpenPmLinks && <button type="button" className="local-chip" disabled={linksState === "opening"} onClick={() => {
          setLinksState("opening")
          void onOpenPmLinks().then(() => setLinksState("idle"), (error: unknown) =>
            setLinksState({ error: error instanceof PmSelectionError ? error.message
              : "Could not open connection settings. Close any open sheet, unlock your device and try again." }))
        }}>
          <Icon name="inbox" /><span className="account-label">账号与设备</span><Icon name="chevron-right" size={15} />
        </button>}
        {typeof linksState === "object" && <small role="alert">{linksState.error}</small>}
        {onOpenLocal && (
          <button type="button" className="local-chip" onClick={onOpenLocal} aria-label="Local agents" title="Open the complete local VoxLoom app">
            <Icon name="monitor" />
            <span className="account-label">Local agents</span>
            <Icon name="chevron-right" size={15} />
          </button>
        )}
        <button type="button" className="account-chip" onClick={onAccount} aria-label={onSignIn ? "Accounts" : "QCA account"}>
          {onSignIn && accountView && accountView.state !== "signed_out"
            ? <><span className={signInAgain ? "qdot bad" : accountView.problem ? "qdot warn" : "qdot ok"} aria-hidden="true" />
              <span className="account-label">{accountView.username} · {accountView.server}</span></>
            : <><span className={credentialDotClass(state)} aria-hidden="true" />
              <span className="account-label">Qoder · {region} · {credentialLabel(state)}</span></>}
          <Icon name="chevron-right" size={15} />
        </button>
      </footer>
    </section>
  )
}
