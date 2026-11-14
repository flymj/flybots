// The main-process side of the IPC surface. Every handler gets the raw payload from the renderer, runs it through the
// validator in src/shared/ipc.ts, checks the bot id against the registry, and answers `{ok, value}` or `{ok, error}`
// with `{code, message}` only. No handler returns an SDK object: results are projected (project.ts).
import { AgentApiError, API_MAJOR, API_REVISION } from "../../vendor/voxloom-agent-client/src/index.ts"
import sdkPackage from "../../vendor/voxloom-agent-client/package.json"
import { CHANNELS, parsers, type InvokeChannel, type Payloads, type Responses } from "../shared/ipc.ts"
import type { AppStatus, Result } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import { toAgentView, toConversationView, toIpcError, toRunView, toTurnView } from "./project.ts"
import type { RunSink, Runs } from "./runs.ts"
import type { SidecarManager } from "./sidecar.ts"
import type { KeyHolder } from "./voxloom-key.ts"

export interface HandlerDeps {
  sidecar: SidecarManager
  keys: KeyHolder
  registry: BackendRegistry
  runs: Runs
  appVersion: string
  /** Hands an already validated http(s) URL to the system browser. */
  openExternal(url: string): void | Promise<void>
  log?: (message: string, error: unknown) => void
}

export function buildStatus(deps: Pick<HandlerDeps, "sidecar" | "keys" | "appVersion">): AppStatus {
  return {
    sidecar: deps.sidecar.view,
    login: deps.keys.login,
    consoleAvailable: deps.sidecar.origin !== null,
    dataDir: deps.sidecar.dataDir ?? null,
    versions: { app: deps.appVersion, sdk: sdkPackage.version, apiMajor: API_MAJOR, apiRevision: API_REVISION },
  }
}

export interface CallContext { sink: RunSink }
export type Handler = (payload: unknown, context: CallContext) => Promise<Result<unknown>>
export type Handlers = { [C in InvokeChannel]: Handler }

export function createHandlers(deps: HandlerDeps): Handlers {
  const { registry, runs, sidecar } = deps

  /** Validate, check the bot, run, and fold every failure into `{code, message}`. */
  const handler = <C extends InvokeChannel>(channel: C, run: (payload: Payloads[C], context: CallContext) => Promise<Responses[C]>): Handler => async (raw, context) => {
    try {
      const payload = parsers[channel](raw)
      const botId = (payload as { botId?: string } | undefined)?.botId
      if (botId !== undefined && !registry.has(botId)) return { ok: false, error: { code: "not_found", message: "No such bot." } }
      return { ok: true, value: await run(payload, context) }
    } catch (error) {
      const ipcError = toIpcError(error)
      if (ipcError.code === "internal_error") deps.log?.(`ipc ${channel} failed`, error)
      return { ok: false, error: ipcError }
    }
  }

  return {
    [CHANNELS.appStatus]: handler(CHANNELS.appStatus, async () => buildStatus(deps)),
    [CHANNELS.botsList]: handler(CHANNELS.botsList, () => registry.describeAll()),
    [CHANNELS.agentsList]: handler(CHANNELS.agentsList, async ({ botId }) => (await registry.call(botId, (backend) => backend.agents())).map(toAgentView)),
    [CHANNELS.conversationsList]: handler(CHANNELS.conversationsList, async ({ botId }) => (await registry.call(botId, (backend) => backend.conversations({ limit: 200 }))).map(toConversationView)),
    [CHANNELS.conversationsRuns]: handler(CHANNELS.conversationsRuns, async ({ botId, conversationId }) => {
      try { return (await registry.call(botId, (backend) => backend.conversationRuns(conversationId, { limit: 200 }))).runs.map(toTurnView) } catch (error) {
        // A conversation that has no run yet does not exist on the server; for the UI it is simply empty.
        if ((error as { code?: unknown } | null)?.code === "not_found") return []
        throw error
      }
    }),
    [CHANNELS.runsStart]: handler(CHANNELS.runsStart, ({ botId, ...input }) => runs.start(botId, input)),
    [CHANNELS.runsAttach]: handler(CHANNELS.runsAttach, async ({ botId, runId }, { sink }) => { runs.attach(botId, runId, sink); return null }),
    [CHANNELS.runsGet]: handler(CHANNELS.runsGet, async ({ botId, runId }) => toRunView(await registry.call(botId, (backend) => backend.getRun(runId)))),
    [CHANNELS.runsReply]: handler(CHANNELS.runsReply, async ({ botId, runId, expectedRevision, message }) => toRunView(await registry.call(botId, (backend) => backend.reply(runId, { expectedRevision, message })))),
    [CHANNELS.runsApprove]: handler(CHANNELS.runsApprove, async ({ botId, runId, approvalId, expectedRevision, decision }) => toRunView(await registry.call(botId, (backend) => backend.approve(runId, approvalId, { expectedRevision, decision })))),
    [CHANNELS.runsCancel]: handler(CHANNELS.runsCancel, ({ botId, runId }) => runs.cancel(botId, runId)),
    [CHANNELS.openExternal]: handler(CHANNELS.openExternal, async ({ url }) => { await deps.openExternal(url); return null }),
    [CHANNELS.openConsole]: handler(CHANNELS.openConsole, async () => {
      const origin = sidecar.origin
      if (origin === null) throw new AgentApiError("unavailable", "VoxLoom is not running, so there is no Console to open.", 0)
      await deps.openExternal(origin)
      return null
    }),
    [CHANNELS.sidecarRetry]: handler(CHANNELS.sidecarRetry, async () => { void sidecar.retry(); return buildStatus(deps) }),
  }
}
