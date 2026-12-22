// What a run did, as the chat draws it: its tool calls, the notes it wrote along the way and the calls it made to
// other Agents (with what those Agents did, nested). Pure: pages arrive from the main process (already whitelisted and bounded) and are
// merged here; `stepRows` turns them into the rows of the timeline. Every sentence the timeline shows is in this file.
import type { ActivityItemView, AgentCallView, RunActivityView } from "../../shared/model.ts"
export { durationText } from "../../shared/process-summary.ts"

export interface RunSteps {
  items: readonly ActivityItemView[]
  agentCalls: readonly AgentCallView[]
  /** The cursor to ask from next. */
  after: number
  /** The run could not be read (it belongs to another account, or it is gone): nothing is asked for it again. */
  unreadable: boolean
}

export interface TurnActivity {
  /** The turn's own run and the runs of the Agents it called, by run id. */
  runs: Readonly<Record<string, RunSteps>>
  /** Someone wants to see it: a turn sent from here, or an earlier turn whose steps were opened. */
  wanted: boolean
  /** The reader asked for the steps of an earlier turn (so an empty result is said, not left blank). */
  opened: boolean
  /** Everything was read after the run finished; nothing more is asked for. */
  complete: boolean
  /** Why the steps could not be read, in words. */
  error: string | null
}

export const noActivity: TurnActivity = { runs: {}, wanted: false, opened: false, complete: false, error: null }
const noSteps: RunSteps = { items: [], agentCalls: [], after: 0, unreadable: false }

/** How deep calls between Agents are followed, and how many runs one turn's timeline reads at most. */
export const MAX_CALL_DEPTH = 3
export const MAX_RUNS = 12
const MAX_ITEMS_PER_RUN = 2_000

export const callSettled = (state: string): boolean => state === "completed" || state === "failed" || state === "cancelled"

/** A page of one run merged in: steps are appended once each (by `seq`), the calls are replaced by the newer list. */
export function applyActivityPage(activity: TurnActivity, runId: string, page: RunActivityView): TurnActivity {
  const current = activity.runs[runId] ?? noSteps
  const last = current.items.at(-1)?.seq ?? 0
  const fresh = page.items.filter((item) => item.seq > last)
  const items = fresh.length === 0 ? current.items : [...current.items, ...fresh].slice(-MAX_ITEMS_PER_RUN)
  return { ...activity, error: null, runs: { ...activity.runs, [runId]: { items, agentCalls: page.agentCalls, after: Math.max(current.after, page.nextAfter), unreadable: false } } }
}

export const markUnreadable = (activity: TurnActivity, runId: string): TurnActivity => ({ ...activity, runs: { ...activity.runs, [runId]: { ...(activity.runs[runId] ?? noSteps), unreadable: true } } })

/** The runs whose steps this turn's timeline is made of: its own run first, then the runs of the Agents it called, breadth first. */
export function activityRunIds(activity: TurnActivity, rootRunId: string): string[] {
  const ids = [rootRunId]
  let level = [rootRunId]
  for (let depth = 0; depth < MAX_CALL_DEPTH && level.length > 0; depth += 1) {
    const next: string[] = []
    for (const id of level) {
      for (const call of activity.runs[id]?.agentCalls ?? []) {
        if (call.childRunId === null || ids.includes(call.childRunId) || ids.length >= MAX_RUNS) continue
        ids.push(call.childRunId); next.push(call.childRunId)
      }
    }
    level = next
  }
  return ids
}

// ---------------------------------------------------------------- rows

export type ToolState = "running" | "done" | "failed" | "cancelled" | "waiting_approval"
export type StepRow =
  /** What the Agent wrote for the reader between its steps. */
  | { kind: "note"; key: string; at: number; text: string }
  | { kind: "tool"; key: string; at: number; label: string; subject: string; name: string; state: ToolState; input?: string; output?: string; summary?: string; errorCode?: string }
  | { kind: "notice"; key: string; at: number; text: string }
  | { kind: "call"; key: string; at: number; call: AgentCallView; title: string; stateText: string; tone: "busy" | "ok" | "bad" | "wait"; steps: StepRow[]; /** The other Agent's own steps cannot be shown, and why. */ stepsNote: string | null; /** The Agent's answer was shown in the conversation as its own message, so the card does not quote it again. */ answerShown: boolean }

export interface NoteInput { key: string; at: number; text: string }

const NOTICE_TEXT: Record<string, string> = {
  model_failover: "The main model could not continue; a backup model took over.",
  model_retry: "The model did not answer; the request was sent again.",
}

/** Verbs for tools this app knows by name: [while it runs, once it is done]. Anything else is named as the Agent names it. */
const TOOL_WORDS: Record<string, readonly [string, string]> = {
  run_command: ["Running a command", "Ran a command"],
  web_fetch: ["Reading a web page", "Read a web page"],
  web_search: ["Searching the web", "Searched the web"],
  read_file: ["Reading a file", "Read a file"],
  write_file: ["Writing a file", "Wrote a file"],
  edit_file: ["Editing a file", "Edited a file"],
  list_files: ["Looking through files", "Looked through files"],
  search_files: ["Searching files", "Searched files"],
}
const AGENT_CALL_PREFIX = "agent_call"
/** The operations of `agent_call` that a call card already shows (the card says who was asked, what and what came back). */
const CALL_OPERATIONS: ReadonlySet<string> = new Set(["call", "submit", "wait", "get", "send_input", "cancel"])

