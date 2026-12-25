// The deterministic QCA projection: pure functions from Forward history pages
// and stream frames to Bot, Session and Conversation views. No DOM, Electron,
// Capacitor, Node, PAT or URL is touched here. QCA remains authoritative; this
// reducer only reconstructs what the events establish, and `idle` by itself
// never becomes success.
import type {
  QcaBot, QcaBotRow, QcaConversation, QcaEvent, QcaMessage, QcaOutcome,
  QcaImage, QcaSession, QcaStep, QcaTool,
} from "./model.ts"

const PREVIEW_MAX = 140

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content.map(block => {
    const part = record(block)
    return part?.type === "text" && typeof part.text === "string" ? part.text : ""
  }).join("")
}

function firstDetail(values: readonly unknown[]): string | undefined {
  const found = values.find(value => typeof value === "string" && value.trim() !== "")
  return typeof found === "string" ? found : undefined
}

/** The evaluated permission when QCA established one; absence never guesses `allow`. */
function permission(row: Record<string, unknown>): "allow" | "ask" | "deny" | undefined {
  const direct = row.evaluated_permission
  if (direct === "allow" || direct === "ask" || direct === "deny") return direct
  const evaluation = record(row.evaluation)
  const auto = record(evaluation?.evaluated_permission)
  const decided = auto?.type
  if (decided === "allow" || decided === "ask" || decided === "deny") return decided
  if (evaluation?.type === "always_ask") return "ask"
  return undefined
}

/**
 * Parses one captured Forward Event or stream frame into the typed contract.
 * Unreadable frames and non-text deltas return `undefined`. Every readable
 * envelope survives: unknown event types, confirmations without an explicit
 * `allow`/`deny` result, and tool results without a usable tool-use ID become
 * envelope-only events so history paging still advances past them — an invalid
 * payload must never stall the cursor, and never fabricates a tool resolution.
 */
export function normalizeQcaEvent(raw: unknown): QcaEvent | undefined {
  const row = record(raw)
  if (!row) return undefined
  const { id, session_id: sessionId, type } = row
  if (typeof id !== "string" || !id || typeof sessionId !== "string" || !sessionId || typeof type !== "string" || !type) return undefined
  const processed = typeof row.processed_at === "string" ? Date.parse(row.processed_at) : Number.NaN
  const base: QcaEvent = { id, sessionId, type, at: Number.isFinite(processed) ? processed : 0 }
  switch (type) {
    case "user.message":
    case "agent.message":
      return { ...base, text: contentText(row.content) }
    case "event_delta": {
      const eventId = row.event_id
      const content = record(record(row.delta)?.content)
      if (typeof eventId !== "string" || !eventId || content?.type !== "text" || typeof content.text !== "string") return undefined
      return { ...base, delta: { eventId, text: content.text } }
    }
    case "session.status_idle": {
      const reason = record(row.stop_reason)
      const stopReason = reason?.type
      if (typeof stopReason !== "string" || !stopReason) return base
      const error = record(reason?.error)
      const detail = firstDetail([reason?.message, error?.message, reason?.error, error?.code])
      return { ...base, stopReason, ...(detail !== undefined ? { text: detail } : {}) }
    }
    case "session.error": {
      const error = record(row.error)
      const detail = firstDetail([row.message, error?.message, error?.code])
      const retrying = record(error?.retry_status)?.type === "retrying"
      return {
        ...base,
        ...(detail !== undefined ? { text: detail } : {}),
        ...(retrying ? { retrying: true } : {}),
      }
    }
    case "agent.tool_use":
    case "agent.mcp_tool_use":
    case "agent.custom_tool_use": {
      const kind: QcaTool["kind"] = type === "agent.tool_use" ? "builtin" : type === "agent.mcp_tool_use" ? "mcp" : "custom"
      const decided = permission(row)
      const status: QcaTool["status"] = kind === "custom" ? "blocked"
        : decided === "allow" ? "running"
        : decided === "deny" ? "failed"
        : "waiting"
      const server = typeof row.mcp_server_name === "string" && row.mcp_server_name ? row.mcp_server_name : undefined
      return {
        ...base,
        tool: {
          toolUseId: id,
          name: typeof row.name === "string" ? row.name : "",
          kind,
          input: record(row.input) ?? {},
          status,
          ...(server !== undefined ? { server } : {}),
        },
      }
    }
    case "user.tool_confirmation": {
      const toolUseId = row.tool_use_id
      // An unusable confirmation stays envelope-only: the cursor advances past
      // it, but no tool resolution is invented from a malformed payload.
      if (typeof toolUseId !== "string" || !toolUseId) return base
      const result = row.result
      if (result !== "allow" && result !== "deny") return base
      if (result === "allow") {
        return { ...base, tool: { toolUseId, name: "", kind: "builtin", input: {}, status: "running" } }
      }
      const denyMessage = typeof row.deny_message === "string" && row.deny_message.trim() !== "" ? row.deny_message : "The user denied this tool call."
      return { ...base, tool: { toolUseId, name: "", kind: "builtin", input: {}, status: "failed", result: denyMessage } }
    }
    case "agent.tool_result":
    case "user.tool_result":
    case "user.custom_tool_result":
    case "agent.mcp_tool_result": {
      const toolUseId = row.tool_use_id ?? row.custom_tool_use_id ?? row.mcp_tool_use_id
      // Same paging rule as confirmations: an orphan result advances the cursor
      // as an envelope-only event instead of stalling history pagination.
      if (typeof toolUseId !== "string" || !toolUseId) return base
      const text = contentText(row.content)
      return {
        ...base,
        tool: {
          toolUseId, name: "", kind: "builtin", input: {},
          status: row.is_error === true ? "failed" : "done",
          ...(text ? { result: text } : {}),
        },
      }
    }
    default:
      return base
  }
}

