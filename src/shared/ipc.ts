// The only contract between the main process and the renderer: channel names, payload types and the validators the
// main process applies to every payload. The renderer is untrusted input: a handler never sees a value that did not
// pass through the matching `parse*` function here. This module must stay free of Node and DOM APIs (it is bundled
// into the preload script and the renderer too).
import { checkAccelerator } from "./accelerator.ts"
import { checkAgentUrl } from "./agent-url.ts"
import { BUNDLE_KNOWLEDGE_MODES, BUNDLE_MEMORY_MODES } from "../../vendor/voxloom-agent-client/src/constants.ts"
import { CHANGE_STATES } from "./model.ts"
import type { AgentView, AppStatus, BotTestResult, BotView, BundleConfirmOutcome, BundleExportOutcome, BundleKnowledgeChoice, BundleMemoryChoice, BundlePreviewOutcome, ChangeActionOutcome, ChangeStateName, ChangeView, ConversationView, ManagementSwitches, NewAgentOutcome, OnboardingState, OpenTarget, QuickPrefs, Result, RunStartView, RunViewModel, SettingsView, SkillsListOutcome, TurnView } from "./model.ts"

export class IpcValidationError extends Error {
  readonly code = "invalid_request"
  constructor(message: string) { super(message); this.name = "IpcValidationError" }
}

/** Limits follow the Agent API contract (limits.input 64000, limits.reply 4000, conversation id pattern). */
export const LIMITS = { input: 64_000, reply: 4_000, id: 128, url: 2_048, botName: 80, key: 4_096, path: 4_096, quickEntries: 200 } as const
/** Per-item limit of a run context item (the Agent API's); a larger clipboard is refused, never cut. */
export const CONTEXT_ITEM_LIMIT = 32_000
/** An Agent reference as the backends spell it (`owner/agent`, `host:port/agent`): printable, no spaces. */
export const AGENT_REF = /^[^\s\u0000-\u001f\u007f]{1,256}$/u
export const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,64}$/u
/** Bot, agent, run and approval ids: opaque server or registry strings, restricted to a safe alphabet. */
/** An import handle: 128 random bits as hex, minted by the main process. */
export const BUNDLE_HANDLE = /^[0-9a-f]{32}$/u
/** The plan digest the server wants echoed (sha256 hex). */
export const BUNDLE_CONFIRM = /^[0-9a-f]{64}$/u
/** A library skill's name as the page sends it back: one printable token, as the server lists it. */
export const SKILL_NAME = /^[^\s\u0000-\u001f\u007f]{1,128}$/u
/** A new-Agent submission id: minted by the page per dialog submission, only ever turned into an idempotency key by the main process. */
export const SUBMISSION_ID = /^[A-Za-z0-9-]{8,64}$/u
export const MAX_SKILLS = 100
export const OPAQUE_ID = /^[A-Za-z0-9._:@-]{1,128}$/u
/** The digest a Change decision quotes: opaque to the page, which passes back exactly what the server gave it. */
export const CHANGE_DIGEST = /^[A-Za-z0-9._:+/=-]{1,256}$/u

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
  botsAdd: "flybots:bots.add",
  botsRemove: "flybots:bots.remove",
  botsTest: "flybots:bots.test",
  settingsGet: "flybots:settings.get",
  settingsUpdate: "flybots:settings.update",
  quickLoad: "flybots:quick.load",
  quickSave: "flybots:quick.save",
  quickClipboard: "flybots:quick.clipboard",
  quickHide: "flybots:quick.hide",
  quickResize: "flybots:quick.resize",
  quickOpen: "flybots:quick.open",
  quickShowMain: "flybots:quick.showMain",
  bundlesExport: "flybots:bundles.export",
  bundlesImportPreview: "flybots:bundles.importPreview",
  bundlesImportConfirm: "flybots:bundles.importConfirm",
  bundlesImportCancel: "flybots:bundles.importCancel",
  changesList: "flybots:changes.list",
  changesGet: "flybots:changes.get",
  changesDecide: "flybots:changes.decide",
  changesUndo: "flybots:changes.undo",
  managementSwitches: "flybots:management.switches",
  managementSet: "flybots:management.set",
  agentsCreate: "flybots:agents.create",
  agentsAttachSkills: "flybots:agents.attachSkills",
  skillsList: "flybots:skills.list",
  onboardingList: "flybots:onboarding.list",
  onboardingSet: "flybots:onboarding.set",
} as const
export type InvokeChannel = typeof CHANNELS[keyof typeof CHANNELS]

