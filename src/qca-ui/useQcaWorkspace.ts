// The shared workspace state: a pure reducer plus the React hook that wires it
// to a QcaGateway. The reducer decides only what the UI owns — selection,
// drafts, search, responsive routing and busy flags — and folds real normalized
// events through the Task 1 projection. It never invents an outcome: `idle`
// alone is not success, and a failed refresh keeps cached content marked stale.
// The only DOM touch is the foreground listener below, reached structurally
// through globalThis (no DOM lib needed) so both platform builds and the node
// typecheck share this file; viewport measurement lives in QcaWorkspace.tsx.
import type { AgentSessionModelOverride } from "../shared/agent-settings.ts"
import { acceptMonologueLine } from "../../vendor/voxloom-agent-client/src/narration.ts"
import { useCallback, useEffect, useReducer, useRef } from "react"
import type { QcaEnvironmentDraft, QcaEnvironmentView } from "../shared/qca-environment.ts"
import type { AgentBackend, AgentInfo, LoggedRunEvent, RunArtifact, RunView } from "../../vendor/voxloom-agent-client/src/types.ts"
import { isKind } from "../../vendor/voxloom-agent-client/src/types.ts"
import { createTopicThreadId } from "../shared/agent-thread.ts"
import type { A2aGateway, AccountGateway } from "./a2a-gateway.ts"
import { ACCOUNT_TURNS, accountHistory, isAccountBot, peerReplyEvent, runOutcome, steerEvent, type AccountAsk } from "./account-runs.ts"
import {
  a2aReconcileHistoryRuns, groupA2aRecentRuns, hydrateA2aProjection, sanitizeA2aBotHistory,
  type A2aBotHistorySnapshot, type A2aHistoryMap, type A2aStoredConversation, type A2aStoredFiles,
} from "./a2a-history.ts"
import type { A2aBot, AccountView } from "./a2a-model.ts"
import { pmBot, type PmChatGateway } from "./pm-chat-model.ts"
import type { QcaAttachment, QcaGateway, QcaUnsubscribe } from "./gateway.ts"
import type {
  QcaBot, QcaBotCreate, QcaBotRow, QcaCatalogView, QcaConversation, QcaCredentialState,
  QcaEvent, QcaMessage, QcaNotificationState, QcaOutcome, QcaRegion, QcaSession,
} from "./model.ts"
import { applyAcceptedMessage, applyEvent, applyEvents, applyHistory, initProjection, projectBots, projectSession } from "./projection.ts"
import type { QcaProjectionState } from "./projection.ts"

/** The workspace consumes QCA plus, when the platform offers it, the A2A surface. */
export type WorkspaceGateway = QcaGateway & Partial<A2aGateway> & Partial<AccountGateway> & Partial<PmChatGateway>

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

// ---------------------------------------------------------------- A2A adapter (mobile-A2A plan, Task 4)
// The vendored A2A backend speaks RunView/LoggedRunEvent; the shared chat
// reducer speaks QcaSession/QcaEvent. These pure adapters map between the two:
// committed bodies become agent messages, INPUT_REQUIRED becomes the question
// card, terminals become honest idle outcomes. A2A has no approvals, no token
// deltas and no server-side history — the local projection is the only cache.

/** One imported A2A peer as the shared Bots list shows it. Never a key or a pin. */
export type WorkspaceBotRow = QcaBotRow & { a2a?: A2aBot }

/** The A2A list and its import sheet. Absent on a platform without the A2A surface. */
export type A2aListState = {
  load: LoadState
  error?: string | undefined
  /** The imported peers, and the agents of the signed-in account. */
  bots: A2aBot[]
  /** The Flybots account, where the platform offers one. */
  account?: { load: LoadState; busy?: boolean; error?: string | undefined; view?: AccountView | undefined } | undefined
  import: { open: boolean; busy: boolean; botId?: string | undefined; error?: string | undefined; navigation?: number | undefined }
}

/** The vendored run behind one A2A conversation: its task, question and stream cursor. */
export type A2aRunState = {
  runId?: string | undefined
  question?: string | undefined
  /** In-memory answer to this question only, independent from the main composer. */
  answerDraft?: string | undefined
  revision?: number | undefined
  lastSeq?: number | undefined
  /** What an account conversation waits for the person to decide. */
  asks?: readonly AccountAsk[] | undefined
}

const A2A_ACCENTS = ["#7048e8", "#0c8599", "#e8590c", "#2f9e44", "#c2255c", "#1971c2"]

/** The QcaBot view of an A2A peer: a stable accent from its id. Host stays searchable but out of previews. */
export function a2aBotView(bot: A2aBot): QcaBot {
  let hash = 0
  for (const ch of bot.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return {
    id: bot.id, region: "global", templateId: "", identityId: "",
    name: bot.name, description: bot.description, accent: A2A_ACCENTS[hash % A2A_ACCENTS.length]!,
  }
}

/** Whether a run still needs a foreground stream (working, or parked on a question). */
export function a2aRunBusy(run: RunView): boolean {
  return run.status === "queued" || run.status === "running" || run.status === "waiting_for_input" || run.status === "waiting_for_approval"
}

/** The session row of one task snapshot, over the locally cached session. */
export function a2aSessionOfRun(base: QcaSession, run: RunView): QcaSession {
  const outcome = runOutcome(run.status)
  return {
    ...base,
    status: outcome === "running" ? "running" : "idle",
    outcome,
    // A run of the account is one turn of a conversation that has a name of its own.
    title: isAccountBot(base.botId) ? base.title || run.title || "" : run.title || base.title,
    preview: run.result?.text ? run.result.text.replace(/\s+/gu, " ").trim().slice(0, 140) : base.preview,
    updatedAt: Math.max(base.updatedAt, run.result?.completedAt ?? (isAccountBot(base.botId) ? run.createdAt : 0)),
  }
}

/** The peer's stage codes in the workspace's words; an unknown code is shown as itself, never guessed. */
export function a2aStageText(code: string): string {
  switch (code) {
    case "run_started": return "Started"
    case "tool_batch": return "Running tools"
    case "tool_batch_done": return "Tools returned"
    case "reply_started": return "Writing the reply"
    default: return code
  }
}

/**
 * One vendored logged event as normalized chat events. Committed bodies keep a
 * stable id per run + output, so a replayed stream folds once; terminals carry
 * the peer's own reason. Questions travel beside the events (the card). Stages
 * become the turn's live trace, and body deltas stream into the same body id
 * the commit finalizes; unknown kinds establish nothing.
 */
export function a2aEventsOf(sessionId: string, runId: string, logged: LoggedRunEvent): QcaEvent[] {
  const event = logged.event
  const base = { sessionId, at: logged.at }
  switch (event.kind) {
    case "body.commit": {
      if (event.purpose === "progress") {
        const thought = acceptMonologueLine(String(event.text ?? ""))
        return thought === null ? [] : [{ ...base, id: `a2a:${runId}:progress:${String(event.outputId)}`, type: "session.stage", text: thought }]
      }
      return [{ ...base, id: `a2a:${runId}:body:${String(event.outputId)}`, type: "agent.message", text: String(event.text ?? "") }]
    }
    case "body.delta":
      return [{
        ...base, id: `a2a:${runId}:delta:${logged.readSeq}`, type: "event_delta",
        delta: { eventId: `a2a:${runId}:body:${String(event.outputId)}`, text: String(event.delta ?? "") },
      }]
    case "body.reset":
      return [{ ...base, id: `a2a:${runId}:reset:${logged.readSeq}`, type: "agent.message_reset", text: `a2a:${runId}:body:${String(event.outputId)}` }]
    case "user.steer":
      return [steerEvent(sessionId, runId, { id: String(event.inputId), at: logged.at, text: String(event.text ?? "") })]
    case "peer.reply":
      return [peerReplyEvent(sessionId, runId, event as unknown as Parameters<typeof peerReplyEvent>[2])]
    case "stage":
      return [{ ...base, id: `a2a:${runId}:stage:${logged.readSeq}`, type: "session.stage", text: a2aStageText(String(event.code)) }]
    case "status": {
      const code = String(event.code)
      if (code === "running" || code === "queued") return [{ ...base, id: `a2a:${runId}:${logged.readSeq}`, type: "session.status_running" }]
      if (code === "waiting_for_input" || code === "waiting_for_approval") return [{ ...base, id: `a2a:${runId}:${logged.readSeq}`, type: "session.status_idle", stopReason: "requires_action" }]
      return []
    }
    case "terminal": {
      const code = String(event.code)
      const stopReason = code === "completed" ? "end_turn" : code === "cancelled" ? "cancelled" : "error"
      const reason = typeof event.modelFailureLine === "string" && event.modelFailureLine !== "" ? event.modelFailureLine
        : typeof event.reasonCode === "string" && event.reasonCode !== "" ? event.reasonCode : undefined
      return [{ ...base, id: `a2a:${runId}:${logged.readSeq}`, type: "session.status_idle", stopReason, ...(stopReason === "error" && reason !== undefined ? { text: reason } : {}) }]
    }
    default:
      return []
  }
}

/**
 * The reconcile events of one task snapshot on reopen/foreground: the terminal
 * answer is appended once per RUN — dedup is the run-scoped body id
 * (`a2a:<taskId>:body:<index>`, the same scope the stream commits use), never
 * the answer text across runs: two runs may honestly answer identically, and a
 * later run that missed its stream must still land its answer. Plus the status
 * the snapshot establishes. A2A has no history replay — this and the local
 * cache are the whole recovery.
 */
export function a2aReconcileEvents(sessionId: string, run: RunView, held: readonly QcaMessage[]): QcaEvent[] {
  const events: QcaEvent[] = []
  const promptId = `a2a:${run.taskId}:user`
  if (run.artifacts?.length && !held.some(message => message.id === promptId)) {
    events.push({ id: promptId, sessionId, type: "user.message", at: run.createdAt, text: run.input })
  }
  const resultText = run.result?.text ?? ""
  const scope = `a2a:${run.taskId}:body:`
  const runBodies = held.filter(message => message.role === "agent" && message.id.startsWith(scope))
  // A suspension can lose the final body.commit after some or all deltas
  // arrived. Complete that bubble in place, including when its text already
  // matches, so the caret disappears and no partial duplicate is left behind.
  const partial = runBodies.findLast(message => message.streaming)
  if (resultText !== "" && (partial || !runBodies.some(message => message.text === resultText))) {
    let index = runBodies.length
    while (held.some(message => message.id === `${scope}${index}`)) index += 1
    events.push({ id: partial?.id ?? `${scope}${index}`, sessionId, type: "agent.message", at: run.result?.completedAt ?? Date.now(), text: resultText })
  }
  const outcome = runOutcome(run.status)
  if (outcome === "complete" || outcome === "failed" || outcome === "cancelled") {
    events.push({
      id: `a2a:${run.taskId}:terminal`, sessionId, type: "session.status_idle", at: run.result?.completedAt ?? Date.now(),
      stopReason: outcome === "complete" ? "end_turn" : outcome === "cancelled" ? "cancelled" : "error",
    })
  } else if (outcome === "running") {
    events.push({ id: `a2a:${run.taskId}:status:${run.status}`, sessionId, type: "session.status_running", at: Date.now() })
  } else if (outcome === "waiting") {
    events.push({ id: `a2a:${run.taskId}:status:${run.status}`, sessionId, type: "session.status_idle", stopReason: "requires_action", at: Date.now() })
  }
  return events
}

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
  attachments?: (QcaAttachment & { a2a?: true })[] | undefined
  a2aFiles?: Record<string, { runId: string; sent: RunArtifact[]; received: RunArtifact[] }>
  pickingAttachment?: boolean | undefined
  /** The projection cursor when the in-flight action started; a later cursor means the stream outran the HTTP response. */
  actionCursor?: string | undefined
  /** The tool-use ID whose confirmation is in flight. */
  confirming?: string | undefined
  cancelling?: boolean | undefined
  /** The last send/confirm/cancel failure, shown next to the composer. */
  actionError?: string | undefined
  /** The vendored A2A run behind this conversation, when its bot is an imported peer. */
  a2a?: A2aRunState | undefined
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
  /** Only unsent QCA text is parked when switching regions. A2A stays active. */
  parkedDrafts?: Partial<Record<QcaRegion, Record<string, string>>>
  /** The phone's navigation level; tablet and desktop always keep the list. */
  phoneScreen: "bots" | "chat"
  inspectorOpen: boolean
  accountOpen: boolean
  newBot: { open: boolean; busy: boolean; error?: string | undefined; navigation?: number | undefined }
  sessionCreations: Record<string, SessionCreation | undefined>
  navigation: number
  /** A creation completed after this navigation chose to stay in a different conversation. */
  skipDefaultSession?: string | undefined
  /** Imported A2A peers and their import sheet; absent when the platform has no A2A surface. */
  a2a?: A2aListState | undefined
}