const cut = (value: string, max: number): string => (value.length <= max ? value : `${value.slice(0, max - 1)}…`)

function parsed(input: string | undefined): Record<string, unknown> | null {
  if (input === undefined) return null
  try { const value: unknown = JSON.parse(input); return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null } catch { return null }
}

/** The operation of an `agent_call` tool: the suffix of its name, or the `operation` argument. Null for any other tool. */
export function agentCallOperation(name: string, input: string | undefined): string | null {
  if (!name.startsWith(AGENT_CALL_PREFIX)) return null
  const suffix = name.slice(AGENT_CALL_PREFIX.length).replace(/^[._-]+/u, "")
  if (suffix !== "") return suffix
  const operation = parsed(input)?.operation
  return typeof operation === "string" ? operation : ""
}

/** One short phrase saying what the tool was used on, from the arguments a reader would recognise. Empty when there is none. */
export function toolSubject(input: string | undefined): string {
  const args = parsed(input)
  if (args === null) return ""
  for (const key of ["purpose", "query", "q", "url", "path", "file_path", "command", "title", "name"]) {
    const value = args[key]
    if (typeof value === "string" && value.trim() !== "") return cut(value.trim().replace(/\s+/gu, " "), 90)
  }
  if (Array.isArray(args.argv) && args.argv.every((part) => typeof part === "string")) return cut((args.argv as string[]).join(" "), 90)
  return ""
}

export function toolLabel(name: string, state: ToolState, input?: string): string {
  const operation = agentCallOperation(name, input)
  if (operation !== null) {
    if (operation === "list" || operation === "find" || operation === "describe") return state === "running" ? "Looking at the Agents it can ask" : "Looked at the Agents it can ask"
    return state === "running" ? "Asking another Agent" : "Asked another Agent"
  }
  const words = TOOL_WORDS[name]
  if (words !== undefined) return state === "running" || state === "waiting_approval" ? words[0] : words[1]
  return state === "running" || state === "waiting_approval" ? `Using ${name}` : `Used ${name}`
}

const TOOL_STATE: Record<string, ToolState> = { completed: "done", failed: "failed", cancelled: "cancelled", waiting_approval: "waiting_approval" }

function callWords(call: AgentCallView): { title: string; stateText: string; tone: "busy" | "ok" | "bad" | "wait" } {
  const who = call.agentName ?? (call.remote ? "a remote Agent" : "another Agent")
  switch (call.state) {
    case "completed": return { title: `Asked ${who}`, stateText: "answered", tone: "ok" }
    case "failed": return { title: `Asked ${who}`, stateText: call.reason === null ? "failed" : `failed: ${call.reason}`, tone: "bad" }
    case "cancelled": return { title: `Asked ${who}`, stateText: "cancelled", tone: "bad" }
    case "input_required": return { title: `Asking ${who}`, stateText: "it asked a question back", tone: "wait" }
    case "auth_required": return { title: `Asking ${who}`, stateText: "it is waiting for a sign-in", tone: "wait" }
    case "unknown": return { title: `Asked ${who}`, stateText: "its state is not known", tone: "wait" }
    default: return { title: `Asking ${who}`, stateText: call.detached ? "working in the background" : "working", tone: "busy" }
  }
}

/**
 * The timeline of one run: its steps in the order they happened, tool calls paired with their outcome, the Agent's own notes
 * (`notes`, the turn's run only) and one card per call to another Agent with that Agent's steps inside. `live`: the run is still going,
 * so a tool without an outcome is running; in a finished run it simply has no recorded outcome.
 */
