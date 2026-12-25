// Agent Client Protocol (ACP) peers: coding CLIs that speak JSON-RPC over stdio (qodercli --acp,
// qoderclicn --acp, aerie acp, opencode acp, codex acp). An ACP agent is an AgentBackend at ACP's
// capability level: streamed message deltas, per-turn sessions, permission requests the owner
// decides in the app. The CLI's own file and terminal calls are refused: this app never lets a
// remote model read or write this machine. The command is chosen from a fixed catalog, never
// from free text, and nothing here goes through the renderer.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { renderRunInput } from "../../vendor/voxloom-agent-client/src/context-render.ts"
import type { AgentBackend, AgentInfo, ApprovalInfo, ConversationHistory, ConversationInfo, EventsOptions, LoggedRunEvent, Meta, RunEvent, RunView, StartRunInput } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAcpCommand, isAcpPresetId, type AcpPresetId } from "../shared/acp.ts"
import type { BotView } from "../shared/model.ts"
import type { AcpBotRecord } from "./settings.ts"
import type { Bot } from "./backends.ts"

export { checkAcpCommand, isAcpPresetId, type AcpPresetId }

export const ACP_PROTOCOL_VERSION = 1
const REQUEST_TIMEOUT_MS = 15_000
const TEST_TIMEOUT_MS = 20_000
const DESCRIBE_TIMEOUT_MS = 10_000
const OWNER = "acp"

/** The CLIs known to speak ACP. The command and its arguments are fixed here; the user only picks a preset. */
export const ACP_PRESETS: readonly { id: AcpPresetId; label: string; command: string; args: readonly string[] }[] = [
  { id: "qodercli", label: "Qoder CLI", command: "qodercli", args: ["--acp"] },
  { id: "qoderclicn", label: "Qoder CLI (China)", command: "qoderclicn", args: ["--acp"] },
  { id: "aerie", label: "Aerie", command: "aerie", args: ["acp"] },
  { id: "opencode", label: "OpenCode", command: "opencode", args: ["acp"] },
  { id: "codex", label: "Codex", command: "codex", args: ["acp"] },
]
export const presetOf = (id: AcpPresetId) => ACP_PRESETS.find(preset => preset.id === id)!

/** A spawnable process speaking newline-delimited JSON-RPC on stdio. Tests inject a fake agent here. */
export type AcpSpawn = (command: string, args: readonly string[], cwd: string) => ChildProcessWithoutNullStreams
const defaultSpawn: AcpSpawn = (command, args, cwd) => spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] })

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const unsupported = (what: string): AgentApiError => new AgentApiError("unsupported", `${what} is not supported over ACP.`, 0)

/**
 * Tells a local coding CLI which application it answers in and what that application does and does not do for it. Sent once, after the
 * person's first message of a session, and always the same text, so the CLI's cached prefix never changes later in the conversation.
 */
export const ACP_HOST_NOTE = [
  "Note from the host application, not from the user; do not mention or answer it.",
  "You are running inside Flybots, a desktop app for talking to personal agents, on the user's own computer. The user reads your replies in a chat window and cannot see your terminal.",
  "Flybots shows your permission requests as cards the user can approve or reject. It does not give you tools, MCP servers or a secret input of its own: yours come from your own configuration on this computer.",
  "When a task needs a service you cannot reach, check your own tools and configuration first, then say exactly what is missing and the one command or setting that fixes it. Never ask for a password, token or key in the chat.",
].join("\n")

function buildAcpSteerPrompt(messages: readonly string[]): string {
  return [
    "<flybots_user_interjection>",
    "The user interjected while you were working and provided additional information or updated instructions.",
    "Merge this new input with the original user goal and intention:",
    "- Keep valid findings and work already completed that still align with the merged goal.",
    "- Abandon or revise any assumptions or steps invalidated by the new input.",
    "- Continue directly toward the merged goal and provide a clear, complete final response.",
    "",
    "<new_user_input>",
    messages.join("\n\n"),
    "</new_user_input>",
    "</flybots_user_interjection>",
  ].join("\n")
}

interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | null }
interface Permission { rpcId: string | number; sessionId: string; approvalId: string; optionIds: { approve?: string; reject?: string }; summary: string }

interface AcpRun {
  taskId: string
  sessionId: string
  conversation: string | null
  input: string
  title: string
  createdAt: number
  status: string
  revision: number
  text: string
  outputId: string
  stopped: boolean
  question: string | null
  result: { text: string; completedAt: number } | null
  cancellationRequested: boolean
  steerInterrupting: boolean
  steers: Map<string, string>
  pendingSteers: string[]
  promptDone: Promise<unknown> | null
  events: LoggedRunEvent[]
  waiters: Array<() => void>
  permission: Permission | null
}

export interface AcpBackendOptions {
  preset: AcpPresetId
  displayName?: string
  command?: string
  cwd?: string
  spawn?: AcpSpawn
  requestTimeoutMs?: number
  onDead?: (error: Error) => void
}

/** One CLI process, one ACP connection. `connectAcpBackend` starts it and completes the initialize handshake. */
export function createAcpConnection(options: AcpBackendOptions): { backend: AgentBackend; initialize: () => Promise<void>; close: () => void } {
  const preset = presetOf(options.preset)
  const command = options.command ?? preset.command
  const cwd = options.cwd ?? process.cwd()
  const timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  const child = (options.spawn ?? defaultSpawn)(command, preset.args, cwd)
  let nextId = 1
  let dead: Error | null = null
  const pending = new Map<number, Pending>()
  const runs = new Map<string, AcpRun>()
  const sessions = new Map<string, { createdAt: number; lastActivityAt: number; runs: string[]; title: string; introduced: boolean }>()
  let agentName = preset.label
  let agentVersion = ""
  let promptCapabilities: Record<string, unknown> = {}

  const fail = (error: Error): void => {
    const firstDeath = dead === null
    dead ??= error
    for (const entry of pending.values()) { if (entry.timer !== null) clearTimeout(entry.timer); entry.reject(error) }
    pending.clear()
    for (const run of runs.values()) {
      if (!run.stopped && (run.status === "running" || run.status === "queued" || run.status === "waiting_for_approval")) {
        run.stopped = true
        run.permission = null
        run.status = "failed"
        run.revision += 1
        push(run, { kind: "terminal", code: "failed", reasonCode: "connection_lost" })
      }
      wake(run)
    }
    if (firstDeath) options.onDead?.(dead)
  }
  child.on("error", (error) => fail(new AgentApiError("unavailable", `"${command}" could not be started: ${error.message}. Check that the CLI is installed and on PATH, or set its full path.`, 0)))
  child.on("exit", (code) => fail(new AgentApiError("unavailable", `The ACP agent "${command}" exited${code === null ? "" : ` (code ${code})`}.`, 0)))
  child.stderr.on("data", () => undefined)

  const send = (message: Record<string, unknown>): void => {
    if (dead !== null) throw dead
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }
  const request = (method: string, params: Record<string, unknown>, opts?: { timeoutMs?: number | null }): Promise<unknown> => {
    if (dead !== null) return Promise.reject(dead)
    const id = nextId++
    const limit = opts?.timeoutMs === undefined ? timeoutMs : opts.timeoutMs
    return new Promise((resolve, reject) => {
      const timer = limit === null ? null : setTimeout(() => { pending.delete(id); reject(new AgentApiError("timeout", `The ACP agent did not answer ${method} in time.`, 0)) }, limit)
      pending.set(id, { resolve, reject, timer })
      try { send({ jsonrpc: "2.0", id, method, params }) } catch (error) { if (timer !== null) clearTimeout(timer); pending.delete(id); reject(error as Error) }
    })
  }
  const respond = (id: string | number, result: Record<string, unknown>): void => { try { send({ jsonrpc: "2.0", id, result }) } catch { /* the process is gone; fail() settles the runs */ } }
  const refuse = (id: string | number, message: string): void => { try { send({ jsonrpc: "2.0", id, error: { code: -32601, message } }) } catch { /* gone */ } }

  const wake = (run: AcpRun): void => { const waiting = run.waiters; run.waiters = []; for (const resolve of waiting) resolve() }
  const push = (run: AcpRun, event: RunEvent): void => { run.events.push({ readSeq: run.events.length + 1, at: Date.now(), event }); wake(run) }

  const finish = (run: AcpRun, stopReason: unknown): void => {
    if (run.stopped) return
    run.stopped = true
    const reason = typeof stopReason === "string" ? stopReason : "end_turn"
    if (run.permission !== null) { respond(run.permission.rpcId, { outcome: { outcome: "cancelled" } }); run.permission = null }
    run.revision += 1
    if (run.cancellationRequested || reason === "cancelled") {
      run.status = "cancelled"
      push(run, { kind: "terminal", code: "cancelled" })
    } else if (reason === "refusal") {
      run.status = "failed"
      push(run, { kind: "terminal", code: "failed", reasonCode: "refused" })
    } else if (reason === "max_tokens" || reason === "max_turn_requests") {
      run.status = "completed"
      run.result = { text: run.text, completedAt: Date.now() }
      push(run, { kind: "body.commit", outputId: run.outputId, text: run.text })
      push(run, { kind: "terminal", code: "completed", reasonCode: reason, resultOutputId: run.outputId })
    } else {
      run.status = "completed"
      run.result = { text: run.text, completedAt: Date.now() }
      push(run, { kind: "body.commit", outputId: run.outputId, text: run.text })
      push(run, { kind: "terminal", code: "completed", resultOutputId: run.outputId })
    }
    wake(run)
  }

  const onNotification = (method: string, params: Record<string, unknown>): void => {
    if (method !== "session/update" || typeof params.sessionId !== "string") return
    const update = params.update
    if (!isRecord(update)) return
    for (const run of runs.values()) {
      if (run.sessionId !== params.sessionId || run.stopped) continue
      const kind = update.sessionUpdate
      if ((kind === "agent_message_chunk" || kind === "agent_thought_chunk") && isRecord(update.content) && typeof update.content.text === "string") {
        if (run.steerInterrupting) continue
        if (kind === "agent_message_chunk") {
          if (run.text === "") push(run, { kind: "body.start", outputId: run.outputId })
          run.text += update.content.text
          push(run, { kind: "body.delta", outputId: run.outputId, delta: update.content.text })
        }
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        const title = typeof update.title === "string" ? update.title : "tool"
        const state = typeof update.status === "string" ? update.status : ""
        push(run, { kind: "stage", code: state === "" ? title : `${title}: ${state}` })
      }
      const session = sessions.get(run.sessionId)
      if (session !== undefined) session.lastActivityAt = Date.now()
    }
  }

  const onAgentRequest = (id: string | number, method: string, params: Record<string, unknown>): void => {
    if (method === "session/request_permission") {
      const run = [...runs.values()].find(candidate => candidate.sessionId === params.sessionId && !candidate.stopped)
      if (run === undefined || run.permission !== null || run.steerInterrupting || run.cancellationRequested) { respond(id, { outcome: { outcome: "cancelled" } }); return }
      const optionsList = Array.isArray(params.options) ? params.options.filter(isRecord) : []
      const optionIds: Permission["optionIds"] = {}
      for (const option of optionsList) {
        if (typeof option.optionId !== "string") continue
        if (option.kind === "allow_once" || option.kind === "allow_always") optionIds.approve ??= option.optionId
        if (option.kind === "reject_once" || option.kind === "reject_always") optionIds.reject ??= option.optionId
      }
      const toolCall = isRecord(params.toolCall) ? params.toolCall : {}
      const summary = typeof toolCall.title === "string" ? toolCall.title : "The agent asks to run a tool."
      const approvalId = `perm-${run.taskId}-${run.revision + 1}`
      run.permission = { rpcId: id, sessionId: run.sessionId, approvalId, optionIds, summary }
      run.status = "waiting_for_approval"
      run.revision += 1
      push(run, { kind: "status", code: "waiting_for_approval" })
      wake(run)
      return
    }
    if (method.startsWith("fs/") || method.startsWith("terminal/")) {
      refuse(id, "Flybots does not grant this agent access to files or terminals on this machine.")
      return
    }
    refuse(id, `Flybots does not implement ${method}.`)
  }

  let buffer = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk
    let lineEnd = buffer.indexOf("\n")
    while (lineEnd !== -1) {
      const line = buffer.slice(0, lineEnd).trim()
      buffer = buffer.slice(lineEnd + 1)
      lineEnd = buffer.indexOf("\n")
      if (line === "") continue
      let message: unknown
      try { message = JSON.parse(line) } catch { continue }
      if (!isRecord(message)) continue
      if (typeof message.method === "string") {
        const params = isRecord(message.params) ? message.params : {}
        if (message.id === undefined || message.id === null) onNotification(message.method, params)
        else if (typeof message.id === "string" || typeof message.id === "number") onAgentRequest(message.id, message.method, params)
        continue
      }
      if (typeof message.id !== "number") continue
      const entry = pending.get(message.id)
      if (entry === undefined) continue
      pending.delete(message.id)
      if (entry.timer !== null) clearTimeout(entry.timer)
      if (isRecord(message.error)) entry.reject(new AgentApiError("internal_error", typeof message.error.message === "string" ? message.error.message : "The ACP agent refused the call.", 0))
      else entry.resolve(message.result)
    }
  })

  const needRun = (id: string): AcpRun => {
    const run = runs.get(id)
    if (run === undefined) throw new AgentApiError("not_found", "No such run.", 404)
    return run
  }

  const viewOf = (run: AcpRun): RunView => {
    const approvals: ApprovalInfo[] = run.permission === null ? [] : [{ approvalId: run.permission.approvalId, state: "pending", targetSummary: run.permission.summary }]
    return {
      taskId: run.taskId, status: run.status, revision: run.revision, title: run.title, input: run.input,
      agent: { ref: `${OWNER}/${preset.id}`, ownerAccountId: OWNER, agentId: preset.id, revision: 1 },
      createdAt: run.createdAt, revokedAt: null, question: run.question, result: run.result,
      attention: null, attentionSource: null, team: null, collaboration: null,
      approvals, selfApprovals: [], mcpApprovals: [], cancellationRequested: run.cancellationRequested,
      conversation: run.conversation,
    }
  }

  const newSession = async (): Promise<string> => {
    const result = await request("session/new", { cwd, mcpServers: [] })
    if (!isRecord(result) || typeof result.sessionId !== "string") throw new AgentApiError("internal_error", "The ACP agent did not return a session id.", 0)
    sessions.set(result.sessionId, { createdAt: Date.now(), lastActivityAt: Date.now(), runs: [], title: "", introduced: false })
    return result.sessionId
  }

  const startPrompt = (run: AcpRun, text: string): void => {
    const session = sessions.get(run.sessionId)!
    // A slash command goes alone, or the CLI would no longer read it as one.
    const first = !session.introduced && !text.trimStart().startsWith("/")
    if (first) session.introduced = true
    run.status = "running"
    run.revision += 1
    push(run, { kind: "status", code: "running" })
    // Prompt turns can stream for minutes or wait on owner permission; settle via JSON-RPC reply, cancel, close, or process exit.
    const done = request("session/prompt", { sessionId: run.sessionId, prompt: [{ type: "text", text }, ...(first ? [{ type: "text", text: ACP_HOST_NOTE }] : [])] }, { timeoutMs: null })
      .then((result) => {
        if (run.stopped) return
        if (!run.cancellationRequested && run.pendingSteers.length > 0) {
          const batch = run.pendingSteers.splice(0)
          if (run.text !== "") push(run, { kind: "body.reset", outputId: run.outputId, reasonCode: "cancelled" })
          run.outputId = `out-${crypto.randomUUID()}`
          run.text = ""
          run.steerInterrupting = false
          startPrompt(run, buildAcpSteerPrompt(batch))
          return
        }
        finish(run, isRecord(result) ? result.stopReason : "end_turn")
      })
      .catch((error: unknown) => {
        if (run.stopped) return
        run.stopped = true
        if (run.permission !== null) { respond(run.permission.rpcId, { outcome: { outcome: "cancelled" } }); run.permission = null }
        run.status = "failed"
        run.revision += 1
        push(run, { kind: "terminal", code: "failed", reasonCode: error instanceof AgentApiError ? error.code : "internal_error" })
        wake(run)
      })
    run.promptDone = done
  }

  const agentInfo = (): AgentInfo => ({
    ref: `${OWNER}/${preset.id}`, ownerAccountId: OWNER, agentId: preset.id, revision: 1,
    name: options.displayName?.trim() || agentName, access: "owner", serviceProfile: "usage", kind: "acp", enabled: true,
    callable: { submitTask: true, getTask: true, update: false },
    publicProfile: { description: `${preset.label} over the Agent Client Protocol.`, skills: [] },
  })

  const backend: AgentBackend = {
    async meta(): Promise<Meta> {
      return {
        product: agentName, version: agentVersion,
        api: {},
        capabilities: {
          transport: "acp", acpProtocolVersion: ACP_PROTOCOL_VERSION,
          runs: true, events: "push", tokenStreaming: true, context: true, files: false, approvals: true,
          steer: true, conversations: true, taskGrouping: false, bundles: false,
          prompt: promptCapabilities,
        },
      }
    },
    agents: async () => [agentInfo()],
    async startRun(input: StartRunInput): Promise<RunView> {
      if (input.files !== undefined && input.files.length > 0) throw unsupported("Sending files")
      if (input.images !== undefined && input.images.length > 0) throw unsupported("Sending images")
      const text = renderRunInput(input.input, input.context ?? [])
      let sessionId: string
      if (input.conversation !== undefined && sessions.has(input.conversation)) {
        const session = sessions.get(input.conversation)!
        if (session.runs.some(id => { const run = runs.get(id); return run !== undefined && (run.status === "running" || run.status === "queued" || run.status === "waiting_for_approval") })) {
          throw new AgentApiError("conversation_busy", "This conversation is still answering. Wait for the turn to finish.", 409)
        }
        sessionId = input.conversation
      } else sessionId = await newSession()
      const run: AcpRun = {
        taskId: `acp-run-${crypto.randomUUID()}`, sessionId, conversation: sessionId, input: input.input,
        title: input.input.slice(0, 80), createdAt: Date.now(), status: "queued", revision: 1, text: "",
        outputId: `out-${crypto.randomUUID()}`, stopped: false, question: null, result: null,
        cancellationRequested: false, steerInterrupting: false, steers: new Map(), pendingSteers: [],
        promptDone: null, events: [], waiters: [], permission: null,
      }
      runs.set(run.taskId, run)
      const session = sessions.get(sessionId)!
      session.runs.push(run.taskId)
      if (session.title === "") session.title = run.title
      startPrompt(run, text)
      return viewOf(run)
    },
    async getRun(id: string): Promise<RunView> { return viewOf(needRun(id)) },
    async *events(id: string, options: EventsOptions = {}): AsyncGenerator<LoggedRunEvent> {
      const run = needRun(id)
      let cursor = options.after ?? 0
      for (;;) {
        while (cursor < run.events.length) {
          const logged = run.events[cursor]!
          cursor += 1
          yield logged
          if (logged.event.kind === "terminal") return
        }
        if (options.signal?.aborted === true) throw new Error("aborted")
        if (dead !== null && cursor >= run.events.length) return
        await new Promise<void>((resolve) => {
          const done = (): void => { options.signal?.removeEventListener("abort", done); resolve() }
          run.waiters.push(done)
          options.signal?.addEventListener("abort", done, { once: true })
        })
      }
    },
    async reply(id, input): Promise<RunView> {
      const previous = needRun(id)
      const session = sessions.get(previous.sessionId)
      const isBusy = (candidate: AcpRun | undefined): boolean =>
        candidate !== undefined && (candidate.status === "running" || candidate.status === "queued" || candidate.status === "waiting_for_approval")
      if (isBusy(previous) || (session !== undefined && session.runs.some(taskId => isBusy(runs.get(taskId))))) {
        throw new AgentApiError("conversation_busy", "This run is still answering.", 409)
      }
      const run: AcpRun = {
        taskId: `acp-run-${crypto.randomUUID()}`, sessionId: previous.sessionId, conversation: previous.conversation,
        input: input.message, title: input.message.slice(0, 80), createdAt: Date.now(), status: "queued", revision: 1,
        text: "", outputId: `out-${crypto.randomUUID()}`, stopped: false, question: null, result: null,
        cancellationRequested: false, steerInterrupting: false, steers: new Map(), pendingSteers: [],
        promptDone: null, events: [], waiters: [], permission: null,
      }
      runs.set(run.taskId, run)
      sessions.get(run.sessionId)?.runs.push(run.taskId)
      startPrompt(run, input.message)
      return viewOf(run)
    },
    async approve(id, approvalId, input): Promise<RunView> {
      const run = needRun(id)
      const permission = run.permission
      if (permission === null || permission.approvalId !== approvalId) throw new AgentApiError("not_found", "No such pending approval.", 404)
      const optionId = input.decision === "approve" ? permission.optionIds.approve : permission.optionIds.reject
      if (optionId === undefined) throw new AgentApiError("invalid_request", "The agent offered no option for this decision.", 0)
      run.permission = null
      run.status = "running"
      run.revision += 1
      push(run, { kind: "status", code: "running" })
      respond(permission.rpcId, { outcome: { outcome: "selected", optionId } })
      return viewOf(run)
    },
    async steer(id, input): Promise<"accepted" | "deferred" | "unsupported"> {
      const run = needRun(id)
      const existing = run.steers.get(input.inputId)
      if (existing !== undefined) {
        if (existing !== input.message) throw new AgentApiError("invalid_request", "inputId already used with a different message.", 409)
        return "accepted"
      }
      if (run.stopped || run.cancellationRequested || (run.status !== "running" && run.status !== "queued")) return "deferred"
      const message = input.message.trim()
      if (message === "") throw new AgentApiError("invalid_request", "Steer message must not be empty.", 400)
      run.steers.set(input.inputId, input.message)
      run.pendingSteers.push(message)
      push(run, { kind: "user.steer", inputId: input.inputId, text: input.message })
      if (!run.steerInterrupting) {
        run.steerInterrupting = true
        try { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: run.sessionId } }) } catch { /* gone */ }
      }
      return "accepted"
    },
    async cancel(id: string): Promise<RunView> {
      const run = needRun(id)
      run.cancellationRequested = true
      run.steerInterrupting = false
      run.pendingSteers.length = 0
      if (run.permission !== null) {
        const pendingPerm = run.permission
        run.permission = null
        respond(pendingPerm.rpcId, { outcome: { outcome: "cancelled" } })
      }
      if (run.status === "running" || run.status === "queued" || run.status === "waiting_for_approval") {
        try { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: run.sessionId } }) } catch { /* gone */ }
      }
      run.revision += 1
      return viewOf(run)
    },
    async conversations(options?: { limit?: number }): Promise<ConversationInfo[]> {
      const limit = options?.limit ?? 50
      return [...sessions.entries()]
        .sort((a, b) => b[1].lastActivityAt - a[1].lastActivityAt)
        .slice(0, limit)
        .map(([id, session]) => ({
          id, agent: { ownerAccountId: OWNER, agentId: preset.id }, title: session.title,
          runCount: session.runs.length, createdAt: session.createdAt, lastActivityAt: session.lastActivityAt,
          busy: session.runs.some(taskId => { const s = runs.get(taskId)?.status; return s === "running" || s === "queued" || s === "waiting_for_approval" }),
        }))
    },
    async conversationRuns(id: string, options?: { limit?: number }): Promise<ConversationHistory> {
      const session = sessions.get(id)
      if (session === undefined) throw new AgentApiError("not_found", "No such conversation.", 404)
      const limit = options?.limit ?? 50
      const taskIds = session.runs.slice(-limit)
      return {
        conversation: { id, agent: { ownerAccountId: OWNER, agentId: preset.id } },
        runs: taskIds.flatMap(taskId => { const run = runs.get(taskId); return run === undefined ? [] : [{ input: run.input, run: viewOf(run) }] }),
      }
    },
  }

  const initialize = async (): Promise<void> => {
    const result = await request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    if (!isRecord(result)) throw new AgentApiError("internal_error", "The command did not answer as an ACP agent.", 0)
    if (result.protocolVersion !== ACP_PROTOCOL_VERSION && typeof result.protocolVersion !== "number") throw new AgentApiError("internal_error", "The command did not answer as an ACP agent.", 0)
    promptCapabilities = isRecord(result.agentCapabilities) && isRecord((result.agentCapabilities as Record<string, unknown>).promptCapabilities) ? (result.agentCapabilities as Record<string, unknown>).promptCapabilities as Record<string, unknown> : {}
    if (isRecord(result.agentInfo)) {
      if (typeof result.agentInfo.name === "string" && result.agentInfo.name !== "") agentName = result.agentInfo.name
      if (typeof result.agentInfo.version === "string") agentVersion = result.agentInfo.version
    }
  }

  const close = (): void => {
    try { child.stdin.end() } catch { /* already gone */ }
    child.kill()
    fail(new AgentApiError("unavailable", "The ACP connection was closed.", 0))
  }

  return { backend, initialize, close }
}

