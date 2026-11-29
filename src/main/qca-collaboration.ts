import { setTimeout as delay } from "node:timers/promises"
import { AgentApiError, type AgentBackend, type AgentRef, type LoggedRunEvent, type ManagedCloudBinding, type ManagedCloudOperation, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { BackendRegistry } from "./backends.ts"
import type { CollabGrants } from "./collab-grants.ts"
import type { BotKeyStore } from "./key-store.ts"
import { qcaApi } from "./qca.ts"
import type { QcaPeers } from "./qca-peers.ts"
import { runQcaForwardTurn } from "./qca-forward-turn.ts"
import type { BotRecord, SettingsIo } from "./settings.ts"

type TurnScope = { machine: string; account: string; epoch: string }
type PrivateRoute = { scope: TurnScope; backend: AgentBackend; assertCurrent(): void; signal?: AbortSignal }
interface SavedTurn { scope?: TurnScope; input: string; run: RunView; sessionId?: string; checkpoint?: string; failure?: { reasonCode: string; modelFailureLine: string } }
interface LiveTurn { row: SavedTurn; events: LoggedRunEvent[]; abort: AbortController }
type Confirm = (title: string, detail: string, button: string) => Promise<boolean>
const operations = new Set<string>(["list", "find", "describe", "call", "submit", "wait", "get", "send_input", "cancel"])
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)
const unavailable = (message: string) => new AgentApiError("unavailable", message, 0)

