// The main-process side of the IPC surface. Every handler gets the raw payload from the renderer, runs it through the
// validator in src/shared/ipc.ts, checks the bot id against the registry, and answers `{ok, value}` or `{ok, error}`
// with `{code, message}` only. No handler returns an SDK object: results are projected (project.ts).
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { AgentApiError, API_MAJOR, API_REVISION, type AgentBackend, type ChangeInfo, type RunContextItem } from "../../vendor/voxloom-agent-client/src/index.ts"
import sdkPackage from "../../vendor/voxloom-agent-client/package.json"
import { CHANNELS, CHANNEL_SURFACES, CONTEXT_ITEM_LIMIT, parsers, type InvokeChannel, type Payloads, type Responses, type Surface } from "../shared/ipc.ts"
import { ONBOARDING_NOTE, ONBOARDING_NOTE_LABEL } from "../shared/onboarding.ts"
import { CONVERSATION_STYLE_LABEL, CONVERSATION_STYLE_NOTE } from "../shared/conversation-style.ts"
import type { AppStatus, ChangeActionOutcome, ChangeView, Result, RunStartView } from "../shared/model.ts"
import type { BotsService } from "./a2a-bots.ts"
import type { ServersService } from "./servers.ts"
import { AgentCreation } from "./agent-creation.ts"
import { readConnection } from "./a2a-connection.ts"
import type { BackendRegistry } from "./backends.ts"
import type { BundleService } from "./bundles.ts"
import { noDesktop, type ClipboardLike, type DesktopHooks } from "./desktop.ts"
import type { SettingsService } from "./settings-service.ts"
import type { SettingsStore } from "./settings.ts"
import { decideManagement } from "./management.ts"
import { MAX_AGENT_ICONS, MAX_MANAGEMENT_OFF, MAX_ONBOARDING } from "./settings.ts"
import { agentIconKey } from "../shared/agent-icons.ts"
import { changeAgentOf, toActivityView, toAgentView, toChangeView, type ItemReading, toConversationView, toIpcError, toRunView, toTurnView } from "./project.ts"
import type { RunSink, Runs } from "./runs.ts"
import { discoverProviderModels } from "./local-models.ts"
import { discoverStoredProvider, listProviders, removeProvider, updateProvider } from "./provider-admin.ts"
import { ModelCatalog, setAgentEffort, setAgentModel, setDefaultModel } from "./model-catalog.ts"
import { ADD_MODEL_TOOL, CONNECT_T_ONE_TOOL, type ModelSetup } from "./model-setup.ts"
import { addMcpServer, removeMcpServer } from "./mcp-setup.ts"
import { installLibrarySkill, removeLibrarySkill } from "./skills-setup.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SidecarManager } from "./sidecar.ts"
import type { KeyHolder } from "./voxloom-key.ts"
import type { ImeAssetReader } from "./ime-assets.ts"

export interface HandlerDeps {
  sidecar: SidecarManager
  keys: KeyHolder
  registry: BackendRegistry
  runs: Runs
  appVersion: string
  bots: BotsService
  /** Absent in tests that have no servers. */
  servers?: ServersService
  settings: SettingsService
  bundles: BundleService
  store: SettingsStore
  clipboard: ClipboardLike
  desktop?: DesktopHooks
  /** The secure-input window's service and the Add a model flow (design D4). */
  secure: SecureInput
  models: ModelSetup
  /** The built-in input method's data files (read here, never by the page); absent in a build without them. */
  imeAssets?: ImeAssetReader
  /** Hands an already validated http(s) URL to the system browser. */
  openExternal(url: string): void | Promise<void>
  log?: (message: string, error: unknown) => void
}

export function buildStatus(deps: Pick<HandlerDeps, "sidecar" | "keys" | "appVersion" | "desktop" | "servers">): AppStatus {
  const servers = deps.servers?.statuses()
  return {
    ...(servers === undefined ? {} : { servers }),
    sidecar: deps.sidecar.view,
    login: deps.keys.login,
    consoleAvailable: deps.sidecar.origin !== null,
    dataDir: deps.sidecar.dataDir ?? null,
    shortcut: (deps.desktop ?? noDesktop).shortcut(),
    versions: { app: deps.appVersion, sdk: sdkPackage.version, apiMajor: API_MAJOR, apiRevision: API_REVISION },
  }
}