export type WorkspaceAction =
  | { type: "viewport"; width: number }
  | { type: "region"; region: QcaRegion }
  | { type: "disconnected"; region: QcaRegion }
  | { type: "credential"; state: QcaCredentialState }
  | { type: "credentialBusy"; region: QcaRegion; busy: boolean }
  | { type: "catalogLoading" }
  | { type: "catalog"; view: QcaCatalogView }
  | { type: "catalogError"; message: string }
  | { type: "notifications"; state: QcaNotificationState }
  | { type: "notificationBusy"; busy: boolean }
  | { type: "search"; value: string }
  | { type: "selectBot"; botId: string }
  | { type: "openConversation"; botId: string; sessionId: string }
  | { type: "sessions"; botId: string; rows: QcaSession[]; createdDuringRead?: ReadonlySet<string> }
  | { type: "sessionsError"; botId: string; message: string }
  | { type: "selectSession"; sessionId: string }
  | { type: "createSessionStarted"; botId: string }
  | { type: "createSessionError"; botId: string; message: string; modelOverride?: AgentSessionModelOverride | undefined }
  | { type: "newConversation"; session: QcaSession; modelOverride?: AgentSessionModelOverride }
  | { type: "back" }
  | { type: "home" }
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
  | { type: "pickAttachmentFinished"; sessionId: string; attachment?: QcaAttachment | undefined; files?: (QcaAttachment & { a2a: true })[]; error?: string | undefined }
  | { type: "attachmentRemoved"; sessionId: string; id: string }
  | { type: "composerError"; sessionId: string; error?: string }
  | { type: "sendStarted"; sessionId: string; submission: string; sentText?: string; sentAttachmentIds?: string[] }
  | { type: "sendOk"; sessionId: string; session: QcaSession; acceptedMessage?: QcaEvent | undefined; reloadAfterSend?: true | undefined; run?: RunView }
  | { type: "sentWhileAway"; region: QcaRegion; sessionId: string; text: string }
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
  // A2A (mobile-A2A plan, Task 4). The list and import sheet are platform-neutral;
  // the run actions fold the vendored backend's events through the same projection.
  | { type: "a2aBotsLoading" }
  | { type: "a2aBots"; bots: A2aBot[]; history?: A2aHistoryMap }
  | { type: "a2aHistoryMerged"; botId: string; conversations: A2aStoredConversation[] }
  | { type: "a2aBotsError"; message: string }
  | { type: "accountLoading" }
  | { type: "accountBusy"; busy: boolean; error?: string }
  | { type: "accountView"; view: AccountView }
  | { type: "accountError"; message: string }
  | { type: "a2aImport"; open: boolean; botId?: string }
  | { type: "a2aImportStarted" }
  | { type: "a2aImportError"; message: string }
  | { type: "a2aImportOk"; bot: A2aBot }
  | { type: "pmImportOpened" }
  | { type: "a2aRemoved"; botId: string }
  | { type: "a2aRunStarted"; sessionId: string; runId: string; revision: number }
  | { type: "a2aAnswerDraft"; sessionId: string; runId: string; question: string; text: string }
  /** Stream frames: normalized events plus the durable readSeq. `question`: absent keeps, null clears, text sets. */
  | { type: "a2aEvents"; sessionId: string; events: QcaEvent[]; seq?: number; question?: string | null }
  /** Reopen/foreground reconcile against task history or snapshot; merges persisted + peer state. */
  | { type: "a2aReconcile"; sessionId: string; session: QcaSession; events: QcaEvent[]; question?: string | null; revision?: number; runId?: string; run?: RunView; files?: A2aStoredFiles; asks?: readonly AccountAsk[] }