/**
 * An append-only membership snapshot. Snapshots share one insertion-index map,
 * so `add` is O(1) on the linear stream path and never copies the whole set;
 * older snapshots never observe later additions. Forking from an older
 * snapshot copies the index so no other snapshot can change.
 */
export type QcaSeenIds = ReadonlySet<string> & {
  /** Returns a new snapshot including `id`; this snapshot is never mutated. */
  add(id: string): QcaSeenIds
}

function seenIds(index: Map<string, number>, count: number): QcaSeenIds {
  const snapshot: QcaSeenIds = {
    get size() { return count },
    has(id) {
      const order = index.get(id)
      return order !== undefined && order < count
    },
    add(id) {
      const order = index.get(id)
      if (order !== undefined && order < count) return snapshot
      if (index.size !== count || order !== undefined) {
        // Branching from an older snapshot: fork so later snapshots stay intact.
        const forked = new Map<string, number>()
        for (const [key, position] of index) if (position < count) forked.set(key, position)
        forked.set(id, count)
        return seenIds(forked, count + 1)
      }
      index.set(id, count)
      return seenIds(index, count + 1)
    },
    *keys(): Generator<string, undefined> { for (const [key, position] of index) if (position < count) yield key },
    values() { return snapshot.keys() },
    *entries(): Generator<[string, string], undefined> { for (const key of snapshot.keys()) yield [key, key] as [string, string] },
    forEach(callback, thisArg) { for (const key of snapshot.keys()) callback.call(thisArg, key, key, snapshot) },
    [Symbol.iterator]() { return snapshot.keys() },
  }
  return snapshot
}

const emptySeenIds = (): QcaSeenIds => seenIds(new Map(), 0)

/** Incremental whitespace-collapsed preview accumulation for the streaming tail. */
export type QcaPreviewDraft = { messageId: string; out: string; pendingSpace: boolean; locked: boolean }

