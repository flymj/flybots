// Pure A2A conversation history persistence & ListTasks reconciliation helpers.
// No DOM, Electron, Capacitor, Node, credential, origin or URL lives here.
import type { RunArtifact, RunView } from "../../vendor/voxloom-agent-client/src/types.ts"
import type { QcaEvent, QcaMessage, QcaOutcome, QcaSession } from "./model.ts"
import { applyEvents, initProjection, type QcaProjectionState } from "./projection.ts"

export type A2aStoredFiles = Record<string, { runId: string; sent: RunArtifact[]; received: RunArtifact[] }>

export type A2aStoredConversation = {
  session: QcaSession
  messages: QcaMessage[]
  runId?: string
  question?: string
  revision?: number
  files?: A2aStoredFiles
}

export type A2aBotHistorySnapshot = {
  version: 1
  botId: string
  conversations: A2aStoredConversation[]
}

export type A2aHistoryMap = Record<string, A2aBotHistorySnapshot>

export const MAX_A2A_HISTORY_CONVERSATIONS = 50
export const MAX_A2A_HISTORY_MESSAGES = 200
export const MAX_A2A_HISTORY_TEXT_CHARS = 32_000
export const MAX_A2A_HISTORY_FILE_RUNS = 50
export const MAX_A2A_HISTORY_FILES_PER_SIDE = 16
export const MAX_A2A_HISTORY_BOT_BYTES = 512 * 1024

const VALID_OUTCOMES = new Set<QcaOutcome>(["running", "waiting", "complete", "failed", "cancelled", "unavailable", "unknown"])
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function clampText(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  return value.length > max ? value.slice(0, max) : value
}

function finiteTime(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

function sanitizeArtifact(raw: unknown): RunArtifact | null {
  if (!isRecord(raw)) return null
  const artifactId = typeof raw.artifactId === "string" && raw.artifactId.length > 0 && raw.artifactId.length <= 200 ? raw.artifactId : null
  const revisionId = typeof raw.revisionId === "string" && raw.revisionId.length > 0 && raw.revisionId.length <= 200 ? raw.revisionId : null
  const name = typeof raw.name === "string" && raw.name.length > 0 && raw.name.length <= 512 ? raw.name : null
  const mediaType = typeof raw.mediaType === "string" && raw.mediaType.length > 0 && raw.mediaType.length <= 200 ? raw.mediaType : null
  const sizeBytes = typeof raw.sizeBytes === "number" && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0 ? Math.floor(raw.sizeBytes) : null
  const sha256 = typeof raw.sha256 === "string" && raw.sha256.length <= 128 ? raw.sha256 : ""
  const kind = raw.kind === "file" || raw.kind === "text" || raw.kind === "json" ? raw.kind : "file"
  const createdAt = finiteTime(raw.createdAt, 0)
  const description = typeof raw.description === "string" && raw.description.length > 0 ? clampText(raw.description, 512) : undefined
  const rawDir = isRecord(raw.source) ? raw.source.direction : undefined
  const source = rawDir === "sent" || rawDir === "received" ? { direction: rawDir } : undefined
  if (artifactId === null || revisionId === null || name === null || mediaType === null || sizeBytes === null) return null
  return {
    artifactId,
    revisionId,
    name,
    mediaType,
    sizeBytes,
    sha256,
    kind,
    createdAt,
    ...(description !== undefined ? { description } : {}),
    ...(source !== undefined ? { source } : {}),
  }
}

function sanitizeFiles(raw: unknown): A2aStoredFiles | undefined {
  if (!isRecord(raw)) return undefined
  const entries = Object.entries(raw)
  if (entries.length === 0) return undefined
  const out: A2aStoredFiles = {}
  let count = 0
  for (const [key, value] of entries.slice(-MAX_A2A_HISTORY_FILE_RUNS)) {
    if (!key || key.length > 200 || !isRecord(value)) continue
    const runId = typeof value.runId === "string" && value.runId.length > 0 && value.runId.length <= 200 ? value.runId : null
    if (runId === null) continue
    const sent = Array.isArray(value.sent)
      ? value.sent.map(sanitizeArtifact).filter((item): item is RunArtifact => item !== null).slice(0, MAX_A2A_HISTORY_FILES_PER_SIDE)
      : []
    const received = Array.isArray(value.received)
      ? value.received.map(sanitizeArtifact).filter((item): item is RunArtifact => item !== null).slice(0, MAX_A2A_HISTORY_FILES_PER_SIDE)
      : []
    if (sent.length === 0 && received.length === 0) continue
    out[key] = { runId, sent, received }
    count += 1
  }
  return count > 0 ? out : undefined
}

function sanitizeMessage(raw: unknown): QcaMessage | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === "string" && raw.id.length > 0 && raw.id.length <= 256 ? raw.id : null
  const role = raw.role === "user" || raw.role === "agent" ? raw.role : null
  if (id === null || role === null) return null
  return {
    id,
    role,
    text: clampText(raw.text, MAX_A2A_HISTORY_TEXT_CHARS),
    at: finiteTime(raw.at, 0),
    streaming: false,
  }
}