function snapshotFiles(held: ConversationEntry["a2aFiles"], run?: RunView) {
  if (!run?.artifacts?.length) return {}
  const id = `a2a:${run.taskId}:user`
  const previous = held?.[id]
  const files = new Map([...(previous?.sent ?? []), ...(previous?.received ?? []), ...run.artifacts].map(file => [file.revisionId, file]))
  const sent: RunArtifact[] = [], received: RunArtifact[] = []
  for (const file of files.values()) (file.source?.direction === "sent" ? sent : received).push(file)
  return { a2aFiles: { ...held, [id]: { runId: run.taskId, sent, received } } }
}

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
export function rowBusy(session: QcaSession | undefined): boolean {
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
  // Keep cached messages readable while the new selection catches up, but
  // don't allow a send against a previously idle, now potentially busy turn.
  const next = state.selectedSessionId === sessionId ? state : patchEntry(state, sessionId, { load: "loading" })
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
  const rows = state.sessionsByBot[botId]?.rows ?? []
  const latest = latestSessionOf(rows.filter(row => !row.readOnly), state.skipDefaultSession) ?? latestSessionOf(rows, state.skipDefaultSession)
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
    case "disconnected":
    case "region": {
      const disconnect = action.type === "disconnected"
      if (!disconnect && state.region === action.region) return state
      const parkedDrafts = { ...state.parkedDrafts }
      const restored = disconnect ? {} : parkedDrafts[action.region]
      delete parkedDrafts[action.region]
      if (disconnect && state.region !== action.region) return { ...state, parkedDrafts }
      // A2A peers are not QCA resources: their list, conversations and selection
      // survive a region switch; everything QCA-owned resets as before.
      const a2aIds = new Set((state.a2a?.bots ?? []).map(bot => bot.id))
      const sessionsByBot = Object.fromEntries(Object.entries(state.sessionsByBot).filter(([botId]) => a2aIds.has(botId)))
      const a2aSessionIds = new Set(Object.values(sessionsByBot).flatMap(entry => entry.rows.map(row => row.id)))
      const conversations = Object.fromEntries(Object.entries(state.conversations).filter(([sessionId, entry]) =>
        a2aSessionIds.has(sessionId) || (entry.session !== undefined && a2aIds.has(entry.session.botId))))
      const drafts: Record<string, string> = { ...restored }
      const leaving: Record<string, string> = {}
      for (const [sessionId, text] of Object.entries(state.drafts)) {
        if (a2aSessionIds.has(sessionId) || Object.hasOwn(conversations, sessionId)) drafts[sessionId] = text
        else if (text && !disconnect) leaving[sessionId] = text
      }
      if (Object.keys(leaving).length) parkedDrafts[state.region] = leaving
      const selectedA2a = state.selectedBotId !== undefined && a2aIds.has(state.selectedBotId)
      return {
        ...navigate(state), region: action.region, catalog: { load: disconnect ? "ready" : "loading" }, search: "",
        selectedBotId: selectedA2a ? state.selectedBotId : undefined,
        selectedSessionId: selectedA2a ? state.selectedSessionId : undefined,
        sessionsByBot, conversations, drafts, parkedDrafts,
        phoneScreen: selectedA2a ? state.phoneScreen : "bots", inspectorOpen: false, sessionCreations: {},
        newBot: { open: false, busy: false },
      }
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
    case "openConversation": {
      const { botId, sessionId } = action
      // A search result can outlive a refresh or a change of region. Both
      // references must still be present together in the active directory.
      const knownBot = state.a2a?.bots.some(bot => bot.id === botId)
        || state.catalog.view?.bots.some(bot => bot.id === botId && bot.region === state.region)
      if (!knownBot || !state.sessionsByBot[botId]?.rows.some(row => row.id === sessionId && row.botId === botId)) return state
      return openSession({ ...navigate(state), selectedBotId: botId }, sessionId)
    }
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
    case "home":
      return { ...navigate(state), selectedBotId: undefined, selectedSessionId: undefined, phoneScreen: "bots", inspectorOpen: false }
    case "back":
      if (state.inspectorOpen) return { ...state, inspectorOpen: false }
      if (state.accountOpen) return { ...state, accountOpen: false }
      if (state.a2a?.import.open) return { ...navigate(state), a2a: { ...state.a2a, import: { ...state.a2a.import, open: false, error: undefined } } }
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
      return startSessionCreation(chooseBot({ ...next, search: "" }, action.botId), action.botId, true)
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
      const next = patchEntry(state, action.sessionId, {
        load: "ready", stale: false, error: undefined, projection, acceptedMessages,
        session,
      })
      const listed = state.sessionsByBot[session.botId]?.rows.find(row => row.id === session.id)
      // A lagging history page may end before the latest directory preview.
      // Surface newly recovered replies without rolling back that preview.
      if (listed?.preview && listed.updatedAt > (action.events.at(-1)?.at ?? 0)) return next
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "historyError": {
      const entry = state.conversations[action.sessionId]
      if (entry?.projection) {
        // Cached content stays visible, explicitly stale, until a refresh reconciles.
        return patchEntry(state, action.sessionId, { load: "ready", stale: true, error: action.message })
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
        ...(action.files?.length && { attachments: [...attachments, ...action.files] }),
      })
    }
    case "attachmentRemoved": {
      const attachments = state.conversations[action.sessionId]?.attachments
      return patchEntry(state, action.sessionId, { attachments: attachments?.filter(file => file.id !== action.id) })
    }
    case "composerError":
      return patchEntry(state, action.sessionId, { actionError: action.error })
    case "sendStarted":
      return patchEntry(state, action.sessionId, {
        sending: action.submission, sentText: action.sentText, sentAttachmentIds: action.sentAttachmentIds,
        actionCursor: cursorOf(state, action.sessionId), actionError: undefined,
      })
    case "sentWhileAway": {
      // The user changed region before the acknowledgment. Clear only the
      // matching draft, never import the old region's session or messages.
      const active = state.region === action.region
      const drafts = active ? state.drafts : state.parkedDrafts?.[action.region]
      if (!drafts || drafts[action.sessionId]?.trim() !== action.text) return state
      const cleared = { ...drafts, [action.sessionId]: "" }
      return active ? { ...state, drafts: cleared }
        : { ...state, parkedDrafts: { ...state.parkedDrafts, [action.region]: cleared } }
    }
    case "sendOk": {
      const entry = state.conversations[action.sessionId]
      let session = entry ? reconcileAction(entry, action.session) : action.session
      let projection = entry?.projection
      let acceptedMessages = entry?.acceptedMessages
      if (projection && action.acceptedMessage) {
        // A2A has no user-message echo. Its receipt starts the new turn,
        // clears the previous live trace and is not a pending QCA echo.
        const peer = state.a2a?.bots.some(bot => bot.id === session.botId)
        const accepted = peer ? applyEvent(projection, action.acceptedMessage) : applyAcceptedMessage(projection, action.acceptedMessage)
        if (accepted !== projection) {
          projection = accepted
          if (!accepted.applied.has(action.acceptedMessage.id)) acceptedMessages = [...(acceptedMessages ?? []), action.acceptedMessage]
          session = {
            ...session, preview: projection.conversation.preview || session.preview,
            updatedAt: Math.max(session.updatedAt, action.acceptedMessage.at),
          }
        }
      }
      const attachments = entry?.attachments?.filter(file => !entry.sentAttachmentIds?.includes(file.id))
      const next = patchEntry(state, action.sessionId, {
        sending: undefined, sentText: undefined, sentAttachmentIds: undefined, attachments, session, projection, acceptedMessages,
        ...snapshotFiles(entry?.a2aFiles, action.run),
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
    case "a2aBotsLoading":
      return { ...state, a2a: { ...(state.a2a ?? emptyA2aList()), load: "loading" } }
    case "a2aBots": {
      const held = state.a2a ?? emptyA2aList()
      const bots = [...action.bots, ...held.bots.filter(bot => bot.kind === "account")]
      let next: WorkspaceState = { ...state, a2a: { ...held, load: "ready", error: undefined, bots } }
      if (action.history) {
        for (const bot of action.bots) {
          const snapshot = action.history[bot.id]
          if (snapshot && snapshot.conversations.length > 0) next = mergeA2aStoredConversations(next, bot.id, snapshot.conversations)
        }
      }
      return next
    }
    case "accountLoading": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, account: { ...held.account, load: "loading" } } }
    }
    case "accountBusy": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, account: { load: "ready", ...held.account, busy: action.busy, error: action.error } } }
    }
    case "accountError": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, account: { ...held.account, load: held.account?.view ? "ready" : "error", error: action.message } } }
    }
    case "accountView": {
      const { view } = action
      // An agent that is gone, or whose account signed out, leaves nothing behind on this device.
      const listed = new Set(view.bots.map(bot => bot.id))
      const gone = (state.a2a?.bots ?? []).filter(bot => bot.kind === "account" && !listed.has(bot.id))
      const kept = gone.reduce((next, bot) => withoutPeer(next, bot.id), state)
      const held = kept.a2a ?? emptyA2aList()
      const next = { ...kept, a2a: {
        ...held, bots: [...held.bots.filter(bot => bot.kind !== "account"), ...view.bots],
        account: { ...held.account, load: "ready" as LoadState, error: undefined, view },
      } }
      return withAccountSessions(next, view)
    }
    case "a2aHistoryMerged": {
      if (state.a2a?.bots.some(bot => bot.id === action.botId) !== true) return state
      return mergeA2aStoredConversations(state, action.botId, action.conversations)
    }
    case "a2aBotsError": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, load: held.bots.length ? "ready" : "error", error: action.message } }
    }
    case "a2aImport": {
      const held = state.a2a ?? emptyA2aList()
      // Closing never cancels an in-flight import: busy survives so reopening cannot start a second one.
      return { ...navigate(state), a2a: { ...held, import: { ...held.import, open: action.open, botId: action.botId, error: undefined } } }
    }
    case "a2aImportStarted": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, import: { ...held.import, open: true, busy: true, error: undefined, navigation: state.navigation } } }
    }
    case "a2aImportError": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, import: { ...held.import, busy: false, error: action.message } } }
    }
    case "pmImportOpened": {
      const held = state.a2a ?? emptyA2aList()
      return { ...state, a2a: { ...held, import: { open: false, busy: false } } }
    }
    case "a2aImportOk": {
      const held = state.a2a ?? emptyA2aList()
      const bots = held.bots.some(bot => bot.id === action.bot.id)
        ? held.bots.map(bot => bot.id === action.bot.id ? action.bot : bot)
        : [...held.bots, action.bot]
      const next = { ...state, a2a: { ...held, load: "ready" as LoadState, error: undefined, bots, import: { open: false, busy: false } } }
      // A success that lands after the sheet closed (or after the user navigated
      // away) still lists the peer, but never steals the selection — like newBotOk.
      if (!held.import.open || held.import.navigation !== state.navigation) return next
      return chooseBot({ ...next, search: "" }, action.bot.id)
    }
    case "a2aRemoved":
      return withoutPeer(state, action.botId)
    case "a2aRunStarted":
      return patchEntry(state, action.sessionId, { a2a: { runId: action.runId, revision: action.revision, lastSeq: 0 } })
    case "a2aAnswerDraft": {
      const run = state.conversations[action.sessionId]?.a2a
      // A late native input event must not recreate an answered or removed card.
      if (run?.runId !== action.runId || run.question !== action.question) return state
      return patchEntry(state, action.sessionId, { a2a: { ...run, answerDraft: action.text || undefined } })
    }
    case "a2aEvents": {
      const entry = state.conversations[action.sessionId]
      if (!entry?.projection || !entry.session) return state // nothing loaded: an event establishes nothing
      const projection = action.events.length ? applyEvents(entry.projection, action.events) : entry.projection
      const session = reconcileSession(entry.session, projection.conversation)
      const next = patchEntry(state, action.sessionId, { projection, session, a2a: patchA2aRun(entry.a2a, action) })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    case "a2aReconcile": {
      const entry = state.conversations[action.sessionId]
      if (!entry) return state
      const base = entry.projection ?? initProjection(action.session)
      const projection = action.events.length ? applyEvents(base, action.events) : base
      const session = reconcileSession(action.session, projection.conversation)
      const next = patchEntry(state, action.sessionId, {
        load: "ready", stale: false, error: undefined, projection, session,
        a2a: patchA2aRun(entry.a2a, action),
        ...(action.files !== undefined ? { a2aFiles: action.files } : snapshotFiles(entry.a2aFiles, action.run)),
      })
      return { ...next, sessionsByBot: upsertRow(next.sessionsByBot, session) }
    }
    default:
      return state
  }
}

/** The state without one peer or account agent: its conversations, drafts and place on screen go with it. */
function withoutPeer(state: WorkspaceState, botId: string): WorkspaceState {
  const held = state.a2a
  if (!held) return state
  const removedSessions = new Set((state.sessionsByBot[botId]?.rows ?? []).map(row => row.id))
  const conversations = Object.fromEntries(Object.entries(state.conversations).filter(([sessionId, entry]) =>
    !removedSessions.has(sessionId) && entry.session?.botId !== botId))
  const drafts = Object.fromEntries(Object.entries(state.drafts).filter(([sessionId]) => !removedSessions.has(sessionId)))
  const sessionsByBot = Object.fromEntries(Object.entries(state.sessionsByBot).filter(([heldBotId]) => heldBotId !== botId))
  const sessionCreations = { ...state.sessionCreations, [botId]: undefined }
  const wasSelected = state.selectedBotId === botId
  return {
    ...navigate(state), a2a: { ...held, bots: held.bots.filter(bot => bot.id !== botId) },
    conversations, drafts, sessionsByBot, sessionCreations,
    selectedBotId: wasSelected ? undefined : state.selectedBotId,
    selectedSessionId: wasSelected || (state.selectedSessionId !== undefined && removedSessions.has(state.selectedSessionId)) ? undefined : state.selectedSessionId,
    phoneScreen: wasSelected ? "bots" : state.phoneScreen,
    inspectorOpen: wasSelected ? false : state.inspectorOpen,
  }
}

/**
 * The account's own list of conversations. The server's rows are the truth, but a conversation that was read here knows better what it last
 * said, and one that was begun here and has no turn yet is not on the server at all.
 */
function withAccountSessions(state: WorkspaceState, { bots, sessions, problem }: AccountView): WorkspaceState {
  const listed = new Set(sessions?.map(row => row.id))
  const sessionsByBot = { ...state.sessionsByBot }
  for (const { id: botId } of bots) {
    const held = sessionsByBot[botId]?.rows ?? []
    if (sessions === undefined) {
      sessionsByBot[botId] = { load: "ready", rows: held, ...(problem === undefined ? {} : { error: problem }) }
      continue
    }
    const rows = sessions.filter(row => row.botId === botId).map(row => {
      const known = held.find(item => item.id === row.id)
      if (known === undefined) return row
      // The open conversation is followed live. Of the others only the server knows whether they still work; how a turn ended, only the reader.
      const live = row.id === state.selectedSessionId && state.conversations[row.id]?.projection !== undefined
      const ended = row.status === "idle" && row.outcome === "complete" && (known.outcome === "failed" || known.outcome === "cancelled") && known.updatedAt >= row.updatedAt
      return {
        ...row, updatedAt: Math.max(known.updatedAt, row.updatedAt), preview: known.preview || row.preview,
        ...(live ? { status: known.status, outcome: known.outcome } : ended ? { outcome: known.outcome } : {}),
      }
    })
    const local = held.filter(row => !listed.has(row.id) && (row.id === state.selectedSessionId || state.conversations[row.id]?.a2a?.runId === undefined))
    sessionsByBot[botId] = { load: "ready", rows: [...rows, ...local] }
  }
  const next = { ...state, sessionsByBot }
  return state.selectedBotId !== undefined && bots.some(bot => bot.id === state.selectedBotId) ? selectDefaultSession(next, state.selectedBotId) : next
}