/** The reducer's durable state: the view plus the deduplication bookkeeping behind it. */
export type QcaProjectionState = {
  conversation: QcaConversation
  /** Complete Event IDs already applied once. */
  applied: QcaSeenIds
  /** Delta frame IDs already assembled (frames carry their own IDs). */
  frames: QcaSeenIds
  /** Parent message IDs whose final buffered event already replaced the deltas. */
  finalized: QcaSeenIds
  /** Bounded preview accumulation so streaming appends never rescan the full text. */
  previewDraft?: QcaPreviewDraft
  /** A user.interrupt was seen in the current turn and no idle consumed it yet. */
  interrupted: boolean
}

function outcomeOfStatus(status: string): QcaOutcome {
  if (status === "running" || status === "rescheduling" || status === "canceling") return "running"
  if (status === "terminated") return "unavailable"
  return "unknown"
}

/** Starts a projection from the Session read; an idle session alone establishes no outcome. */
export function initProjection(session: QcaSession): QcaProjectionState {
  return {
    conversation: {
      sessionId: session.id,
      status: session.status,
      outcome: outcomeOfStatus(session.status),
      messages: [],
      steps: [],
      preview: "",
      updatedAt: session.updatedAt,
    },
    applied: emptySeenIds(),
    frames: emptySeenIds(),
    finalized: emptySeenIds(),
    interrupted: false,
  }
}

function previewOf(messages: readonly QcaMessage[]): string {
  const last = messages[messages.length - 1]
  if (!last) return ""
  const text = last.text.replace(/\s+/gu, " ").trim().slice(0, PREVIEW_MAX)
  return text || (last.images?.length ? (last.images.length === 1 ? "Image" : `${last.images.length} images`) : "")
}

const emptyPreview = (messageId: string): QcaPreviewDraft => ({ messageId, out: "", pendingSpace: false, locked: false })

/**
 * Feeds one chunk through the same collapse-and-bound rule as `previewOf`,
 * touching only the chunk. Once 140 characters plus a following non-space are
 * collected the preview can no longer change, so later chunks are skipped.
 */
function feedPreview(draft: QcaPreviewDraft, chunk: string): QcaPreviewDraft {
  let out = draft.out
  let pendingSpace = draft.pendingSpace
  let locked = draft.locked
  for (const ch of chunk) {
    if (locked) break
    if (/\s/u.test(ch)) {
      if (out.length > 0) pendingSpace = true
    } else {
      if (pendingSpace) { out += " "; pendingSpace = false }
      out += ch
      if (out.length > PREVIEW_MAX) locked = true
    }
  }
  return { messageId: draft.messageId, out, pendingSpace, locked }
}

function pendingOf(steps: readonly QcaStep[], outcome: QcaOutcome): QcaTool | undefined {
  if (outcome === "complete" || outcome === "cancelled" || outcome === "failed" || outcome === "unavailable") return undefined
  for (let index = steps.length - 1; index >= 0; index--) {
    const tool = steps[index]?.tool
    if (tool && (tool.status === "waiting" || tool.status === "blocked")) return tool
  }
  return undefined
}

function idleOutcome(stopReason: string | undefined, interrupted: boolean): QcaOutcome {
  switch (stopReason) {
    case "end_turn": return "complete"
    case "requires_action": return "waiting"
    case "error": return "failed"
    case "cancelled":
    case "canceled":
    case "interrupted": return "cancelled"
    default: return interrupted ? "cancelled" : "unknown"
  }
}

/** The mutable working copy behind one fold; nothing in it aliases the input state's arrays or maps. */
type Draft = {
  conversation: QcaConversation
  applied: QcaSeenIds
  frames: QcaSeenIds
  finalized: QcaSeenIds
  /** The input state's tail message, shared by reference; an unchanged tail needs no preview rescan. */
  baseLast: QcaMessage | undefined
  previewDraft: QcaPreviewDraft | undefined
  interrupted: boolean
}

function beginDraft(state: QcaProjectionState): Draft {
  return {
    conversation: {
      ...state.conversation, messages: [...state.conversation.messages], steps: [...state.conversation.steps],
      ...(state.conversation.trace !== undefined ? { trace: [...state.conversation.trace] } : {}),
    },
    applied: state.applied,
    frames: state.frames,
    finalized: state.finalized,
    baseLast: state.conversation.messages[state.conversation.messages.length - 1],
    previewDraft: state.previewDraft,
    interrupted: state.interrupted,
  }
}

