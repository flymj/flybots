// The shared QCA view contracts used by both the desktop Electron workspace and
// the mobile Capacitor workspace. Pure TypeScript data: no DOM, Electron,
// Capacitor or Node APIs, and no field anywhere carries a PAT, an origin, a
// URL or a header bag. Credentials and transport belong to the platform
// adapters behind `QcaGateway`, never to this model.

import type { AgentSessionModelOverride } from "../shared/agent-settings.ts"

/** The two official QCA regions. Adapters map them to the pinned origins. */
export type QcaRegion = "global" | "cn"

/** A Bot is a Forward Template bound to one Identity; the display name is not an identifier. */
export type QcaBot = {
  id: string
  region: QcaRegion
  templateId: string
  identityId: string
  name: string
  description: string
  accent: string
}

/**
 * The projected outcome of the current turn. `idle` alone never means success:
 * `complete` requires an explicit `end_turn`, and `unknown` asks the user to
 * refresh rather than showing a guessed result.
 */
export type QcaOutcome = "running" | "waiting" | "complete" | "failed" | "cancelled" | "unavailable" | "unknown"

/** A conversation reference plus its reconstructable view data. QCA stays authoritative. */
export type QcaSession = {
  id: string
  botId: string
  title: string
  /** The last known Forward runtime status: idle, running, rescheduling, canceling, terminated. */
  status: string
  updatedAt: number
  preview: string
  outcome: QcaOutcome
  /** Explicit Forward config.model from this Session. */
  modelOverride?: AgentSessionModelOverride
  /** An earlier conversation that takes no new messages. */
  readOnly?: true
}

/** One execution step's tool call. `blocked` means a client integration is required; nothing is fabricated. */
export type QcaTool = {
  toolUseId: string
  name: string
  kind: "builtin" | "mcp" | "custom"
  input: Readonly<Record<string, unknown>>
  status: "waiting" | "running" | "blocked" | "done" | "failed"
  server?: string
  result?: string
}

/** An image preview handle minted by the platform adapter. */
export type QcaImage = { id: string; width: number; height: number }

/**
 * A normalized Forward Event or stream frame. Adapters parse the wire JSON into
 * this shape; the projection only ever sees typed references and plain text.
 * `delta` marks an incremental frame that belongs to the event `delta.eventId`.
 */
export type QcaEvent = {
  id: string
  sessionId: string
  type: string
  at: number
  text?: string
  images?: QcaImage[]
  tool?: QcaTool
  stopReason?: string
  retrying?: boolean
  delta?: { eventId: string; text: string }
}

/** The session returned after a send, plus a confirmed event when the adapter has it. */
export type QcaSendResult = QcaSession & { acceptedMessage?: QcaEvent; reloadAfterSend?: true }

/** A projected chat message. `streaming` marks assembled deltas awaiting their final buffered event. */
export type QcaMessage = {
  id: string
  role: "user" | "agent"
  text: string
  at: number
  streaming: boolean
  images?: QcaImage[]
}

/** A collapsible execution step anchored to the tool-use event that created it. */
export type QcaStep = {
  eventId: string
  at: number
  tool: QcaTool
}

/** The full conversation projection: messages, steps, the actionable tool, and the durable cursor. */
export type QcaConversation = {
  sessionId: string
  status: string
  outcome: QcaOutcome
  messages: QcaMessage[]
  steps: QcaStep[]
  /** Live progress lines of the current turn (A2A stage events); cleared when a new turn starts.
   * Stages are what the peer honestly reports — never fabricated tool calls. */
  trace?: { id: string; at: number; text: string }[]
  /** Stage lines of earlier turns, kept so their progress prose stays readable. */
  earlierTrace?: { id: string; at: number; text: string }[]
  /** How each turn ended, by the id of its user message ("" before the first one). Absent: its end was never seen. */
  turnEnds?: Readonly<Record<string, { outcome: QcaOutcome; at: number }>>
  pendingTool?: QcaTool
  /** The last applied frame's Event ID, for history paging and Last-Event-ID recovery. */
  cursor?: string
  preview: string
  updatedAt: number
  error?: string
}

export type QcaCatalogEntry = { id: string; name: string }

/** Everything the Bot directory needs for listing and lightweight creation. */
export type QcaCatalogView = {
  region: QcaRegion
  bots: QcaBot[]
  identities: QcaCatalogEntry[]
  environments: QcaCatalogEntry[]
  fetchedAt: number
}

/** Creates a Template and its A2A card. The model defaults to Auto. */
export type QcaBotCreate = {
  region: QcaRegion
  name: string
  purpose: string
  identityId: string
  environmentId: string
  submission: string
  startingModel?: AgentSessionModelOverride
}

/** One page of event history. An empty page has no `lastEventId`; the caller then tails the stream. */
export type QcaHistory = {
  sessionId: string
  events: QcaEvent[]
  lastEventId?: string
  hasMore: boolean
}

/** Credential health without the credential. `invalid` opens native reauthentication; the PAT never appears here. */
export type QcaCredentialState = {
  region: QcaRegion
  state: "connected" | "missing" | "invalid" | "unavailable"
  detail?: string
}

/** Notification delivery health, reported separately from QCA health. */
export type QcaNotificationState = {
  state: "connected" | "registering" | "denied" | "unavailable" | "failed"
  detail?: string
}

/** A Bot row on the home surface: the Bot plus its most recent conversation, if any. */
export type QcaBotRow = {
  bot: QcaBot
  latest?: QcaSession
}