function mergeA2aStoredConversations(state: WorkspaceState, botId: string, storedList: readonly A2aStoredConversation[]): WorkspaceState {
  if (storedList.length === 0) return state
  let sessionsByBot = state.sessionsByBot
  const conversations = { ...state.conversations }
  let changed = false
  for (const stored of storedList) {
    if (stored.session.botId !== botId) continue
    const sessionId = stored.session.id
    const existing = conversations[sessionId]
    const existingCount = existing?.projection?.conversation.messages.length ?? 0
    const activeInFlight = existing !== undefined && (existing.sending !== undefined || existing.cancelling === true || existing.load === "loading")
    if (existing === undefined) {
      conversations[sessionId] = {
        load: "ready",
        stale: false,
        projection: hydrateA2aProjection(stored),
        session: stored.session,
        reload: 0,
        a2a: {
          ...(stored.runId !== undefined ? { runId: stored.runId } : {}),
          ...(stored.question !== undefined ? { question: stored.question } : {}),
          ...(stored.revision !== undefined ? { revision: stored.revision } : {}),
          lastSeq: 0,
        },
        ...(stored.files !== undefined ? { a2aFiles: stored.files } : {}),
      }
      changed = true
    } else if (!activeInFlight && existingCount < stored.messages.length) {
      conversations[sessionId] = {
        ...existing,
        load: "ready",
        stale: false,
        projection: hydrateA2aProjection(stored),
        session: existing.session && existing.session.updatedAt > stored.session.updatedAt ? existing.session : stored.session,
        a2a: {
          ...existing.a2a,
          ...(stored.runId !== undefined ? { runId: stored.runId } : {}),
          ...(stored.question !== undefined ? { question: stored.question } : {}),
          ...(stored.revision !== undefined ? { revision: stored.revision } : {}),
        },
        ...(stored.files !== undefined ? { a2aFiles: { ...stored.files, ...(existing.a2aFiles ?? {}) } } : {}),
      }
      changed = true
    }
    const currentRow = sessionsByBot[botId]?.rows.find(row => row.id === sessionId)
    if (currentRow === undefined || stored.session.updatedAt > currentRow.updatedAt) {
      sessionsByBot = upsertRow(sessionsByBot, stored.session)
      changed = true
    }
  }
  if (!changed) return state
  const botSessions = sessionsByBot[botId]
  if (botSessions !== undefined && botSessions.rows.length > 1) {
    const sortedRows = [...botSessions.rows].sort((a, b) => (b.updatedAt - a.updatedAt) || b.id.localeCompare(a.id))
    sessionsByBot = { ...sessionsByBot, [botId]: { ...botSessions, rows: sortedRows } }
  }
  return selectDefaultSession({ ...state, sessionsByBot, conversations }, botId)
}

/** Extracts a clean, bounded persisted history snapshot for one A2A bot from live workspace state. */
export function extractA2aBotHistory(state: WorkspaceState, botId: string): A2aBotHistorySnapshot {
  const rows = state.sessionsByBot[botId]?.rows ?? []
  const byId = new Map<string, QcaSession>(rows.map(row => [row.id, row]))
  for (const [sessionId, entry] of Object.entries(state.conversations)) {
    if (entry.session?.botId === botId && !byId.has(sessionId)) byId.set(sessionId, entry.session)
  }
  const conversations: A2aStoredConversation[] = []
  for (const [sessionId, row] of byId) {
    const entry = state.conversations[sessionId]
    const session = entry?.session ?? row
    const messages = (entry?.projection?.conversation.messages ?? []).map(msg => ({ ...msg, streaming: false }))
    const runId = entry?.a2a?.runId
    const question = entry?.a2a?.question
    const revision = entry?.a2a?.revision
    const files = entry?.a2aFiles
    if (messages.length === 0 && runId === undefined && session.preview === "" && files === undefined) continue
    conversations.push({
      session,
      messages,
      ...(runId !== undefined ? { runId } : {}),
      ...(question !== undefined ? { question } : {}),
      ...(revision !== undefined ? { revision } : {}),
      ...(files !== undefined ? { files } : {}),
    })
  }
  return sanitizeA2aBotHistory({ version: 1, botId, conversations }, botId) ?? { version: 1, botId, conversations: [] }
}

const emptyA2aList = (): A2aListState => ({ load: "loading", bots: [], import: { open: false, busy: false } })

/** The run bookkeeping after one a2a action: the stream cursor, the question card and the task revision. */
function patchA2aRun(held: A2aRunState | undefined, action: { seq?: number; question?: string | null; revision?: number; runId?: string; asks?: readonly AccountAsk[] }): A2aRunState {
  return {
    ...held,
    // Each run counts its events from the start: another device may have begun this one.
    ...(action.runId !== undefined ? { runId: action.runId, ...(action.runId === held?.runId ? {} : { lastSeq: 0 }) } : {}),
    ...(action.asks !== undefined ? { asks: action.asks } : {}),
    ...(action.seq !== undefined ? { lastSeq: Math.max(held?.lastSeq ?? 0, action.seq) } : {}),
    ...(action.question !== undefined && action.question !== held?.question
      ? { question: action.question ?? undefined, answerDraft: undefined } : {}),
    ...(action.revision !== undefined ? { revision: action.revision } : {}),
  }
}

/** Home rows: recency order from the projection, filtered locally by the search box. A2A peers merge into the same list. */
export function visibleBotRows(state: WorkspaceState): WorkspaceBotRow[] {
  const view = state.catalog.view
  const sessions: QcaSession[] = []
  for (const entry of Object.values(state.sessionsByBot)) sessions.push(...entry.rows)
  const a2aBots = state.a2a?.bots ?? []
  const rows: WorkspaceBotRow[] = projectBots([...(view?.bots ?? []), ...a2aBots.map(a2aBotView)], sessions)
    .map(row => {
      const a2a = a2aBots.find(bot => bot.id === row.bot.id)
      return a2a === undefined ? row : { ...row, a2a }
    })
  return filterBotRows(rows, state.search)
}

/** Filter an already sorted directory without rebuilding it on every keystroke. */
export function filterBotRows(rows: WorkspaceBotRow[], search: string): WorkspaceBotRow[] {
  const query = search.trim().toLowerCase()
  if (query === "") return rows
  return rows.filter(row =>
    row.bot.name.toLowerCase().includes(query)
    || row.bot.description.toLowerCase().includes(query)
    || (row.a2a !== undefined && row.a2a.host.toLowerCase().includes(query))
    || (row.latest !== undefined && `${row.latest.title} ${row.latest.preview}`.toLowerCase().includes(query)))
}

/** Cached messages remain readable while refreshing, never actionable. */
export function canRespond(entry: ConversationEntry): boolean {
  return entry.load === "ready" && !entry.stale && !entry.updatingModel && entry.sending === undefined
    && entry.confirming === undefined && !entry.cancelling
}

/**
 * Whether a new turn may be sent: the conversation is loaded and reconciled, no
 * action is in flight, the server does not report a busy turn, and the projected
 * outcome allows it. A brand-new idle session with no events may start its first
 * turn; an `unknown` outcome over real content asks for a refresh instead.
 */
export function canSend(state: WorkspaceState, sessionId: string): boolean {
  const entry = state.conversations[sessionId]
  if (!entry || !canRespond(entry)) return false
  const projection = entry.projection
  if (!projection) return false
  if (rowBusy(entry.session) || entry.session?.readOnly) return false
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
  /** Sends explicit text without reading or clearing the user's composer draft. */
  sendText?: (sessionId: string, text: string) => boolean
  pickAttachment?: (sessionId: string, source: "photos" | "files") => void
  a2aPickFiles?: (sessionId: string) => void
  a2aShowFile?: A2aGateway["a2aShowFile"]
  a2aSaveFiles?: A2aGateway["a2aSaveFiles"]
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
  /** A2A import (Scan opens the native camera; Paste reads the clipboard/pasteboard in the trusted adapter). */
  a2aImport?: (kind: "scan" | "paste") => void
  /** Deletes the imported peer, its stored credential and its local conversations. */
  a2aRemove?: (botId: string) => void
  /** Answers the peer's INPUT_REQUIRED question through the vendored backend. */
  a2aReply?: (sessionId: string, spokenAnswer?: string) => boolean | void
  /** Re-reads the peers (a fresh card test) and reconciles the open a2a conversation. */
  a2aRetry?: () => void
  /** Re-reads the Flybots account: its sign-in, agents and conversations. */
  accountRefresh?: () => void
  /** Opens the platform's own sign-in sheet; the page never sees the password. */
  accountSignIn?: () => void
  /** Ends this device's sign-in and forgets the account's chats here. */
  accountSignOut?: () => void
  /** Decides what an account conversation waits for. */
  accountDecide?: (sessionId: string, ask: AccountAsk, decision: "approve" | "reject") => void
}

/**
 * Wires the reducer to one gateway. Selecting a session reads its full history
 * and then attaches the stream at the durable cursor; switching or unmounting
 * always detaches. Reconnect recovery belongs to the gateway — the sink here
 * only forwards normalized events. `initialWidth` seeds the first frame at the
 * real viewport so a phone never paints desktop first; measuring stays outside
 * the reducer.
 */