/** Main to renderer, no reply expected. */
export const EVENT_STATUS_CHANGED = "flybots:app.statusChanged"
/** Main to the main window: show this conversation. */
export const EVENT_OPEN_CONVERSATION = "flybots:app.openConversation"
/** Main to the quick-ask window: it was just shown (focus the input, refresh). */
export const EVENT_QUICK_SHOWN = "flybots:quick.shown"
/** Each live run has its own channel, so a renderer listens to exactly the runs it asked for. */
export const runChannel = (runId: string): string => `flybots:run:${runId}`

// ---------------------------------------------------------------- payloads

export interface AgentTarget { ownerAccountId: string; agentId: string }
export type BotTestPayload = { agentUrl: string; key?: string } | { botId: string }
export interface SettingsPatch { shortcut?: string; voxloomBin?: string | null; dataDir?: string | null; launchAtLogin?: boolean }
export interface BundleExportPayload { botId: string; agent: AgentTarget; memory: BundleMemoryChoice; knowledge: BundleKnowledgeChoice }
export interface NewAgentPayload { botId: string; submission: string; name: string; purpose?: string; skills: string[] }
export interface Payloads {
  [CHANNELS.appStatus]: undefined
  [CHANNELS.botsList]: undefined
  [CHANNELS.agentsList]: { botId: string }
  [CHANNELS.conversationsList]: { botId: string }
  [CHANNELS.conversationsRuns]: { botId: string; conversationId: string }
  /** `management`: the conversation's switch. Only a request: the main process decides (window, bot, server, message). */
  [CHANNELS.runsStart]: { botId: string; agent: AgentTarget; input: string; conversation: string; attachClipboard?: true; management?: boolean }
  [CHANNELS.runsAttach]: { botId: string; runId: string }
  [CHANNELS.runsGet]: { botId: string; runId: string }
  [CHANNELS.runsReply]: { botId: string; runId: string; expectedRevision: number; message: string }
  [CHANNELS.runsApprove]: { botId: string; runId: string; approvalId: string; expectedRevision: number; decision: "approve" | "reject" }
  [CHANNELS.runsCancel]: { botId: string; runId: string }
  [CHANNELS.openExternal]: { url: string }
  [CHANNELS.openConsole]: undefined
  [CHANNELS.sidecarRetry]: undefined
  [CHANNELS.botsAdd]: { name: string; agentUrl: string; key?: string }
  [CHANNELS.botsRemove]: { botId: string }
  [CHANNELS.botsTest]: BotTestPayload
  [CHANNELS.settingsGet]: undefined
  [CHANNELS.settingsUpdate]: SettingsPatch
  [CHANNELS.quickLoad]: undefined
  [CHANNELS.quickSave]: QuickPrefs
  [CHANNELS.quickClipboard]: undefined
  [CHANNELS.quickHide]: undefined
  [CHANNELS.quickResize]: { height: number }
  [CHANNELS.quickOpen]: OpenTarget
  [CHANNELS.quickShowMain]: undefined
  [CHANNELS.bundlesExport]: BundleExportPayload
  [CHANNELS.bundlesImportPreview]: { botId: string }
  [CHANNELS.bundlesImportConfirm]: { handle: string; confirm: string }
  [CHANNELS.bundlesImportCancel]: { handle: string }
  [CHANNELS.changesList]: { botId: string; state?: ChangeStateName }
  [CHANNELS.changesGet]: { botId: string; changeId: string }
  [CHANNELS.changesDecide]: { botId: string; changeId: string; decision: "approve" | "reject"; digest: string }
  [CHANNELS.changesUndo]: { botId: string; changeId: string }
  [CHANNELS.managementSwitches]: undefined
  [CHANNELS.managementSet]: { conversationId: string; on: boolean }
  /** `skills`: the names the dialog showed and the user left ticked. `submission`: the dialog's id for this Create; a retry of the same submission reuses the creation (no second Agent). */
  [CHANNELS.agentsCreate]: NewAgentPayload
  /** The second step again for an Agent that exists without its skills. */
  [CHANNELS.agentsAttachSkills]: { botId: string; ref: string; skills: string[] }
  [CHANNELS.skillsList]: { botId: string }
  [CHANNELS.onboardingList]: undefined
  /** `on`: the conversation is in setup mode (the main process then attaches the interview note to its runs); off ends it. */
  [CHANNELS.onboardingSet]: { conversationId: string; on: boolean }
}
export interface Responses {
  [CHANNELS.appStatus]: AppStatus
  [CHANNELS.botsList]: BotView[]
  [CHANNELS.agentsList]: AgentView[]
  [CHANNELS.conversationsList]: ConversationView[]
  [CHANNELS.conversationsRuns]: TurnView[]
  [CHANNELS.runsStart]: RunStartView
  [CHANNELS.runsAttach]: null
  [CHANNELS.runsGet]: RunViewModel
  [CHANNELS.runsReply]: RunViewModel
  [CHANNELS.runsApprove]: RunViewModel
  [CHANNELS.runsCancel]: RunViewModel
  [CHANNELS.openExternal]: null
  [CHANNELS.openConsole]: null
  [CHANNELS.sidecarRetry]: AppStatus
  [CHANNELS.botsAdd]: BotView
  [CHANNELS.botsRemove]: null
  [CHANNELS.botsTest]: BotTestResult
  [CHANNELS.settingsGet]: SettingsView
  [CHANNELS.settingsUpdate]: SettingsView
  [CHANNELS.quickLoad]: QuickPrefs
  [CHANNELS.quickSave]: null
  [CHANNELS.quickClipboard]: { chars: number }
  [CHANNELS.quickHide]: null
  [CHANNELS.quickResize]: null
  [CHANNELS.quickOpen]: null
  [CHANNELS.quickShowMain]: null
  [CHANNELS.bundlesExport]: BundleExportOutcome
  [CHANNELS.bundlesImportPreview]: BundlePreviewOutcome
  [CHANNELS.bundlesImportConfirm]: BundleConfirmOutcome
  [CHANNELS.bundlesImportCancel]: null
  [CHANNELS.changesList]: ChangeView[]
  [CHANNELS.changesGet]: ChangeView
  [CHANNELS.changesDecide]: ChangeActionOutcome
  [CHANNELS.changesUndo]: ChangeActionOutcome
  [CHANNELS.managementSwitches]: ManagementSwitches
  [CHANNELS.managementSet]: ManagementSwitches
  [CHANNELS.agentsCreate]: NewAgentOutcome
  [CHANNELS.agentsAttachSkills]: NewAgentOutcome
  [CHANNELS.skillsList]: SkillsListOutcome
  [CHANNELS.onboardingList]: OnboardingState
  [CHANNELS.onboardingSet]: OnboardingState
}