export function stepRows(activity: TurnActivity, runId: string, options: { notes?: readonly NoteInput[]; live: boolean; depth?: number; seen?: ReadonlySet<string>; /** Call ids whose answer the conversation shows as that Agent's own message. */ shown?: ReadonlySet<string> } = { live: false }): StepRow[] {
  const depth = options.depth ?? 0
  const steps = activity.runs[runId] ?? noSteps
  const seen = new Set(options.seen ?? []).add(runId)
  const hasCalls = steps.agentCalls.length > 0
  const rows: StepRow[] = []
  const open = new Map<string, number>()
  const hidden = new Set<string>()
  for (const item of steps.items) {
    const key = `${runId}:${item.seq}`
    // Reasoning is not a row: waiting and thinking are said only on the live line.
    if (item.kind === "thinking") continue
    if (item.kind === "notice") { rows.push({ kind: "notice", key, at: item.at, text: NOTICE_TEXT[item.code] ?? "" }); continue }
    const operation = agentCallOperation(item.name, item.input)
    // The call cards say this already: neither the request nor its outcome (which carries no arguments to tell by) is listed again.
    if (hasCalls && operation !== null && (CALL_OPERATIONS.has(operation) || (item.callId !== undefined && hidden.has(item.callId)) || (item.phase !== "called" && operation === ""))) {
      if (item.callId !== undefined) hidden.add(item.callId)
      continue
    }
    if (item.phase === "called") {
      if (item.callId !== undefined) open.set(item.callId, rows.length)
      rows.push({ kind: "tool", key, at: item.at, name: item.name, state: options.live ? "running" : "done", label: "", subject: toolSubject(item.input), ...(item.input === undefined ? {} : { input: item.input }) })
      continue
    }
    const state = TOOL_STATE[item.phase] ?? "done"
    const outcome = { state, ...(item.summary === undefined ? {} : { summary: item.summary }), ...(item.output === undefined ? {} : { output: item.output }), ...(item.errorCode === undefined ? {} : { errorCode: item.errorCode }) }
    const index = item.callId === undefined ? undefined : open.get(item.callId)
    const started = index === undefined ? undefined : rows[index]
    if (index !== undefined && started?.kind === "tool") { rows[index] = { ...started, ...outcome }; if (state !== "waiting_approval") open.delete(item.callId!) }
    else rows.push({ kind: "tool", key, at: item.at, name: item.name, label: "", subject: "", ...outcome })
  }
  for (const row of rows) if (row.kind === "tool") row.label = toolLabel(row.name, row.state, row.input)
  for (const note of options.notes ?? []) rows.push({ kind: "note", key: note.key, at: note.at, text: note.text })
  for (const call of steps.agentCalls) {
    const child = call.childRunId
    const readable = child !== null && !seen.has(child) && depth < MAX_CALL_DEPTH
    const childSteps = child === null ? undefined : activity.runs[child]
    const inner = readable && childSteps !== undefined && !childSteps.unreadable ? stepRows(activity, child, { live: options.live && !callSettled(call.state), depth: depth + 1, seen, ...(options.shown === undefined ? {} : { shown: options.shown }) }) : []
    const stepsNote = call.remote ? "It runs somewhere else, so its own steps are not visible here."
      : childSteps?.unreadable === true ? "Its own steps belong to another account and are not visible here."
      : null
    rows.push({ kind: "call", key: `${runId}:call:${call.callId}`, at: call.createdAt, call, ...callWords(call), steps: inner, stepsNote, answerShown: options.shown?.has(call.callId) === true })
  }
  // Stable: rows of the same millisecond keep the order they were added in (steps, then notes, then calls).
  return rows.map((row, index) => ({ row, index })).sort((a, b) => a.row.at - b.row.at || a.index - b.index).map(({ row }) => row).filter((row) => row.kind !== "notice" || row.text !== "")
}

// ---------------------------------------------------------------- the one-line summary

/** The tool call or call to another Agent that is going on right now, in words; `idle` when none is. */
export function liveStepText(rows: readonly { kind: string }[], idle: string): string {
  const last = rows.at(-1) as StepRow | undefined
  if (last?.kind === "tool" && last.state === "running") return `${last.label}${last.subject === "" ? "" : `: ${last.subject}`}…`
  if (last?.kind === "call" && !callSettled(last.call.state)) return `${last.title}…`
  return idle
}

const FILE_WRITERS: ReadonlySet<string> = new Set(["write_file", "edit_file"])

/** What the read steps establish about the outcome. A file counts as changed only when a call that writes it succeeded. */
export function outcomeFacts(rows: readonly StepRow[]): { asked: string[]; filesChanged: number; failed: number } {
  const asked: string[] = [], files = new Set<string>()
  let failed = 0
  for (const row of rows) {
    if (row.kind === "call") {
      asked.push(row.call.agentName ?? "another Agent")
      if (row.call.state === "failed") failed += 1
    }
    if (row.kind !== "tool") continue
    if (row.state === "failed") failed += 1
    const args = row.state === "done" && FILE_WRITERS.has(row.name) ? parsed(row.input) : null
    const path = args?.path ?? args?.file_path
    if (typeof path === "string" && path !== "") files.add(path)
  }
  return { asked, filesChanged: files.size, failed }
}

/**
 * Rows that are shown even while the process is folded: a call to another Agent that needs someone, an approval being
 * waited for, and a failure nothing later made good (no later success of the same tool).
 */
export function needsAttention(rows: readonly StepRow[]): ReadonlySet<string> {
  const keys = new Set<string>()
  const succeeded = new Set<string>()
  for (const row of [...rows].reverse()) {
    if (row.kind === "call" && (row.call.state === "failed" || row.call.state === "input_required" || row.call.state === "auth_required")) keys.add(row.key)
    if (row.kind !== "tool") continue
    if (row.state === "done") succeeded.add(row.name)
    else if (row.state === "waiting_approval" || (row.state === "failed" && !succeeded.has(row.name))) keys.add(row.key)
  }
  return keys
}

export const NO_STEPS_TEXT = "No steps were recorded for this answer."
