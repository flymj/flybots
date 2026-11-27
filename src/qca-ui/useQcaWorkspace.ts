// The shared workspace state: a pure reducer plus the React hook that wires it
// to a QcaGateway. The reducer decides only what the UI owns — selection,
// drafts, search, responsive routing and busy flags — and folds real normalized
// events through the Task 1 projection. It never invents an outcome: `idle`
// alone is not success, and a failed refresh keeps cached content marked stale.
// No DOM API is used here so both platform builds (and the node typecheck)
// share this file; viewport measurement lives in QcaWorkspace.tsx.
import { useCallback, useEffect, useReducer, useRef } from "react"
import type { QcaGateway, QcaUnsubscribe } from "./gateway.ts"
import type {
  QcaBot, QcaBotRow, QcaCatalogView, QcaConversation, QcaCredentialState,
  QcaEvent, QcaNotificationState, QcaRegion, QcaSession,
} from "./model.ts"
import { applyEvent, applyEvents, initProjection, projectBots, projectSession } from "./projection.ts"
import type { QcaProjectionState } from "./projection.ts"

export type QcaLayout = "phone" | "tablet" | "desktop"

/** The exact approved breakpoints: <760 one column, 760–1099 Bots+Chat, >=1100 all three. */
export function layoutOf(width: number): QcaLayout {
  if (width < 760) return "phone"
  if (width < 1100) return "tablet"
  return "desktop"
}