// ---------------------------------------------------------------- surfaces

/** The two pages of the app. A channel is served only to the surfaces listed for it: the quick-ask window cannot add bots or change settings. */
export type Surface = "main" | "quick"
const BOTH: readonly Surface[] = ["main", "quick"]
const MAIN: readonly Surface[] = ["main"]
const QUICK: readonly Surface[] = ["quick"]
export const CHANNEL_SURFACES: { [C in InvokeChannel]: readonly Surface[] } = {
  [CHANNELS.appStatus]: BOTH, [CHANNELS.botsList]: BOTH, [CHANNELS.agentsList]: BOTH, [CHANNELS.conversationsList]: BOTH, [CHANNELS.conversationsRuns]: BOTH,
  [CHANNELS.runsStart]: BOTH, [CHANNELS.runsAttach]: BOTH, [CHANNELS.runsGet]: BOTH, [CHANNELS.runsReply]: BOTH, [CHANNELS.runsApprove]: MAIN,
  [CHANNELS.runsCancel]: BOTH, [CHANNELS.openExternal]: BOTH, [CHANNELS.openConsole]: MAIN, [CHANNELS.sidecarRetry]: MAIN,
  [CHANNELS.botsAdd]: MAIN, [CHANNELS.botsRemove]: MAIN, [CHANNELS.botsTest]: MAIN, [CHANNELS.settingsGet]: MAIN, [CHANNELS.settingsUpdate]: MAIN,
  [CHANNELS.quickLoad]: QUICK, [CHANNELS.quickSave]: QUICK, [CHANNELS.quickClipboard]: QUICK, [CHANNELS.quickHide]: QUICK, [CHANNELS.quickResize]: QUICK, [CHANNELS.quickOpen]: QUICK, [CHANNELS.quickShowMain]: QUICK,
  // Files are read and written in the main process through native dialogs, for the chat window only.
  [CHANNELS.bundlesExport]: MAIN, [CHANNELS.bundlesImportPreview]: MAIN, [CHANNELS.bundlesImportConfirm]: MAIN, [CHANNELS.bundlesImportCancel]: MAIN,
  // Configuration Changes are listed, decided and undone in the chat window only: the quick-ask window never asks for management, so it has none to show and no way to decide one.
  [CHANNELS.changesList]: MAIN, [CHANNELS.changesGet]: MAIN, [CHANNELS.changesDecide]: MAIN, [CHANNELS.changesUndo]: MAIN,
  [CHANNELS.managementSwitches]: MAIN, [CHANNELS.managementSet]: MAIN,
  // Creating an Agent and its setup mode belong to the chat window: the quick-ask window can neither create Agents nor attach skills.
  [CHANNELS.agentsCreate]: MAIN, [CHANNELS.agentsAttachSkills]: MAIN, [CHANNELS.skillsList]: MAIN, [CHANNELS.onboardingList]: MAIN, [CHANNELS.onboardingSet]: MAIN,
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

/** A bot's display name: one printable line. */
function botName(value: unknown): string {
  const name = text(value, "name", LIMITS.botName).trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(name)) throw new IpcValidationError("name must be a single line of text")
  return name
}

