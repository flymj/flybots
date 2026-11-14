// The only contract between the main process and the renderer: channel names, payload types and the validators the
// main process applies to every payload. The renderer is untrusted input: a handler never sees a value that did not
// pass through the matching `parse*` function here. This module must stay free of Node and DOM APIs (it is bundled
// into the preload script and the renderer too).
import type { AgentView, AppStatus, BotView, ConversationView, Result, RunViewModel, TurnView } from "./model.ts"

export class IpcValidationError extends Error {
  readonly code = "invalid_request"
  constructor(message: string) { super(message); this.name = "IpcValidationError" }
}

/** Limits follow the Agent API contract (limits.input 64000, limits.reply 4000, conversation id pattern). */
export const LIMITS = { input: 64_000, reply: 4_000, id: 128, url: 2_048 } as const
export const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,64}$/u
/** Bot, agent, run and approval ids: opaque server or registry strings, restricted to a safe alphabet. */
export const OPAQUE_ID = /^[A-Za-z0-9._:@-]{1,128}$/u

// ---------------------------------------------------------------- channels

export const CHANNELS = {
  appStatus: "flybots:app.status",
  botsList: "flybots:bots.list",
  agentsList: "flybots:agents.list",
  conversationsList: "flybots:conversations.list",
  conversationsRuns: "flybots:conversations.runs",
  runsStart: "flybots:runs.start",
  runsAttach: "flybots:runs.attach",
  runsGet: "flybots:runs.get",
  runsReply: "flybots:runs.reply",
  runsApprove: "flybots:runs.approve",
  runsCancel: "flybots:runs.cancel",
  openExternal: "flybots:app.openExternal",
  openConsole: "flybots:app.openConsole",
  sidecarRetry: "flybots:sidecar.retry",
} as const
export type InvokeChannel = typeof CHANNELS[keyof typeof CHANNELS]

/** Main to renderer, no reply expected. */
export const EVENT_STATUS_CHANGED = "flybots:app.statusChanged"
/** Each live run has its own channel, so a renderer listens to exactly the runs it asked for. */
export const runChannel = (runId: string): string => `flybots:run:${runId}`

// ---------------------------------------------------------------- payloads

export interface AgentTarget { ownerAccountId: string; agentId: string }
export interface Payloads {
  [CHANNELS.appStatus]: undefined
  [CHANNELS.botsList]: undefined
  [CHANNELS.agentsList]: { botId: string }
  [CHANNELS.conversationsList]: { botId: string }
  [CHANNELS.conversationsRuns]: { botId: string; conversationId: string }
  [CHANNELS.runsStart]: { botId: string; agent: AgentTarget; input: string; conversation: string }
  [CHANNELS.runsAttach]: { botId: string; runId: string }
  [CHANNELS.runsGet]: { botId: string; runId: string }
  [CHANNELS.runsReply]: { botId: string; runId: string; expectedRevision: number; message: string }
  [CHANNELS.runsApprove]: { botId: string; runId: string; approvalId: string; expectedRevision: number; decision: "approve" | "reject" }
  [CHANNELS.runsCancel]: { botId: string; runId: string }
  [CHANNELS.openExternal]: { url: string }
  [CHANNELS.openConsole]: undefined
  [CHANNELS.sidecarRetry]: undefined
}
export interface Responses {
  [CHANNELS.appStatus]: AppStatus
  [CHANNELS.botsList]: BotView[]
  [CHANNELS.agentsList]: AgentView[]
  [CHANNELS.conversationsList]: ConversationView[]
  [CHANNELS.conversationsRuns]: TurnView[]
  [CHANNELS.runsStart]: RunViewModel
  [CHANNELS.runsAttach]: null
  [CHANNELS.runsGet]: RunViewModel
  [CHANNELS.runsReply]: RunViewModel
  [CHANNELS.runsApprove]: RunViewModel
  [CHANNELS.runsCancel]: RunViewModel
  [CHANNELS.openExternal]: null
  [CHANNELS.openConsole]: null
  [CHANNELS.sidecarRetry]: AppStatus
}

// ---------------------------------------------------------------- validators

type Rec = Record<string, unknown>

function record(raw: unknown, what: string, keys: readonly string[]): Rec {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new IpcValidationError(`${what}: an object is required`)
  const unknown = Object.keys(raw).filter((key) => !keys.includes(key))
  if (unknown.length > 0) throw new IpcValidationError(`${what}: unexpected field ${unknown[0]}`)
  return raw as Rec
}

function text(value: unknown, field: string, max: number, options: { empty?: boolean } = {}): string {
  if (typeof value !== "string") throw new IpcValidationError(`${field} must be a string`)
  if (value.length > max) throw new IpcValidationError(`${field} is too long (at most ${max} characters)`)
  if (options.empty !== true && value.trim() === "") throw new IpcValidationError(`${field} must not be empty`)
  return value
}

function pattern(value: unknown, field: string, regex: RegExp): string {
  if (typeof value !== "string" || !regex.test(value)) throw new IpcValidationError(`${field} is not a valid id`)
  return value
}