/** Compact recency for rows: now, 5m, 3h, 2d, then a short date. Never "now" for an unknown timestamp. */
export function relativeTime(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0 || at > MAX_DATE_MS) return "—"
  const elapsed = Math.max(0, now - at)
  if (elapsed < 45_000) return "now"
  if (elapsed < 3_600_000) return `${Math.max(1, Math.round(elapsed / 60_000))}m`
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`
  if (elapsed < 7 * 86_400_000) return `${Math.floor(elapsed / 86_400_000)}d`
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** The largest value `new Date()` accepts; anything beyond it is not a timestamp. */
const MAX_DATE_MS = 8_640_000_000_000_000

/** A safe `dateTime` attribute: invalid timestamps render no attribute instead of throwing. */
export function isoTime(at: number): string | undefined {
  if (!Number.isFinite(at) || Math.abs(at) > MAX_DATE_MS) return undefined
  return new Date(at).toISOString()
}

export type LoadState = "loading" | "ready" | "error"

/** One opened conversation: its projection, load health and in-flight actions. */
export type ConversationEntry = {
  load: LoadState
  /** The last read failure. With a projection present the content stays visible, marked stale. */
  error?: string | undefined
  stale: boolean
  projection?: QcaProjectionState | undefined
  /** The last authoritative Session read/response, reconciled with the projection. */
  session?: QcaSession | undefined
  /** The send submission in flight; a retry after an uncertain outcome reuses it. */
  sending?: string | undefined
  /** The exact text the in-flight send submitted; sendOk clears the draft only while it still matches. */
  sentText?: string | undefined
  /** The projection cursor when the in-flight action started; a later cursor means the stream outran the HTTP response. */
  actionCursor?: string | undefined
  /** The tool-use ID whose confirmation is in flight. */
  confirming?: string | undefined
  cancelling?: boolean | undefined
  /** The last send/confirm/cancel failure, shown next to the composer. */
  actionError?: string | undefined
  /** Bumped by Refresh; the hook's load effect re-runs on it. */
  reload: number
}

export type SessionsEntry = { load: LoadState; error?: string | undefined; rows: QcaSession[] }

export type WorkspaceState = {
  width: number
  region: QcaRegion
  credentials: Partial<Record<QcaRegion, QcaCredentialState>>
  credentialBusy?: QcaRegion | undefined
  catalog: { load: LoadState; error?: string | undefined; view?: QcaCatalogView | undefined }
  notifications?: QcaNotificationState | undefined
  notificationBusy: boolean
  search: string
  selectedBotId?: string | undefined
  selectedSessionId?: string | undefined
  sessionsByBot: Record<string, SessionsEntry>
  conversations: Record<string, ConversationEntry>
  drafts: Record<string, string>
  /** The phone's navigation level; tablet and desktop always keep the list. */
  phoneScreen: "bots" | "chat"
  inspectorOpen: boolean
  accountOpen: boolean
  newBot: { open: boolean; busy: boolean; error?: string | undefined }
  creatingSession?: string | undefined
  sessionError?: string | undefined
}

export type WorkspaceAction =
  | { type: "viewport"; width: number }
  | { type: "region"; region: QcaRegion }
  | { type: "credential"; state: QcaCredentialState }
  | { type: "credentialBusy"; region: QcaRegion; busy: boolean }
  | { type: "catalogLoading" }
  | { type: "catalog"; view: QcaCatalogView }
  | { type: "catalogError"; message: string }
  | { type: "notifications"; state: QcaNotificationState }
  | { type: "notificationBusy"; busy: boolean }
  | { type: "search"; value: string }
  | { type: "selectBot"; botId: string }
  | { type: "sessions"; botId: string; rows: QcaSession[] }
  | { type: "sessionsError"; botId: string; message: string }
  | { type: "selectSession"; sessionId: string }
  | { type: "createSessionStarted"; botId: string }
  | { type: "createSessionError"; message: string }
  | { type: "newConversation"; session: QcaSession }
  | { type: "back" }
  | { type: "inspector"; open: boolean }
  | { type: "account"; open: boolean }
  | { type: "newBot"; open: boolean }
  | { type: "newBotStarted" }
  | { type: "newBotError"; message: string }
  | { type: "newBotOk" }
  | { type: "newBotAborted" }
  | { type: "history"; sessionId: string; session: QcaSession; events: QcaEvent[] }
  | { type: "historyError"; sessionId: string; message: string }
  | { type: "refresh"; sessionId: string }
  | { type: "event"; event: QcaEvent }
  | { type: "draft"; sessionId: string; text: string }
  | { type: "sendStarted"; sessionId: string; submission: string; sentText: string }
  | { type: "sendOk"; sessionId: string; session: QcaSession }
  | { type: "sendError"; sessionId: string; message: string }
  | { type: "confirmStarted"; sessionId: string; toolUseId: string }
  | { type: "confirmOk"; sessionId: string; session: QcaSession }
  | { type: "confirmError"; sessionId: string; message: string }
  | { type: "cancelStarted"; sessionId: string }
  | { type: "cancelOk"; sessionId: string; session: QcaSession }
  | { type: "cancelError"; sessionId: string; message: string }

export const initialWorkspace: WorkspaceState = {
  width: 1280,
  region: "global",
  credentials: {},
  catalog: { load: "loading" },
  notificationBusy: false,
  search: "",
  sessionsByBot: {},
  conversations: {},
  drafts: {},
  phoneScreen: "bots",
  inspectorOpen: false,
  accountOpen: false,
  newBot: { open: false, busy: false },
}

/**
 * The initial state at the real viewport width, so a phone never paints a
 * desktop frame first. Pure data: the caller measures, the reducer never does.
 */
export function workspaceInitial(width: number): WorkspaceState {
  return { ...initialWorkspace, width }
}

const freshEntry = (): ConversationEntry => ({ load: "loading", stale: false, reload: 0 })

function patchEntry(state: WorkspaceState, sessionId: string, patch: Partial<ConversationEntry>): WorkspaceState {
  const entry = state.conversations[sessionId] ?? freshEntry()
  return { ...state, conversations: { ...state.conversations, [sessionId]: { ...entry, ...patch } } }
}

/** Replaces (or adds) one Session row under its Bot, keeping the other rows. */
function upsertRow(sessionsByBot: Record<string, SessionsEntry>, session: QcaSession, prepend = false): Record<string, SessionsEntry> {
  const entry = sessionsByBot[session.botId] ?? { load: "ready" as LoadState, rows: [] }
  const exists = entry.rows.some(row => row.id === session.id)
  const rows = exists ? entry.rows.map(row => row.id === session.id ? session : row) : prepend ? [session, ...entry.rows] : [...entry.rows, session]
  return { ...sessionsByBot, [session.botId]: { ...entry, rows } }
}

/** A Session the server still reports as busy: no new turn until it settles. */
function rowBusy(session: QcaSession | undefined): boolean {
  if (!session) return false
  return session.outcome === "running" || session.status === "running" || session.status === "rescheduling" || session.status === "canceling"
}

/** Reconciles the authoritative Session read with its projection; an empty projection never demotes an established outcome. */
function reconcileSession(session: QcaSession, conversation: QcaConversation): QcaSession {
  const view = projectSession(session, conversation)
  const established = session.outcome === "complete" || session.outcome === "failed" || session.outcome === "cancelled" || session.outcome === "waiting"
  return view.outcome === "unknown" && established ? { ...view, outcome: session.outcome } : view
}

/**
 * Reconciles a send/confirm/cancel HTTP response. Once the stream has advanced
 * past the cursor the action started from, the projection is authoritative:
 * a late `running` response never demotes an outcome the events already
 * established (end_turn, cancelled, failed). Before any event arrives the
 * response is the only news, so it is trusted as-is.
 */
function reconcileAction(entry: ConversationEntry, session: QcaSession): QcaSession {
  const projection = entry.projection
  if (!projection || projection.conversation.cursor === entry.actionCursor) return session
  return projectSession(session, projection.conversation)
}

/** The projection cursor an in-flight action starts from. */
function cursorOf(state: WorkspaceState, sessionId: string): string | undefined {
  return state.conversations[sessionId]?.projection?.conversation.cursor
}

function openSession(state: WorkspaceState, sessionId: string): WorkspaceState {
  const next = state.conversations[sessionId] ? state : patchEntry(state, sessionId, {})
  return { ...next, selectedSessionId: sessionId, phoneScreen: "chat", inspectorOpen: false }
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "viewport":
      return state.width === action.width ? state : { ...state, width: action.width }
    case "region":
      if (state.region === action.region) return state
      return {
        ...state, region: action.region, catalog: { load: "loading" }, search: "",
        selectedBotId: undefined, selectedSessionId: undefined, sessionsByBot: {}, conversations: {},
        phoneScreen: "bots", inspectorOpen: false, creatingSession: undefined, sessionError: undefined,
        newBot: { open: false, busy: false },
      }
    case "credential":
      return { ...state, credentials: { ...state.credentials, [action.state.region]: action.state } }
    case "credentialBusy":
      return { ...state, credentialBusy: action.busy ? action.region : state.credentialBusy === action.region ? undefined : state.credentialBusy }
    case "catalogLoading":
      return { ...state, catalog: { ...state.catalog, load: "loading" } }
    case "catalog":
      // A read from another region is a stale response, never the active catalog.
      if (action.view.region !== state.region) return state
      return { ...state, catalog: { load: "ready", view: action.view } }
    case "catalogError":
      // A failed refresh keeps the loaded catalog visible with the failure beside it.
      return { ...state, catalog: { ...state.catalog, load: state.catalog.view ? "ready" : "error", error: action.message } }
    case "notifications":
      return { ...state, notifications: action.state }
    case "notificationBusy":
      return { ...state, notificationBusy: action.busy }
    case "search":
      return { ...state, search: action.value }
    case "selectBot": {
      // Re-clicking the open bot never resets a manually chosen conversation;
      // on phone it only returns to the chat level.
      if (state.selectedBotId === action.botId) return { ...state, phoneScreen: "chat", inspectorOpen: false }
      const held = state.sessionsByBot[action.botId]
      return {
        ...state, selectedBotId: action.botId, selectedSessionId: undefined, phoneScreen: "chat", inspectorOpen: false,
        sessionsByBot: { ...state.sessionsByBot, [action.botId]: { load: "loading", rows: held?.rows ?? [] } },
      }
    }
    case "sessions": {
      let rows = action.rows
      // A read that raced a local creation must not drop the open conversation.
      const held = state.sessionsByBot[action.botId]
      if (held && state.selectedSessionId !== undefined && !rows.some(row => row.id === state.selectedSessionId)) {
        const open = held.rows.find(row => row.id === state.selectedSessionId)
        if (open) rows = [...rows, open]
      }
      const next = { ...state, sessionsByBot: { ...state.sessionsByBot, [action.botId]: { load: "ready" as LoadState, rows } } }
      if (state.selectedBotId !== action.botId || state.selectedSessionId !== undefined || rows.length === 0) return next
      let latest = rows[0]!
      for (const row of rows) if (row.updatedAt > latest.updatedAt) latest = row
      return openSession(next, latest.id)
    }
    case "sessionsError": {
      const held = state.sessionsByBot[action.botId]
      return { ...state, sessionsByBot: { ...state.sessionsByBot, [action.botId]: { load: held?.rows.length ? "ready" : "error", error: action.message, rows: held?.rows ?? [] } } }
    }
    case "selectSession":
      return openSession(state, action.sessionId)
    case "createSessionStarted":
      return { ...state, creatingSession: action.botId, sessionError: undefined }
    case "createSessionError":
      return { ...state, creatingSession: undefined, sessionError: action.message }
    case "newConversation": {
      const next = { ...state, sessionsByBot: upsertRow(state.sessionsByBot, action.session, true), creatingSession: undefined, sessionError: undefined }
      return openSession(next, action.session.id)
    }
    case "back":
      if (state.inspectorOpen) return { ...state, inspectorOpen: false }
      if (state.accountOpen) return { ...state, accountOpen: false }
      if (state.newBot.open) return { ...state, newBot: { open: false, busy: state.newBot.busy } }
      return { ...state, phoneScreen: "bots" }
    case "inspector":
      return { ...state, inspectorOpen: action.open }
    case "account":
      return { ...state, accountOpen: action.open }
    case "newBot":
      // Closing never cancels an in-flight create: busy survives so reopening
      // the dialog cannot start a second one.
      return { ...state, newBot: action.open ? { open: true, busy: state.newBot.busy } : { open: false, busy: state.newBot.busy } }
    case "newBotStarted":
      return { ...state, newBot: { open: true, busy: true } }
    case "newBotError":
      // A late failure never reopens a dialog the user closed or a region switch dismissed.
      return { ...state, newBot: state.newBot.open ? { open: true, busy: false, error: action.message } : { open: false, busy: false } }
    case "newBotOk":
      return { ...state, newBot: { open: false, busy: false } }
    case "newBotAborted":
      return { ...state, newBot: { open: false, busy: false } }
    case "history": {
      const projection = applyEvents(initProjection(action.session), action.events)
      return patchEntry(state, action.sessionId, {
        load: "ready", stale: false, error: undefined, projection,
        session: reconcileSession(action.session, projection.conversation),
      })
    }
    case "historyError": {
      const entry = state.conversations[action.sessionId]
      if (entry?.projection) {
        // Cached content stays visible, explicitly stale, until a refresh reconciles.
        return patchEntry(state, action.sessionId, { stale: true, error: action.message })
      }
      return patchEntry(state, action.sessionId, { load: "error", error: action.message })
    }
    case "refresh": {
      const entry = state.conversations[action.sessionId]
      if (!entry) return state
      return patchEntry(state, action.sessionId, { load: "loading", reload: entry.reload + 1 })
    }
    case "event": {
      const entry = state.conversations[action.event.sessionId]
      if (!entry?.projection || !entry.session) return state // nothing loaded: an event establishes nothing
      const projection = applyEvent(entry.projection, action.event)
      if (projection === entry.projection) return state
      const session = reconcileSession(entry.session, projection.conversation)
      const next = patchEntry(state, action.event.sessionId, { projection, session })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "draft":
      return { ...state, drafts: { ...state.drafts, [action.sessionId]: action.text } }
    case "sendStarted":
      return patchEntry(state, action.sessionId, {
        sending: action.submission, sentText: action.sentText, actionCursor: cursorOf(state, action.sessionId), actionError: undefined,
      })
    case "sendOk": {
      const entry = state.conversations[action.sessionId]
      const session = entry ? reconcileAction(entry, action.session) : action.session
      const next = patchEntry(state, action.sessionId, { sending: undefined, sentText: undefined, session })
      // Clear the draft only while it is still exactly what was sent; a thought
      // typed after pressing Send belongs to the next turn.
      const draft = next.drafts[action.sessionId] ?? ""
      const drafts = entry?.sentText !== undefined && draft.trim() === entry.sentText
        ? { ...next.drafts, [action.sessionId]: "" }
        : next.drafts
      return { ...next, drafts, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "sendError":
      return patchEntry(state, action.sessionId, { sending: undefined, sentText: undefined, actionError: action.message })
    case "confirmStarted":
      return patchEntry(state, action.sessionId, { confirming: action.toolUseId, actionCursor: cursorOf(state, action.sessionId), actionError: undefined })
    case "confirmOk": {
      const entry = state.conversations[action.sessionId]
      const session = entry ? reconcileAction(entry, action.session) : action.session
      const next = patchEntry(state, action.sessionId, { confirming: undefined, session })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "confirmError":
      return patchEntry(state, action.sessionId, { confirming: undefined, actionError: action.message })
    case "cancelStarted":
      return patchEntry(state, action.sessionId, { cancelling: true, actionCursor: cursorOf(state, action.sessionId), actionError: undefined })
    case "cancelOk": {
      const entry = state.conversations[action.sessionId]
      const session = entry ? reconcileAction(entry, action.session) : action.session
      const next = patchEntry(state, action.sessionId, { cancelling: undefined, session })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "cancelError":
      return patchEntry(state, action.sessionId, { cancelling: undefined, actionError: action.message })
    default:
      return state
  }
}

/** Home rows: recency order from the projection, filtered locally by the search box. */
export function visibleBotRows(state: WorkspaceState): QcaBotRow[] {
  const view = state.catalog.view
  if (!view) return []
  const sessions: QcaSession[] = []
  for (const entry of Object.values(state.sessionsByBot)) sessions.push(...entry.rows)
  const rows = projectBots(view.bots, sessions)
  const query = state.search.trim().toLowerCase()
  if (query === "") return rows
  return rows.filter(row =>
    row.bot.name.toLowerCase().includes(query)
    || row.bot.description.toLowerCase().includes(query)
    || (row.latest !== undefined && `${row.latest.title} ${row.latest.preview}`.toLowerCase().includes(query)))
}

/**
 * Whether a new turn may be sent: the conversation is loaded and reconciled, no
 * action is in flight, the server does not report a busy turn, and the projected
 * outcome allows it. A brand-new idle session with no events may start its first
 * turn; an `unknown` outcome over real content asks for a refresh instead.
 */
export function canSend(state: WorkspaceState, sessionId: string): boolean {
  const entry = state.conversations[sessionId]
  if (!entry || entry.load !== "ready" || entry.stale || entry.sending !== undefined || entry.confirming !== undefined || entry.cancelling === true) return false
  const projection = entry.projection
  if (!projection) return false
  if (rowBusy(entry.session)) return false
  const conversation = projection.conversation
  if (conversation.pendingTool) return false
  switch (conversation.outcome) {
    case "running":
    case "waiting":
    case "unavailable":
      return false
    case "unknown":
      return conversation.status === "idle" && conversation.messages.length === 0
    default:
      return true
  }
}

// ---------------------------------------------------------------- the hook

const messageOf = (error: unknown): string => error instanceof Error && error.message ? error.message : "The request failed. Try again."
/** The client idempotency key: matches the IPC submission pattern on both platforms. */
const newSubmission = (): string => crypto.randomUUID()
const MAX_HISTORY_PAGES = 100

export type WorkspaceApi = {
  state: WorkspaceState
  dispatch: (action: WorkspaceAction) => void
  refreshCatalog: () => void
  reloadSessions: (botId: string) => void
  send: (sessionId: string) => void
  confirm: (sessionId: string, toolUseId: string, decision: "allow" | "deny") => void
  cancel: (sessionId: string) => void
  createSession: (botId: string) => void
  createBot: (input: { name: string; purpose: string; identityId: string; environmentId: string }) => void
  connect: (region: QcaRegion) => void
  disconnect: (region: QcaRegion) => void
  /** Re-reads credential health after the secure-input window closes; reloads the catalog once connected. */
  reloadCredentials: () => void
  registerNotifications: () => void
  unregisterNotifications: () => void
}

/**
 * Wires the reducer to one gateway. Selecting a session reads its full history
 * and then attaches the stream at the durable cursor; switching or unmounting
 * always detaches. Reconnect recovery belongs to the gateway — the sink here
 * only forwards normalized events. `initialWidth` seeds the first frame at the
 * real viewport so a phone never paints desktop first; measuring stays outside
 * the reducer.
 */
export function useQcaWorkspace(gateway: QcaGateway, initialWidth: number = initialWorkspace.width): WorkspaceApi {
  const [state, rawDispatch] = useReducer(workspaceReducer, initialWidth, workspaceInitial)
  const stateRef = useRef(state)
  stateRef.current = state
  // Every region switch invalidates in-flight reads from the previous region:
  // a late catalog/sessions/action response must never land in the new one.
  const generationRef = useRef(0)
  const dispatch = useCallback((action: WorkspaceAction) => {
    if (action.type === "region" && action.region !== stateRef.current.region) generationRef.current += 1
    // Advance the mirror synchronously: a gateway response can resolve before
    // React re-renders, and async guards must still see the dispatches already
    // made. The reducer is pure, so the mirror equals the next rendered state.
    stateRef.current = workspaceReducer(stateRef.current, action)
    rawDispatch(action)
  }, [])
  const current = (generation: number): boolean => generation === generationRef.current
  // Uncertain retries reuse the same body and key; a changed body gets a new key.
  const keysRef = useRef(new Map<string, { body: string; submission: string }>())
  const submissionFor = (kind: string, body: string): string => {
    const held = keysRef.current.get(kind)
    if (held && held.body === body) return held.submission
    const submission = newSubmission()
    keysRef.current.set(kind, { body, submission })
    return submission
  }

  const loadSessions = useCallback((botId: string) => {
    const generation = generationRef.current
    void gateway.sessions({ botId }).then(
      rows => { if (current(generation)) dispatch({ type: "sessions", botId, rows }) },
      error => { if (current(generation)) dispatch({ type: "sessionsError", botId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const refreshCatalog = useCallback(() => {
    const generation = generationRef.current
    const region = stateRef.current.region
    dispatch({ type: "catalogLoading" })
    void gateway.catalog({ region }).then(
      view => {
        if (!current(generation)) return
        dispatch({ type: "catalog", view })
        for (const bot of view.bots) loadSessions(bot.id)
      },
      error => { if (current(generation)) dispatch({ type: "catalogError", message: messageOf(error) }) },
    )
  }, [gateway, loadSessions, dispatch])

  // Credential health, notification health and the catalog, per active region.
  useEffect(() => {
    let live = true
    const region = state.region
    void gateway.credentialState({ region }).then(
      credential => { if (live) dispatch({ type: "credential", state: credential }) },
      () => { if (live) dispatch({ type: "credential", state: { region, state: "unavailable", detail: "Flybots could not read the Qoder credential state." } }) },
    )
    void gateway.notificationState().then(
      notifications => { if (live) dispatch({ type: "notifications", state: notifications }) },
      () => { if (live) dispatch({ type: "notifications", state: { state: "unavailable" } }) },
    )
    refreshCatalog()
    return () => { live = false }
  }, [gateway, state.region, refreshCatalog])

  // Selecting a bot refreshes its conversations.
  const selectedBotId = state.selectedBotId
  useEffect(() => {
    if (selectedBotId !== undefined) loadSessions(selectedBotId)
  }, [gateway, selectedBotId, loadSessions])

  // The open conversation: full history, then the stream at the durable cursor.
  const selectedSessionId = state.selectedSessionId
  const reload = selectedSessionId !== undefined ? state.conversations[selectedSessionId]?.reload ?? 0 : 0
  useEffect(() => {
    if (selectedSessionId === undefined) return
    const sessionId = selectedSessionId
    let live = true
    let unsubscribe: QcaUnsubscribe | undefined
    void (async () => {
      try {
        const session = await gateway.session({ sessionId })
        const events: QcaEvent[] = []
        let after: string | undefined
        for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
          const history = await gateway.history({ sessionId, ...(after !== undefined ? { after } : {}) })
          events.push(...history.events)
          if (!history.hasMore || history.lastEventId === undefined) { after = history.lastEventId ?? after; break }
          after = history.lastEventId
        }
        if (!live) return
        dispatch({ type: "history", sessionId, session, events })
        unsubscribe = gateway.attach(sessionId, after, event => { if (live) dispatch({ type: "event", event }) })
        if (after === undefined) {
          // A tail stream starts at "now": one more history read closes the startup gap.
          const gap = await gateway.history({ sessionId })
          if (live) for (const event of gap.events) dispatch({ type: "event", event })
        }
      } catch (error) {
        if (live) dispatch({ type: "historyError", sessionId, message: messageOf(error) })
      }
    })()
    return () => { live = false; unsubscribe?.() }
  }, [gateway, selectedSessionId, reload])

  const send = useCallback((sessionId: string) => {
    const snapshot = stateRef.current
    const text = (snapshot.drafts[sessionId] ?? "").trim()
    if (text === "" || !canSend(snapshot, sessionId)) return
    const generation = generationRef.current
    const submission = submissionFor(`send:${sessionId}`, text)
    dispatch({ type: "sendStarted", sessionId, submission, sentText: text })
    void gateway.send({ sessionId, text, submission }).then(
      session => { keysRef.current.delete(`send:${sessionId}`); if (current(generation)) dispatch({ type: "sendOk", sessionId, session }) },
      error => { if (current(generation)) dispatch({ type: "sendError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const confirm = useCallback((sessionId: string, toolUseId: string, decision: "allow" | "deny") => {
    const snapshot = stateRef.current
    const entry = snapshot.conversations[sessionId]
    if (entry?.confirming !== undefined) return
    // A blocked custom tool needs its own client integration; a confirmation
    // here would pretend to resolve something this client cannot run.
    const pending = entry?.projection?.conversation.pendingTool
    if (pending?.toolUseId === toolUseId && (pending.kind === "custom" || pending.status === "blocked")) return
    const generation = generationRef.current
    const kind = `confirm:${sessionId}:${toolUseId}`
    const submission = submissionFor(kind, decision)
    dispatch({ type: "confirmStarted", sessionId, toolUseId })
    void gateway.confirm({ sessionId, toolUseId, decision, submission }).then(
      session => { keysRef.current.delete(kind); if (current(generation)) dispatch({ type: "confirmOk", sessionId, session }) },
      error => { if (current(generation)) dispatch({ type: "confirmError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const cancel = useCallback((sessionId: string) => {
    if (stateRef.current.conversations[sessionId]?.cancelling === true) return
    const generation = generationRef.current
    const submission = submissionFor(`cancel:${sessionId}`, "cancel")
    dispatch({ type: "cancelStarted", sessionId })
    void gateway.cancel({ sessionId, submission }).then(
      session => { keysRef.current.delete(`cancel:${sessionId}`); if (current(generation)) dispatch({ type: "cancelOk", sessionId, session }) },
      error => { if (current(generation)) dispatch({ type: "cancelError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const createSession = useCallback((botId: string) => {
    if (stateRef.current.creatingSession !== undefined) return
    const generation = generationRef.current
    dispatch({ type: "createSessionStarted", botId })
    const submission = submissionFor(`session:${botId}`, "new")
    void gateway.createSession({ botId, submission }).then(
      session => { keysRef.current.delete(`session:${botId}`); if (current(generation)) dispatch({ type: "newConversation", session }) },
      error => { if (current(generation)) dispatch({ type: "createSessionError", message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  // One create at a time, even across a close/reopen of the dialog: the busy
  // flag in the reducer can be dismissed, this ref cannot.
  const creatingBotRef = useRef(false)
  const createBot = useCallback((input: { name: string; purpose: string; identityId: string; environmentId: string }) => {
    if (creatingBotRef.current || stateRef.current.newBot.busy) return
    creatingBotRef.current = true
    const generation = generationRef.current
    const region = stateRef.current.region
    dispatch({ type: "newBotStarted" })
    const submission = submissionFor(`bot:${region}`, `${input.name}\n${input.purpose}\n${input.identityId}\n${input.environmentId}`)
    // The create may outlive the dialog or the region: once either is gone,
    // nothing below may reopen the dialog or steer navigation.
    const live = (): boolean => current(generation) && stateRef.current.region === region
    let settled = false
    void (async () => {
      try {
        const bot = await gateway.createBot({ region, ...input, submission })
        keysRef.current.delete(`bot:${region}`)
        if (!live()) return
        // Open the first conversation only after the created Bot reads back.
        const view = await gateway.catalog({ region })
        if (!live()) return
        dispatch({ type: "catalog", view })
        if (!view.bots.some((held: QcaBot) => held.id === bot.id)) throw new Error("Qoder created the bot but has not listed it yet. Close this and refresh Bots.")
        if (!stateRef.current.newBot.open) return
        settled = true
        dispatch({ type: "newBotOk" })
        dispatch({ type: "selectBot", botId: bot.id })
        // The selection effect loads the Bot's sessions; the created row is
        // upserted by newConversation, so no second read can race it away.
        const session = await gateway.createSession({ botId: bot.id, submission: newSubmission() })
        if (!live() || stateRef.current.selectedBotId !== bot.id) return
        dispatch({ type: "newConversation", session })
      } catch (error) {
        settled = true
        if (current(generation)) dispatch({ type: "newBotError", message: messageOf(error) })
      } finally {
        creatingBotRef.current = false
        if (!settled) dispatch({ type: "newBotAborted" })
      }
    })()
  }, [gateway, dispatch])

  const connect = useCallback((region: QcaRegion) => {
    dispatch({ type: "credentialBusy", region, busy: true })
    void gateway.connect({ region }).then(
      credential => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: credential })
        if (credential.state === "connected" && stateRef.current.region === region) refreshCatalog()
      },
      error => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: { region, state: "unavailable", detail: messageOf(error) } })
      },
    )
  }, [gateway, refreshCatalog])

  const disconnect = useCallback((region: QcaRegion) => {
    dispatch({ type: "credentialBusy", region, busy: true })
    void gateway.disconnect({ region }).then(
      credential => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: credential })
        if (stateRef.current.region === region) refreshCatalog()
      },
      error => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: { region, state: "unavailable", detail: messageOf(error) } })
      },
    )
  }, [gateway, refreshCatalog])

  const registerNotifications = useCallback(() => {
    dispatch({ type: "notificationBusy", busy: true })
    void gateway.registerNotifications().then(
      notifications => { dispatch({ type: "notificationBusy", busy: false }); dispatch({ type: "notifications", state: notifications }) },
      error => { dispatch({ type: "notificationBusy", busy: false }); dispatch({ type: "notifications", state: { state: "failed", detail: messageOf(error) } }) },
    )
  }, [gateway])

  const unregisterNotifications = useCallback(() => {
    dispatch({ type: "notificationBusy", busy: true })
    void gateway.unregisterNotifications().then(
      notifications => { dispatch({ type: "notificationBusy", busy: false }); dispatch({ type: "notifications", state: notifications }) },
      error => { dispatch({ type: "notificationBusy", busy: false }); dispatch({ type: "notifications", state: { state: "failed", detail: messageOf(error) } }) },
    )
  }, [gateway])

  // The secure-input window closed (a Qoder token may have just been stored): re-read credential health
  // and, once connected, reload the catalog. The PAT itself never crosses this boundary.
  const reloadCredentials = useCallback(() => {
    const region = stateRef.current.region
    void gateway.credentialState({ region }).then(
      credential => {
        dispatch({ type: "credential", state: credential })
        if (credential.state === "connected") refreshCatalog()
      },
      () => { dispatch({ type: "credential", state: { region, state: "unavailable", detail: "Flybots could not read the Qoder credential state." } }) },
    )
  }, [gateway, dispatch, refreshCatalog])

  return { state, dispatch, refreshCatalog, reloadSessions: loadSessions, send, confirm, cancel, createSession, createBot, connect, disconnect, registerNotifications, unregisterNotifications, reloadCredentials }
}