/** Only explicitly connected managed Qoder bots use this backend. */
export function managedQcaBackend(record: BotRecord, ordinary: AgentBackend, deps: {
  registry: BackendRegistry
  keys: BotKeyStore
  owner: () => string | undefined
  confirm: Confirm
  history: SettingsIo
  grants: CollabGrants
  peers?: Pick<QcaPeers, "session" | "desktopEpoch">
}): AgentBackend {
  const { registry, keys, owner, confirm, history, grants } = deps
  const live = new Map<string, LiveTurn>()
  const address = new URL(record.agentUrl)
  function saved(): SavedTurn[] {
    try {
      const all: unknown = JSON.parse(history.read() ?? "{}")
      return object(all) && Array.isArray(all[record.id]) ? all[record.id] as SavedTurn[] : []
    } catch { return [] }
  }

  function persist(row: SavedTurn): void {
    const all: unknown = JSON.parse(history.read() ?? "{}")
    const turns = saved().filter(entry => entry.run.taskId !== row.run.taskId)
    history.write(JSON.stringify({ ...(object(all) ? all : {}), [record.id]: [...turns, row].slice(-200) }))
  }

  function known(id: string): RunView {
    const active = live.get(id)?.row.run
    if (active) return active
    const previous = saved().find(entry => entry.run.taskId === id)?.run
    if (!previous) throw new AgentApiError("not_found", "No such Qoder turn.", 404)
    return previous.status === "running" ? { ...previous, status: "failed", outcomeKind: "failed" } : previous
  }

  function ordinaryTask(id: string): boolean {
    return record.qcaHasOrdinaryHistory === true && !id.startsWith("flybots-qca-") && !live.has(id)
      && !saved().some(entry => entry.run.taskId === id)
  }

  async function execute(turn: LiveTurn, route: PrivateRoute, peers: AgentRef[]): Promise<void> {
    const run = turn.row.run
    const id = run.taskId
    const local = route.backend
    const workspaceId = route.scope.account
    const signal = AbortSignal.any([turn.abort.signal, AbortSignal.timeout(600_000), ...(route.signal ? [route.signal] : [])])
    const assertCurrent = () => { signal.throwIfAborted(); route.assertCurrent() }
    let binding: ManagedCloudBinding | undefined
    let session: Awaited<ReturnType<ReturnType<typeof qcaApi>["openSession"]>> | undefined
    let state: "completed" | "failed" | "cancelled" = "failed"
    const emit = (event: LoggedRunEvent["event"]) => turn.events.push({ readSeq: turn.events.length + 1, at: Date.now(), event })
    try {
      assertCurrent()
      const credential = keys.get(record.id)
      if (!credential) throw unavailable("Reconnect the Qoder assistant to restore its access token.")
      const cloud = qcaApi(address.origin, credential, {
        sleep: async ms => { await delay(ms, undefined, { signal }); assertCurrent() },
      })
      const last = run.conversation === null ? undefined : saved().filter(entry =>
        entry.run.conversation === run.conversation && entry.run.taskId !== id).at(-1)
      // Keep old transcript rows readable. A checkpoint without a known engine/account
      // cannot establish continuity after a route change or sign-in as another owner.
      const sameScope = last?.scope?.machine === route.scope.machine && last.scope.account === workspaceId && last.scope.epoch === route.scope.epoch
      session = sameScope && last?.run.status === "completed" && last.sessionId && last.checkpoint
        ? await cloud.resumeSession(record.agentUrl, last.sessionId, last.checkpoint)
        : await cloud.openSession(record.agentUrl, id)
      turn.row.sessionId = session.id
      persist(turn.row)
      assertCurrent()
      const connection = { workspaceId, connectionId: record.id, sessionId: session.id }
      const admission = await local.admitManagedCloudParent!({
        ...connection, conversationId: run.conversation ?? id, idempotencyKey: id, allowedAgentRefs: peers,
      })
      binding = { ...connection, taskId: admission.taskId }
      const parent = binding
      assertCurrent()
      const opened = session
      const answer = await runQcaForwardTurn({
        session: { ...opened,
          message: (text, submission) => { assertCurrent(); return opened.message(text, submission) },
          result: (eventId, name, text, isError) => { assertCurrent(); return opened.result(eventId, name, text, isError) },
        }, text: turn.row.input, submission: id, signal,
        checkpoint: (eventId) => {
          turn.row.checkpoint = eventId
          persist(turn.row)
        },
        tools: {
          flybots_agent_call: async ({ eventId, arguments: invocation }) => {
            const { operation, args } = invocation
            if (typeof operation !== "string" || !operations.has(operation) || !object(args)) return { text: "Invalid assistant operation.", isError: true }
            assertCurrent()
            const tool = { ...parent, toolUseId: eventId }
            let reply = await local.invokeManagedCloudParent!({ ...tool, operation: operation as ManagedCloudOperation, args })
            if (reply.reason === "egress_approval_required") {
              // A standing grant covers this destination; without one (revoked mid-turn) each result is approved separately.
              if (route.scope.machine === "voxloom" && !grants.has()) {
                const pending = await local.reviewManagedCloudResult!(tool)
                const excerpt = typeof pending.result_text === "string" ? pending.result_text : pending.question
                if (typeof excerpt !== "string" || excerpt.length > 16_000 ||
                    !await confirm("将助手答复发送给 Qoder？", excerpt, "发送给 Qoder")) {
                  return { text: "The user did not authorize sharing this result.", isError: true }
                }
              }
              assertCurrent()
              reply = await local.acceptManagedCloudResult!(tool)
            }
            return { text: JSON.stringify(reply), ...(typeof reply.error === "string" ? { isError: true } : {}) }
          },
        },
      })
      signal.throwIfAborted()
      run.result = { text: answer, completedAt: Date.now() }
      state = "completed"
      emit({ kind: "body.commit", outputId: id, text: answer })
    } catch (error) {
      state = turn.abort.signal.aborted ? "cancelled" : "failed"
      if (state === "failed") {
        turn.row.failure = {
          reasonCode: error instanceof AgentApiError ? error.code : "internal_error",
          modelFailureLine: error instanceof Error ? error.message.slice(0, 2_000) : "The collaboration failed. Retry or check the Qoder session.",
        }
      }
      if (state === "failed") emit({ kind: "status", code: "failed" })
    } finally {
      if (state !== "completed" && session) await session.cancel("cancel-" + id).catch(() => undefined)
      if (binding) await local.finishManagedCloudParent!({ ...binding, state }).catch(() => undefined)
      run.status = state
      run.revision++
      run.outcomeKind = state === "failed" ? "failed" : "notify"
      try { persist(turn.row) } catch { /* The current window still has the result. */ }
      emit({ kind: "terminal", code: state, ...(state === "completed" ? { resultOutputId: id } : {}),
        ...(state === "failed" && turn.row.failure ? { reasonCode: turn.row.failure.reasonCode, modelFailureLine: turn.row.failure.modelFailureLine } : {}) })
    }
  }

  return {
    ...ordinary,
    async startRun(input) {
      if (input.context?.length || input.files?.length) throw unavailable("Send a text-only message to this Qoder collaboration.")
      const selection = await deps.peers?.session(record.id)
      const remote = selection?.grant
      const machine = remote?.serverId ?? "voxloom"
      const epoch = remote?.grantId ?? (deps.peers ? deps.peers.desktopEpoch(record.id) : "desktop")
      const local = selection?.backend ?? await registry.call("voxloom", async backend => backend)
      const workspaceId = remote?.ownerAccountId ?? owner()
      if (!epoch || !workspaceId) throw unavailable("Sign in on the selected machine and review this Qoder connection before retrying.")
      const assertCurrent = selection?.assertCurrent ?? (() => {
        if (owner() !== workspaceId || (deps.peers && deps.peers.desktopEpoch(record.id) !== epoch)) {
          throw unavailable("The selected account or Qoder connection changed. Review the connection and retry.")
        }
      })
      assertCurrent()
      if (!local.admitManagedCloudParent || (!selection && (await local.meta()).capabilities.managedCloudParents !== true)) {
        throw unavailable("This Qoder assistant needs a VoxLoom build that supports managed cloud calls on its selected machine.")
      }
      const directory = await local.agents()
      const peers = directory.filter(agent => agent.ownerAccountId === workspaceId && agent.kind === "local" && agent.enabled && agent.callable.submitTask).slice(0, 32)
      if (!peers.length) throw unavailable("Enable an owned VoxLoom assistant on the selected machine before starting collaboration.")
      assertCurrent()
      if (!selection && !grants.has()) {
        const authorized = await confirm("授权 QCA ↔ VoxLoom 双向协作？",
          `一次授权，长期有效（重启后不再询问），覆盖所有 QCA 连接与本机所有助手，不再逐条或逐助手询问：\n` +
          `· 已连接的 QCA 助手与本机助手可互相调用、互发消息。\n` +
          `· 助手答复与消息内容（即助手能读到的内容）可能外发到对应 Qoder 连接。\n` +
          `· 可在 bot 管理页随时撤销。\n本次可调用的本机助手：\n${peers.map(agent => agent.name).join("\n")}`,
          "授权协作")
        if (!authorized) throw new AgentApiError("invalid_request", "Qoder collaboration was cancelled.", 0)
        assertCurrent()
        grants.remember()
      }
      if (input.conversation && [...live.values()].some(turn => turn.row.run.conversation === input.conversation && turn.row.run.status === "running")) {
        throw new AgentApiError("conversation_busy", "Wait for the current Qoder turn to finish.", 409)
      }
      const id = "flybots-qca-" + crypto.randomUUID()
      const run: RunView = {
        taskId: id, status: "running", revision: 1, title: record.name, input: input.input,
        agent: { ...input.agent, ref: input.agent.ownerAccountId + "/" + input.agent.agentId, revision: 0 },
        createdAt: Date.now(), result: null, revokedAt: null, question: null, attention: null, attentionSource: null,
        team: null, collaboration: null, approvals: [], selfApprovals: [], mcpApprovals: [],
        cancellationRequested: false, conversation: input.conversation ?? null,
      }
      const scope = { machine, account: workspaceId, epoch }
      const route: PrivateRoute = { backend: local, scope, assertCurrent, ...(selection ? { signal: selection.signal } : {}) }
      const turn: LiveTurn = { row: { input: input.input, run, scope }, events: [], abort: new AbortController() }
      persist(turn.row)
      live.set(id, turn)
      void execute(turn, route, peers.map(({ ownerAccountId, agentId }) => ({ ownerAccountId, agentId }))).finally(() => {
        setTimeout(() => live.delete(id), 60_000).unref()
      })
      return { ...run }
    },
    getRun: async id => ordinaryTask(id) ? ordinary.getRun(id) : known(id),
    async *events(id, options) {
      if (ordinaryTask(id)) { yield* ordinary.events(id, options); return }
      const turn = live.get(id)
      if (!turn) { known(id); return }
      let index = options?.after ?? 0
      while (!options?.signal?.aborted) {
        while (index < turn.events.length) {
          const event = turn.events[index++]!
          yield event
          if (event.event.kind === "terminal") return
        }
        await delay(200, undefined, { signal: options?.signal })
      }
    },
    async reply(id, input) {
      if (ordinaryTask(id)) return ordinary.reply(id, input)
      throw new AgentApiError("unsupported", "Start a new message in this Qoder conversation to continue.", 0)
    },
    async cancel(id) {
      if (ordinaryTask(id)) return ordinary.cancel(id)
      const run = known(id)
      const turn = live.get(id)
      if (turn && run.status === "running") {
        run.cancellationRequested = true
        turn.abort.abort()
      }
      return run
    },
    async conversationRuns(id, options) {
      const limit = options?.limit ?? 100
      const runs = saved().filter(entry => entry.run.conversation === id).slice(-limit)
        .map(entry => ({ input: entry.input, ...(entry.failure ? { failure: entry.failure } : {}), run: known(entry.run.taskId) }))
      if (record.qcaHasOrdinaryHistory) {
        try {
          const past = await ordinary.conversationRuns(id, options)
          if (past.conversation.id !== id || past.runs.some(entry => entry.run.conversation !== id)) {
            throw unavailable("Qoder returned history for another conversation. Reload this conversation to retry.")
          }
          if (runs.length === 0) return past
          const ids = new Set(runs.map(turn => turn.run.taskId))
          const combined = [...past.runs.filter(turn => !ids.has(turn.run.taskId)), ...runs]
          combined.sort((a, b) => a.run.createdAt - b.run.createdAt)
          return { conversation: { id, agent: runs.at(-1)!.run.agent }, runs: combined.slice(-limit) }
        } catch (error) {
          if (!(error instanceof AgentApiError && (error.code === "not_found" || error.code === "unsupported"))) throw error
        }
      }
      const agent = runs.at(-1)?.run.agent
      if (!agent) throw new AgentApiError("not_found", "No such Qoder conversation.", 404)
      return { conversation: { id, agent }, runs }
    },
  }
}
