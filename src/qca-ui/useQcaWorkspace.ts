// The shared workspace state: a pure reducer plus the React hook that wires it
// to a QcaGateway. The reducer decides only what the UI owns — selection,
// drafts, search, responsive routing and busy flags — and folds real normalized
// events through the Task 1 projection. It never invents an outcome: `idle`
// alone is not success, and a failed refresh keeps cached content marked stale.
// No DOM API is used here so both platform builds (and the node typecheck)
// share this file; viewport measurement lives in QcaWorkspace.tsx.
import type { AgentSessionModelOverride } from "../shared/agent-settings.ts"
import { useCallback, useEffect, useReducer, useRef } from "react"
import type { QcaEnvironmentDraft, QcaEnvironmentView } from "../shared/qca-environment.ts"
import type { QcaAttachment, QcaGateway, QcaUnsubscribe } from "./gateway.ts"
import type {
  QcaBotCreate, QcaBotRow, QcaCatalogView, QcaConversation, QcaCredentialState,
  QcaEvent, QcaNotificationState, QcaRegion, QcaSession,
} from "./model.ts"
import { applyAcceptedMessage, applyEvent, applyHistory, initProjection, projectBots, projectSession } from "./projection.ts"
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
  /** A successful create receipt did not confirm the requested model override. */
  unconfirmedModelOverride?: AgentSessionModelOverride | undefined
  updatingModel?: boolean | undefined
  modelRevision?: number | undefined
  /** The send submission in flight; a retry after an uncertain outcome reuses it. */
  sending?: string | undefined
  /** The exact text the in-flight send submitted; sendOk clears the draft only while it still matches. */
  sentText?: string | undefined
  /** Confirmed send receipts waiting for their canonical stream/history event. */
  acceptedMessages?: readonly QcaEvent[] | undefined
  sentAttachmentIds?: string[] | undefined
  attachments?: QcaAttachment[] | undefined
  pickingAttachment?: boolean | undefined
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

type SessionCreation = { status: "pending"; navigation: number | undefined } | { status: "failed"; message: string; modelOverride?: AgentSessionModelOverride | undefined }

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
  newBot: { open: boolean; busy: boolean; error?: string | undefined; navigation?: number | undefined }
  sessionCreations: Record<string, SessionCreation | undefined>
  navigation: number
  /** A creation completed after this navigation chose to stay in a different conversation. */
  skipDefaultSession?: string | undefined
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
  | { type: "sessions"; botId: string; rows: QcaSession[]; createdDuringRead?: ReadonlySet<string> }
  | { type: "sessionsError"; botId: string; message: string }
  | { type: "selectSession"; sessionId: string }
  | { type: "createSessionStarted"; botId: string }
  | { type: "createSessionError"; botId: string; message: string; modelOverride?: AgentSessionModelOverride | undefined }
  | { type: "newConversation"; session: QcaSession; modelOverride?: AgentSessionModelOverride }
  | { type: "back" }
  | { type: "inspector"; open: boolean }
  | { type: "account"; open: boolean }
  | { type: "newBot"; open: boolean }
  | { type: "newBotStarted" }
  | { type: "newBotError"; message: string }
  | { type: "newBotOk"; botId: string }
  | { type: "newBotAborted" }
  | { type: "history"; sessionId: string; session: QcaSession; events: QcaEvent[]; modelRevision?: number | undefined }
  | { type: "historyError"; sessionId: string; message: string }
  | { type: "refresh"; sessionId: string }
  | { type: "event"; event: QcaEvent }
  | { type: "draft"; sessionId: string; text: string }
  | { type: "pickAttachmentStarted"; sessionId: string }
  | { type: "pickAttachmentFinished"; sessionId: string; attachment?: QcaAttachment | undefined; error?: string | undefined }
  | { type: "attachmentRemoved"; sessionId: string; id: string }
  | { type: "attachmentsCleared"; sessionId: string }
  | { type: "composerError"; sessionId: string; error?: string }
  | { type: "sendStarted"; sessionId: string; submission: string; sentText: string; sentAttachmentIds?: string[] }
  | { type: "sendOk"; sessionId: string; session: QcaSession; acceptedMessage?: QcaEvent | undefined; reloadAfterSend?: true | undefined }
  | { type: "sendError"; sessionId: string; message: string }
  | { type: "confirmStarted"; sessionId: string; toolUseId: string }
  | { type: "confirmOk"; sessionId: string; session: QcaSession }
  | { type: "confirmError"; sessionId: string; message: string }
  | { type: "cancelStarted"; sessionId: string }
  | { type: "cancelOk"; sessionId: string; session: QcaSession }
  | { type: "cancelError"; sessionId: string; message: string }
  | { type: "updateSessionModelStarted"; sessionId: string }
  | { type: "updateSessionModelOk"; sessionId: string; session: QcaSession }
  | { type: "updateSessionModelError"; sessionId: string }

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
  sessionCreations: {},
  navigation: 0,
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