function finish(draft: Draft): QcaProjectionState {
  const view = draft.conversation
  Object.freeze(view.messages)
  Object.freeze(view.steps)
  if (view.trace !== undefined) Object.freeze(view.trace)
  Object.freeze(view)
  return Object.freeze({
    conversation: view,
    applied: draft.applied,
    frames: draft.frames,
    finalized: draft.finalized,
    interrupted: draft.interrupted,
    ...(draft.previewDraft !== undefined ? { previewDraft: draft.previewDraft } : {}),
  })
}

/** Appends in arrival order; only a genuinely out-of-order arrival pays for a sort. */
function pushMessage(draft: Draft, message: QcaMessage): void {
  const messages = draft.conversation.messages
  const last = messages[messages.length - 1]
  messages.push(message)
  if (last && last.at > message.at) messages.sort((a, b) => a.at - b.at)
}

function pushStep(draft: Draft, step: QcaStep): void {
  const steps = draft.conversation.steps
  const last = steps[steps.length - 1]
  steps.push(step)
  if (last && last.at > step.at) steps.sort((a, b) => a.at - b.at)
}

function refreshPreview(draft: Draft): void {
  const view = draft.conversation
  const last = view.messages[view.messages.length - 1]
  if (!last) { view.preview = ""; draft.previewDraft = undefined; return }
  const pending = draft.previewDraft
  if (pending && pending.messageId === last.id && last.streaming) {
    view.preview = pending.out.slice(0, PREVIEW_MAX)
    return
  }
  // Messages are replaced, never mutated: the same tail object as the input
  // state means the copied preview already describes it. No full-text rescan.
  if (last === draft.baseLast) return
  view.preview = previewOf(view.messages)
  draft.previewDraft = last.streaming ? feedPreview(emptyPreview(last.id), last.text) : undefined
}

function refreshPending(draft: Draft): void {
  const view = draft.conversation
  const pending = pendingOf(view.steps, view.outcome)
  if (pending !== undefined) view.pendingTool = pending
  else delete view.pendingTool
}

function advanceCursor(draft: Draft, event: QcaEvent): void {
  const view = draft.conversation
  view.cursor = event.id
  view.updatedAt = Math.max(view.updatedAt, event.at)
}

/**
 * Applies one delta frame on the normal, live append path.
 *
 * Replay boundary (Task 2 adapter owns recovery, this reducer never guesses):
 * - Frames carrying their own Event ID deduplicate by that ID. A redelivered
 *   frame changes nothing at all — including the cursor, which must never
 *   regress to an earlier frame because of a duplicate.
 * - Frames sharing the parent's Event ID ALWAYS append. Identical consecutive
 *   chunks ("ha", "ha", "ha") and repeated markdown separators are legitimate
 *   model output; per-chunk text equality cannot distinguish them from replays,
 *   so no such heuristic runs here.
 * - The final buffered `agent.message` replaces the assembled text in place
 *   and finalizes the parent; later deltas for it only advance the cursor.
 *
 * Reconnect recovery therefore belongs to the adapter: rebuild from history
 * using the durable cursor first, then resume the stream with Last-Event-ID.
 * Old deltas are never re-fed into this append path.
 */