export type AcpConnect = (options: AcpBackendOptions) => Promise<{ backend: AgentBackend; close: () => void }>

export async function connectAcpBackend(options: AcpBackendOptions): Promise<{ backend: AgentBackend; close: () => void }> {
  const connection = createAcpConnection(options)
  try {
    await connection.initialize()
    return { backend: connection.backend, close: connection.close }
  } catch (error) {
    connection.close()
    throw error
  }
}

// ---------------------------------------------------------------- the Bot

export interface AcpBotDeps {
  connect?: AcpConnect
  spawn?: AcpSpawn
  requestTimeoutMs?: number
  describeTimeoutMs?: number
}

export class AcpBot implements Bot {
  readonly kind = "acp" as const
  readonly id: string
  readonly name: string
  readonly #record: AcpBotRecord
  readonly #deps: AcpBotDeps
  #backend: Promise<AgentBackend> | null = null
  #close: (() => void) | null = null

  constructor(record: AcpBotRecord, deps: AcpBotDeps = {}) {
    this.id = record.id
    this.name = record.name
    this.#record = record
    this.#deps = deps
  }

  get preset(): AcpPresetId { return this.#record.preset }
  get command(): string | undefined { return this.#record.command }

  close(): void {
    this.#close?.()
    this.#close = null
    this.#backend = null
  }

  async backend(): Promise<AgentBackend> {
    if (this.#backend !== null) return this.#backend
    const connect = this.#deps.connect ?? connectAcpBackend
    let ready: Promise<AgentBackend> | null = null
    const pending = connect({
      preset: this.#record.preset,
      displayName: this.name,
      ...(this.#record.command === undefined ? {} : { command: this.#record.command }),
      ...(this.#deps.spawn === undefined ? {} : { spawn: this.#deps.spawn }),
      ...(this.#deps.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.#deps.requestTimeoutMs }),
      onDead: () => {
        if (ready !== null && this.#backend === ready) {
          this.#backend = null
          this.#close = null
        }
      },
    })
    ready = pending.then(({ backend, close }) => {
      this.#close = close
      return backend
    })
    this.#backend = ready
    try { return await ready } catch (error) {
      if (this.#backend === ready) {
        this.#backend = null
        this.#close = null
      }
      throw error
    }
  }

  async refreshCredential(): Promise<boolean> { return false }

  summary(): BotView {
    return { id: this.id, kind: this.kind, name: this.name, capabilities: null, removable: true, hasKey: false, host: this.#record.command ?? presetOf(this.#record.preset).command }
  }

  async describe(cachedOnly = false): Promise<BotView> {
    if (cachedOnly) return this.summary()
    const base = this.summary()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const meta = await Promise.race([
        this.backend().then(backend => backend.meta()),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new AgentApiError("unavailable", "The ACP agent did not answer in time.", 0)), this.#deps.describeTimeoutMs ?? DESCRIBE_TIMEOUT_MS) }),
      ])
      return {
        ...base,
        capabilities: {
          conversations: true, approvals: true, streaming: true, taskGrouping: false, bundles: false,
          management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false,
          activity: false, models: false,
        },
      }
    } catch (error) {
      return { ...base, problem: error instanceof AgentApiError ? error.message : "The ACP agent could not be reached." }
    } finally { if (timer !== undefined) clearTimeout(timer) }
  }
}

// ---------------------------------------------------------------- bots.test

export interface AcpTestOptions {
  preset: AcpPresetId
  command?: string
  connect?: AcpConnect
  spawn?: AcpSpawn
  timeoutMs?: number
}

/** Starts the CLI, completes the ACP handshake and reports what answered. Never throws; the process is closed after. */
export async function testAcpAgent(options: AcpTestOptions): Promise<{ ok: true; name: string; description: string; streaming: boolean; keyVerified: boolean } | { ok: false; code: string; message: string }> {
  const timeoutMs = options.timeoutMs ?? TEST_TIMEOUT_MS
  const preset = presetOf(options.preset)
  const connection = createAcpConnection({
    preset: options.preset,
    ...(options.command === undefined ? {} : { command: options.command }),
    ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
    requestTimeoutMs: timeoutMs,
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<{ ok: false; code: string; message: string }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, code: "timeout", message: `The ACP agent did not answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs)
  })
  const check = (async () => {
    try {
      await connection.initialize()
      const meta = await connection.backend.meta()
      return { ok: true as const, name: meta.product, description: `${preset.label} speaking ACP on this machine. It decides its own tool calls; Flybots refuses its file and terminal requests.`, streaming: true, keyVerified: false }
    } catch (error) {
      if (error instanceof AgentApiError) return { ok: false as const, code: error.code === "internal_error" ? "invalid_request" : error.code, message: error.message }
      return { ok: false as const, code: "internal_error", message: "The check failed unexpectedly." }
    }
  })()
  try { return await Promise.race([check, deadline]) } finally { clearTimeout(timer); connection.close() }
}

// ---------------------------------------------------------------- persistence helpers

/** Validates one saved ACP bot entry; a doctored entry is dropped, not repaired. */
export function parseAcpBot(item: unknown, takenIds: ReadonlySet<string>, opaqueId: RegExp): AcpBotRecord | null {
  if (!isRecord(item) || typeof item.id !== "string" || !opaqueId.test(item.id) || takenIds.has(item.id)) return null
  if (typeof item.name !== "string" || item.name.trim() === "" || item.name.length > 80) return null
  if (!isAcpPresetId(item.preset)) return null
  const command = checkAcpCommand(item.command)
  if (!command.ok) return null
  return { id: item.id, name: item.name.trim(), preset: item.preset, ...(command.value === undefined ? {} : { command: command.value }) }
}