function sanitizeSession(raw: unknown, botId: string): QcaSession | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === "string" && SAFE_ID.test(raw.id) ? raw.id : null
  if (id === null) return null
  if (raw.botId !== undefined && raw.botId !== botId) return null
  const rawOutcome = typeof raw.outcome === "string" && VALID_OUTCOMES.has(raw.outcome as QcaOutcome) ? (raw.outcome as QcaOutcome) : "unknown"
  const status = typeof raw.status === "string" && raw.status.length > 0 && raw.status.length <= 40 ? raw.status : (rawOutcome === "running" ? "running" : "idle")
  return {
    id,
    botId,
    title: clampText(raw.title, 200),
    status,
    updatedAt: finiteTime(raw.updatedAt, 0),
    preview: clampText(raw.preview, 200),
    outcome: rawOutcome,
  }
}

function sanitizeConversation(raw: unknown, botId: string): A2aStoredConversation | null {
  if (!isRecord(raw)) return null
  const session = sanitizeSession(raw.session, botId)
  if (session === null) return null
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
  const seen = new Set<string>()
  const messages: QcaMessage[] = []
  for (const item of rawMessages) {
    const msg = sanitizeMessage(item)
    if (msg === null || seen.has(msg.id)) continue
    seen.add(msg.id)
    messages.push(msg)
  }
  const boundedMessages = messages.slice(-MAX_A2A_HISTORY_MESSAGES)
  const runId = typeof raw.runId === "string" && raw.runId.length > 0 && raw.runId.length <= 200 ? raw.runId : undefined
  const question = typeof raw.question === "string" && raw.question.length > 0 ? clampText(raw.question, 4_000) : undefined
  const revision = typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : undefined
  const files = sanitizeFiles(raw.files)
  if (boundedMessages.length === 0 && runId === undefined && session.preview === "" && files === undefined) return null
  return {
    session,
    messages: boundedMessages,
    ...(runId !== undefined ? { runId } : {}),
    ...(question !== undefined ? { question } : {}),
    ...(revision !== undefined ? { revision } : {}),
    ...(files !== undefined ? { files } : {}),
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Validates and bounds one bot's A2A history snapshot deterministically. Returns null if the top-level shape is unusable. */
export function sanitizeA2aBotHistory(raw: unknown, expectedBotId?: string): A2aBotHistorySnapshot | null {
  if (!isRecord(raw)) return null
  const botId = expectedBotId ?? (typeof raw.botId === "string" ? raw.botId : "")
  if (!SAFE_ID.test(botId)) return null
  if (expectedBotId !== undefined && raw.botId !== undefined && raw.botId !== expectedBotId) return null
  const rawConversations = Array.isArray(raw.conversations) ? raw.conversations : []
  const bySession = new Map<string, A2aStoredConversation>()
  for (const item of rawConversations) {
    const conv = sanitizeConversation(item, botId)
    if (conv === null) continue
    const prev = bySession.get(conv.session.id)
    if (prev === undefined || conv.session.updatedAt >= prev.session.updatedAt) bySession.set(conv.session.id, conv)
  }
  const sorted = [...bySession.values()]
    .sort((a, b) => (b.session.updatedAt - a.session.updatedAt) || b.session.id.localeCompare(a.session.id))
    .slice(0, MAX_A2A_HISTORY_CONVERSATIONS)

  const snapshot: A2aBotHistorySnapshot = { version: 1, botId, conversations: sorted }
  // Enforce the per-bot storage budget deterministically: drop oldest conversations first, then oldest messages.
  while (byteLength(JSON.stringify(snapshot)) > MAX_A2A_HISTORY_BOT_BYTES && snapshot.conversations.length > 1) {
    snapshot.conversations.pop()
  }
  if (snapshot.conversations.length === 1) {
    const only = snapshot.conversations[0]!
    while (byteLength(JSON.stringify(snapshot)) > MAX_A2A_HISTORY_BOT_BYTES && only.messages.length > 1) {
      only.messages.shift()
    }
    if (byteLength(JSON.stringify(snapshot)) > MAX_A2A_HISTORY_BOT_BYTES && only.messages.length === 1) {
      only.messages[0] = { ...only.messages[0]!, text: only.messages[0]!.text.slice(0, 8_000) }
    }
  }
  return snapshot
}

/** Sanitizes a map of `{ [botId]: A2aBotHistorySnapshot }`. Malformed entries are ignored. */
export function sanitizeA2aHistoryMap(raw: unknown): A2aHistoryMap {
  if (!isRecord(raw)) return {}
  const out: A2aHistoryMap = {}
  for (const [botId, value] of Object.entries(raw)) {
    const clean = sanitizeA2aBotHistory(value, botId)
    if (clean !== null && clean.conversations.length > 0) out[botId] = clean
  }
  return out
}

function outcomeOfRunStatus(status: string): QcaOutcome {
  switch (status) {
    case "completed": return "complete"
    case "failed": return "failed"
    case "cancelled": return "cancelled"
    case "waiting_for_input":
    case "waiting_for_approval": return "waiting"
    case "queued":
    case "running": return "running"
    default: return "unknown"
  }
}

function statusEventForOutcome(sessionId: string, outcome: QcaOutcome, at: number, idPrefix: string): QcaEvent | null {
  if (outcome === "complete") return { id: `${idPrefix}:end`, sessionId, type: "session.status_idle", stopReason: "end_turn", at }
  if (outcome === "cancelled") return { id: `${idPrefix}:end`, sessionId, type: "session.status_idle", stopReason: "cancelled", at }
  if (outcome === "failed") return { id: `${idPrefix}:end`, sessionId, type: "session.status_idle", stopReason: "error", at }
  if (outcome === "waiting") return { id: `${idPrefix}:wait`, sessionId, type: "session.status_idle", stopReason: "requires_action", at }
  if (outcome === "running") return { id: `${idPrefix}:run`, sessionId, type: "session.status_running", at }
  return null
}

/** Rebuilds a live QcaProjectionState from a persisted A2A conversation so every restored message id is in `applied`. */
export function hydrateA2aProjection(stored: A2aStoredConversation): QcaProjectionState {
  const sessionId = stored.session.id
  const events: QcaEvent[] = stored.messages.map(msg => ({
    id: msg.id,
    sessionId,
    type: msg.role === "user" ? "user.message" : "agent.message",
    at: msg.at,
    text: msg.text,
  }))
  const status = statusEventForOutcome(sessionId, stored.session.outcome, stored.session.updatedAt, `a2a:hydrated:${sessionId}`)
  if (status !== null) events.push(status)
  const projected = applyEvents(initProjection(stored.session), events)
  // Keep persisted preview & updatedAt if the messages alone had a different truncation or timestamp.
  return {
    ...projected,
    conversation: {
      ...projected.conversation,
      preview: stored.session.preview || projected.conversation.preview,
      updatedAt: Math.max(stored.session.updatedAt, projected.conversation.updatedAt),
    },
  }
}

/** Collects sent/received file artifacts from one RunView into the per-prompt `a2aFiles` map. */
export function mergeRunArtifacts(held: A2aStoredFiles | undefined, run: RunView): A2aStoredFiles | undefined {
  const artifacts = run.artifacts
  if (!artifacts?.length) return held
  const id = `a2a:${run.taskId}:user`
  const previous = held?.[id]
  const byRev = new Map([...(previous?.sent ?? []), ...(previous?.received ?? []), ...artifacts].map(file => [file.revisionId, file]))
  const sent: RunArtifact[] = []
  const received: RunArtifact[] = []
  for (const file of byRev.values()) {
    const clean = sanitizeArtifact(file)
    if (clean === null) continue
    if (clean.source?.direction === "sent") sent.push(clean)
    else received.push(clean)
  }
  if (!sent.length && !received.length) return held
  return { ...(held ?? {}), [id]: { runId: run.taskId, sent, received } }
}

/**
 * Reconciles an ordered list of runs (`conversationRuns` / `ListTasks`, oldest first) against the locally held
 * messages and artifacts for one A2A conversation. Emits idempotent user + agent events with ZERO duplicates.
 */
export function a2aReconcileHistoryRuns(
  sessionId: string,
  runs: readonly RunView[],
  held: readonly QcaMessage[],
  heldFiles?: A2aStoredFiles,
): { events: QcaEvent[]; files: A2aStoredFiles | undefined; latest: RunView | undefined } {
  const events: QcaEvent[] = []
  const seenIds = new Set(held.map(msg => msg.id))
  const seenAgentBodyByRun = new Map<string, QcaMessage[]>()
  for (const msg of held) {
    if (msg.role !== "agent") continue
    const match = /^a2a:(.+):(?:body:|result$)/u.exec(msg.id)
    if (!match) continue
    const list = seenAgentBodyByRun.get(match[1]!) ?? []
    list.push(msg)
    seenAgentBodyByRun.set(match[1]!, list)
  }
  let files = heldFiles
  for (const run of runs) {
    files = mergeRunArtifacts(files, run)
    const promptId = `a2a:${run.taskId}:user`
    if (!seenIds.has(promptId) && (run.input !== "" || (run.artifacts?.length ?? 0) > 0)) {
      events.push({ id: promptId, sessionId, type: "user.message", at: run.createdAt, text: run.input })
      seenIds.add(promptId)
    }
    const resultText = run.result?.text ?? ""
    if (resultText !== "") {
      const existingBodies = seenAgentBodyByRun.get(run.taskId) ?? []
      const partial = existingBodies.findLast(msg => msg.streaming)
      if (partial || !existingBodies.some(msg => msg.text === resultText)) {
        const scope = `a2a:${run.taskId}:body:`
        let index = existingBodies.length
        while (seenIds.has(`${scope}${index}`)) index += 1
        const bodyId = partial?.id ?? `${scope}${index}`
        const at = run.result?.completedAt ?? run.createdAt
        events.push({ id: bodyId, sessionId, type: "agent.message", at, text: resultText })
        seenIds.add(bodyId)
        existingBodies.push({ id: bodyId, role: "agent", text: resultText, at, streaming: false })
        seenAgentBodyByRun.set(run.taskId, existingBodies)
      }
    }
  }
  const latest = runs.at(-1)
  if (latest !== undefined) {
    const outcome = outcomeOfRunStatus(latest.status)
    const at = latest.result?.completedAt ?? latest.createdAt
    const status = statusEventForOutcome(sessionId, outcome, at, `a2a:${latest.taskId}:status:${latest.status}`)
    if (status !== null) events.push(status)
  }
  return { events, files, latest }
}

/**
 * Groups caller-scoped `listRecentRuns` tasks from a VoxLoom A2A server into persisted conversations by `contextId`.
 * Used to recover past A2A history on a fresh device or first upgrade before local history exists.
 */
export function groupA2aRecentRuns(
  botId: string,
  recent: ReadonlyArray<{ conversationId: string; run: RunView }>,
): A2aStoredConversation[] {
  const byContext = new Map<string, RunView[]>()
  for (const item of recent) {
    if (!SAFE_ID.test(item.conversationId) || item.conversationId === "flybots-key-check") continue
    const list = byContext.get(item.conversationId) ?? []
    if (!list.some(existing => existing.taskId === item.run.taskId)) list.push(item.run)
    byContext.set(item.conversationId, list)
  }
  const out: A2aStoredConversation[] = []
  for (const [sessionId, runs] of byContext) {
    runs.sort((a, b) => (a.createdAt - b.createdAt) || a.taskId.localeCompare(b.taskId))
    const messages: QcaMessage[] = []
    let files: A2aStoredFiles | undefined
    let title = ""
    let preview = ""
    let updatedAt = 0
    for (const run of runs) {
      files = mergeRunArtifacts(files, run)
      if (!title && (run.title || run.input)) title = (run.title || run.input).replace(/\s+/gu, " ").trim().slice(0, 80)
      if (run.input !== "" || (run.artifacts?.length ?? 0) > 0) {
        messages.push({ id: `a2a:${run.taskId}:user`, role: "user", text: run.input, at: run.createdAt, streaming: false })
        if (run.input.trim()) preview = run.input.replace(/\s+/gu, " ").trim().slice(0, 140)
      }
      const replyText = run.result?.text ?? ""
      const completedAt = run.result?.completedAt ?? run.createdAt
      if (replyText !== "") {
        messages.push({ id: `a2a:${run.taskId}:body:0`, role: "agent", text: replyText, at: completedAt, streaming: false })
        preview = replyText.replace(/\s+/gu, " ").trim().slice(0, 140)
      }
      updatedAt = Math.max(updatedAt, run.createdAt, completedAt)
    }
    const latest = runs.at(-1)
    if (latest === undefined) continue
    const outcome = outcomeOfRunStatus(latest.status)
    const session: QcaSession = {
      id: sessionId,
      botId,
      title,
      status: outcome === "running" ? "running" : "idle",
      updatedAt,
      preview,
      outcome,
    }
    const clean = sanitizeConversation({
      session,
      messages,
      runId: latest.taskId,
      ...(latest.question ? { question: latest.question } : {}),
      revision: latest.revision,
      ...(files ? { files } : {}),
    }, botId)
    if (clean !== null) out.push(clean)
  }
  return out.sort((a, b) => (b.session.updatedAt - a.session.updatedAt) || b.session.id.localeCompare(a.session.id))
}