function reduceDelta(draft: Draft, event: QcaEvent, delta: { eventId: string; text: string }): boolean {
  const view = draft.conversation
  const parent = delta.eventId
  const ownId = event.id !== parent
  if (ownId) {
    if (draft.frames.has(event.id)) return false
    draft.frames = draft.frames.add(event.id)
  }
  if (draft.finalized.has(parent)) { advanceCursor(draft, event); return true }
  const messages = view.messages
  const index = messages.findIndex(message => message.id === parent && message.role === "agent")
  const existing = index >= 0 ? messages[index] : undefined
  if (existing) {
    // Appending keeps the message's timestamp, so the order never changes.
    messages[index] = { ...existing, text: existing.text + delta.text }
  } else {
    pushMessage(draft, { id: parent, role: "agent", text: delta.text, at: event.at, streaming: true })
  }
  const last = messages[messages.length - 1]
  if (last && last.id === parent && last.role === "agent") {
    let pending = draft.previewDraft
    if (!pending || pending.messageId !== parent) pending = feedPreview(emptyPreview(parent), existing ? existing.text : "")
    pending = feedPreview(pending, delta.text)
    draft.previewDraft = pending
    view.preview = pending.out.slice(0, PREVIEW_MAX)
  }
  // A delta to a non-tail message leaves the tail — the preview's only input —
  // untouched, so the existing preview and any tail draft stay valid as-is.
  advanceCursor(draft, event)
  return true
}

function messageImages(images: QcaEvent["images"], held?: QcaMessage): { images?: QcaImage[] } {
  const valid = Array.isArray(images) ? images.filter(image => image && typeof image.id === "string" && /^[a-f0-9]{64}$/u.test(image.id)
    && Number.isSafeInteger(image.width) && image.width > 0 && Number.isSafeInteger(image.height) && image.height > 0) : undefined
  if (valid?.length) return { images: valid.map(({ id, width, height }) => ({ id, width, height })) }
  return held?.images ? { images: held.images } : {}
}

/** The turn an event at `at` belongs to: the last user message before it. */
function turnKey(view: QcaConversation, at: number): string {
  for (let index = view.messages.length - 1; index >= 0; index--) {
    const message = view.messages[index]!
    if (message.role === "user" && message.at <= at) return message.id
  }
  return ""
}

function setTurnEnd(view: QcaConversation, at: number, outcome: QcaOutcome | undefined): void {
  const key = turnKey(view, at)
  if (outcome === undefined && view.turnEnds?.[key] === undefined) return
  const ends = { ...view.turnEnds }
  if (outcome === undefined) delete ends[key]
  else ends[key] = { outcome, at }
  view.turnEnds = ends
}