function agentUrl(value: unknown): string {
  const checked = checkAgentUrl(value)
  if (!checked.ok) throw new IpcValidationError(checked.message)
  return checked.url
}

/** An optional key: trimmed; an empty string means no key. Never echoed in an error. */
function optionalKey(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new IpcValidationError("key must be a string")
  if (value.length > LIMITS.key) throw new IpcValidationError(`key is too long (at most ${LIMITS.key} characters)`)
  const trimmed = value.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw new IpcValidationError("key must not contain line breaks or control characters")
  return trimmed === "" ? undefined : trimmed
}

function pathOrNull(value: unknown, field: string, options: { absolute: boolean }): string | null {
  if (value === null) return null
  const v = text(value, field, LIMITS.path, { empty: true }).trim()
  if (v === "") return null
  if (v.includes("\0")) throw new IpcValidationError(`${field} must not contain a NUL character`)
  if (options.absolute && !/^(\/|[A-Za-z]:[\\/])/u.test(v)) throw new IpcValidationError(`${field} must be an absolute path`)
  return v
}

function quickPrefs(raw: unknown): QuickPrefs {
  const r = record(raw, "quick.save", ["selection", "conversations"])
  let selection: QuickPrefs["selection"] = null
  if (r.selection !== null) {
    const s = record(r.selection, "selection", ["botId", "agentRef"])
    selection = { botId: opaque(s.botId, "botId"), agentRef: pattern(s.agentRef, "agentRef", AGENT_REF) }
  }
  if (typeof r.conversations !== "object" || r.conversations === null || Array.isArray(r.conversations)) throw new IpcValidationError("conversations: an object is required")
  const entries = Object.entries(r.conversations as Rec)
  if (entries.length > LIMITS.quickEntries) throw new IpcValidationError("conversations: too many entries")
  const conversations: Record<string, string> = {}
  for (const [key, id] of entries) {
    if (key.length > 400) throw new IpcValidationError("conversations: a key is too long")
    conversations[key] = pattern(id, "conversation", CONVERSATION_ID)
  }
  return { selection, conversations }
}

/** The skill names a dialog sends: distinct, bounded, printable tokens. */
function skillNames(value: unknown): string[] {
  if (!Array.isArray(value)) throw new IpcValidationError("skills must be a list of names")
  if (value.length > MAX_SKILLS) throw new IpcValidationError(`skills: at most ${MAX_SKILLS} names`)
  const names = value.map((name) => pattern(name, "skill", SKILL_NAME))
  if (new Set(names).size !== names.length) throw new IpcValidationError("skills must not repeat a name")
  return names
}