/** `surface`: which of the app's two pages is calling (decided from the sender's URL, never from the payload). */
export interface CallContext { sink: RunSink; surface: Surface }
export type Handler = (payload: unknown, context: CallContext) => Promise<Result<unknown>>
export type Handlers = { [C in InvokeChannel]: Handler }

export function createHandlers(deps: HandlerDeps): Handlers {
  const { registry, runs, sidecar } = deps
  const desktop = deps.desktop ?? noDesktop

  /** A backend that cannot do something says so in this app's words instead of showing an empty result. */
  const honest = (error: unknown, message: string): unknown => (error instanceof AgentApiError && error.code === "unsupported" ? new AgentApiError("unsupported", message, 0) : error)
  const isA2a = (botId: string): boolean => registry.get(botId)?.kind === "a2a"
  /** A2A's ListTasks accepts at most 100 per page (VoxLoom's A2A server answers -32602 above that). */
  const A2A_PAGE = 100
  const NO_LIST = "This bot does not keep a list of conversations."
  const NEEDS_NEWER = "This VoxLoom is too old for configuration Changes; update it (voxloom update), then reopen this page."
  const NO_CHANGES = "This bot has no configuration Changes."
  const NO_CREATE = "This bot does not create Agents from Flybots."
  const NO_MODELS = "This bot does not take models from Flybots."
  const ACTIVITY_PAGE = 500
  const NEEDS_NEWER_FIELDS = "This VoxLoom cannot take a value in Flybots yet (Agent API 1.4.3). Update it with: voxloom update, or finish this change in the VoxLoom Console."
  const creation = new AgentCreation(registry)
  const catalog = new ModelCatalog(registry)
  const setOnboarding = (conversationId: string, on: boolean): { conversations: string[] } => {
    const settings = deps.store.update((raw) => {
      const current = Array.isArray(raw.onboarding) ? raw.onboarding.filter((id): id is string => typeof id === "string") : []
      const without = current.filter((id) => id !== conversationId)
      raw.onboarding = on ? [...without, conversationId].slice(-MAX_ONBOARDING) : without
    })
    return { conversations: settings.onboarding }
  }
  /**
   * An approved instructions Change ends setup mode of the conversation whose run proposed it (design D8), and only when the Change's own `agent`
   * (a machine field) is that conversation's Agent: an edit of some other Agent's instructions does not end it. A server without `changeFields`
   * does not say which Agent a Change targets; there the run that proposed it is all there is. Best effort: setup mode is safe to lose.
   */
  const endSetupAfter = async (botId: string, raw: ChangeInfo, change: ChangeView, reading: ItemReading): Promise<void> => {
    if (change.affects !== "instructions" || change.state !== "applied" || change.runId === undefined) return
    try {
      const run = await registry.call(botId, (backend) => backend.getRun(change.runId!))
      if (run.conversation === null || !deps.store.read().onboarding.includes(run.conversation)) return
      if (reading.legacyLabels !== true) {
        const target = changeAgentOf(raw)
        if (target === null || target.ownerAccountId !== run.agent.ownerAccountId || target.agentId !== run.agent.agentId) return
      }
      setOnboarding(run.conversation, false)
    } catch (error) { deps.log?.("could not end setup mode", error) }
  }

  /** Runs `fn` with a backend that has Changes: not an A2A bot, and a server that advertises them (else the app's own words, not a 404). */
  type ChangesBackend = Required<Pick<AgentBackend, "listChanges" | "getChange" | "decideChange" | "undoChange">>
  const withChanges = async <T>(botId: string, fn: (backend: ChangesBackend, reading: ItemReading) => Promise<T>): Promise<T> => {
    if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CHANGES, 0)
    const features = await registry.features(botId, { fresh: true })
    if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
    return await registry.call(botId, async (backend) => {
      if (backend.listChanges === undefined || backend.getChange === undefined || backend.decideChange === undefined || backend.undoChange === undefined) throw new AgentApiError("unsupported", NO_CHANGES, 0)
      return await fn(backend as ChangesBackend, { legacyLabels: !features.changeFields })
    })
  }
  /** A Change the server no longer holds (decided and aged out, or VoxLoom restarted): said plainly, with what to do. */
  const goneIfMissing = (error: unknown): unknown => (error instanceof AgentApiError && error.code === "not_found" ? new AgentApiError("not_found", "VoxLoom no longer has this Change (it expired, or VoxLoom restarted). Ask the Agent again if you still want it.", 404) : error)
  /** The server refused because the Change moved on: fetch what it is now, so the card can show it. Nothing was applied. */
  const refreshed = async (backend: ChangesBackend, changeId: string, reason: "confirmation_mismatch" | "revision_conflict", reading: ItemReading): Promise<ChangeActionOutcome> =>
    ({ status: "refreshed", reason, change: toChangeView(await backend.getChange(changeId), reading) })
  const moved = (error: unknown): "confirmation_mismatch" | "revision_conflict" | null =>
    error instanceof AgentApiError && (error.code === "confirmation_mismatch" || error.code === "revision_conflict") ? error.code : null

  /** Validate, check the bot, run, and fold every failure into `{code, message}`. */
  const handler = <C extends InvokeChannel>(channel: C, run: (payload: Payloads[C], context: CallContext) => Promise<Responses[C]>): Handler => async (raw, context) => {
    try {
      if (!CHANNEL_SURFACES[channel].includes(context.surface)) return { ok: false, error: { code: "not_granted", message: "This window may not do that." } }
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
    [CHANNELS.agentsList]: handler(CHANNELS.agentsList, async ({ botId }) => {
      const agents = await registry.call(botId, (backend) => backend.agents())
      // The signed-in account is known once the key was fetched (the call above did that): it decides which Agents can be exported.
      const own = registry.get(botId)?.kind === "voxloom" ? (deps.servers?.engine(botId)?.keys ?? deps.keys).current()?.account.accountId ?? null : null
      const icons = deps.store.read().agentIcons
      return agents.map((agent) => { const view = toAgentView(agent, own); const icon = icons[agentIconKey(botId, view.ref)]; return icon === undefined ? view : { ...view, icon } })
    }),
    [CHANNELS.conversationsList]: handler(CHANNELS.conversationsList, async ({ botId }) => {
      // Not "no conversations": a bot with no shared session has no list at all, and the UI must be able to tell.
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_LIST, 0)
      try { return (await registry.call(botId, (backend) => backend.conversations({ limit: 200 }))).map(toConversationView) } catch (error) { throw honest(error, NO_LIST) }
    }),
    [CHANNELS.conversationsRuns]: handler(CHANNELS.conversationsRuns, async ({ botId, conversationId }) => {
      const features = await registry.features(botId)
      try { return (await registry.call(botId, (backend) => backend.conversationRuns(conversationId, { limit: isA2a(botId) ? A2A_PAGE : 200 }))).runs.map((turn) => toTurnView(turn, features)) } catch (error) {
        // A conversation that has no run yet does not exist on the server; for the UI it is simply empty.
        if ((error as { code?: unknown } | null)?.code === "not_found") return []
        throw honest(error, "This bot cannot list the earlier runs of a conversation.")
      }
    }),
    [CHANNELS.runsStart]: handler(CHANNELS.runsStart, async ({ botId, attachClipboard, management: switchOn, ...input }, { surface }): Promise<RunStartView> => {
      let context: RunContextItem[] = []
      if (attachClipboard === true) {
        // The clipboard is read here, at send time, and goes to the bot as a context item: the page never sees its text.
        if (surface !== "quick") throw new AgentApiError("not_granted", "Only the quick-ask window can attach the clipboard.", 0)
        const text = await deps.clipboard.readText()
        if (text.trim() === "") throw new AgentApiError("invalid_request", "The clipboard holds no text to attach. Copy some text, or turn the clipboard off.", 0)
        if (text.length > CONTEXT_ITEM_LIMIT) throw new AgentApiError("payload_too_large", `The clipboard holds ${text.length.toLocaleString("en-US")} characters; at most ${CONTEXT_ITEM_LIMIT.toLocaleString("en-US")} can be attached. Copy less, or turn the clipboard off.`, 0)
        context = [{ kind: "selection", label: "clipboard", text }]
      }
      // Setup mode (design D8): the interview note is the main process's own text, attached to the runs of a conversation it holds as in setup.
      // It only makes sense when the Agent can really propose its instructions, so it goes along only when the run asks for management.
      const botKind = registry.get(botId)?.kind ?? "a2a"
      const setup = botKind === "voxloom" && surface === "main" && deps.store.read().onboarding.includes(input.conversation)
      const note: RunContextItem[] = setup ? [{ kind: "note", label: ONBOARDING_NOTE_LABEL, text: ONBOARDING_NOTE }] : []
      // The page only says what the conversation's switch shows; whether the run asks for the control plane is decided here.
      const management = await decideManagement({
        surface, botKind, switchOn: switchOn === true, context: [...context, ...note], uploads: 0,
        features: () => registry.features(botId, { fresh: true }),
      })
      const attached = management.asked && setup
      // The base conversation style goes with every VoxLoom run, in either window; it is not context from outside, so it pauses nothing.
      const style: RunContextItem[] = botKind === "voxloom" ? [{ kind: "note", label: CONVERSATION_STYLE_LABEL, text: CONVERSATION_STYLE_NOTE }] : []
      const sent = [...context, ...(attached ? note : []), ...style]
      try {
        const run = await runs.start(botId, { ...input, ...(sent.length === 0 ? {} : { context: sent }), ...(management.asked ? { management: true as const } : {}) })
        return { ...run, management, onboarding: attached }
      } catch (error) {
        // A usage key cannot manage VoxLoom. The run was not started, and it is not retried without management behind the user's back.
        if (management.asked && error instanceof AgentApiError && error.code === "scope_required") {
          throw new AgentApiError("scope_required", "This VoxLoom login cannot manage VoxLoom from a conversation (it is a usage key, not the owner's login). Sign in as the owner (voxloom login), or turn management off for this conversation and send again.", error.status)
        }
        throw error
      }
    }),
    [CHANNELS.runsAttach]: handler(CHANNELS.runsAttach, async ({ botId, runId }, { sink }) => { runs.attach(botId, runId, sink); return null }),
    [CHANNELS.runsGet]: handler(CHANNELS.runsGet, async ({ botId, runId }) => toRunView(await registry.call(botId, (backend) => backend.getRun(runId)), await registry.features(botId))),
    [CHANNELS.runsReply]: handler(CHANNELS.runsReply, async ({ botId, runId, expectedRevision, message }) => toRunView(await registry.call(botId, (backend) => backend.reply(runId, { expectedRevision, message })), await registry.features(botId))),
    [CHANNELS.runsSteer]: handler(CHANNELS.runsSteer, ({ botId, runId, inputId, message }) => registry.call(botId, async backend => {
      const { capabilities } = await backend.meta()
      if (capabilities.deliverySteer === true && backend.steerDelivery !== undefined) {
        const receipt = await backend.steerDelivery(runId, { inputId, message })
        if (receipt.status !== "continued") return receipt.status
        const features = await registry.features(botId)
        return { previous: toRunView(receipt.previous, features), run: toRunView(receipt.run, features) }
      }
      if (backend.steer === undefined || capabilities.steer !== true) return "unsupported" as const
      return await backend.steer(runId, { inputId, message })
    })),
    [CHANNELS.runsApprove]: handler(CHANNELS.runsApprove, async ({ botId, runId, approvalId, expectedRevision, decision }) => {
      const NO_APPROVE = "This bot's approvals are decided on the bot's own side; Flybots cannot decide them."
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_APPROVE, 0)
      try { return toRunView(await registry.call(botId, (backend) => backend.approve(runId, approvalId, { expectedRevision, decision })), await registry.features(botId)) } catch (error) { throw honest(error, NO_APPROVE) }
    }),
    [CHANNELS.runsCancel]: handler(CHANNELS.runsCancel, ({ botId, runId }) => runs.cancel(botId, runId)),
    // What a run did. The page names a run and a cursor; the answer is projected and bounded here. A bot or server without it says so (the page does not ask then).
    [CHANNELS.runsActivity]: handler(CHANNELS.runsActivity, async ({ botId, runId, after }) => {
      const NO_ACTIVITY = "This bot does not report the steps of a run."
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_ACTIVITY, 0)
      if (!(await registry.features(botId)).activity) throw new AgentApiError("unsupported", "This VoxLoom does not report the steps of a run yet; update it (voxloom update).", 0)
      return await registry.call(botId, async (backend) => {
        if (backend.runActivity === undefined) throw new AgentApiError("unsupported", NO_ACTIVITY, 0)
        return toActivityView(await backend.runActivity(runId, { ...(after === undefined ? {} : { after }), limit: ACTIVITY_PAGE }))
      })
    }),
    [CHANNELS.openExternal]: handler(CHANNELS.openExternal, async ({ url }) => { await deps.openExternal(url); return null }),
    [CHANNELS.openConsole]: handler(CHANNELS.openConsole, async ({ botId, mode }) => {
      const target = (botId === undefined ? undefined : deps.servers?.engine(botId)?.sidecar) ?? sidecar
      const origin = target.origin
      if (origin === null) throw new AgentApiError("unavailable", "VoxLoom is not running, so there is no Console to open.", 0)
      let url = origin
      if (target.remoteHost == null) {
        const dir = target.dataDir ?? join(homedir(), ".voxloom")
        let token: string | null = null
        try {
          const stored = readFileSync(join(dir, "console-token"), "utf8").trim()
          if (/^[a-f0-9]{32,}$/u.test(stored)) token = stored
        } catch { /* fall back to bare origin when no local console-token is present */ }
        if (token !== null) {
          url = `${origin}/#token=${encodeURIComponent(token)}`
          if (mode !== "operator") {
            try {
              const response = await fetch(`${origin}/api/admin/v1/personal-login-link`, {
                method: "POST",
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin },
                body: "{}",
                signal: AbortSignal.timeout(3_000),
              })
              if (response.ok) {
                const payload = await response.json() as { url?: unknown }
                if (typeof payload.url === "string" && new URL(payload.url).origin === origin) url = payload.url
              }
            } catch { /* fall back to operator console url if personal login link is unavailable */ }
          }
        }
      }
      await deps.openExternal(url)
      return null
    }),
    [CHANNELS.sidecarRetry]: handler(CHANNELS.sidecarRetry, async ({ botId }) => { void ((botId === undefined ? undefined : deps.servers?.engine(botId)?.sidecar) ?? sidecar).retry(); return buildStatus(deps) }),
    [CHANNELS.serversAdd]: handler(CHANNELS.serversAdd, async (input) => {
      if (deps.servers === undefined) throw new AgentApiError("unavailable", "Servers need the desktop app.", 0)
      return await deps.servers.add(input)
    }),
    [CHANNELS.imeAsset]: handler(CHANNELS.imeAsset, async ({ name }) => {
      if (deps.imeAssets === undefined) throw new Error("This build has no built-in input method assets.")
      return deps.imeAssets.read(name)
    }),
    [CHANNELS.botsAdd]: handler(CHANNELS.botsAdd, async (input) => deps.bots.add(input)),
    [CHANNELS.botsRemove]: handler(CHANNELS.botsRemove, async ({ botId }) => { if (deps.servers?.has(botId) === true) await deps.servers.remove(botId); else deps.bots.remove(botId); return null }),
    [CHANNELS.botsTest]: handler(CHANNELS.botsTest, (target) => deps.bots.test(target)),
    [CHANNELS.agentExchanges]: handler(CHANNELS.agentExchanges, (ref) => registry.call("voxloom", async (backend) => {
      if (backend.agentExchanges === undefined || deps.keys.current()?.account.accountId !== ref.ownerAccountId) return []
      const rows = await backend.agentExchanges(ref)
      if (!Array.isArray(rows)) return []
      return rows.slice(0, 60).flatMap((row) => {
        if (row === null || typeof row !== "object" || typeof row.id !== "string" || row.id.length > 128 ||
          typeof row.peerRef !== "string" || row.peerRef.length > 256 ||
          (row.direction !== "incoming" && row.direction !== "outgoing") ||
          !Number.isFinite(row.firstAt) || !Number.isFinite(row.lastAt) || row.firstAt < 1 || row.lastAt < row.firstAt ||
          !Number.isSafeInteger(row.count) || row.count < 1) return []
        return [{ id: row.id, peerRef: row.peerRef, peerName: typeof row.peerName === "string" ? row.peerName.slice(0, 128) : null,
          direction: row.direction, conversationId: typeof row.conversationId === "string" && /^[A-Za-z0-9._-]{1,64}$/u.test(row.conversationId) ? row.conversationId : null,
          firstAt: row.firstAt, lastAt: row.lastAt, count: row.count, state: typeof row.state === "string" ? row.state.slice(0, 32) : "unknown" }]
      })
    })),
    [CHANNELS.a2aImport]: handler(CHANNELS.a2aImport, async () => {
      const connection = readConnection(await deps.clipboard.readText())
      const result = await deps.bots.test(connection)
      if (!result.ok) throw new AgentApiError(result.code, result.message, 0)
      if (!result.keyVerified) throw new AgentApiError("not_granted", "The published Agent did not verify this key.", 0)
      return deps.bots.add(connection)
    }),
    [CHANNELS.a2aPublish]: handler(CHANNELS.a2aPublish, async (ref) => {
      const sharing = desktop.a2aSharing
      if (sharing === undefined) throw new AgentApiError("unavailable", "A2A sharing needs an active local network connection. Reopen Flybots after connecting.", 0)
      if (sidecar.view.state === "attached" || !sidecar.hasChild) {
        throw new AgentApiError("unavailable", "Only Flybots' own VoxLoom can publish an A2A Agent. Stop any external VoxLoom and restart Flybots.", 0)
      }
      return registry.call("voxloom", async (backend) => {
        if (backend.createA2aInvite === undefined || (await backend.meta()).capabilities.a2aSharing !== true) {
          throw new AgentApiError("unavailable", "This VoxLoom does not have a Flybots A2A listener. Use the bundled VoxLoom and restart Flybots.", 0)
        }
        const agent = (await backend.agents()).find(row => row.ownerAccountId === ref.ownerAccountId && row.agentId === ref.agentId)
        if (agent === undefined || agent.ownerAccountId !== deps.keys.current()?.account.accountId || agent.kind !== "local" || !agent.enabled) {
          throw new AgentApiError("not_granted", "Only your own enabled local Agent can be shared.", 0)
        }
        if (!await sharing.confirm(agent.name)) return false
        const invite = await backend.createA2aInvite(ref, agent.revision)
        const address = new URL(invite.address)
        if (address.origin !== sharing.origin) {
          const attached = sidecar.view.state === "attached" || !sidecar.hasChild
          throw new AgentApiError(
            "unavailable",
            attached
              ? `The running VoxLoom is advertising ${address.origin}, while Flybots is on ${sharing.origin}. Stop that external VoxLoom process and restart Flybots to publish with the current address.`
              : `The published address (${address.origin}) does not match the current network address (${sharing.origin}). Restart Flybots and try again.`,
            0,
          )
        }
        const connection = { format: "flybots.a2a.v1", name: agent.name.slice(0, 80), agentUrl: address.href, key: invite.key, pin: sharing.pin }
        await sharing.copy(JSON.stringify(connection))
        return true
      })
    }),
    [CHANNELS.settingsGet]: handler(CHANNELS.settingsGet, async () => deps.settings.view()),
    [CHANNELS.settingsUpdate]: handler(CHANNELS.settingsUpdate, (patch) => deps.settings.update(patch)),
    [CHANNELS.quickLoad]: handler(CHANNELS.quickLoad, async () => deps.store.read().quickAsk),
    [CHANNELS.quickSave]: handler(CHANNELS.quickSave, async (prefs) => {
      // Only bots that exist are remembered; the keys are `botId|agentRef`.
      const known = (botId: string): boolean => registry.has(botId)
      const conversations = Object.fromEntries(Object.entries(prefs.conversations).filter(([key]) => known(key.split("|")[0] ?? "")))
      const selection = prefs.selection !== null && known(prefs.selection.botId) ? prefs.selection : null
      deps.store.update((raw) => { raw.quickAsk = { selection, conversations } })
      return null
    }),
    [CHANNELS.quickClipboard]: handler(CHANNELS.quickClipboard, async () => ({ chars: (await deps.clipboard.readText()).length })),
    [CHANNELS.quickHide]: handler(CHANNELS.quickHide, async () => { desktop.hideQuick(); return null }),
    [CHANNELS.quickResize]: handler(CHANNELS.quickResize, async ({ height }) => { desktop.resizeQuick(height); return null }),
    [CHANNELS.quickShowMain]: handler(CHANNELS.quickShowMain, async () => { desktop.showMain(); return null }),
    [CHANNELS.bundlesExport]: handler(CHANNELS.bundlesExport, (payload) => deps.bundles.export(payload)),
    [CHANNELS.bundlesImportPreview]: handler(CHANNELS.bundlesImportPreview, ({ botId }) => deps.bundles.importPreview(botId)),
    [CHANNELS.bundlesImportConfirm]: handler(CHANNELS.bundlesImportConfirm, (payload) => deps.bundles.importConfirm(payload)),
    [CHANNELS.bundlesImportCancel]: handler(CHANNELS.bundlesImportCancel, async ({ handle }) => { deps.bundles.cancel(handle); return null }),
    [CHANNELS.changesList]: handler(CHANNELS.changesList, ({ botId, state }) =>
      withChanges(botId, async (backend, reading) => (await backend.listChanges({ state: state ?? "pending", limit: 100 }).catch((error: unknown) => { throw goneIfMissing(error) })).map((change) => toChangeView(change, reading)))),
    [CHANNELS.changesGet]: handler(CHANNELS.changesGet, ({ botId, changeId }) =>
      withChanges(botId, async (backend, reading) => toChangeView(await backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) }), reading))),
    [CHANNELS.changesDecide]: handler(CHANNELS.changesDecide, ({ botId, changeId, decision, digest }) => withChanges(botId, async (backend, reading): Promise<ChangeActionOutcome> => {
      try {
        const decided = await backend.decideChange(changeId, { decision, digest })
        const change = toChangeView(decided, reading)
        await endSetupAfter(botId, decided, change, reading)
        return { status: "done", change }
      } catch (error) {
        // The Change was re-frozen since the card was drawn (or the Agent moved): show what it is now and let the user decide again.
        const reason = moved(error)
        if (reason !== null) return await refreshed(backend, changeId, reason, reading)
        throw goneIfMissing(error)
      }
    })),
    [CHANNELS.changesUndo]: handler(CHANNELS.changesUndo, ({ botId, changeId }) => withChanges(botId, async (backend, reading): Promise<ChangeActionOutcome> => {
      try { return { status: "done", change: toChangeView((await backend.undoChange(changeId)).change, reading) } } catch (error) {
        const reason = moved(error)
        if (reason !== null) return await refreshed(backend, changeId, reason, reading)
        throw goneIfMissing(error)
      }
    })),
    [CHANNELS.managementSwitches]: handler(CHANNELS.managementSwitches, async () => ({ off: deps.store.read().managementOff })),
    [CHANNELS.managementSet]: handler(CHANNELS.managementSet, async ({ conversationId, on }) => {
      const settings = deps.store.update((raw) => {
        const current = Array.isArray(raw.managementOff) ? raw.managementOff.filter((id): id is string => typeof id === "string") : []
        const without = current.filter((id) => id !== conversationId)
        raw.managementOff = on ? without : [...without, conversationId].slice(-MAX_MANAGEMENT_OFF)
      })
      return { off: settings.managementOff }
    }),
    [CHANNELS.agentsCreate]: handler(CHANNELS.agentsCreate, async ({ botId, ...input }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CREATE, 0)
      // A chosen model must be one the server lists right now: a stale or made-up id is refused before anything is created.
      const model = input.model === undefined ? undefined : await catalog.check(botId, input.model)
      const effort = input.thinkingEffort === undefined ? undefined : await catalog.checkEffort(botId, model, input.thinkingEffort)
      return creation.create({ botId, ...input, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { thinkingEffort: effort }) })
    }),
    [CHANNELS.agentsAttachSkills]: handler(CHANNELS.agentsAttachSkills, ({ botId, ...input }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CREATE, 0)
      return creation.attachSkills({ botId, ...input })
    }),
    // An Agent's icon is this app's own decoration: one of the app's icons (the validator refuses anything else), kept in settings.json.
    [CHANNELS.agentsSetIcon]: handler(CHANNELS.agentsSetIcon, async ({ botId, ref, icon }) => {
      deps.store.update((raw) => {
        const current = Object.entries(deps.store.read().agentIcons).filter(([key]) => key !== agentIconKey(botId, ref))
        raw.agentIcons = Object.fromEntries((icon === null ? current : [...current, [agentIconKey(botId, ref), icon]]).slice(-MAX_AGENT_ICONS))
      })
      return null
    }),
    [CHANNELS.agentsSetModel]: handler(CHANNELS.agentsSetModel, async ({ botId, ref, model }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return await setAgentModel(registry, catalog, { botId, ref, model })
    }),
    [CHANNELS.agentsSetEffort]: handler(CHANNELS.agentsSetEffort, async ({ botId, ref, effort }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return await setAgentEffort(registry, catalog, { botId, ref, effort })
    }),
    [CHANNELS.skillsList]: handler(CHANNELS.skillsList, async ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CREATE, 0)
      return await creation.listSkills(botId)
    }),
    [CHANNELS.skillsInstall]: handler(CHANNELS.skillsInstall, async (input) => await installLibrarySkill(registry, input)),
    [CHANNELS.skillsRemove]: handler(CHANNELS.skillsRemove, async (input) => await removeLibrarySkill(registry, input)),
    [CHANNELS.mcpAdd]: handler(CHANNELS.mcpAdd, async (input) => await addMcpServer(registry, deps.secure, input)),
    [CHANNELS.mcpRemove]: handler(CHANNELS.mcpRemove, async (input) => await removeMcpServer(registry, input)),
    [CHANNELS.onboardingList]: handler(CHANNELS.onboardingList, async () => ({ conversations: deps.store.read().onboarding })),
    [CHANNELS.onboardingSet]: handler(CHANNELS.onboardingSet, async ({ conversationId, on }) => setOnboarding(conversationId, on)),
    [CHANNELS.modelsSpec]: handler(CHANNELS.modelsSpec, ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return deps.models.spec(botId)
    }),
    [CHANNELS.modelsDiscover]: handler(CHANNELS.modelsDiscover, () => deps.models.discoverLocal()),
    [CHANNELS.modelsDiscoverProvider]: handler(CHANNELS.modelsDiscoverProvider, ({ baseUrl, apiFormat, apiKey }) => discoverProviderModels(baseUrl, apiFormat, undefined, apiKey)),
    [CHANNELS.modelsUseLocal]: handler(CHANNELS.modelsUseLocal, (choice) => deps.models.useLocal(choice)),
    [CHANNELS.modelsConnectTOne]: handler(CHANNELS.modelsConnectTOne, ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return deps.models.connectTOne(botId)
    }),
    [CHANNELS.modelsAdd]: handler(CHANNELS.modelsAdd, ({ botId, values }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return deps.models.add(botId, values)
    }),
    [CHANNELS.modelsList]: handler(CHANNELS.modelsList, ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return catalog.list(botId)
    }),
    [CHANNELS.modelsSetDefault]: handler(CHANNELS.modelsSetDefault, ({ botId, modelId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      return setDefaultModel(registry, catalog, { botId, modelId })
    }),
    [CHANNELS.providersList]: handler(CHANNELS.providersList, ({ botId }) => listProviders(sidecar, botId)),
    [CHANNELS.providersDiscover]: handler(CHANNELS.providersDiscover, ({ botId, providerId }) => discoverStoredProvider(sidecar, botId, providerId)),
    [CHANNELS.providersUpdate]: handler(CHANNELS.providersUpdate, (input) => updateProvider(sidecar, input.botId, input)),
    [CHANNELS.providersRemove]: handler(CHANNELS.providersRemove, ({ botId, providerId }) => removeProvider(sidecar, botId, providerId)),
    // A pending Change with fields is opened in the secure window: the main process reads it from the server (the page names only its id).
    [CHANNELS.secureOpen]: handler(CHANNELS.secureOpen, async ({ botId, changeId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      const features = await registry.features(botId, { fresh: true })
      if (!features.changes || !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_FIELDS, 0)
      const change = await withChanges(botId, (backend) => backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) }))
      return deps.secure.open(botId, change, change.tool === ADD_MODEL_TOOL || change.tool === CONNECT_T_ONE_TOOL ? "add_model" : "other", { legacyLabels: false })
    }),
    [CHANNELS.secureRequest]: handler(CHANNELS.secureRequest, async () => deps.secure.view()),
    [CHANNELS.secureSubmit]: handler(CHANNELS.secureSubmit, ({ requestId, values }) => deps.secure.submit(requestId, values)),
    [CHANNELS.secureCancel]: handler(CHANNELS.secureCancel, async ({ requestId }) => { deps.secure.cancel(requestId); return null }),
    [CHANNELS.quickOpen]: handler(CHANNELS.quickOpen, async (target) => {
      if (!registry.has(target.botId)) throw new AgentApiError("not_found", "No such bot.", 404)
      desktop.openInFlybots(target)
      return null
    }),
  }
}