export function useQcaWorkspace(gateway: WorkspaceGateway, initialWidth: number = initialWorkspace.width): WorkspaceApi {
  const [state, rawDispatch] = useReducer(workspaceReducer, initialWidth, workspaceInitial)
  const stateRef = useRef(state)
  stateRef.current = state
  // Every region switch or disconnect invalidates in-flight reads from the
  // previous account. In particular, late history must not restore a chat.
  const generationRef = useRef(0)
  const credentialReads = useRef({ global: 0, cn: 0 })
  const keysRef = useRef(new Map<string, { body: string; submission: string; region?: QcaRegion }>())
  const dispatch = useCallback((action: WorkspaceAction) => {
    if (action.type === "disconnected") {
      for (const [key, held] of keysRef.current) if (held.region === action.region) keysRef.current.delete(key)
    }
    if ((action.type === "region" && action.region !== stateRef.current.region)
      || (action.type === "disconnected" && action.region === stateRef.current.region)) {
      generationRef.current += 1
      for (const [sessionId, entry] of Object.entries(stateRef.current.conversations)) {
        for (const { id: attachmentId, a2a } of entry.attachments ?? []) {
          if (a2a) continue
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
  const submissionFor = (kind: string, body: string, region: QcaRegion | null = stateRef.current.region): string => {
    const held = keysRef.current.get(kind)
    if (held && held.body === body) return held.submission
    const submission = newSubmission()
    keysRef.current.set(kind, { body, submission, ...(region && { region }) })
    return submission
  }

  const sessionReads = useRef(new Map<string, Set<string>>())

  // ---- A2A (Task 4): the vendored backend per imported peer, cached per bot.
  const a2aBackends = useRef(new Map<string, Promise<AgentBackend>>())
  const a2aAgents = useRef(new Map<string, Promise<AgentInfo[]>>())
  const isA2aBot = (botId: string | undefined): boolean =>
    botId !== undefined && stateRef.current.a2a?.bots.some(bot => bot.id === botId) === true
  const botIdOfSession = (sessionId: string): string | undefined => {
    const snapshot = stateRef.current
    const held = snapshot.conversations[sessionId]?.session?.botId
    if (held !== undefined) return held
    for (const [botId, entry] of Object.entries(snapshot.sessionsByBot)) {
      if (entry.rows.some(row => row.id === sessionId)) return botId
    }
    return undefined
  }
  const backendFor = (botId: string): Promise<AgentBackend> => {
    if (!gateway.a2aBackend) return Promise.reject(new Error("A2A is not available on this platform."))
    let held = a2aBackends.current.get(botId)
    if (held === undefined) {
      held = gateway.a2aBackend({ botId }).catch(error => { a2aBackends.current.delete(botId); throw error })
      a2aBackends.current.set(botId, held)
    }
    return held
  }
  const agentsFor = (botId: string): Promise<AgentInfo[]> => {
    let held = a2aAgents.current.get(botId)
    if (held === undefined) {
      held = backendFor(botId).then(backend => backend.agents()).catch(error => { a2aAgents.current.delete(botId); throw error })
      a2aAgents.current.set(botId, held)
    }
    return held
  }
  const peerRead = useRef(0)
  const a2aSavedJson = useRef(new Map<string, string>())
  const a2aPendingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const a2aPendingSnapshots = useRef(new Map<string, A2aBotHistorySnapshot>())
  const a2aHistoryLoaded = useRef(false)
  const a2aDiscovered = useRef(new Set<string>())

  const flushA2aSave = useCallback((botId?: string) => {
    const save = gateway.a2aSaveHistory
    if (!save) return
    const ids = botId !== undefined ? [botId] : [...a2aPendingSnapshots.current.keys()]
    for (const id of ids) {
      const timer = a2aPendingTimers.current.get(id)
      if (timer !== undefined) { clearTimeout(timer); a2aPendingTimers.current.delete(id) }
      const snapshot = a2aPendingSnapshots.current.get(id)
      if (snapshot === undefined) continue
      a2aPendingSnapshots.current.delete(id)
      a2aSavedJson.current.set(id, JSON.stringify(snapshot))
      void save({ botId: id, snapshot }).catch(() => { /* best-effort persistence; next change retries */ })
    }
  }, [gateway])

  const discoverA2aRecent = useCallback((botId: string, force = false) => {
    if (!gateway.a2aBackend) return
    if (!force && a2aDiscovered.current.has(botId)) return
    a2aDiscovered.current.add(botId)
    void (async () => {
      try {
        const backend = await backendFor(botId)
        if (typeof backend.listRecentRuns !== "function") return
        const recent = await backend.listRecentRuns({ limit: 50 })
        if (!recent.length) return
        const conversations = groupA2aRecentRuns(botId, recent)
        if (conversations.length > 0) dispatch({ type: "a2aHistoryMerged", botId, conversations })
      } catch {
        // Optional peer discovery: unsupported peers or offline states keep local history intact.
        a2aDiscovered.current.delete(botId)
      }
    })()
  }, [gateway, dispatch])

  const loadA2aBots = useCallback(() => {
    if (!gateway.a2aBots) return
    const read = ++peerRead.current
    dispatch({ type: "a2aBotsLoading" })
    const historyPromise = !a2aHistoryLoaded.current && gateway.a2aLoadHistory
      ? gateway.a2aLoadHistory().catch(() => undefined)
      : Promise.resolve(undefined)
    void Promise.all([gateway.a2aBots(), historyPromise]).then(
      ([bots, history]) => {
        if (read !== peerRead.current) return
        if (history !== undefined) {
          a2aHistoryLoaded.current = true
          for (const bot of bots) {
            const snap = history[bot.id]
            if (snap) a2aSavedJson.current.set(bot.id, JSON.stringify(snap))
          }
        }
        dispatch({ type: "a2aBots", bots, ...(history !== undefined ? { history } : {}) })
        for (const bot of bots) {
          if (bot.state === "ready" && !bot.pm) discoverA2aRecent(bot.id)
        }
      },
      error => { if (read === peerRead.current) dispatch({ type: "a2aBotsError", message: messageOf(error) }) },
    )
  }, [gateway, dispatch, discoverA2aRecent])

  const accountRead = useRef(0)
  const loadAccount = useCallback(() => {
    if (!gateway.account) return
    const read = ++accountRead.current
    dispatch({ type: "accountLoading" })
    void gateway.account().then(
      view => {
        if (read !== accountRead.current) return
        // Agents may have changed on another device; the next send reads them again.
        for (const botId of a2aAgents.current.keys()) if (isAccountBot(botId)) a2aAgents.current.delete(botId)
        dispatch({ type: "accountView", view })
      },
      error => { if (read === accountRead.current) dispatch({ type: "accountError", message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const accountChange = (change: (() => Promise<void>) | undefined) => {
    if (change === undefined || stateRef.current.a2a?.account?.busy) return
    dispatch({ type: "accountBusy", busy: true })
    void change().then(
      () => {
        dispatch({ type: "accountBusy", busy: false })
        loadAccount()
        // A chat that could not load without the sign-in is tried again.
        const sessionId = stateRef.current.selectedSessionId
        if (sessionId !== undefined && isAccountBot(botIdOfSession(sessionId))) dispatch({ type: "refresh", sessionId })
      },
      error => dispatch({ type: "accountBusy", busy: false, error: messageOf(error) }),
    )
  }

  const loadSessions = useCallback((botId: string) => {
    if (isAccountBot(botId)) {
      // What is held opens at once; the server's list follows.
      const rows = stateRef.current.sessionsByBot[botId]?.rows ?? []
      if (rows.length > 0) dispatch({ type: "sessions", botId, rows })
      if (stateRef.current.a2a?.account?.load !== "loading") loadAccount()
      return
    }
    // A2A conversations are local: the cached rows are the only history source.
    if (stateRef.current.a2a?.bots.some(bot => bot.id === botId) === true) {
      dispatch({ type: "sessions", botId, rows: stateRef.current.sessionsByBot[botId]?.rows ?? [] })
      return
    }
    const generation = generationRef.current
    const before = stateRef.current.sessionsByBot[botId]?.rows
    const createdDuringRead = new Set<string>()
    sessionReads.current.set(botId, createdDuringRead)
    const finishLatest = () => {
      if (sessionReads.current.get(botId) !== createdDuringRead) return false
      sessionReads.current.delete(botId)
      return current(generation)
    }
    void gateway.sessions({ botId }).then(
      rows => {
        if (!finishLatest()) return
        // Search can open a conversation at the same time as this list loads.
        // Do not roll back a fresher preview that history or SSE just supplied.
        const latest = stateRef.current.sessionsByBot[botId]?.rows
        if (latest && latest !== before) {
          const changed = new Map(latest.map(row => [row.id, row]))
          for (const row of before ?? []) if (changed.get(row.id) === row) changed.delete(row.id)
          rows = rows.map(row => {
            const newer = changed.get(row.id)
            return newer && newer.updatedAt >= row.updatedAt ? newer : row
          })
        }
        dispatch({ type: "sessions", botId, rows, createdDuringRead })
      },
      error => { if (finishLatest()) dispatch({ type: "sessionsError", botId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch, loadAccount])

  const readCredential = useCallback(async (region: QcaRegion) => {
    const revision = ++credentialReads.current[region]
    const credential = await gateway.credentialState({ region }).catch((): QcaCredentialState => ({
      region, state: "unavailable", detail: "Flybots could not read the Qoder credential state.",
    }))
    if (revision !== credentialReads.current[region]) return
    dispatch({ type: "credential", state: credential })
    return credential
  }, [gateway, dispatch])

  const catalogRead = useRef(0)
  const refreshCatalog = useCallback(() => {
    const generation = generationRef.current
    const read = ++catalogRead.current
    const region = stateRef.current.region
    dispatch({ type: "catalogLoading" })
    loadA2aBots()
    loadAccount()
    void gateway.catalog({ region }).then(
      view => {
        if (!current(generation) || read !== catalogRead.current) return
        dispatch({ type: "catalog", view })
        for (const bot of view.bots) loadSessions(bot.id)
      },
      error => {
        if (!current(generation) || read !== catalogRead.current) return
        dispatch({ type: "catalogError", message: messageOf(error) })
        // A 401 may have invalidated a previously connected account.
        if (stateRef.current.credentials[region]?.state === "connected") void readCredential(region)
      },
    )
  }, [gateway, loadSessions, loadA2aBots, loadAccount, dispatch, readCredential])

  // Both regions appear in Account. Start on the sole connected one when
  // Global has no token. A late read must never redirect an explicit choice.
  useEffect(() => {
    let live = true
    void Promise.all([readCredential("global"), readCredential("cn")]).then(([global, cn]) => {
      const snapshot = stateRef.current
      if (live && global?.state === "missing" && cn?.state === "connected" && snapshot.navigation === 0
        && !snapshot.accountOpen && !snapshot.search && !snapshot.credentialBusy
        && snapshot.credentials.global === global && snapshot.credentials.cn === cn) {
        dispatch({ type: "region", region: "cn" })
      }
    })
    void gateway.notificationState().then(
      notifications => { if (live) dispatch({ type: "notifications", state: notifications }) },
      () => { if (live) dispatch({ type: "notifications", state: { state: "unavailable" } }) },
    )
    return () => { live = false }
  }, [gateway, readCredential, dispatch])

  useEffect(() => { refreshCatalog() }, [state.region, refreshCatalog])

  /**
   * An account conversation is the server's: it is read whole on every open, because another device may have written to it, and a turn
   * that is still going is followed. When that turn ends, or stops to ask something, the conversation is read again.
   */
  const readAccountConversation = async (sessionId: string, botId: string, signal: AbortSignal): Promise<void> => {
    const backend = await backendFor(botId)
    const read = async (): Promise<RunView | undefined> => {
      const turns = await backend.conversationRuns!(sessionId, { limit: ACCOUNT_TURNS }).then(history => history.runs, error => {
        // A conversation that was only just started here is not on the server yet.
        if ((error as { code?: unknown } | null)?.code === "not_found") return []
        throw error
      })
      if (signal.aborted) return
      const entry = stateRef.current.conversations[sessionId]
      const base = entry?.session ?? stateRef.current.sessionsByBot[botId]?.rows.find(row => row.id === sessionId)
      if (base === undefined) return
      const { events, files, asks, latest } = accountHistory(sessionId, turns, entry?.projection?.conversation.messages ?? [], entry?.a2aFiles, Date.now())
      dispatch({
        type: "a2aReconcile", sessionId, session: latest === undefined ? base : a2aSessionOfRun(base, latest), events, asks,
        ...(files !== undefined ? { files } : {}),
        ...(latest === undefined ? {} : { run: latest, runId: latest.taskId, question: latest.question ?? null, revision: latest.revision }),
      })
      return latest
    }
    /** Reads until the run has caught up with what its stream just said; the two may be a moment apart. */
    const settled = async (caughtUp: (latest: RunView) => boolean): Promise<RunView | undefined> => {
      for (let wait = 250; ; wait *= 2) {
        const latest = await read()
        if (latest === undefined || signal.aborted || caughtUp(latest) || wait > 4_000) return latest
        await new Promise(resolve => setTimeout(resolve, wait))
      }
    }
    let run = await read()
    while (run !== undefined && !signal.aborted && a2aRunBusy(run)) {
      const { taskId } = run
      const after = stateRef.current.conversations[sessionId]?.a2a?.lastSeq ?? 0
      for await (const frame of backend.events(taskId, { after, signal })) {
        if (signal.aborted) return
        const question = isKind(frame.event, "question") ? frame.event.text : undefined
        // The host commits the final answer once more under its own id: the message that is already here is the same one.
        const body = isKind(frame.event, "body.commit") && frame.event.purpose !== "progress" ? frame.event : undefined
        const scope = `a2a:${taskId}:body:`
        const repeated = body !== undefined && stateRef.current.conversations[sessionId]?.projection?.conversation.messages.some(message =>
          message.id.startsWith(scope) && message.id !== `${scope}${body.outputId}` && message.text === body.text) === true
        dispatch({
          type: "a2aEvents", sessionId, events: repeated ? [] : a2aEventsOf(sessionId, taskId, frame), seq: frame.readSeq,
          ...(question !== undefined ? { question } : isKind(frame.event, "terminal") ? { question: null } : {}),
        })
        // The stream says that the run waits; what for, and at which revision, only the run says. It may say so a moment later.
        if (question !== undefined || (isKind(frame.event, "status") && frame.event.code.startsWith("waiting_"))) {
          await settled(latest => runOutcome(latest.status) !== "running")
        }
      }
      // Another device's next message may already be running. The same run again would only repeat a stream that has nothing more.
      run = await settled(latest => latest.taskId !== taskId || !a2aRunBusy(latest))
      if (run?.taskId === taskId) return
    }
  }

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
    // An A2A conversation: persisted local history shows immediately; reopen reconciles
    // against peer task history (`conversationRuns` / ListTasks, falling back to `getRun`),
    // then a working task resubscribes at its readSeq.
    const a2aBotId = botIdOfSession(sessionId)
    if (a2aBotId !== undefined && isA2aBot(a2aBotId) && gateway.a2aBackend) {
      const botId = a2aBotId
      let live = true
      const abort = new AbortController()
      if (isAccountBot(botId)) {
        void readAccountConversation(sessionId, botId, abort.signal).catch(error => {
          if (!live || abort.signal.aborted) return
          dispatch({ type: "historyError", sessionId, message: messageOf(error) })
          // The server ended this sign-in, or the network is gone: the account's own state says which.
          loadAccount()
        })
        return () => { live = false; abort.abort() }
      }
      const reconcile = (run: RunView | null, fallback: QcaSession) => {
        const held = stateRef.current.conversations[sessionId]?.projection?.conversation.messages ?? []
        const base = stateRef.current.conversations[sessionId]?.session ?? fallback
        dispatch({
          type: "a2aReconcile", sessionId,
          session: run === null ? base : a2aSessionOfRun(base, run),
          events: run === null ? [] : a2aReconcileEvents(sessionId, run, held),
          ...(run === null ? {} : { run, runId: run.taskId, question: run.question ?? null, revision: run.revision }),
        })
      }
      void (async () => {
        try {
          const entry = stateRef.current.conversations[sessionId]
          const base = entry?.session ?? stateRef.current.sessionsByBot[botId]?.rows.find(row => row.id === sessionId)
          if (base === undefined) return
          const runId = entry?.a2a?.runId
          const heldMessages = entry?.projection?.conversation.messages ?? []
          if (runId === undefined && heldMessages.length === 0) {
            reconcile(null, base)
            return
          }
          const backend = await backendFor(botId)
          if (!live) return
          let activeRun: RunView | null = null
          let usedHistory = false
          if (typeof backend.conversationRuns === "function") {
            try {
              const history = await backend.conversationRuns(sessionId, { limit: 50 })
              if (!live) return
              const runs = history.runs.map(item => item.run)
              if (runs.length > 0) {
                usedHistory = true
                const currentEntry = stateRef.current.conversations[sessionId]
                const currentHeld = currentEntry?.projection?.conversation.messages ?? []
                const currentBase = currentEntry?.session ?? base
                const merged = a2aReconcileHistoryRuns(sessionId, runs, currentHeld, currentEntry?.a2aFiles)
                activeRun = merged.latest ?? null
                dispatch({
                  type: "a2aReconcile", sessionId,
                  session: activeRun === null ? currentBase : a2aSessionOfRun(currentBase, activeRun),
                  events: merged.events,
                  ...(merged.files !== undefined ? { files: merged.files } : {}),
                  ...(activeRun === null ? {} : { run: activeRun, runId: activeRun.taskId, question: activeRun.question ?? null, revision: activeRun.revision }),
                })
              }
            } catch (error) {
              const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : ""
              if (code !== "not_found" && code !== "unsupported") throw error
            }
          }
          if (!usedHistory) {
            activeRun = runId === undefined ? null : await backend.getRun(runId)
            if (!live) return
            reconcile(activeRun, base)
          }
          const streamRunId = activeRun?.taskId ?? runId
          if (activeRun !== null && streamRunId !== undefined && a2aRunBusy(activeRun)) {
            const after = stateRef.current.conversations[sessionId]?.a2a?.lastSeq ?? 0
            for await (const frame of backend.events(streamRunId, { after, signal: abort.signal })) {
              if (!live) return
              const question = isKind(frame.event, "question") ? frame.event.text : undefined
              dispatch({
                type: "a2aEvents", sessionId, events: a2aEventsOf(sessionId, streamRunId, frame), seq: frame.readSeq,
                ...(question !== undefined ? { question } : isKind(frame.event, "terminal") ? { question: null } : {}),
              })
            }
            // The stream ended: one final snapshot appends the terminal answer exactly once.
            const final = await backend.getRun(streamRunId)
            if (live && final !== null) reconcile(final, base)
          }
        } catch (error) {
          if (live && !abort.signal.aborted) dispatch({ type: "historyError", sessionId, message: messageOf(error) })
        }
      })()
      return () => { live = false; abort.abort() }
    }
    const modelRevision = stateRef.current.conversations[sessionId]?.modelRevision
    const generation = generationRef.current
    let live = true
    const active = () => live && current(generation) && stateRef.current.selectedSessionId === sessionId
    let unsubscribe: QcaUnsubscribe | undefined
    void (async () => {
      try {
        const session = await gateway.session({ sessionId })
        if (!active()) return
        if (session.id !== sessionId || session.botId !== stateRef.current.selectedBotId) {
          throw new Error("Qoder returned a different conversation. Refresh the list and open it again.")
        }
        const events: QcaEvent[] = []
        let after: string | undefined
        for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
          const history = await gateway.history({ sessionId, ...(after !== undefined ? { after } : {}) })
          if (!active()) return
          events.push(...history.events)
          if (!history.hasMore) { after = history.lastEventId ?? after; break }
          if (history.lastEventId === undefined || history.lastEventId === after) {
            throw new Error("Qoder returned an incomplete conversation. Refresh to load the remaining messages.")
          }
          after = history.lastEventId
        }
        if (!active()) return
        dispatch({ type: "history", sessionId, session, events, modelRevision })
        unsubscribe = gateway.attach(sessionId, after, event => { if (active()) dispatch({ type: "event", event }) })
        if (after === undefined) {
          // A tail stream starts at "now": one more history read closes the startup gap.
          const gap = await gateway.history({ sessionId })
          if (active()) for (const event of gap.events) dispatch({ type: "event", event })
        }
      } catch (error) {
        if (active()) dispatch({ type: "historyError", sessionId, message: messageOf(error) })
      }
    })()
    return () => { live = false; unsubscribe?.() }
  }, [gateway, selectedSessionId, reload])

  // Persist A2A conversation snapshots when messages or session summaries settle, and flush on background/hide.
  useEffect(() => {
    if (!gateway.a2aSaveHistory || !state.a2a) return
    for (const bot of state.a2a.bots) {
      if (isAccountBot(bot.id) || bot.pm) continue // the server or native PM vault keeps these
      const snapshot = extractA2aBotHistory(state, bot.id)
      const json = JSON.stringify(snapshot)
      if (a2aSavedJson.current.get(bot.id) === json) continue
      const streaming = (state.sessionsByBot[bot.id]?.rows ?? []).some(row =>
        state.conversations[row.id]?.projection?.conversation.messages.some(msg => msg.streaming) === true)
      a2aPendingSnapshots.current.set(bot.id, snapshot)
      if (streaming) {
        if (!a2aPendingTimers.current.has(bot.id)) {
          a2aPendingTimers.current.set(bot.id, setTimeout(() => flushA2aSave(bot.id), 350))
        }
      } else {
        flushA2aSave(bot.id)
      }
    }
  }, [gateway, state.a2a, state.sessionsByBot, state.conversations, flushA2aSave])

  useEffect(() => {
    const surfaces = globalThis as { document?: { visibilityState?: string; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void }; window?: { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void } }
    const doc = surfaces.document
    const win = surfaces.window
    const onHide = () => { if (doc?.visibilityState === "hidden") flushA2aSave() }
    const onPageHide = () => { flushA2aSave() }
    doc?.addEventListener?.("visibilitychange", onHide)
    win?.addEventListener?.("pagehide", onPageHide)
    return () => {
      doc?.removeEventListener?.("visibilitychange", onHide)
      win?.removeEventListener?.("pagehide", onPageHide)
      flushA2aSave()
    }
  }, [flushA2aSave])

  // Foreground reconcile (mobile-A2A plan, Task 4): when the page becomes
  // visible again or the window regains focus, the open A2A conversation is
  // reconciled against its task snapshot through the SAME refresh path as
  // reopen and manual Refresh — getRun, then the deduplicated reconcile events.
  // A hidden page never triggers; a read already in flight (or a send/cancel
  // that refreshes when it settles) is never doubled. Healthy QCA streams own
  // their recovery. Only a failed history load needs a new read here, since
  // it may have failed before any stream could attach. The surfaces are reached
  // structurally through globalThis so this file needs no DOM lib; unmount
  // removes every listener.
  useEffect(() => {
    type ForegroundSurface = {
      addEventListener?: (type: string, listener: () => void) => void
      removeEventListener?: (type: string, listener: () => void) => void
    }
    const surfaces = globalThis as { document?: (ForegroundSurface & { visibilityState?: string }) | undefined; window?: ForegroundSurface | undefined }
    const doc = surfaces.document
    const win = surfaces.window
    if (doc?.addEventListener === undefined && win?.addEventListener === undefined) return
    const onForeground = () => {
      if (doc?.visibilityState === "hidden") return
      const snapshot = stateRef.current
      // Wake can change the Wi-Fi address without emitting an online event.
      // Keep healthy lists quiet and coalesce a focus/visibility event pair.
      const peers = snapshot.a2a
      if (peers && peers.load !== "loading" && (peers.error || peers.bots.some(bot => bot.state === "unreachable"))) loadA2aBots()
      // The account's other devices went on without this one.
      const account = peers?.account
      if (account && account.load !== "loading" && !account.busy && account.view?.state !== "signed_out") loadAccount()
      const sessionId = snapshot.selectedSessionId
      if (sessionId === undefined) return
      const entry = snapshot.conversations[sessionId]
      if (!entry || entry.load === "loading" || entry.sending !== undefined || entry.cancelling || entry.confirming || entry.updatingModel) return
      if (!entry.stale && entry.load !== "error" && (entry.a2a?.runId === undefined || !isA2aBot(botIdOfSession(sessionId))) && !isAccountBot(botIdOfSession(sessionId))) return
      dispatch({ type: "refresh", sessionId })
    }
    const onOnline = () => {
      if (doc?.visibilityState === "hidden") return
      const snapshot = stateRef.current
      const { catalog, region, credentials, selectedBotId, sessionsByBot, selectedSessionId, conversations } = snapshot
      if (catalog.error && catalog.load !== "loading" && credentials[region]?.state === "connected") refreshCatalog()
      else if (selectedBotId && sessionsByBot[selectedBotId]?.error) loadSessions(selectedBotId)
      if (selectedSessionId !== undefined) {
        const entry = conversations[selectedSessionId]
        const busyQca = entry !== undefined && !isA2aBot(botIdOfSession(selectedSessionId))
          && (entry.session?.outcome === "running" || entry.projection?.conversation.outcome === "running")
        if (busyQca && entry.load !== "loading" && entry.sending === undefined && !entry.cancelling && !entry.confirming && !entry.updatingModel) {
          dispatch({ type: "refresh", sessionId: selectedSessionId })
          return
        }
      }
      onForeground()
    }
    doc?.addEventListener?.("visibilitychange", onForeground)
    win?.addEventListener?.("focus", onForeground)
    win?.addEventListener?.("online", onOnline)
    return () => {
      doc?.removeEventListener?.("visibilitychange", onForeground)
      win?.removeEventListener?.("focus", onForeground)
      win?.removeEventListener?.("online", onOnline)
    }
  }, [dispatch, refreshCatalog, loadA2aBots, loadAccount, loadSessions])

  /** An A2A send: the vendored backend starts the task; the refresh attaches the stream. */
  const sendA2a = useCallback((sessionId: string, botId: string, text: string, handles: string[], keepDraft = false) => {
    const at = Date.now()
    const submission = submissionFor(`send:${sessionId}`, JSON.stringify([text, handles]), null)
    dispatch({ type: "sendStarted", sessionId, submission, ...(keepDraft ? {} : { sentText: text }), sentAttachmentIds: handles })
    void (async () => {
      try {
        const backend = await backendFor(botId)
        const agents = await agentsFor(botId)
        const agent = agents[0]
        if (agent === undefined) throw new Error("The peer published no agent to talk to. Re-import the connection.")
        const run = await backend.startRun({
          agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: text, idempotencyKey: submission, conversation: sessionId,
          ...(handles.length && { fileRefs: handles.map(uploadId => ({ uploadId })) }),
        })
        keysRef.current.delete(`send:${sessionId}`)
        const base = stateRef.current.conversations[sessionId]?.session
        if (base === undefined) return
        const acceptedMessage: QcaEvent = { id: `a2a:${run.taskId}:user`, sessionId, type: "user.message", at, text }
        dispatch({ type: "sendOk", sessionId, session: a2aSessionOfRun(base, run), acceptedMessage, run })
        dispatch({ type: "a2aRunStarted", sessionId, runId: run.taskId, revision: run.revision })
        dispatch({ type: "refresh", sessionId })
      } catch (error) {
        dispatch({ type: "sendError", sessionId, message: messageOf(error) })
      }
    })()
  }, [gateway, dispatch])

  const sendDirect = useCallback((sessionId: string, text: string, attachmentIds: string[], keepDraft: boolean): boolean => {
    const snapshot = stateRef.current
    const entry = snapshot.conversations[sessionId]
    if ((!text && !attachmentIds.length) || entry?.pickingAttachment || !canSend(snapshot, sessionId)) return false
    const a2aBotId = botIdOfSession(sessionId)
    const peer = isA2aBot(a2aBotId)
    if (entry?.attachments?.some(file => !!file.a2a !== peer) && attachmentIds.length > 0) {
      dispatch({ type: "composerError", sessionId, error: "The connection changed. Remove the attachments and select them again." })
      return false
    }
    if (peer) {
      sendA2a(sessionId, a2aBotId!, text, attachmentIds, keepDraft)
      return true
    }
    const generation = generationRef.current
    const key = `send:${snapshot.region}:${sessionId}`
    const submission = submissionFor(key, JSON.stringify([text, attachmentIds]))
    const sentAttachments = attachmentIds.length ? { sentAttachmentIds: attachmentIds } : {}
    dispatch({ type: "sendStarted", sessionId, submission, ...(keepDraft ? {} : { sentText: text }), ...sentAttachments })
    void gateway.send({ sessionId, text, submission, ...(attachmentIds.length ? { attachmentIds } : {}) }).then(
      ({ acceptedMessage, reloadAfterSend, ...session }) => {
        const sameRequest = keysRef.current.get(key)?.submission === submission
        if (sameRequest) keysRef.current.delete(key)
        if (current(generation)) dispatch({ type: "sendOk", sessionId, session, acceptedMessage, reloadAfterSend })
        else if (sameRequest && !keepDraft) dispatch({ type: "sentWhileAway", region: snapshot.region, sessionId, text })
      },
      error => { if (current(generation)) dispatch({ type: "sendError", sessionId, message: messageOf(error) }) },
    )
    return true
  }, [gateway, dispatch, sendA2a])

  const send = useCallback((sessionId: string) => {
    const snapshot = stateRef.current
    const text = (snapshot.drafts[sessionId] ?? "").trim()
    const attachmentIds = snapshot.conversations[sessionId]?.attachments?.map(file => file.id) ?? []
    sendDirect(sessionId, text, attachmentIds, false)
  }, [sendDirect])

  const sendText = useCallback((sessionId: string, text: string): boolean => {
    const trimmed = text.trim()
    if (trimmed === "" || stateRef.current.selectedSessionId !== sessionId) return false
    return sendDirect(sessionId, trimmed, [], true)
  }, [sendDirect])

  const a2aPickFiles = async (sessionId: string) => {
    const entry = stateRef.current.conversations[sessionId]
    const botId = entry?.session?.botId
    if (!gateway.a2aPickFiles || !entry || !botId || !isA2aBot(botId) || entry.pickingAttachment || entry.sending) return
    const generation = generationRef.current
    const active = () => current(generation) && stateRef.current.conversations[sessionId]?.session?.botId === botId
    dispatch({ type: "pickAttachmentStarted", sessionId })
    try {
      const picked = await gateway.a2aPickFiles({ botId })
      if (active()) dispatch({ type: "pickAttachmentFinished", sessionId,
        files: picked.map(file => ({ id: file.handle, name: file.name, size: file.sizeBytes, a2a: true })),
      })
    } catch (error) {
      if (active()) dispatch({ type: "pickAttachmentFinished", sessionId, error: messageOf(error) })
    }
  }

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
    if (!entry || entry.sending) return
    if (entry.attachments?.some(file => file.id === attachmentId && file.a2a)) {
      dispatch({ type: "attachmentRemoved", sessionId, id: attachmentId })
      return
    }
    if (!gateway.removeAttachment) return
    const generation = generationRef.current
    dispatch({ type: "attachmentRemoved", sessionId, id: attachmentId })
    void gateway.removeAttachment({ sessionId, attachmentId }).catch(error => {
      if (current(generation)) dispatch({ type: "composerError", sessionId, error: messageOf(error) })
    })
  }, [gateway, dispatch])

  const confirm = useCallback((sessionId: string, toolUseId: string, decision: "allow" | "deny") => {
    // A2A has no approvals; a question is answered through a2aReply, never here.
    if (isA2aBot(botIdOfSession(sessionId))) return
    const snapshot = stateRef.current
    const entry = snapshot.conversations[sessionId]
    if (!entry || snapshot.selectedSessionId !== sessionId || !canRespond(entry)) return
    // A blocked custom tool needs its own client integration; a confirmation
    // here would pretend to resolve something this client cannot run.
    const conversation = entry.projection?.conversation
    const pending = conversation?.pendingTool
    if (conversation?.outcome !== "waiting" || pending?.toolUseId !== toolUseId || pending.status !== "waiting" || pending.kind === "custom") return
    const generation = generationRef.current
    const kind = `confirm:${snapshot.region}:${sessionId}:${toolUseId}`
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
    const a2aBotId = botIdOfSession(sessionId)
    if (isA2aBot(a2aBotId)) {
      const runId = entry?.a2a?.runId
      const base = entry?.session
      if (runId === undefined || base === undefined) {
        dispatch({ type: "cancelError", sessionId, message: "Nothing is running in this conversation." })
        return
      }
      dispatch({ type: "cancelStarted", sessionId })
      void (async () => {
        try {
          const backend = await backendFor(a2aBotId!)
          const run = await backend.cancel(runId)
          dispatch({ type: "cancelOk", sessionId, session: a2aSessionOfRun(base, run) })
          dispatch({ type: "refresh", sessionId })
        } catch (error) {
          dispatch({ type: "cancelError", sessionId, message: messageOf(error) })
        }
      })()
      return
    }
    const generation = generationRef.current
    const key = `cancel:${stateRef.current.region}:${sessionId}`
    const submission = submissionFor(key, "cancel")
    dispatch({ type: "cancelStarted", sessionId })
    void gateway.cancel({ sessionId, submission }).then(
      session => { keysRef.current.delete(key); if (current(generation)) dispatch({ type: "cancelOk", sessionId, session }) },
      error => { if (current(generation)) dispatch({ type: "cancelError", sessionId, message: messageOf(error) }) },
    )
  }, [gateway, dispatch])

  const startSession = useCallback((botId: string, firstForNewBot = false, modelOverride?: AgentSessionModelOverride) => {
    // An A2A conversation is created locally: the peer has no session directory.
    if (isA2aBot(botId)) {
      if (stateRef.current.sessionCreations[botId]?.status === "pending") return
      const session: QcaSession = { id: isAccountBot(botId) ? createTopicThreadId() : `a2a_${crypto.randomUUID()}`, botId, title: "", status: "idle", updatedAt: Date.now(), preview: "", outcome: "unknown" }
      dispatch({ type: "createSessionStarted", botId })
      dispatch({ type: "newConversation", session })
      return
    }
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
    credentialReads.current[region] += 1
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
    credentialReads.current[region] += 1
    dispatch({ type: "credentialBusy", region, busy: true })
    void gateway.disconnect({ region }).then(
      credential => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: credential })
        if (credential.state === "missing") dispatch({ type: "disconnected", region })
      },
      error => {
        dispatch({ type: "credentialBusy", region, busy: false })
        dispatch({ type: "credential", state: { region, state: "unavailable", detail: messageOf(error) } })
      },
    )
  }, [gateway, dispatch])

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
    // The desktop sheet can be opened for the other region as well.
    void readCredential(region === "global" ? "cn" : "global")
    void readCredential(region).then(credential => {
      if (credential?.state === "connected" && stateRef.current.region === region) refreshCatalog()
    })
  }, [readCredential, refreshCatalog])

  // ---- A2A import, removal, question reply and retry (Task 4).
  const a2aImport = useCallback((kind: "scan" | "paste") => {
    const method = kind === "scan" ? gateway.a2aScan : gateway.a2aPaste
    if (!method || stateRef.current.a2a?.import.busy) return
    dispatch({ type: "a2aImportStarted" })
    void method.call(gateway).then(
      async result => {
        if ("pmOpened" in result) {
          const before = stateRef.current
          const active = before.a2a?.import.open === true && before.a2a.import.navigation === before.navigation
          try {
            const snapshot = await gateway.pmChat?.({ op: "list" })
            const contact = snapshot?.contacts.find(item => item.id === result.contactId)
            if (!contact) throw new Error("The imported PM is not available. Refresh the agent list.")
            dispatch({ type: "a2aImportOk", bot: pmBot(contact) })
            if (!active) dispatch({ type: "pmImportOpened" })
          } catch (error) { dispatch({ type: "a2aImportError", message: messageOf(error) }) }
          return
        }
        const { bot } = result
        // A re-import replaces the stored credential: the cached backend must go.
        a2aBackends.current.delete(bot.id)
        a2aAgents.current.delete(bot.id)
        // Only a success the still-open sheet is waiting for opens a conversation;
        // a late one after Back lists the peer but never navigates (like createBot).
        const before = stateRef.current
        const active = before.a2a?.import.open === true && before.a2a.import.navigation === before.navigation
        dispatch({ type: "a2aImportOk", bot })
        if (active) {
          // A refreshed key or an address change belongs to the same peer.
          // Reconcile the selected task without replacing its thread or draft.
          const rows = before.sessionsByBot[bot.id]?.rows ?? []
          const resume = (before.selectedBotId === bot.id ? before.selectedSessionId : undefined) ?? latestSessionOf(rows)?.id
          if (resume === undefined) startSession(bot.id)
          else if (stateRef.current.selectedSessionId !== resume) dispatch({ type: "selectSession", sessionId: resume })
          else dispatch({ type: "refresh", sessionId: resume })
        }
        if (before.a2a?.load === "loading") loadA2aBots()
        discoverA2aRecent(bot.id, true)
      },
      error => dispatch({ type: "a2aImportError", message: messageOf(error) }),
    )
  }, [gateway, dispatch, startSession, loadA2aBots, discoverA2aRecent])

  const a2aRemove = useCallback((botId: string) => {
    if (!gateway.a2aRemove) return
    void gateway.a2aRemove({ botId }).then(
      () => {
        a2aBackends.current.delete(botId)
        a2aAgents.current.delete(botId)
        a2aDiscovered.current.delete(botId)
        a2aSavedJson.current.delete(botId)
        a2aPendingSnapshots.current.delete(botId)
        const timer = a2aPendingTimers.current.get(botId)
        if (timer !== undefined) { clearTimeout(timer); a2aPendingTimers.current.delete(botId) }
        dispatch({ type: "a2aRemoved", botId })
        if (stateRef.current.a2a?.load === "loading") loadA2aBots()
      },
      error => dispatch({ type: "a2aBotsError", message: messageOf(error) }),
    )
  }, [gateway, dispatch, loadA2aBots])

  const a2aReply = useCallback((sessionId: string, spokenAnswer?: string): boolean => {
    const entry = stateRef.current.conversations[sessionId]
    const runId = entry?.a2a?.runId
    const answer = (spokenAnswer ?? entry?.a2a?.answerDraft)?.trim()
    const question = entry?.a2a?.question
    if (!entry || stateRef.current.selectedSessionId !== sessionId || !canRespond(entry)) return false
    if (!answer || runId === undefined || question === undefined) return false
    if (spokenAnswer !== undefined && (entry.session?.readOnly || entry.a2a?.asks?.length || entry.projection?.conversation.pendingTool)) return false
    const botId = botIdOfSession(sessionId)
    if (botId === undefined) return false
    // The peer checks expectedRevision. This id is only for the local bubble,
    // so no second copy of the answer needs to live in the retry-key cache.
    const submission = newSubmission()
    const at = Date.now()
    // This text came from the question card, not the main composer draft.
    dispatch({ type: "sendStarted", sessionId, submission })
    void (async () => {
      try {
        const backend = await backendFor(botId)
        const run = await backend.reply(runId, { expectedRevision: entry.a2a?.revision ?? 0, message: answer })
        const base = stateRef.current.conversations[sessionId]?.session
        if (base === undefined) return
        const acceptedMessage: QcaEvent = { id: `a2a:${runId}:reply:${submission}`, sessionId, type: "user.message", at, text: answer }
        dispatch({ type: "sendOk", sessionId, session: a2aSessionOfRun(base, run), acceptedMessage, run })
        const current = stateRef.current.conversations[sessionId]?.a2a
        if (current?.runId === runId && current.question === question) {
          dispatch({ type: "a2aEvents", sessionId, events: [], question: null })
        }
        dispatch({ type: "refresh", sessionId })
      } catch (error) {
        if (stateRef.current.conversations[sessionId]?.a2a?.runId === runId) {
          dispatch({ type: "sendError", sessionId, message: messageOf(error) })
          // Another device may have answered: show what the question is now.
          if (isAccountBot(botId)) dispatch({ type: "refresh", sessionId })
        }
      }
    })()
    return true
  }, [gateway, dispatch])

  const accountDecide = useCallback((sessionId: string, ask: AccountAsk, decision: "approve" | "reject") => {
    const entry = stateRef.current.conversations[sessionId]
    const botId = botIdOfSession(sessionId)
    if (!entry || !isAccountBot(botId) || !canRespond(entry) || !entry.a2a?.asks?.some(held => held.id === ask.id)) return
    if (decision === "approve" && ask.elsewhere !== undefined) return
    dispatch({ type: "confirmStarted", sessionId, toolUseId: ask.id })
    void (async () => {
      try {
        const backend = await backendFor(botId!)
        if (ask.digest !== undefined) await backend.decideChange!(ask.id, { decision, digest: ask.digest })
        else await backend.approve(ask.runId, ask.id, { expectedRevision: ask.revision ?? 0, decision })
        const session = stateRef.current.conversations[sessionId]?.session
        if (session === undefined) return
        dispatch({ type: "confirmOk", sessionId, session })
        dispatch({ type: "refresh", sessionId })
      } catch (error) {
        // Decided on another device meanwhile, or changed since: the refresh shows what is left to decide.
        dispatch({ type: "confirmError", sessionId, message: messageOf(error) })
        dispatch({ type: "refresh", sessionId })
      }
    })()
  }, [gateway, dispatch])

  const a2aRetry = useCallback(() => {
    a2aDiscovered.current.clear()
    if (stateRef.current.a2a?.load !== "loading") loadA2aBots()
    if (stateRef.current.a2a?.account?.load !== "loading") loadAccount()
    const sessionId = stateRef.current.selectedSessionId
    if (sessionId === undefined || !isA2aBot(botIdOfSession(sessionId))) return
    const entry = stateRef.current.conversations[sessionId]
    if (entry && entry.load !== "loading" && !entry.sending && !entry.cancelling) dispatch({ type: "refresh", sessionId })
  }, [loadA2aBots, loadAccount, dispatch])

  return {
    state, dispatch, refreshCatalog, reloadSessions: loadSessions, send, sendText, confirm, cancel, createSession,
    ...(updateSessionModel && { updateSessionModel }), createBot, ...(createEnvironment && { createEnvironment }),
    ...(gateway.pickAttachment && { pickAttachment }), ...((gateway.removeAttachment || gateway.a2aPickFiles) && { removeAttachment }),
    ...(gateway.a2aPickFiles && { a2aPickFiles }),
    ...(gateway.a2aShowFile && { a2aShowFile: input => gateway.a2aShowFile!(input) }),
    ...(gateway.a2aSaveFiles && { a2aSaveFiles: input => gateway.a2aSaveFiles!(input) }),
    connect, disconnect, registerNotifications, unregisterNotifications, reloadCredentials,
    ...((gateway.a2aScan || gateway.a2aPaste) && { a2aImport }),
    ...(gateway.a2aRemove && { a2aRemove }),
    ...(gateway.a2aBots && gateway.a2aBackend && { a2aReply, a2aRetry }),
    ...(gateway.account && {
      accountRefresh: loadAccount, accountDecide,
      accountSignIn: () => accountChange(gateway.accountSignIn && (() => gateway.accountSignIn!())),
      accountSignOut: () => accountChange(gateway.accountSignOut && (() => gateway.accountSignOut!())),
    }),
  }
}