const bundleHandle = (value: unknown): string => pattern(value, "handle", BUNDLE_HANDLE)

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
    const r = record(raw, "runs.start", ["botId", "agent", "input", "conversation", "attachClipboard", "management"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    if (r.attachClipboard !== undefined && r.attachClipboard !== true) throw new IpcValidationError("attachClipboard must be true when present")
    if (r.management !== undefined && typeof r.management !== "boolean") throw new IpcValidationError("management must be true or false when present")
    return {
      ...(r.attachClipboard === true ? { attachClipboard: true as const } : {}),
      ...(r.management === undefined ? {} : { management: r.management }),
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
  [CHANNELS.botsAdd]: (raw) => {
    const r = record(raw, "bots.add", ["name", "agentUrl", "key"])
    const key = optionalKey(r.key)
    return { name: botName(r.name), agentUrl: agentUrl(r.agentUrl), ...(key === undefined ? {} : { key }) }
  },
  [CHANNELS.botsRemove]: (raw) => ({ botId: opaque(record(raw, "bots.remove", ["botId"]).botId, "botId") }),
  [CHANNELS.botsTest]: (raw) => {
    if (typeof raw === "object" && raw !== null && "botId" in raw) return { botId: opaque(record(raw, "bots.test", ["botId"]).botId, "botId") }
    const r = record(raw, "bots.test", ["agentUrl", "key"])
    const key = optionalKey(r.key)
    return { agentUrl: agentUrl(r.agentUrl), ...(key === undefined ? {} : { key }) }
  },
  [CHANNELS.settingsGet]: nothing,
  [CHANNELS.settingsUpdate]: (raw) => {
    const r = record(raw, "settings.update", ["shortcut", "voxloomBin", "dataDir", "launchAtLogin"])
    const out: SettingsPatch = {}
    if (r.shortcut !== undefined) {
      const value = text(r.shortcut, "shortcut", 64, { empty: true }).trim()
      if (value === "") out.shortcut = ""
      else { const checked = checkAccelerator(value); if (!checked.ok) throw new IpcValidationError(checked.message); out.shortcut = checked.accelerator }
    }
    if (r.voxloomBin !== undefined) out.voxloomBin = pathOrNull(r.voxloomBin, "voxloomBin", { absolute: false })
    if (r.dataDir !== undefined) out.dataDir = pathOrNull(r.dataDir, "dataDir", { absolute: true })
    if (r.launchAtLogin !== undefined) { if (typeof r.launchAtLogin !== "boolean") throw new IpcValidationError("launchAtLogin must be true or false"); out.launchAtLogin = r.launchAtLogin }
    return out
  },
  [CHANNELS.quickLoad]: nothing,
  [CHANNELS.quickSave]: quickPrefs,
  [CHANNELS.quickClipboard]: nothing,
  [CHANNELS.quickHide]: nothing,
  [CHANNELS.quickResize]: (raw) => {
    const height = record(raw, "quick.resize", ["height"]).height
    if (typeof height !== "number" || !Number.isFinite(height) || height < 1 || height > 10_000) throw new IpcValidationError("height must be a number between 1 and 10000")
    return { height: Math.round(height) }
  },
  [CHANNELS.quickShowMain]: nothing,
  [CHANNELS.bundlesExport]: (raw) => {
    const r = record(raw, "bundles.export", ["botId", "agent", "memory", "knowledge"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    if (typeof r.memory !== "string" || !(BUNDLE_MEMORY_MODES as readonly string[]).includes(r.memory)) throw new IpcValidationError(`memory must be ${BUNDLE_MEMORY_MODES.join(", ")}`)
    if (typeof r.knowledge !== "string" || !(BUNDLE_KNOWLEDGE_MODES as readonly string[]).includes(r.knowledge)) throw new IpcValidationError(`knowledge must be ${BUNDLE_KNOWLEDGE_MODES.join(", ")}`)
    return { botId: opaque(r.botId, "botId"), agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") }, memory: r.memory as BundleMemoryChoice, knowledge: r.knowledge as BundleKnowledgeChoice }
  },
  [CHANNELS.bundlesImportPreview]: (raw) => ({ botId: opaque(record(raw, "bundles.importPreview", ["botId"]).botId, "botId") }),
  [CHANNELS.bundlesImportConfirm]: (raw) => {
    const r = record(raw, "bundles.importConfirm", ["handle", "confirm"])
    return { handle: bundleHandle(r.handle), confirm: pattern(r.confirm, "confirm", BUNDLE_CONFIRM) }
  },
  [CHANNELS.bundlesImportCancel]: (raw) => ({ handle: bundleHandle(record(raw, "bundles.importCancel", ["handle"]).handle) }),
  [CHANNELS.changesList]: (raw) => {
    const r = record(raw, "changes.list", ["botId", "state"])
    if (r.state !== undefined && !(CHANGE_STATES as readonly unknown[]).includes(r.state)) throw new IpcValidationError(`state must be ${CHANGE_STATES.join(", ")}`)
    return { botId: opaque(r.botId, "botId"), ...(r.state === undefined ? {} : { state: r.state as ChangeStateName }) }
  },
  [CHANNELS.changesGet]: (raw) => { const r = record(raw, "changes.get", ["botId", "changeId"]); return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId") } },
  [CHANNELS.changesDecide]: (raw) => {
    const r = record(raw, "changes.decide", ["botId", "changeId", "decision", "digest"])
    if (r.decision !== "approve" && r.decision !== "reject") throw new IpcValidationError("decision must be approve or reject")
    return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId"), decision: r.decision, digest: pattern(r.digest, "digest", CHANGE_DIGEST) }
  },
  [CHANNELS.changesUndo]: (raw) => { const r = record(raw, "changes.undo", ["botId", "changeId"]); return { botId: opaque(r.botId, "botId"), changeId: opaque(r.changeId, "changeId") } },
  [CHANNELS.managementSwitches]: nothing,
  [CHANNELS.managementSet]: (raw) => {
    const r = record(raw, "management.set", ["conversationId", "on"])
    if (typeof r.on !== "boolean") throw new IpcValidationError("on must be true or false")
    return { conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID), on: r.on }
  },
  [CHANNELS.agentsCreate]: (raw) => {
    const r = record(raw, "agents.create", ["botId", "submission", "name", "purpose", "skills"])
    const name = text(r.name, "name", 120).replace(/\s+/gu, " ").trim()
    if (name === "") throw new IpcValidationError("name must not be empty")
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/u.test(name)) throw new IpcValidationError("name must be a single line of text")
    const purpose = r.purpose === undefined ? "" : text(r.purpose, "purpose", 200, { empty: true }).replace(/\s+/gu, " ").trim()
    return {
      botId: opaque(r.botId, "botId"), submission: pattern(r.submission, "submission", SUBMISSION_ID), name,
      ...(purpose === "" ? {} : { purpose }), skills: skillNames(r.skills),
    }
  },
  [CHANNELS.agentsAttachSkills]: (raw) => {
    const r = record(raw, "agents.attachSkills", ["botId", "ref", "skills"])
    const skills = skillNames(r.skills)
    if (skills.length === 0) throw new IpcValidationError("skills must name at least one skill")
    return { botId: opaque(r.botId, "botId"), ref: pattern(r.ref, "ref", AGENT_REF), skills }
  },
  [CHANNELS.skillsList]: (raw) => ({ botId: opaque(record(raw, "skills.list", ["botId"]).botId, "botId") }),
  [CHANNELS.onboardingList]: nothing,
  [CHANNELS.onboardingSet]: (raw) => {
    const r = record(raw, "onboarding.set", ["conversationId", "on"])
    if (typeof r.on !== "boolean") throw new IpcValidationError("on must be true or false")
    return { conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID), on: r.on }
  },
  [CHANNELS.quickOpen]: (raw) => {
    const r = record(raw, "quick.open", ["botId", "agent", "conversationId"])
    const agent = record(r.agent, "agent", ["ownerAccountId", "agentId"])
    return { botId: opaque(r.botId, "botId"), agent: { ownerAccountId: opaque(agent.ownerAccountId, "ownerAccountId"), agentId: opaque(agent.agentId, "agentId") }, conversationId: pattern(r.conversationId, "conversationId", CONVERSATION_ID) }
  },
}

/** The shape of `window.flybots`, implemented by the preload script. Every call resolves to a Result, never rejects. */
export interface FlybotsApi {
  status(): Promise<Result<AppStatus>>
  bots(): Promise<Result<BotView[]>>
  agents(botId: string): Promise<Result<AgentView[]>>
  conversations(botId: string): Promise<Result<ConversationView[]>>
  conversationRuns(botId: string, conversationId: string): Promise<Result<TurnView[]>>
  /** `attachClipboard` is served to the quick-ask window only: the main process reads the clipboard at send time. */
  startRun(botId: string, input: { agent: AgentTarget; input: string; conversation: string; attachClipboard?: true; management?: boolean }): Promise<Result<RunStartView>>
  getRun(botId: string, runId: string): Promise<Result<RunViewModel>>
  /** Subscribe with `onRun` first, then `attachRun`: the main process replays the run from its first event. */
  attachRun(botId: string, runId: string): Promise<Result<null>>
  reply(botId: string, runId: string, input: { expectedRevision: number; message: string }): Promise<Result<RunViewModel>>
  approve(botId: string, runId: string, approvalId: string, input: { expectedRevision: number; decision: "approve" | "reject" }): Promise<Result<RunViewModel>>
  cancel(botId: string, runId: string): Promise<Result<RunViewModel>>
  openExternal(url: string): Promise<Result<null>>
  openConsole(): Promise<Result<null>>
  retrySidecar(): Promise<Result<AppStatus>>
  addBot(input: { name: string; agentUrl: string; key?: string }): Promise<Result<BotView>>
  removeBot(botId: string): Promise<Result<null>>
  testBot(target: BotTestPayload): Promise<Result<BotTestResult>>
  getSettings(): Promise<Result<SettingsView>>
  updateSettings(patch: SettingsPatch): Promise<Result<SettingsView>>
  quickLoad(): Promise<Result<QuickPrefs>>
  quickSave(prefs: QuickPrefs): Promise<Result<null>>
  /** Only the number of characters on the clipboard: its text never reaches the page. */
  quickClipboardChars(): Promise<Result<{ chars: number }>>
  quickHide(): Promise<Result<null>>
  quickResize(height: number): Promise<Result<null>>
  quickOpenInFlybots(target: OpenTarget): Promise<Result<null>>
  /** Brings the chat window forward without naming a conversation. */
  quickShowMain(): Promise<Result<null>>
  /** Asks the main process to save the Agent as a `.vxagent` file through a native save dialog: the page gets the outcome, not the bytes. */
  exportAgent(payload: BundleExportPayload): Promise<Result<BundleExportOutcome>>
  /** Native open dialog, then the plan of what importing the chosen file would create. The bytes stay in the main process under `handle`. */
  importPreview(botId: string): Promise<Result<BundlePreviewOutcome>>
  importConfirm(handle: string, confirm: string): Promise<Result<BundleConfirmOutcome>>
  importCancel(handle: string): Promise<Result<null>>
  /** Configuration Changes of a VoxLoom bot (revision 4). `state` defaults to what is waiting. The page never names a tool or passes arguments. */
  changes(botId: string, state?: ChangeStateName): Promise<Result<ChangeView[]>>
  change(botId: string, changeId: string): Promise<Result<ChangeView>>
  /** `digest` is the one the card showed; the server refuses a decision on anything else (the outcome then carries the current Change). */
  decideChange(botId: string, changeId: string, input: { decision: "approve" | "reject"; digest: string }): Promise<Result<ChangeActionOutcome>>
  undoChange(botId: string, changeId: string): Promise<Result<ChangeActionOutcome>>
  /** Which conversations have their management switch off (a per-viewer convenience; default on). */
  managementSwitches(): Promise<Result<ManagementSwitches>>
  setManagement(conversationId: string, on: boolean): Promise<Result<ManagementSwitches>>
  /** Creates an Agent (a starter persona is built in the main process) and, when skills are named, attaches them. A failure before the Agent exists is an error and nothing was created. */
  createAgent(input: NewAgentPayload): Promise<Result<NewAgentOutcome>>
  attachSkills(botId: string, ref: string, skills: string[]): Promise<Result<NewAgentOutcome>>
  /** The owner's installed library skills (name, description, access level). */
  librarySkills(botId: string): Promise<Result<SkillsListOutcome>>
  /** Which conversations are in setup mode (kept by the main process, which attaches the interview note to their runs). */
  onboarding(): Promise<Result<OnboardingState>>
  setOnboarding(conversationId: string, on: boolean): Promise<Result<OnboardingState>>
  onOpenConversation(listener: (target: OpenTarget) => void): () => void
  onQuickShown(listener: () => void): () => void
  onStatus(listener: (status: AppStatus) => void): () => void
  onRun(runId: string, listener: (message: import("./model.ts").RunStreamMessage) => void): () => void
}

/** Whether the main process sends this frame's calls to the handlers: only the app's own page. */
export const isTrustedSenderUrl = (frameUrl: string | undefined, pageUrl: string): boolean => frameUrl !== undefined && frameUrl === pageUrl

/** Which of the app's two pages a frame is, or null for anything else. The answer decides which channels are served. */
export function surfaceOfUrl(frameUrl: string | undefined, pages: { main: string; quick: string }): Surface | null {
  if (isTrustedSenderUrl(frameUrl, pages.main)) return "main"
  if (isTrustedSenderUrl(frameUrl, pages.quick)) return "quick"
  return null
}