const opaque = (value: unknown, field: string): string => pattern(value, field, OPAQUE_ID)

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new IpcValidationError("expectedRevision must be a non-negative integer")
  return value
}

function nothing(raw: unknown): undefined {
  if (raw !== undefined && raw !== null) throw new IpcValidationError("this call takes no arguments")
  return undefined
}

/** http and https only, no credentials in the URL: the single kind of link the app hands to the system browser. */
export function parseExternalUrl(raw: unknown): string {
  const value = text(raw, "url", LIMITS.url)
  let url: URL
  try { url = new URL(value) } catch { throw new IpcValidationError("url is not a valid URL") }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new IpcValidationError("only http and https links can be opened")
  if (url.username !== "" || url.password !== "") throw new IpcValidationError("links with credentials are not opened")
  return url.href
}

export const parsers: { [C in InvokeChannel]: (raw: unknown) => Payloads[C] } = {
  [CHANNELS.appStatus]: nothing,
  [CHANNELS.botsList]: nothing,
  [CHANNELS.agentsList]: (raw) => ({ botId: opaque(record(raw, "agents.list", ["botId"]).botId, "botId") }),
  [CHANNELS.conversationsList]: (raw) => ({ botId: opaque(record(raw, "conversations.list", ["botId"]).botId, "botId") }),
  [CHANNELS.conversationsRuns]: (raw) => {
    const r = record(raw, "conversations.runs", ["botId", "conversationId"])
    return { botId: opaque(r.botId, "botId"), conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID) }
  },
  [CHANNELS.runsStart]: (raw) => {
    const r = record(raw, "runs.start", ["botId", "agent", "input", "conversation"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    return {
      botId: opaque(r.botId, "botId"),
      agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") },
      input: text(r.input, "input", LIMITS.input),
      conversation: pattern(r.conversation, "conversation", CONVERSATION_ID),
    }
  },
  [CHANNELS.runsAttach]: (raw) => { const r = record(raw, "runs.attach", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.runsGet]: (raw) => { const r = record(raw, "runs.get", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.runsReply]: (raw) => {
    const r = record(raw, "runs.reply", ["botId", "runId", "expectedRevision", "message"])
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), expectedRevision: revision(r.expectedRevision), message: text(r.message, "message", LIMITS.reply) }
  },
  [CHANNELS.runsApprove]: (raw) => {
    const r = record(raw, "runs.approve", ["botId", "runId", "approvalId", "expectedRevision", "decision"])
    if (r.decision !== "approve" && r.decision !== "reject") throw new IpcValidationError("decision must be approve or reject")
    return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId"), approvalId: opaque(r.approvalId, "approvalId"), expectedRevision: revision(r.expectedRevision), decision: r.decision }
  },
  [CHANNELS.runsCancel]: (raw) => { const r = record(raw, "runs.cancel", ["botId", "runId"]); return { botId: opaque(r.botId, "botId"), runId: opaque(r.runId, "runId") } },
  [CHANNELS.openExternal]: (raw) => ({ url: parseExternalUrl(record(raw, "app.openExternal", ["url"]).url) }),
  [CHANNELS.openConsole]: nothing,
  [CHANNELS.sidecarRetry]: nothing,
}

/** The shape of `window.flybots`, implemented by the preload script. Every call resolves to a Result, never rejects. */
export interface FlybotsApi {
  status(): Promise<Result<AppStatus>>
  bots(): Promise<Result<BotView[]>>
  agents(botId: string): Promise<Result<AgentView[]>>
  conversations(botId: string): Promise<Result<ConversationView[]>>
  conversationRuns(botId: string, conversationId: string): Promise<Result<TurnView[]>>
  startRun(botId: string, input: { agent: AgentTarget; input: string; conversation: string }): Promise<Result<RunViewModel>>
  getRun(botId: string, runId: string): Promise<Result<RunViewModel>>
  /** Subscribe with `onRun` first, then `attachRun`: the main process replays the run from its first event. */
  attachRun(botId: string, runId: string): Promise<Result<null>>
  reply(botId: string, runId: string, input: { expectedRevision: number; message: string }): Promise<Result<RunViewModel>>
  approve(botId: string, runId: string, approvalId: string, input: { expectedRevision: number; decision: "approve" | "reject" }): Promise<Result<RunViewModel>>
  cancel(botId: string, runId: string): Promise<Result<RunViewModel>>
  openExternal(url: string): Promise<Result<null>>
  openConsole(): Promise<Result<null>>
  retrySidecar(): Promise<Result<AppStatus>>
  onStatus(listener: (status: AppStatus) => void): () => void
  onRun(runId: string, listener: (message: import("./model.ts").RunStreamMessage) => void): () => void
}

/** Whether the main process sends this frame's calls to the handlers: only the app's own page. */
export const isTrustedSenderUrl = (frameUrl: string | undefined, pageUrl: string): boolean => frameUrl !== undefined && frameUrl === pageUrl