/** Applies one event to the mutable draft; returns whether anything changed. */
function reduce(draft: Draft, event: QcaEvent): boolean {
  const view = draft.conversation
  if (event.sessionId !== view.sessionId) return false
  if (event.delta) return reduceDelta(draft, event, event.delta)

  if (draft.applied.has(event.id)) {
    if (!event.images?.length || (event.type !== "user.message" && event.type !== "agent.message")) return false
    const role = event.type === "user.message" ? "user" : "agent"
    const index = view.messages.findIndex(message => message.id === event.id && message.role === role)
    const held = view.messages[index]
    const images = messageImages(event.images)
    if (!held || held.images?.length || !images.images) return false
    view.messages[index] = { ...held, ...images }
    refreshPreview(draft)
    return true
  }
  draft.applied = draft.applied.add(event.id)
  const messages = view.messages
  const steps = view.steps

  switch (event.type) {
    case "user.message": {
      const acknowledged = messages.findIndex(held => held.id === event.id)
      const message: QcaMessage = {
        id: event.id, role: "user", text: event.text ?? "", at: event.at, streaming: false,
        ...messageImages(event.images, messages[acknowledged]),
      }
      if (acknowledged === -1) pushMessage(draft, message)
      else {
        const held = messages[acknowledged]
        messages[acknowledged] = message
        if (held?.at !== message.at) messages.sort((a, b) => a.at - b.at)
      }
      view.outcome = "running"
      draft.interrupted = false
      delete view.error
      if (view.trace?.length) view.earlierTrace = [...(view.earlierTrace ?? []), ...view.trace].slice(-300)
      delete view.trace
      break
    }
    case "agent.message": {
      draft.finalized = draft.finalized.add(event.id)
      const index = messages.findIndex(message => message.id === event.id && message.role === "agent")
      const existing = index >= 0 ? messages[index] : undefined
      const final: QcaMessage = {
        id: event.id, role: "agent", text: event.text ?? "", at: existing ? existing.at : event.at, streaming: false,
        ...messageImages(event.images, existing),
      }
      if (index >= 0) messages[index] = final
      else pushMessage(draft, final)
      break
    }
    case "agent.tool_use":
    case "agent.mcp_tool_use":
    case "agent.custom_tool_use":
      if (event.tool) pushStep(draft, { eventId: event.id, at: event.at, tool: event.tool })
      break
    case "user.tool_confirmation":
    case "agent.tool_result":
    case "user.tool_result":
    case "user.custom_tool_result":
    case "agent.mcp_tool_result": {
      const resolution = event.tool
      if (resolution) {
        const index = steps.findIndex(step => step.tool.toolUseId === resolution.toolUseId)
        const step = index >= 0 ? steps[index] : undefined
        if (step) {
          steps[index] = {
            ...step,
            tool: { ...step.tool, status: resolution.status, ...(resolution.result !== undefined ? { result: resolution.result } : {}) },
          }
        }
      }
      break
    }
    case "session.stage": {
      // Progress that streamed as a body before it was known to be progress is that stage line now, not a reply.
      const streamed = /^a2a:(.+):progress:(.+)$/u.exec(event.id)
      if (streamed) {
        const index = messages.findIndex(message => message.id === `a2a:${streamed[1]}:body:${streamed[2]}`)
        if (index >= 0) messages.splice(index, 1)
      }
      // One honest progress line from the peer (A2A stages); bounded so a long turn cannot grow without limit.
      const text = event.text ?? ""
      if (text !== "") {
        const trace = view.trace ?? []
        trace.push({ id: event.id, at: event.at, text })
        view.trace = trace.length > 100 ? trace.slice(trace.length - 100) : trace
      }
      break
    }
    case "agent.message_reset": {
      // The peer took back a body it was still streaming; what comes next is written anew.
      const index = messages.findIndex(message => message.id === event.text && message.streaming)
      if (index >= 0) {
        messages.splice(index, 1)
        draft.previewDraft = undefined
      }
      break
    }
    case "session.status_running":
      view.status = "running"
      view.outcome = "running"
      draft.interrupted = false
      delete view.error
      setTurnEnd(view, event.at, undefined)
      break
    case "session.status_idle":
      view.status = "idle"
      view.outcome = idleOutcome(event.stopReason, draft.interrupted)
      draft.interrupted = false
      if (view.outcome === "failed") {
        view.error = event.text ?? "The agent ended this turn with an error. Check the session before retrying."
      } else if (view.outcome === "complete" || view.outcome === "cancelled") {
        delete view.error
      }
      setTurnEnd(view, event.at, view.outcome)
      break
    case "session.status_terminated":
    case "session.deleted":
      view.status = "terminated"
      view.outcome = "unavailable"
      break
    case "session.error":
      if (event.retrying) {
        view.outcome = "running"
        delete view.error
      } else {
        view.outcome = "failed"
        view.error = event.text ?? "The agent reported an error during this turn. Check the session before retrying."
        setTurnEnd(view, event.at, "failed")
      }
      break
    case "user.interrupt":
      draft.interrupted = true
      break
    default:
      // Unknown events only advance the cursor; they establish nothing.
      break
  }

  advanceCursor(draft, event)
  refreshPending(draft)
  refreshPreview(draft)
  return true
}

/**
 * Applies one normalized event or frame, purely. A redelivery can supply
 * missing image metadata for its own message without moving the cursor.
 * Own-id deltas are deduplicated, parent-id deltas append, and a final buffered
 * `agent.message` replaces them exactly once. The cursor records the last
 * applied frame for Last-Event-ID recovery. Appends are O(1): no set copies,
 * no full sorts, no full-text preview rescans.
 */
export function applyEvent(state: QcaProjectionState, event: QcaEvent): QcaProjectionState {
  if (event.sessionId !== state.conversation.sessionId) return state
  const draft = beginDraft(state)
  return reduce(draft, event) ? finish(draft) : state
}