/** Only explicit navigation invalidates where a pending creation may open. */
function navigate(state: WorkspaceState): WorkspaceState {
  return { ...state, navigation: state.navigation + 1, skipDefaultSession: undefined }
}

function chooseBot(state: WorkspaceState, botId: string): WorkspaceState {
  const next = navigate(state)
  // Re-clicking the open bot returns to chat without resetting its conversation.
  if (state.selectedBotId === botId) {
    return selectDefaultSession({ ...next, phoneScreen: "chat", inspectorOpen: false }, botId)
  }
  const held = state.sessionsByBot[botId]
  return {
    ...next, selectedBotId: botId, selectedSessionId: undefined, phoneScreen: "chat", inspectorOpen: false,
    sessionsByBot: { ...state.sessionsByBot, [botId]: { ...held, load: "loading", rows: held?.rows ?? [] } },
  }
}

export function latestSessionOf(rows: readonly QcaSession[], omittedId?: string): QcaSession | undefined {
  let latest: QcaSession | undefined
  for (const row of rows) {
    if (row.id !== omittedId && (latest === undefined || row.updatedAt > latest.updatedAt)) latest = row
  }
  return latest
}

function selectDefaultSession(state: WorkspaceState, botId: string): WorkspaceState {
  if (state.selectedBotId !== botId || state.selectedSessionId !== undefined || state.phoneScreen !== "chat") return state
  // A list may already see the newly created row before its create reply.
  if (state.sessionCreations[botId]?.status === "pending") return state
  const latest = latestSessionOf(state.sessionsByBot[botId]?.rows ?? [], state.skipDefaultSession)
  return latest === undefined ? state : openSession(state, latest.id)
}