/** Carries known preview handles through a refresh whose message envelopes omit images. */
export function applyHistory(state: QcaProjectionState, events: readonly QcaEvent[], prior?: QcaProjectionState): QcaProjectionState {
  if (!prior || prior.conversation.sessionId !== state.conversation.sessionId) return applyEvents(state, events)
  const imagesByMessage = new Map(prior.conversation.messages.filter(message => message.images?.length)
    .map(message => [message.id, message]))
  if (imagesByMessage.size === 0) return applyEvents(state, events)
  return applyEvents(state, events.map(event => {
    const held = imagesByMessage.get(event.id)
    if (held && event.type === `${held.role}.message`) return { ...event, ...messageImages(event.images, held) }
    return event
  }))
}

/** Shows a confirmed send ahead of SSE without moving the stream checkpoint or turn outcome. */
export function applyAcceptedMessage(state: QcaProjectionState, event: QcaEvent): QcaProjectionState {
  if (event.type !== "user.message" || event.sessionId !== state.conversation.sessionId) return state
  const index = state.conversation.messages.findIndex(message => message.id === event.id)
  const existing = state.conversation.messages[index]
  const images = messageImages(event.images)
  if (existing) {
    if (existing.role !== "user" || existing.images?.length || !images.images) return state
    const draft = beginDraft(state)
    draft.conversation.messages[index] = { ...existing, ...images }
    refreshPreview(draft)
    return finish(draft)
  }
  const draft = beginDraft(state)
  const message: QcaMessage = { id: event.id, role: "user", text: event.text ?? "", at: event.at, streaming: false, ...images }
  const sameTimeReply = draft.conversation.messages.findIndex(held => held.role === "agent" && held.at === event.at)
  if (sameTimeReply === -1) pushMessage(draft, message)
  else draft.conversation.messages.splice(sameTimeReply, 0, message)
  refreshPreview(draft)
  return finish(draft)
}

/**
 * Folds a history page or a batch of stream frames, in arrival order. The batch
 * accumulates into one mutable draft (arrays and maps copied once) and freezes
 * the result at the exit, so external immutability matches `applyEvent` exactly.
 */
export function applyEvents(state: QcaProjectionState, events: readonly QcaEvent[]): QcaProjectionState {
  if (events.length === 0) return state
  const draft = beginDraft(state)
  let changed = false
  for (const event of events) {
    if (reduce(draft, event)) changed = true
  }
  return changed ? finish(draft) : state
}

/** One-shot projection of a Session plus its history/frames. */
export function projectConversation(session: QcaSession, events: readonly QcaEvent[]): QcaConversation {
  return applyEvents(initProjection(session), events).conversation
}

/** Rebuilds the Session row from the projection; an empty projection keeps the server preview. */
export function projectSession(session: QcaSession, conversation: QcaConversation): QcaSession {
  return {
    ...session,
    status: conversation.status,
    outcome: conversation.outcome,
    preview: conversation.preview || session.preview,
    updatedAt: Math.max(session.updatedAt, conversation.updatedAt),
  }
}

/** Home-surface rows: most recent conversation first; session-less Bots last, by name. */
export function projectBots(bots: readonly QcaBot[], sessions: readonly QcaSession[]): QcaBotRow[] {
  const latest = new Map<string, QcaSession>()
  for (const session of sessions) {
    const held = latest.get(session.botId)
    if (!held || session.updatedAt > held.updatedAt) latest.set(session.botId, session)
  }
  return bots
    .map(bot => {
      const session = latest.get(bot.id)
      return session ? { bot, latest: session } : { bot }
    })
    .sort((a, b) => {
      const left = a.latest?.updatedAt
      const right = b.latest?.updatedAt
      if (left !== undefined && right !== undefined && left !== right) return right - left
      if (left !== undefined && right === undefined) return -1
      if (left === undefined && right !== undefined) return 1
      return a.bot.name.localeCompare(b.bot.name)
    })
}