function startSessionCreation(state: WorkspaceState, botId: string, shouldOpen: boolean): WorkspaceState {
  return {
    ...state,
    sessionCreations: {
      ...state.sessionCreations,
      [botId]: { status: "pending", navigation: shouldOpen ? state.navigation : undefined },
    },
  }
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "viewport":
      return state.width === action.width ? state : { ...state, width: action.width }
    case "region":
      if (state.region === action.region) return state
      return {
        ...navigate(state), region: action.region, catalog: { load: "loading" }, search: "",
        selectedBotId: undefined, selectedSessionId: undefined, sessionsByBot: {}, conversations: {},
        phoneScreen: "bots", inspectorOpen: false, sessionCreations: {},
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
    case "selectBot":
      return chooseBot(state, action.botId)
    case "sessions": {
      const held = state.sessionsByBot[action.botId]
      const listed = new Set(action.rows.map(row => row.id))
      // This read may predate a local creation. Retain its receipt for this read
      // only; a later list can authoritatively add or remove the row.
      const retained = held?.rows.filter(row => !listed.has(row.id)
        && (action.createdDuringRead?.has(row.id) || row.id === state.selectedSessionId)) ?? []
      const rows = [...action.rows, ...retained]
      return selectDefaultSession({ ...state, sessionsByBot: { ...state.sessionsByBot, [action.botId]: { load: "ready", rows } } }, action.botId)
    }
    case "sessionsError": {
      const held = state.sessionsByBot[action.botId]
      return { ...state, sessionsByBot: { ...state.sessionsByBot, [action.botId]: { ...held, load: held?.rows.length ? "ready" : "error", error: action.message, rows: held?.rows ?? [] } } }
    }
    case "selectSession":
      return openSession(navigate(state), action.sessionId)
    case "createSessionStarted":
      return startSessionCreation(state, action.botId, state.selectedBotId === action.botId && state.phoneScreen === "chat")
    case "createSessionError":
      if (state.sessionCreations[action.botId]?.status !== "pending") return state
      return selectDefaultSession({ ...state, sessionCreations: { ...state.sessionCreations, [action.botId]: { status: "failed", message: action.message, modelOverride: action.modelOverride } } }, action.botId)
    case "newConversation": {
      const botId = action.session.botId
      const creation = state.sessionCreations[botId]
      if (creation?.status !== "pending") return state
      const requested = action.modelOverride
      const reported = action.session.modelOverride
      const unresolved = requested !== undefined && (reported?.model !== requested.model
        || (requested.effort !== undefined && reported.effort !== requested.effort))
      const next = {
        ...(unresolved ? patchEntry(state, action.session.id, { unconfirmedModelOverride: requested }) : state),
        sessionsByBot: upsertRow(state.sessionsByBot, action.session, true),
        sessionCreations: { ...state.sessionCreations, [botId]: undefined },
      }
      if (state.selectedBotId !== botId) return next
      if (creation.navigation !== state.navigation) return selectDefaultSession({ ...next, skipDefaultSession: action.session.id }, botId)
      return openSession(next, action.session.id)
    }
    case "back":
      if (state.inspectorOpen) return { ...state, inspectorOpen: false }
      if (state.accountOpen) return { ...state, accountOpen: false }
      if (state.newBot.open) return { ...navigate(state), newBot: { ...state.newBot, open: false, error: undefined } }
      return { ...navigate(state), phoneScreen: "bots" }
    case "inspector":
      return { ...state, inspectorOpen: action.open }
    case "account":
      return { ...state, accountOpen: action.open }
    case "newBot":
      // Closing never cancels an in-flight create: busy survives so reopening
      // the dialog cannot start a second one.
      return { ...navigate(state), newBot: { ...state.newBot, open: action.open, error: undefined } }
    case "newBotStarted":
      return { ...state, newBot: { open: true, busy: true, navigation: state.navigation } }
    case "newBotError":
      return {
        ...state, newBot: {
          open: state.newBot.open, busy: false,
          error: state.newBot.open && state.newBot.navigation === state.navigation ? action.message : undefined,
        },
      }
    case "newBotOk": {
      const next = { ...state, newBot: { open: false, busy: false } }
      if (!state.newBot.open || state.newBot.navigation !== state.navigation) return state
      return startSessionCreation(chooseBot(next, action.botId), action.botId, true)
    }
    case "newBotAborted":
      return { ...state, newBot: { open: state.newBot.open && state.newBot.navigation !== state.navigation, busy: false } }
    case "history": {
      const entry = state.conversations[action.sessionId]
      const history = applyHistory(initProjection(action.session), action.events, entry?.projection)
      const acceptedMessages = entry?.acceptedMessages?.filter(message => !history.applied.has(message.id))
      const projection = acceptedMessages?.reduce(applyAcceptedMessage, history) ?? history
      let session = reconcileSession(action.session, projection.conversation)
      if (entry?.session && acceptedMessages?.some(message => (action.events.at(-1)?.at ?? 0) < message.at)) {
        // This history ended before the acknowledged send. Keep its saved turn status.
        session = { ...session, status: entry.session.status, outcome: entry.session.outcome }
      }
      if (entry?.session && entry.modelRevision !== action.modelRevision) {
        // A history read started before a newer model receipt reached this session.
        delete session.modelOverride
        if (entry.session.modelOverride !== undefined) session.modelOverride = entry.session.modelOverride
      }
      return patchEntry(state, action.sessionId, {
        load: "ready", stale: false, error: undefined, projection, acceptedMessages,
        session,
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
      const acceptedMessages = entry.acceptedMessages?.filter(message => message.id !== action.event.id)
      const next = patchEntry(state, action.event.sessionId, { projection, session, acceptedMessages })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "draft":
      return { ...state, drafts: { ...state.drafts, [action.sessionId]: action.text } }
    case "pickAttachmentStarted":
      return patchEntry(state, action.sessionId, { pickingAttachment: true, actionError: undefined })
    case "pickAttachmentFinished": {
      const attachments = state.conversations[action.sessionId]?.attachments ?? []
      return patchEntry(state, action.sessionId, {
        pickingAttachment: false, actionError: action.error,
        ...(action.attachment && { attachments: [...attachments, action.attachment] }),
      })
    }
    case "attachmentRemoved": {
      const attachments = state.conversations[action.sessionId]?.attachments
      return patchEntry(state, action.sessionId, { attachments: attachments?.filter(file => file.id !== action.id) })
    }
    case "attachmentsCleared":
      return patchEntry(state, action.sessionId, { attachments: [] })
    case "composerError":
      return patchEntry(state, action.sessionId, { actionError: action.error })
    case "sendStarted":
      return patchEntry(state, action.sessionId, {
        sending: action.submission, sentText: action.sentText, sentAttachmentIds: action.sentAttachmentIds,
        actionCursor: cursorOf(state, action.sessionId), actionError: undefined,
      })
    case "sendOk": {
      const entry = state.conversations[action.sessionId]
      let session = entry ? reconcileAction(entry, action.session) : action.session
      let projection = entry?.projection
      let acceptedMessages = entry?.acceptedMessages
      if (projection && action.acceptedMessage) {
        const accepted = applyAcceptedMessage(projection, action.acceptedMessage)
        if (accepted !== projection) {
          projection = accepted
          if (!accepted.applied.has(action.acceptedMessage.id)) acceptedMessages = [...(acceptedMessages ?? []), action.acceptedMessage]
          session = { ...session, preview: projection.conversation.preview || session.preview }
        }
      }
      const attachments = entry?.attachments?.filter(file => !entry.sentAttachmentIds?.includes(file.id))
      const next = patchEntry(state, action.sessionId, {
        sending: undefined, sentText: undefined, sentAttachmentIds: undefined, attachments, session, projection, acceptedMessages,
        ...(action.reloadAfterSend && { load: "loading", reload: (entry?.reload ?? 0) + 1 }),
      })
      // Clear the draft only while it is still exactly what was sent; a thought
      // typed after pressing Send belongs to the next turn.
      const draft = next.drafts[action.sessionId] ?? ""
      const drafts = entry?.sentText !== undefined && draft.trim() === entry.sentText
        ? { ...next.drafts, [action.sessionId]: "" }
        : next.drafts
      return { ...next, drafts, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "sendError":
      return patchEntry(state, action.sessionId, { sending: undefined, sentText: undefined, sentAttachmentIds: undefined, actionError: action.message })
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
    case "updateSessionModelStarted":
      return patchEntry(state, action.sessionId, { updatingModel: true, actionCursor: cursorOf(state, action.sessionId) })
    case "updateSessionModelOk": {
      const entry = state.conversations[action.sessionId]
      const session = entry ? reconcileAction(entry, action.session) : action.session
      const next = patchEntry(state, action.sessionId, {
        updatingModel: undefined, unconfirmedModelOverride: undefined, session,
        modelRevision: (entry?.modelRevision ?? 0) + 1,
      })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "updateSessionModelError":
      return patchEntry(state, action.sessionId, { updatingModel: undefined })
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
  if (!entry || entry.load !== "ready" || entry.stale || entry.updatingModel || entry.sending !== undefined || entry.confirming !== undefined || entry.cancelling === true) return false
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
  pickAttachment?: (sessionId: string, source: "photos" | "files") => void
  removeAttachment?: (sessionId: string, id: string) => void
  confirm: (sessionId: string, toolUseId: string, decision: "allow" | "deny") => void
  cancel: (sessionId: string) => void
  createSession: (botId: string, modelOverride?: AgentSessionModelOverride) => void
  updateSessionModel?: (sessionId: string, modelOverride: AgentSessionModelOverride | null) => Promise<void>
  createEnvironment?: (input: QcaEnvironmentDraft) => Promise<QcaEnvironmentView | undefined>
  createBot: (input: Omit<QcaBotCreate, "region" | "submission">) => void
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
    if (action.type === "region" && action.region !== stateRef.current.region) {
      generationRef.current += 1
      for (const [sessionId, entry] of Object.entries(stateRef.current.conversations)) {
        for (const { id: attachmentId } of entry.attachments ?? []) {
          void gateway.removeAttachment?.({ sessionId, attachmentId }).catch(() => {})
        }
      }
    }
    // Advance the mirror synchronously: a gateway response can resolve before
    // React re-renders, and async guards must still see the dispatches already
    // made. The reducer is pure, so the mirror equals the next rendered state.
    stateRef.current = workspaceReducer(stateRef.current, action)
    rawDispatch(action)
  }, [gateway])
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

  const sessionReads = useRef(new Map<string, Set<string>>())
  const loadSessions = useCallback((botId: string) => {
    const generation = generationRef.current
    const createdDuringRead = new Set<string>()
    sessionReads.current.set(botId, createdDuringRead)
    const finishLatest = () => {
      if (sessionReads.current.get(botId) !== createdDuringRead) return false
      sessionReads.current.delete(botId)
      return current(generation)
    }
    void gateway.sessions({ botId }).then(
      rows => { if (finishLatest()) dispatch({ type: "sessions", botId, rows, createdDuringRead }) },
      error => { if (finishLatest()) dispatch({ type: "sessionsError", botId, message: messageOf(error) }) },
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
    const modelRevision = stateRef.current.conversations[sessionId]?.modelRevision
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
        dispatch({ type: "history", sessionId, session, events, modelRevision })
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
    const entry = snapshot.conversations[sessionId]
    const attachmentIds = entry?.attachments?.map(file => file.id) ?? []
    if ((!text && !attachmentIds.length) || entry?.pickingAttachment || !canSend(snapshot, sessionId)) return
    const generation = generationRef.current
    const submission = submissionFor(`send:${sessionId}`, JSON.stringify([text, attachmentIds]))
    const sentAttachments = attachmentIds.length ? { sentAttachmentIds: attachmentIds } : {}
    dispatch({ type: "sendStarted", sessionId, submission, sentText: text, ...sentAttachments })
    void gateway.send({ sessionId, text, submission, ...(attachmentIds.length ? { attachmentIds } : {}) }).then(
      ({ acceptedMessage, reloadAfterSend, ...session }) => {
        keysRef.current.delete(`send:${sessionId}`)
        if (current(generation)) dispatch({ type: "sendOk", sessionId, session, acceptedMessage, reloadAfterSend })
      },
      error => { if (current(generation)) dispatch({ type: "sendError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const pickAttachment = useCallback((sessionId: string, source: "photos" | "files") => {
    const entry = stateRef.current.conversations[sessionId]
    if (!gateway.pickAttachment || !entry || entry.pickingAttachment || entry.sending) return
    const generation = generationRef.current
    dispatch({ type: "pickAttachmentStarted", sessionId })
    void gateway.pickAttachment({ sessionId, source }).then(
      attachment => {
        if (current(generation)) dispatch({ type: "pickAttachmentFinished", sessionId, attachment: attachment ?? undefined })
        else if (attachment) void gateway.removeAttachment?.({ sessionId, attachmentId: attachment.id }).catch(() => {})
      },
      error => { if (current(generation)) dispatch({ type: "pickAttachmentFinished", sessionId, error: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const removeAttachment = useCallback((sessionId: string, attachmentId: string) => {
    const entry = stateRef.current.conversations[sessionId]
    if (!gateway.removeAttachment || !entry || entry.sending) return
    const generation = generationRef.current
    dispatch({ type: "attachmentRemoved", sessionId, id: attachmentId })
    void gateway.removeAttachment({ sessionId, attachmentId }).catch(error => {
      if (current(generation)) dispatch({ type: "composerError", sessionId, error: messageOf(error) })
    })
  }, [gateway, dispatch])

  const confirm = useCallback((sessionId: string, toolUseId: string, decision: "allow" | "deny") => {
    const snapshot = stateRef.current
    const entry = snapshot.conversations[sessionId]
    if (entry?.confirming !== undefined || entry?.updatingModel) return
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
    const entry = stateRef.current.conversations[sessionId]
    if (entry?.cancelling || entry?.updatingModel) return
    const generation = generationRef.current
    const submission = submissionFor(`cancel:${sessionId}`, "cancel")
    dispatch({ type: "cancelStarted", sessionId })
    void gateway.cancel({ sessionId, submission }).then(
      session => { keysRef.current.delete(`cancel:${sessionId}`); if (current(generation)) dispatch({ type: "cancelOk", sessionId, session }) },
      error => { if (current(generation)) dispatch({ type: "cancelError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const startSession = useCallback((botId: string, firstForNewBot = false, modelOverride?: AgentSessionModelOverride) => {
    const generation = generationRef.current
    if (stateRef.current.sessionCreations[botId]?.status === "pending") return
    const key = JSON.stringify(["session", stateRef.current.region, botId])
    const submission = submissionFor(key, JSON.stringify([modelOverride?.model, modelOverride?.effort]))
    dispatch(firstForNewBot ? { type: "newBotOk", botId } : { type: "createSessionStarted", botId })
    void (async () => {
      try {
        const session = await gateway.createSession({ botId, submission, ...(modelOverride === undefined ? {} : { modelOverride }) })
        if (!current(generation)) return
        if (session.botId !== botId) throw new Error("Qoder returned a conversation for a different bot.")
        keysRef.current.delete(key)
        sessionReads.current.get(botId)?.add(session.id)
        dispatch({ type: "newConversation", session, ...(modelOverride === undefined ? {} : { modelOverride }) })
      } catch (error) {
        if (current(generation)) dispatch({ type: "createSessionError", botId, message: messageOf(error), modelOverride })
      }
    })()
  }, [gateway, dispatch])

  const createSession = useCallback((botId: string, modelOverride?: AgentSessionModelOverride) => {
    if (stateRef.current.selectedBotId === botId) startSession(botId, false, modelOverride)
  }, [startSession])

  const updateSessionModel = gateway.updateSessionModel === undefined ? undefined : async (sessionId: string, modelOverride: AgentSessionModelOverride | null) => {
    const snapshot = stateRef.current
    const entry = snapshot.conversations[sessionId]
    const botId = entry?.session?.botId
    if (sessionId !== snapshot.selectedSessionId || entry?.load !== "ready" || entry.stale || botId === undefined) {
      throw new Error("Refresh the selected conversation before changing its model.")
    }
    if (entry.updatingModel || entry.sending !== undefined || entry.confirming !== undefined || entry.cancelling) {
      throw new Error("Wait for the current conversation action to finish, then try again.")
    }
    const generation = generationRef.current
    const key = JSON.stringify(["session-model", snapshot.region, sessionId])
    const submission = submissionFor(key, JSON.stringify([modelOverride?.model, modelOverride?.effort]))
    dispatch({ type: "updateSessionModelStarted", sessionId })
    try {
      const session = await gateway.updateSessionModel?.({ sessionId, submission, modelOverride })
      if (!current(generation)) return
      if (session?.id !== sessionId || session.botId !== botId) {
        throw new Error("Qoder returned a different conversation. Refresh this conversation before retrying.")
      }
      keysRef.current.delete(key)
      dispatch({ type: "updateSessionModelOk", sessionId, session })
    } catch (error) {
      if (current(generation)) dispatch({ type: "updateSessionModelError", sessionId })
      throw error
    }
  }

  const createEnvironment = gateway.createEnvironment === undefined ? undefined : async (input: QcaEnvironmentDraft) => {
    const { region, newBot } = stateRef.current
    if (!newBot.open || newBot.busy) return
    const generation = generationRef.current
    const key = `environment:${region}`
    const submission = submissionFor(key, JSON.stringify(input))
    const environment = await gateway.createEnvironment?.({ region, ...input, submission })
    if (keysRef.current.get(key)?.submission === submission) keysRef.current.delete(key)
    if (!current(generation)) return
    refreshCatalog()
    return environment
  }

  const createBot = useCallback((input: Omit<QcaBotCreate, "region" | "submission">) => {
    const { region, newBot } = stateRef.current
    if (!newBot.open || newBot.busy) return
    const generation = generationRef.current
    dispatch({ type: "newBotStarted" })
    const key = `bot:${region}`
    const submission = submissionFor(key, JSON.stringify(input))
    void (async () => {
      try {
        const bot = await gateway.createBot({ region, ...input, submission })
        if (!current(generation)) return
        // Only open the new Bot after Qoder lists it.
        const view = await gateway.catalog({ region })
        if (!current(generation)) return
        dispatch({ type: "catalog", view })
        if (view.region !== region || !view.bots.some(held => held.id === bot.id)) {
          throw new Error("Qoder created the bot but has not listed it yet. Refresh Bots and try again.")
        }
        keysRef.current.delete(key)
        const latest = stateRef.current
        if (!latest.newBot.open || latest.newBot.navigation !== latest.navigation) {
          dispatch({ type: "newBotAborted" })
          return
        }
        startSession(bot.id, true)
      } catch (error) {
        if (current(generation)) dispatch({ type: "newBotError", message: messageOf(error) })
      }
    })()
  }, [gateway, dispatch, startSession])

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
        if (stateRef.current.region === region) {
          for (const [sessionId, entry] of Object.entries(stateRef.current.conversations)) {
            if (entry.attachments?.length) dispatch({ type: "attachmentsCleared", sessionId })
          }
          refreshCatalog()
        }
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

  return { state, dispatch, refreshCatalog, reloadSessions: loadSessions, send, confirm, cancel, createSession, ...(updateSessionModel && { updateSessionModel }), createBot, ...(createEnvironment && { createEnvironment }), ...(gateway.pickAttachment && { pickAttachment }), ...(gateway.removeAttachment && { removeAttachment }), connect, disconnect, registerNotifications, unregisterNotifications, reloadCredentials }
}
