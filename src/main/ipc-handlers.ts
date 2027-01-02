import { acceptPmClipboard, workspacePmChat } from "./pm-chat.ts"
import { manageDingTalkDuty } from "./dingtalk-duties.ts"
import { toRobotChatDetail, toRobotView } from "../shared/dingtalk-robots.ts"
import { VivariumMarketplace } from "./marketplace.ts"
import type { QcaPeerAccess } from "./qca-peer-access.ts"
// The main-process side of the IPC surface. Every handler gets the raw payload from the renderer, runs it through the
// validator in src/shared/ipc.ts, checks the bot id against the registry, and answers `{ok, value}` or `{ok, error}`
// with `{code, message}` only. No handler returns an SDK object: results are projected (project.ts).
import type { GroupPeople } from "./group-people.ts"
import type { Contacts } from "./contacts.ts"
import type { Teams } from "./teams.ts"
import type { Friends } from "./friends.ts"
import { isIPv4, isIPv6 } from "node:net"
import { AgentApiError, API_MAJOR, API_REVISION, supportsMcpOAuth, supportsSchedules, supportsTwinDrafts, supportsWatches, type AgentBackend, type ChangeInfo, type RunContextItem, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import sdkPackage from "../../vendor/voxloom-agent-client/package.json"
import { CHANNELS, CHANNEL_SURFACES, CONTEXT_ITEM_LIMIT, EVENT_VOICE, LIMITS, parsers, type InvokeChannel, type Payloads, type Responses, type Surface } from "../shared/ipc.ts"
import { ONBOARDING_NOTE, ONBOARDING_NOTE_LABEL } from "../shared/onboarding.ts"
import { HOUSE_RULES_LABEL, HOUSE_RULES_NOTE, MACHINES_LABEL, machinesNote, type MachineNoteInput } from "../shared/house-rules.ts"
import { DESKTOP_TOOLS_LABEL, DESKTOP_TOOLS_NOTE } from "../shared/desktop-tools.ts"
import type { AppStatus, ChangeActionOutcome, ChangeView, Result, RunStartView, RunViewModel, SettingsView, StandingApprovalView, StandingListOutcome, StandingScopeView, StandingSetOutcome } from "../shared/model.ts"
import { standingViewOf } from "../shared/model.ts"
import { engineKind, engineWords } from "../shared/engine-words.ts"
import type { BotsService } from "./a2a-bots.ts"
import { A2aShellService, type A2aFrameSink } from "./a2a-shell.ts"
import { qcaProfile } from "./qca.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { ServersService } from "./servers.ts"
import type { UpgradeBackups } from "./upgrade-backups.ts"
import type { AccountHost } from "./account-host.ts"
import type { SignInCodes } from "./sign-in-code.ts"
import type { AccountService } from "./account.ts"
import type { ComputersService } from "./computers.ts"
import type { DesktopToolsService } from "./desktop-tools.ts"
import type { GroupSink, GroupsService } from "./groups.ts"
import type { GroupMemoryService } from "./group-memory.ts"
import { PersonalMemoryService } from "./personal-memory.ts"
import { ExtensionsService } from "./extensions.ts"
import { PlazaService } from "./pzone.ts"
import type { Attachments } from "./attachments.ts"
import { NO_VISION } from "../shared/attachments.ts"
import type { QcaGroupTargetView } from "../shared/groups.ts"
import { AgentCreation } from "./agent-creation.ts"
import { PlacedAgents, PLACEMENT_ELSEWHERE_MESSAGE } from "./placed-agents.ts"
import { readConnection } from "./a2a-connection.ts"
import { A2aGrants } from "./a2a-grants.ts"
import { A2aTransferService } from "./a2a-transfer.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry, type EngineProcess } from "./backends.ts"
import { sshReplicasOn } from "./ssh-replicas.ts"
import type { AccountMerge } from "./account-merge.ts"
import { bringBack, type AccountBackup } from "./account-backup.ts"
import type { BundleService } from "./bundles.ts"
import { noDesktop, type ClipboardLike, type DesktopHooks } from "./desktop.ts"
import type { SettingsService } from "./settings-service.ts"
import type { SettingsStore } from "./settings.ts"
import { MAX_AGENT_ICONS, MAX_ONBOARDING, memorySettingsIo } from "./settings.ts"
import { QcaShellService } from "./qca-shell.ts"
import { agentIconKey } from "../shared/agent-icons.ts"
import { bareToolName, changeAgentOf, toActivityView, toAgentView, toChangeView, type ItemReading, toConversationView, toIpcError, toMcpOAuthStatusView, toRunView, toScheduleView, toTurnView, toWatchView } from "./project.ts"
import type { RunSink, Runs } from "./runs.ts"
import { withStanding } from "./runs.ts"
import { LocalTraceMetricsReader, resolveLocalMetricsDataDir, UNAVAILABLE_RUN_METRICS } from "./run-metrics.ts"
import { discoverProviderModels } from "./local-models.ts"
import { discoverStoredProvider, listProviders, removeProvider, ROTATE_PROVIDER_KEY_TOOL, rotateProviderKey, updateProvider } from "./provider-admin.ts"
import { addImagegenProvider, listImagegenProviders, removeImagegenProvider, rotateImagegenProviderKey, setDefaultImagegen, updateImagegenProvider } from "./imagegen-admin.ts"
import { ModelCatalog, setAgentEffort, setAgentModel, setDefaultModel } from "./model-catalog.ts"
import { ADD_MODEL_TOOL, CONNECT_T_ONE_TOOL, type ModelSetup } from "./model-setup.ts"
import type { VoiceService } from "./voice.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SidecarManager } from "./sidecar.ts"
import type { KeyHolder } from "./voxloom-key.ts"
import type { ImeAssetReader } from "./ime-assets.ts"

function isLoopbackOrLinkLocalHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/gu, "").toLowerCase()
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) return true
  if (isIPv4(host)) {
    const parts = host.split(".").map(Number)
    const [a, b] = parts as [number, number, number, number]
    return a === 127 || a === 0 || (a === 169 && b === 254)
  }
  if (isIPv6(host)) {
    if (host === "::1" || host === "::" || /^fe[89ab][0-9a-f]?:/u.test(host)) return true
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/u)
    if (mapped?.[1] !== undefined) return isLoopbackOrLinkLocalHost(mapped[1])
    const hexMapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u)
    if (hexMapped !== null) {
      const hi = Number.parseInt(hexMapped[1]!, 16)
      const lo = Number.parseInt(hexMapped[2]!, 16)
      return isLoopbackOrLinkLocalHost(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
    }
  }
  return false
}

/** Ensures browser OAuth opens only a clean external HTTPS authorization URL, never http://, credentials, or loopback/metadata hosts. */
export function validateExternalOAuthUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") throw new AgentApiError("invalid_request", "VoxLoom returned an invalid OAuth authorization URL.", 0)
  const trimmed = rawUrl.trim()
  if (trimmed === "" || trimmed.length > LIMITS.url || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new AgentApiError("invalid_request", "VoxLoom returned an invalid OAuth authorization URL.", 0)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new AgentApiError("invalid_request", "VoxLoom returned an invalid OAuth authorization URL.", 0)
  }
  if (parsed.protocol !== "https:") {
    throw new AgentApiError("invalid_request", "OAuth authorization URL must use https://.", 0)
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new AgentApiError("invalid_request", "OAuth authorization URL must not contain credentials.", 0)
  }
  if (isLoopbackOrLinkLocalHost(parsed.hostname)) {
    throw new AgentApiError("invalid_request", "OAuth authorization URL must point to an external provider, never localhost or loopback.", 0)
  }
  return parsed.href
}

export interface HandlerDeps {
  refreshPlazaNotices?(): void
  botKeys?: BotKeyStore
  hostEnv?: Readonly<Record<string, string | undefined>>
  sidecar: SidecarManager
  keys: KeyHolder
  registry: BackendRegistry
  runs: Runs
  appVersion: string
  bots: BotsService
  /** Absent in tests that have no servers. */
  servers?: ServersService
  computers?: ComputersService
  /** Realtime voice; absent in tests that have none. */
  voice?: VoiceService
  /** Absent where there is no desktop app. */
  desktopTools?: DesktopToolsService
  account?: AccountService
  accountHost?: AccountHost
  signInCodes?: SignInCodes
  upgradeBackups?: UpgradeBackups
  accountMerge?: AccountMerge
  /** Keeps the account's Agents on this computer too. */
  accountBackup?: AccountBackup
  qcaPeerAccess?: QcaPeerAccess
  /** Group chat (absent in tests that have none). */
  groups?: GroupsService
  /** What Agents keep from groups: pins excepted, which are the group's (absent in tests that have none). */
  groupMemory?: GroupMemoryService
  /** Personal memory inspection & management for owned local VoxLoom Agents (defaults to a registry-backed instance). */
  personalMemory?: PersonalMemoryService
  /** App-level Skills & MCP management service (defaults to a registry+secure-backed instance). */
  extensions?: ExtensionsService
  /** Groups with other people: invitations, joining, people, controls, drafts (absent in tests that have none). */
  groupPeople?: GroupPeople
  /** Contacts with people on other computers (C1; absent in tests that have none). */
  contacts?: Contacts
  teams?: Teams
  friends?: Friends
  /** Files and pictures: staging, sending, saving, opening, removing (absent in tests that have none). */
  attachments?: Attachments
  /** The Qoder Cloud Agents this Flybots manages and whether each can join a group (absent in tests that have none). */
  qcaTargets?: () => QcaGroupTargetView[]
  settings: SettingsService
  bundles: BundleService
  a2aTransfer?: A2aTransferService
  store: SettingsStore
  clipboard: ClipboardLike
  desktop?: DesktopHooks
  /** The secure-input window's service and the Add a model flow (design D4). */
  secure: SecureInput
  models: ModelSetup
  /** The built-in input method's data files (read here, never by the page); absent in a build without them. */
  imeAssets?: ImeAssetReader
  /** The desktop QCA shell (Task 2); tests without one get an in-memory instance. */
  qcaShell?: QcaShellService
  /** The desktop A2A shell (mobile-A2A Task 3); tests without one get an instance over the same registry and bots. */
  a2aShell?: A2aShellService
  marketplaceCacheDir?: string
  /** Hands an already validated http(s) URL to the system browser. */
  openExternal(url: string): void | Promise<void>
  restartSidecar?: () => Promise<void>
  log?: (message: string, error: unknown) => void
}

export function buildStatus(deps: Pick<HandlerDeps, "sidecar" | "keys" | "appVersion" | "desktop" | "servers" | "computers" | "desktopTools" | "account" | "accountMerge" | "accountBackup">): AppStatus {
  const computers = deps.computers?.view()
  const servers = deps.servers?.statuses()
  const account = deps.account?.view()
  const backup = deps.accountBackup?.view()
  const merge = deps.accountMerge?.view(), merged = deps.accountMerge?.merged() ?? []
  return {
    ...(servers === undefined ? {} : { servers }),
    ...(deps.servers?.home === undefined ? {} : { homeBotId: deps.servers.home }),
    ...(computers === undefined ? {} : { computers }),
    ...(deps.desktopTools === undefined ? {} : { desktopTools: deps.desktopTools.view() }),
    ...(account === undefined ? {} : { account }),
    ...(merge === undefined ? {} : { merge }),
    ...(backup === undefined ? {} : { accountBackup: backup }),
    ...(merged.length === 0 ? {} : { mergedAgents: merged }),
    ...(deps.account?.defaultServer == null ? {} : { defaultAccountServer: deps.account.defaultServer }),
    // Optional reads: a stand-in sidecar (tests) has neither.
    ...((deps.sidecar.droppedEnv ?? []).length === 0 ? {} : { droppedEnv: deps.sidecar.droppedEnv.slice(0, 40) }),
    ...((deps.sidecar.shim ?? null) === null ? {} : { engineCommand: true }),
    sidecar: deps.sidecar.view,
    login: deps.keys.login,
    dataDir: deps.sidecar.dataDir ?? null,
    shortcut: (deps.desktop ?? noDesktop).shortcut(),
    versions: { app: deps.appVersion, sdk: sdkPackage.version, apiMajor: API_MAJOR, apiRevision: API_REVISION },
  }
}

/** `surface`: which of the app's two pages is calling (decided from the sender's URL, never from the payload). */
export interface CallContext { sink: RunSink; surface: Surface }
export type Handler = (payload: unknown, context: CallContext) => Promise<Result<unknown>>
export type Handlers = { [C in InvokeChannel]: Handler }

const need = <T>(service: T | undefined): T => {
  if (service === undefined) throw new AgentApiError("unavailable", "Accounts need the desktop app.", 0)
  return service
}

export function createHandlers(deps: HandlerDeps): Handlers {
  const { registry, runs, sidecar } = deps
  const desktop = deps.desktop ?? noDesktop
  const needVoice = (): VoiceService => {
    if (deps.voice === undefined) throw new AgentApiError("unavailable", "语音通话需要桌面应用。", 0)
    return deps.voice
  }
  const plaza = new PlazaService({
    registry, env: deps.hostEnv ?? {}, keys: deps.botKeys, owner: () => deps.keys.current()?.account.accountId,
    files: desktop.plazaFiles, confirm: desktop.confirmCloud,
    copy: deps.clipboard.writeText, open: deps.openExternal,
  })

  /** A backend that cannot do something says so in this app's words instead of showing an empty result. */
  const honest = (error: unknown, message: string): unknown => (error instanceof AgentApiError && error.code === "unsupported" ? new AgentApiError("unsupported", message, 0) : error)
  const isA2a = (botId: string): boolean => registry.get(botId)?.kind === "a2a"
  /** A2A's ListTasks accepts at most 100 per page (VoxLoom's A2A server answers -32602 above that). */
  const A2A_PAGE = 100
  const NO_LIST = "This bot does not keep a list of conversations."
  const NO_DINGTALK_ROBOTS = "This VoxLoom does not run DingTalk robots; update it."
  const NEEDS_NEWER = "This VoxLoom is too old for configuration Changes; update it (voxloom update), then reopen this page."
  const NO_CHANGES = "This bot has no configuration Changes."
  const NO_CREATE = "This bot does not create Agents from Flybots."
  const NO_MODELS = "This bot does not take models from Flybots."
  const ACTIVITY_PAGE = 500
  const NEEDS_NEWER_FIELDS = "This VoxLoom cannot take a value in Flybots yet (Agent API 1.4.3). Update VoxLoom (voxloom update) to complete this change."
  const ownAccountOf = (botId: string): string | null =>
    registry.get(botId)?.kind === "voxloom" ? (deps.servers?.engine(botId)?.keys ?? deps.keys).current()?.account.accountId ?? null : null
  const sidecarFor = (botId: string): EngineProcess => deps.servers?.engine(botId)?.sidecar ?? sidecar
  const decorateAgent = (botId: string, view: ReturnType<typeof toAgentView>) => {
    const icon = deps.store.read().agentIcons[agentIconKey(botId, view.ref)]
    return icon === undefined ? view : { ...view, icon }
  }
  /** The machines Flybots runs bots on, as a run on `botId` is told them: names the user gave, never an address. */
  const machinesFor = (botId: string): MachineNoteInput => {
    const servers = deps.store.read().servers
    const statuses = deps.servers?.statuses() ?? {}
    const connected = (id: string): boolean => statuses[id]?.sidecar.state === "running"
    const others = servers.filter((server) => server.id !== botId).map((server) => ({ name: server.name, connected: connected(server.id) }))
    const here = servers.find((server) => server.id === botId)
    return here === undefined ? { here: null, others } : { here: here.name, others: [{ name: "desktop", connected: sidecar.view.state === "running" || sidecar.view.state === "attached" }, ...others] }
  }
  const creation = new AgentCreation(registry)
  const placed = new PlacedAgents({
    creation,
    state: (id) => {
      const bot = registry.get(id)
      if (bot === undefined || bot.kind !== "voxloom") return "missing"
      if (id === LOCAL_VOXLOOM_ID) return sidecar.view.state === "running" || sidecar.view.state === "attached" ? "connected" : "offline"
      const state = (deps.servers?.statuses() ?? {})[id]?.sidecar.state
      return state === "running" || state === "attached" ? "connected" : "offline"
    },
  })
  const catalog = new ModelCatalog(registry)
  const traceMetrics = new LocalTraceMetricsReader()
  const qcaShell = deps.qcaShell ?? new QcaShellService({
    env: deps.hostEnv ?? {}, keys: deps.botKeys, bots: () => deps.store.read().bots,
    io: memorySettingsIo(), secure: deps.secure, openExternal: deps.openExternal,
  })
  const a2aShell = deps.a2aShell ?? new A2aShellService({ registry, bots: deps.bots, clipboard: deps.clipboard })
  /** A window's run sink carries the A2A shell frames too (main.ts `sinkFor` forwards whatever it is given). */
  const a2aSinkOf = (sink: RunSink): A2aFrameSink => sink as unknown as A2aFrameSink
  let marketplace: VivariumMarketplace | undefined
  let marketplaceConfig: string | undefined
  const requireMarketplace = () => {
    if (!deps.marketplaceCacheDir) throw new AgentApiError("unsupported", "Vivarium marketplace is unavailable on this build.", 0)
    const env = deps.hostEnv ?? {}
    const config = JSON.stringify([env.FLYBOTS_VIVARIUM_SOURCE, env.FLYBOTS_VIVARIUM_QCA_MAPPINGS, env.FLYBOTS_VIVARIUM_QCA_IMPORT])
    if (marketplace === undefined || marketplaceConfig !== config) {
      marketplace = new VivariumMarketplace(deps.marketplaceCacheDir, env, registry, qcaShell)
      marketplaceConfig = config
    }
    return marketplace
  }
  const a2aTransfer = deps.a2aTransfer ?? new A2aTransferService({
    registry, sidecar, keys: deps.keys, bots: deps.bots, clipboard: deps.clipboard, secure: deps.secure, store: deps.store, getSharing: () => desktop.a2aSharing,
    ...(desktop.importPmInvitation ? { importPmInvitation: text => desktop.importPmInvitation!(text) } : {}),
  })
  const a2aGrants = new A2aGrants({ registry, ...(desktop.confirmA2aGrant === undefined ? {} : { confirm: (input) => desktop.confirmA2aGrant!(input) }) })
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
      return await fn(backend as ChangesBackend, { legacyLabels: !features.changeFields, ...(features.placementOf === undefined ? {} : { placementOf: features.placementOf }) })
    })
  }
  /** A Change the server no longer holds (decided and aged out, or VoxLoom restarted): said plainly, with what to do. */
  const goneIfMissing = (error: unknown): unknown => (error instanceof AgentApiError && error.code === "not_found" ? new AgentApiError("not_found", "VoxLoom no longer has this Change (it expired, or VoxLoom restarted). Ask the Agent again if you still want it.", 404) : error)
  /** A Change as the card shows it, with the standing scope where the server marked one (design D5). */
  const changeViewOf = (raw: ChangeInfo, reading: ItemReading): ChangeView => ({ ...toChangeView(raw, reading), ...standingViewOf(raw as unknown as Record<string, unknown>, changeAgentOf(raw)) })
  /** The server refused because the Change moved on: fetch what it is now, so the card can show it. Nothing was applied. */
  const refreshed = async (backend: ChangesBackend, changeId: string, reason: "confirmation_mismatch" | "revision_conflict", reading: ItemReading): Promise<ChangeActionOutcome> =>
    ({ status: "refreshed", reason, change: changeViewOf(await backend.getChange(changeId), reading) })
  const moved = (error: unknown): "confirmation_mismatch" | "revision_conflict" | null =>
    error instanceof AgentApiError && (error.code === "confirmation_mismatch" || error.code === "revision_conflict") ? error.code : null

  /**
   * "Create on <machine>" for a pending proposal of an Agent (`raw`, just read from the engine it lives on). The Agent is created on the
   * other machine FIRST; only when that succeeded is the proposal rejected here. A failure to create leaves the proposal pending and
   * is reported (the thrown error says what to do); a failure to reject leaves the new Agent in place and says so in the outcome.
   */
  const placeFromChange = async (backend: ChangesBackend, raw: ChangeInfo, digest: string, reading: ItemReading): Promise<ChangeActionOutcome> => {
    if (raw.state !== "pending") throw new AgentApiError("invalid_request", `This Change is ${raw.state}; there is nothing to place.`, 0)
    if (bareToolName(raw.tool) !== "create_agent" || typeof raw.placement !== "string") throw new AgentApiError("invalid_request", "This is not a proposal to create an Agent on another machine.", 0)
    // The digest is the one the card showed: if the proposal moved, show what it is now and create nothing.
    if (raw.digest !== digest) return { status: "refreshed", reason: "confirmation_mismatch", change: changeViewOf(raw, reading) }
    const made = await placed.create(raw.changeId, reading.placementOf?.(raw.placement), raw.items)
    try {
      const decided = await backend.decideChange(raw.changeId, { decision: "reject", digest })
      return { status: "placed", placed: { botId: made.botId, machine: made.machine, agent: made.agent, rejected: decided.state === "rejected" }, change: changeViewOf(decided, reading) }
    } catch (error) {
      const current = await backend.getChange(raw.changeId).catch(() => raw)
      const why = error instanceof AgentApiError ? error.message : "Something went wrong inside the app."
      return { status: "placed", placed: { botId: made.botId, machine: made.machine, agent: made.agent, rejected: false, message: `The Agent was created on ${made.machine}, but the request here could not be rejected: ${why} Reject it in 待确认 so it does not wait.` }, change: changeViewOf(current, reading) }
    }
  }

  /**
   * The run-approval door for an Agent's own proposal to create an Agent on a named machine. Returns null when the approval is not one
   * (the ordinary approve goes ahead). `there`: create on the other machine, then reject the approval here. `here` (or a placement that
   * resolves to this machine): this door cannot carry the override, so the same proposal is decided through its Change (its id is the
   * approval's), after checking that the Change is exactly the approval the card showed. Any other placement without a choice is left to
   * the engine, which refuses it (`placement_elsewhere`) with the sentence the card shows.
   */
  const decidePlaced = async (botId: string, runId: string, approvalId: string, expectedRevision: number, where: "there" | "here" | undefined): Promise<RunViewModel | null> => {
    const features = await registry.features(botId)
    if (features.placementOf === undefined || !features.hostApprovals) return null
    const before = await registry.call(botId, (backend) => backend.getRun(runId))
    const raw = (before.selfApprovals ?? []).find((item) => item.approvalId === approvalId)
    const rawPlacement = (raw as unknown as { placement?: unknown } | undefined)?.placement
    if (raw === undefined || raw.kind !== "agent_create" || typeof rawPlacement !== "string") return null
    const view = (run: RunView): RunViewModel => withStanding(toRunView(run, features), run)
    const resolved = features.placementOf(rawPlacement)
    if (where === "there") {
      if (raw.state !== "pending" || raw.revision !== expectedRevision) throw new AgentApiError("revision_conflict", "This approval changed since you opened it, so nothing was created. Read it again.", 409)
      const made = await placed.create(approvalId, resolved, raw.items)
      try {
        const run = await registry.call(botId, (backend) => backend.approve(runId, approvalId, { expectedRevision, decision: "reject" }))
        return { ...view(run), placed: { botId: made.botId, machine: made.machine, agent: made.agent, rejected: true } }
      } catch (error) {
        const current = await registry.call(botId, (backend) => backend.getRun(runId)).catch(() => before)
        const why = error instanceof AgentApiError ? error.message : "Something went wrong inside the app."
        return { ...view(current), placed: { botId: made.botId, machine: made.machine, agent: made.agent, rejected: false, message: `The Agent was created on ${made.machine}, but the request here could not be rejected: ${why} Reject it so it does not wait.` } }
      }
    }
    if (where !== "here" && resolved?.target !== "here") return null
    if (raw.state !== "pending" || raw.revision !== expectedRevision) throw new AgentApiError("revision_conflict", "This approval changed since you opened it, so nothing was approved. Read it again.", 409)
    const change = await registry.call(botId, async (backend) => backend.getChange === undefined ? null : await backend.getChange(approvalId).catch((error: unknown) => { throw goneIfMissing(error) }))
    if (change === null) throw new AgentApiError("unsupported", "This VoxLoom cannot decide this approval from Flybots (it needs a newer version; voxloom update).", 0)
    const key = (item: { key?: unknown; after?: unknown }): string => `${String(item.key)}\u0000${String(item.after)}`
    const shown = raw.items.map(key).sort().join("\u0001")
    const now = (change.items ?? []).filter((item) => item.key !== "placement").map(key).sort().join("\u0001")
    const shownWithoutPlacement = raw.items.filter((item) => item.key !== "placement").map(key).sort().join("\u0001")
    if (change.state !== "pending" || change.placement !== rawPlacement || (shown !== now && shownWithoutPlacement !== now)) {
      throw new AgentApiError("confirmation_mismatch", "This request is not exactly what you were shown any more, so nothing was created. Read it again.", 409)
    }
    try { await registry.call(botId, (backend) => backend.decideChange!(change.changeId, { decision: "approve", digest: change.digest, placement: "here" })) } catch (error) {
      if (error instanceof AgentApiError && error.code === "placement_elsewhere") throw new AgentApiError("placement_elsewhere", PLACEMENT_ELSEWHERE_MESSAGE, 409)
      throw goneIfMissing(error)
    }
    return view(await registry.call(botId, (backend) => backend.getRun(runId)))
  }

  // ---------------------------------------------------------------- standing approvals (design D5)
  // Integration point: VoxLoom implements these three control tools; Flybots reaches them through the generic
  // catalog-invoke path (`createChange`, POST /changes) — the same mechanism provider administration uses.
  const LIST_STANDING_TOOL = "list_standing_approvals"
  const SET_STANDING_TOOL = "set_standing_approval"
  const REVOKE_STANDING_TOOL = "revoke_standing_approval"
  const NO_STANDING = "This VoxLoom does not have standing approvals yet; update it (voxloom update), then reopen this page."
  const NOT_VOXLOOM_STANDING = "Standing approvals are only available for VoxLoom bots."

  /**
   * Invokes one standing-approval control tool. The owner's click in Flybots is the confirmation: a confirm-tier
   * proposal is approved here only when it is exactly the tool asked for and needs no typed value; anything else is
   * rejected, never approved.
   */
  const invokeStanding = async (botId: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> =>
    await registry.call(botId, async (backend) => {
      if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NO_STANDING, 0)
      const { result, change } = await backend.createChange({ tool, args })
      if (change.state === "pending") {
        const noFields = !Array.isArray(change.fields) || change.fields.length === 0
        if (change.tool !== tool || !noFields) {
          await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
          throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than the standing-approval action you asked for, so nothing was applied.", 0)
        }
        const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
        if (decided.state !== "applied") {
          const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
          throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not apply the standing-approval action (state: ${decided.state}).${why}`, 0)
        }
        return {}
      }
      if (change.state !== "applied" || change.tool !== tool) throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not apply the standing-approval action (state: ${change.state}).`, 0)
      return result ?? {}
    })

  /** The rows the server reported, whitelisted and bounded; null when it did not report a list at all. */
  const standingRowsOf = (result: Record<string, unknown>): StandingApprovalView[] | null => {
    if (!Array.isArray(result.approvals)) return null
    const rows: StandingApprovalView[] = []
    for (const raw of result.approvals.slice(0, 200)) {
      if (raw === null || typeof raw !== "object") continue
      const row = raw as Record<string, unknown>
      if (typeof row.approvalId !== "string" || row.approvalId === "" || typeof row.ownerAccountId !== "string" || typeof row.agentId !== "string" || typeof row.toolClass !== "string" || row.toolClass.trim() === "") continue
      const toolClass = row.toolClass.slice(0, 120)
      rows.push({
        approvalId: row.approvalId.slice(0, 128), ownerAccountId: row.ownerAccountId.slice(0, 128), agentId: row.agentId.slice(0, 128),
        agentName: typeof row.agentName === "string" && row.agentName !== "" ? row.agentName.slice(0, 200) : null,
        toolClass, label: typeof row.label === "string" && row.label !== "" ? row.label.slice(0, 200) : toolClass,
        createdAt: typeof row.createdAt === "number" && Number.isFinite(row.createdAt) ? row.createdAt : 0,
        expiresAt: typeof row.expiresAt === "number" && Number.isFinite(row.expiresAt) && row.expiresAt > 0 ? row.expiresAt : null,
        revokedAt: typeof row.revokedAt === "number" && Number.isFinite(row.revokedAt) && row.revokedAt > 0 ? row.revokedAt : null,
      })
    }
    return rows
  }

  const listStanding = async (botId: string): Promise<StandingListOutcome> => {
    const rows = standingRowsOf(await invokeStanding(botId, LIST_STANDING_TOOL, {}))
    return rows === null ? { status: "unsupported", reason: NO_STANDING } : { status: "ok", approvals: rows }
  }

  /** A backend without the tools (or without the scope for them) says so in this app's words instead of an empty list. */
  const standingOutcome = async (botId: string, fn: () => Promise<StandingListOutcome>): Promise<StandingListOutcome> => {
    if (isA2a(botId)) return { status: "unsupported", reason: NOT_VOXLOOM_STANDING }
    try { return await fn() } catch (error) {
      if (error instanceof AgentApiError && error.code === "unsupported") return { status: "unsupported", reason: NO_STANDING }
      if (error instanceof AgentApiError && (error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) return { status: "unsupported", reason: error.message }
      throw error
    }
  }

  /** Asks the backend for the standing rule of an already-approved scope. A failure is reported, never thrown: the change it follows was applied. */
  const createStanding = async (botId: string, scope: StandingScopeView, ttlSeconds?: number | null): Promise<StandingSetOutcome> => {
    try {
      await invokeStanding(botId, SET_STANDING_TOOL, { ownerAccountId: scope.ownerAccountId, agentId: scope.agentId, toolClass: scope.toolClass, ...(ttlSeconds === undefined ? {} : { ttlSeconds }) })
      return { status: "created", scope }
    } catch (error) {
      return { status: "failed", message: toIpcError(error).message }
    }
  }

  const contacts = (): Contacts => {
    if (deps.contacts === undefined) throw new AgentApiError("unavailable", "Contacts need the desktop app.", 0)
    return deps.contacts
  }
  const withLiveRelay = async (view: SettingsView): Promise<SettingsView> => {
    if (view.p2pRelay === undefined) return view
    try {
      const meta = await registry.call(LOCAL_VOXLOOM_ID, (backend) => backend.meta())
      const relay = meta.engine?.relay
      if (relay !== undefined) {
        return {
          ...view,
          p2pRelay: {
            ...view.p2pRelay,
            configured: relay.configured === true,
            connected: relay.connected === true,
            ...(relay.mode === "external" || relay.mode === "local" ? { mode: relay.mode } : {}),
            ...(relay.mode === "local" && typeof relay.url === "string" && relay.url !== "" && view.p2pRelay.url === null ? { url: relay.url } : {}),
          },
        }
      }
    } catch { /* local engine may be offline or older; keep stored defaults */ }
    return view
  }
  const people = (): GroupPeople => {
    if (deps.groupPeople === undefined) throw new AgentApiError("unavailable", "Groups with other people need the desktop app.", 0)
    return deps.groupPeople
  }
  const memory = (): GroupMemoryService => {
    if (deps.groupMemory === undefined) throw new AgentApiError("unavailable", "Group memory needs the desktop app.", 0)
    return deps.groupMemory
  }
  const personalMemory = deps.personalMemory ?? new PersonalMemoryService({ registry })
  const extensions = deps.extensions ?? new ExtensionsService({ registry, secure: deps.secure })
  const attach = (): Attachments => {
    if (deps.attachments === undefined) throw new AgentApiError("unavailable", "Attaching files needs the desktop app.", 0)
    return deps.attachments
  }
  /** A window's run sink is its one channel to the page; it carries group messages as well (main.ts `sinkFor` forwards whatever it is given). */
  const groupSinkOf = (sink: RunSink): GroupSink => sink as unknown as GroupSink
  const groups = (): GroupsService => {
    if (deps.groups === undefined) throw new AgentApiError("unavailable", "Group chat needs the desktop app.", 0)
    return deps.groups
  }

  /** Validate, check the bot, run, and fold every failure into `{code, message}`. */
  const handler = <C extends InvokeChannel>(channel: C, run: (payload: Payloads[C], context: CallContext) => Promise<Responses[C]>): Handler => async (raw, context) => {
    try {
      if (!CHANNEL_SURFACES[channel].includes(context.surface)) return { ok: false, error: { code: "not_granted", message: "This window may not do that." } }
      const payload = parsers[channel](raw)
      const botId = (payload as { botId?: string } | undefined)?.botId
      if (botId !== undefined && !registry.has(botId)) return { ok: false, error: { code: "not_found", message: "No such bot." } }
      const value = await run(payload, context)
      // "This VoxLoom cannot ...; update it" as a normal answer: the hint is put in the words of the engine in use, like an error's.
      const answer = value as { status?: unknown; reason?: unknown } | null | undefined
      if (botId !== undefined && typeof answer === "object" && answer !== null && answer.status === "unsupported" && typeof answer.reason === "string") {
        return { ok: true, value: { ...answer, reason: engineWords(answer.reason, engineKind(sidecarFor(botId).view)) } }
      }
      return { ok: true, value }
    } catch (error) {
      const ipcError = toIpcError(error)
      if (ipcError.code === "internal_error") deps.log?.(`ipc ${channel} failed`, error)
      // Update and login hints name the engine in use, never a `voxloom` command that would reach another install (shared/engine-words.ts).
      const botId = (raw as { botId?: unknown } | null | undefined)?.botId
      const kind = typeof botId === "string" && registry.get(botId)?.kind === "voxloom" ? engineKind(sidecarFor(botId).view) : "system"
      return { ok: false, error: { code: ipcError.code, message: engineWords(ipcError.message, kind) } }
    }
  }

  return {
    [CHANNELS.appStatus]: handler(CHANNELS.appStatus, async () => buildStatus(deps)),
    [CHANNELS.appPage]: handler(CHANNELS.appPage, async ({ page, section }) => { desktop.showPage(page, section); return { page } }),
    [CHANNELS.pmLink]: handler(CHANNELS.pmLink, async (command) => {
      if (!desktop.pmLink) throw new AgentApiError("unavailable", "Agent links need the desktop app.", 0)
      return desktop.pmLink(command)
    }),
    [CHANNELS.pmHub]: handler(CHANNELS.pmHub, async (command) => {
      if (!desktop.pmHub) throw new AgentApiError("unavailable", "Account PMs need the desktop app.", 0)
      return desktop.pmHub.command(command)
    }),
    [CHANNELS.pmHubChat]: handler(CHANNELS.pmHubChat, async (input) => {
      if (!desktop.pmHub) throw new AgentApiError("unavailable", "Account PMs need the desktop app.", 0)
      return desktop.pmHub.chat(input)
    }),
    [CHANNELS.unreadReport]: handler(CHANNELS.unreadReport, async ({ count }) => { desktop.setUnreadCount(count); return undefined }),
    [CHANNELS.fullscreenStatus]: handler(CHANNELS.fullscreenStatus, async () => desktop.fullscreenStatus()),
    [CHANNELS.fullscreenExit]: handler(CHANNELS.fullscreenExit, async () => { desktop.exitFullscreen(); return undefined }),
    [CHANNELS.botsList]: handler(CHANNELS.botsList, async ({ botId }) => {
      const bots = await registry.describeAll(botId)
      // The main computer comes first: every page opens on the first VoxLoom it is given.
      const home = deps.servers?.home
      return home === undefined ? bots : [...bots.filter((bot) => bot.id === home), ...bots.filter((bot) => bot.id !== home)]
    }),
    [CHANNELS.qcaCatalog]: handler(CHANNELS.qcaCatalog, async input => {
      const profile = qcaProfile(deps.hostEnv ?? {}, deps.botKeys, deps.store.read().bots, input?.region)
      return { ...await profile.current().catalog(), region: profile.region }
    }),
    [CHANNELS.qcaSetup]: handler(CHANNELS.qcaSetup, input => qcaProfile(deps.hostEnv ?? {}, deps.botKeys, deps.store.read().bots, input.region).current().setup(input, deps.bots)),
    [CHANNELS.qcaCredential]: handler(CHANNELS.qcaCredential, async input => {
      const keys = deps.botKeys
      if (!keys?.available()) throw new AgentApiError("unavailable", "Unlock your system keyring and try again.", 0)
      const profile = qcaProfile(deps.hostEnv ?? {}, keys, deps.store.read().bots, input.region)
      const outcome = deps.secure.openQoder(profile.region, async pat => { await profile.connection(pat).catalog() }, pat => keys.set(profile.slot, pat))
      if (outcome.status === "opened") await deps.openExternal(profile.region === "cn" ? "https://qoder.cn/account/integrations" : "https://qoder.com/account/integrations")
      return outcome
    }),
    [CHANNELS.pzone]: handler(CHANNELS.pzone, async ({ botId, agent, command }) => {
      const result = await plaza.run(botId, agent, command)
      if (command.action === "join" || command.action === "restore" || command.action === "connect" || command.action === "roaming") deps.refreshPlazaNotices?.()
      return result
    }),
    [CHANNELS.agentsList]: handler(CHANNELS.agentsList, async ({ botId }) => {
      const agents = await registry.call(botId, (backend) => backend.agents())
      // The signed-in account is known once the key was fetched (the call above did that): it decides which Agents can be exported.
      const own = ownAccountOf(botId)
      const replicas = sshReplicasOn(deps.store.read(), botId, own)
      return agents.filter(agent => agent.kind !== "a2a" || !replicas.has(agent.ref))
        .map(agent => decorateAgent(botId, toAgentView(agent, own)))
    }),
    [CHANNELS.conversationsList]: handler(CHANNELS.conversationsList, async ({ botId }) => {
      // Not "no conversations": a bot with no shared session has no list at all, and the UI must be able to tell.
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_LIST, 0)
      try { return (await registry.call(botId, (backend) => backend.conversations({ limit: 200 }))).map(toConversationView) } catch (error) { throw honest(error, NO_LIST) }
    }),
    [CHANNELS.conversationsRuns]: handler(CHANNELS.conversationsRuns, async ({ botId, conversationId }, { sink }) => {
      const features = await registry.features(botId)
      // The engine does not return the pictures of a run: what this app sent is named again (a preview while this window still holds it, else the name).
      const enrichTurn = (raw: Awaited<ReturnType<AgentBackend["conversationRuns"]>>["runs"][number]): ReturnType<typeof toTurnView> => {
        const projected = toTurnView(raw, features)
        const images = deps.attachments?.recallRunImages(sink, projected.run.runId)
        const artifacts = deps.attachments?.projectRunArtifacts(sink, botId, raw.run) ?? []
        const run = artifacts.length === 0 ? projected.run : { ...projected.run, artifacts }
        return { ...projected, run, ...(images === undefined ? {} : { images }) }
      }
      try { return (await registry.call(botId, (backend) => backend.conversationRuns(conversationId, { limit: isA2a(botId) ? A2A_PAGE : 200 }))).runs.map(enrichTurn) } catch (error) {
        // A conversation that has no run yet does not exist on the server; for the UI it is simply empty.
        if ((error as { code?: unknown } | null)?.code === "not_found") return []
        throw honest(error, "This bot cannot list the earlier runs of a conversation.")
      }
    }),
    [CHANNELS.runsStart]: handler(CHANNELS.runsStart, async ({ botId, attachClipboard, images: imageHandles, ...input }, { surface, sink }): Promise<RunStartView> => {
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
      // It only makes sense when the Agent can really propose its own instructions (Agent API revision 4).
      const botKind = registry.get(botId)?.kind ?? "a2a"
      const setup = botKind === "voxloom" && surface === "main" && deps.store.read().onboarding.includes(input.conversation)
      const note: RunContextItem[] = setup ? [{ kind: "note", label: ONBOARDING_NOTE_LABEL, text: ONBOARDING_NOTE }] : []
      const features = botKind === "voxloom" ? await registry.features(botId, { fresh: true }) : null
      const attached = setup && features?.management === true
      // The app's rules for skills, tools and credentials, and the machines it runs bots on (shared/house-rules.ts): its own sentences, to its own engines only.
      const house: RunContextItem[] = botKind === "voxloom" ? [{ kind: "note", label: HOUSE_RULES_LABEL, text: HOUSE_RULES_NOTE }] : []
      // The engine this run is on says whether `propose_create_agent` takes a `placement`; only then is the model told it may name a machine.
      const machines = botKind === "voxloom" ? machinesNote({ ...machinesFor(botId), placement: features?.placement === true }) : null
      if (machines !== null) house.push({ kind: "note", label: MACHINES_LABEL, text: machines })
      if (botKind === "voxloom" && deps.desktopTools !== undefined) house.push({ kind: "note", label: DESKTOP_TOOLS_LABEL, text: DESKTOP_TOOLS_NOTE })
      const sent = [...context, ...(attached ? note : []), ...house]
      // Staged pictures (the chat window only): main reads them, takes location and camera data off, and sends them as the run's `images`. The page gets
      // back a preview handle per picture for the bubble; the engine returns none later.
      if (imageHandles !== undefined && surface !== "main") throw new AgentApiError("not_granted", "Only the chat window can attach pictures.", 0)
      const pictures = imageHandles === undefined ? null : await attach().prepareRunImages(sink, { botId, conversation: input.conversation, handles: imageHandles })
      let run: RunViewModel
      try {
        run = await runs.start(botId, {
          ...input,
          ...(sent.length === 0 ? {} : { context: sent }),
          ...(pictures === null || pictures.images.length === 0 ? {} : { images: pictures.images }),
          ...(pictures === null || pictures.files.length === 0 ? {} : { files: pictures.files }),
          ...(pictures === null || pictures.fileRefs.length === 0 ? {} : { fileRefs: pictures.fileRefs }),
        })
      } catch (error) {
        if (pictures !== null && error instanceof AgentApiError && error.toolCode === "model_no_vision") throw new AgentApiError(error.code, NO_VISION, error.status, error.toolCode)
        throw error
      }
      pictures?.consume()
      if (pictures !== null && pictures.previews.length > 0) deps.attachments?.rememberRunImages(run.runId, pictures.previews)
      return {
        ...run,
        onboarding: attached,
        ...(pictures === null || pictures.previews.length === 0 ? {} : { images: pictures.previews }),
        ...(pictures === null || pictures.sentFiles.length === 0 ? {} : { files: pictures.sentFiles }),
      }
    }),
    [CHANNELS.runsAttach]: handler(CHANNELS.runsAttach, async ({ botId, runId }, { sink }) => { runs.attach(botId, runId, sink); return null }),
    [CHANNELS.runsGet]: handler(CHANNELS.runsGet, async ({ botId, runId }, { sink }) => {
      const run = await registry.call(botId, (backend) => backend.getRun(runId))
      const view = withStanding(toRunView(run, await registry.features(botId)), run)
      const artifacts = deps.attachments?.projectRunArtifacts(sink, botId, run) ?? []
      return artifacts.length === 0 ? view : { ...view, artifacts }
    }),
    [CHANNELS.runsReply]: handler(CHANNELS.runsReply, async ({ botId, runId, expectedRevision, message }) => {
      const run = await registry.call(botId, (backend) => backend.reply(runId, { expectedRevision, message }))
      return withStanding(toRunView(run, await registry.features(botId)), run)
    }),
    [CHANNELS.runsSteer]: handler(CHANNELS.runsSteer, ({ botId, runId, inputId, message }) => registry.call(botId, async backend => {
      const { capabilities } = await backend.meta()
      if (capabilities.deliverySteer === true && backend.steerDelivery !== undefined) {
        const receipt = await backend.steerDelivery(runId, { inputId, message })
        if (receipt.status !== "continued") return receipt.status
        const features = await registry.features(botId)
        return { previous: withStanding(toRunView(receipt.previous, features), receipt.previous), run: withStanding(toRunView(receipt.run, features), receipt.run) }
      }
      if (backend.steer === undefined || capabilities.steer !== true) return "unsupported" as const
      return await backend.steer(runId, { inputId, message })
    })),
    [CHANNELS.runsApprove]: handler(CHANNELS.runsApprove, async ({ botId, runId, approvalId, expectedRevision, decision, where }) => {
      const NO_APPROVE = "This bot's approvals are decided on the bot's own side; Flybots cannot decide them."
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_APPROVE, 0)
      // An Agent's proposal to create an Agent on a named machine (`agentPlacement`) has its own door: see decidePlaced.
      if (decision === "approve") {
        const handled = await decidePlaced(botId, runId, approvalId, expectedRevision, where)
        if (handled !== null) return handled
      }
      // approve_always: the scope must be one the server marked eligible on this very approval, checked before anything is decided.
      let scope: StandingScopeView | null = null
      if (decision === "approve_always") {
        const before = await registry.call(botId, (backend) => backend.getRun(runId))
        const raw = [...before.approvals ?? [], ...before.selfApprovals ?? [], ...before.mcpApprovals ?? []].find((item) => item.approvalId === approvalId)
        scope = raw === undefined ? null : standingViewOf(raw, { ownerAccountId: before.agent.ownerAccountId, agentId: before.agent.agentId }).standingScope ?? null
        if (scope === null) throw new AgentApiError("invalid_request", "This approval cannot be approved for always; approve or reject this one.", 0)
      }
      let run: RunView
      try { run = await registry.call(botId, (backend) => backend.approve(runId, approvalId, { expectedRevision, decision: decision === "approve_always" ? "approve" : decision })) } catch (error) {
        if (error instanceof AgentApiError && error.code === "placement_elsewhere") throw new AgentApiError("placement_elsewhere", PLACEMENT_ELSEWHERE_MESSAGE, 409)
        throw honest(error, NO_APPROVE)
      }
      const view = withStanding(toRunView(run, await registry.features(botId)), run)
      if (decision !== "approve_always" || scope === null) return view
      return { ...view, standing: await createStanding(botId, scope) }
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
    // Bounded numeric usage/timing metrics from local VoxLoom personal traces; remote/A2A bots return unavailable honestly.
    [CHANNELS.runsMetrics]: handler(CHANNELS.runsMetrics, async ({ botId, ownerAccountId, runIds }) => {
      if (botId !== LOCAL_VOXLOOM_ID) return UNAVAILABLE_RUN_METRICS
      const dataDir = resolveLocalMetricsDataDir(sidecar, deps.hostEnv ?? process.env)
      return traceMetrics.read(dataDir, ownerAccountId, runIds)
    }),
    [CHANNELS.openExternal]: handler(CHANNELS.openExternal, async ({ url }) => { await deps.openExternal(url); return null }),
    [CHANNELS.sidecarRetry]: handler(CHANNELS.sidecarRetry, async ({ botId }) => { void ((botId === undefined ? undefined : deps.servers?.engine(botId)?.sidecar) ?? sidecar).retry(); return buildStatus(deps) }),
    [CHANNELS.sidecarRestart]: handler(CHANNELS.sidecarRestart, async () => {
      if (deps.restartSidecar !== undefined) await deps.restartSidecar()
      else await sidecar.restart()
      return buildStatus(deps)
    }),
    [CHANNELS.peersList]: handler(CHANNELS.peersList, async () => ({
      serverPairs: deps.servers?.peerPairs() ?? [], qca: deps.qcaPeerAccess?.list() ?? [],
    })),
    [CHANNELS.peersSetPair]: handler(CHANNELS.peersSetPair, async ({ firstBotId, secondBotId, enabled }) => {
      if (!deps.servers) throw new AgentApiError("unavailable", "Open Network in Flybots to manage SSH servers.", 0)
      await deps.servers.setPeerPair(firstBotId, secondBotId, enabled)
      return null
    }),
    [CHANNELS.peersSetQcaHost]: handler(CHANNELS.peersSetQcaHost, async ({ botId, serverId }) => {
      if (!deps.qcaPeerAccess) throw new AgentApiError("unavailable", "Open Network in Flybots to manage Qoder collaboration.", 0)
      await deps.qcaPeerAccess.select(botId, serverId)
      return null
    }),
    [CHANNELS.serversAdd]: handler(CHANNELS.serversAdd, async (input) => {
      if (deps.servers === undefined) throw new AgentApiError("unavailable", "Servers need the desktop app.", 0)
      return await deps.servers.add(input)
    }),
    [CHANNELS.serversSetHome]: handler(CHANNELS.serversSetHome, async ({ botId }) => {
      if (deps.servers === undefined) throw new AgentApiError("unavailable", "Servers need the desktop app.", 0)
      await deps.servers.setHome(botId === LOCAL_VOXLOOM_ID ? null : botId)
      return buildStatus(deps)
    }),
    [CHANNELS.serversStopResident]: handler(CHANNELS.serversStopResident, async ({ botId }) => {
      if (deps.servers === undefined) throw new AgentApiError("unavailable", "Servers need the desktop app.", 0)
      await deps.servers.stopResident(botId)
      return buildStatus(deps)
    }),
    [CHANNELS.computersAccess]: handler(CHANNELS.computersAccess, async ({ allowed }) => {
      if (deps.computers === undefined) throw new AgentApiError("unavailable", "Computers need the desktop app.", 0)
      await deps.computers.setAccess(allowed)
      return buildStatus(deps)
    }),
    [CHANNELS.desktopToolsSet]: handler(CHANNELS.desktopToolsSet, async ({ on }) => {
      if (deps.desktopTools === undefined) throw new AgentApiError("unavailable", "Desktop tools need the desktop app.", 0)
      await deps.desktopTools.set(on)
      return buildStatus(deps)
    }),
    [CHANNELS.computersForget]: handler(CHANNELS.computersForget, async ({ id }) => {
      if (deps.computers === undefined) throw new AgentApiError("unavailable", "Computers need the desktop app.", 0)
      await deps.computers.forget(id)
      return buildStatus(deps)
    }),
    [CHANNELS.computersChoose]: handler(CHANNELS.computersChoose, async ({ choice }) => {
      if (deps.computers === undefined) throw new AgentApiError("unavailable", "Computers need the desktop app.", 0)
      await deps.computers.choose(choice)
      return buildStatus(deps)
    }),
    [CHANNELS.accountSignIn]: handler(CHANNELS.accountSignIn, (input) => need(deps.account).signIn(input)),
    [CHANNELS.accountCodeSignIn]: handler(CHANNELS.accountCodeSignIn, async ({ code }) => { await need(deps.account).signInWithCode(code); return buildStatus(deps) }),
    [CHANNELS.accountCode]: handler(CHANNELS.accountCode, () => need(deps.signInCodes).create()),
    [CHANNELS.accountCodeState]: handler(CHANNELS.accountCodeState, () => need(deps.signInCodes).state()),
    [CHANNELS.accountSignOut]: handler(CHANNELS.accountSignOut, async () => { await need(deps.account).signOut(); return buildStatus(deps) }),
    [CHANNELS.accountMergePlan]: handler(CHANNELS.accountMergePlan, () => need(deps.accountMerge).plan()),
    [CHANNELS.accountMerge]: handler(CHANNELS.accountMerge, async () => { need(deps.accountMerge).start(); return buildStatus(deps) }),
    [CHANNELS.accountBackup]: handler(CHANNELS.accountBackup, async ({ on }) => { need(deps.accountBackup).set(on); return buildStatus(deps) }),
    [CHANNELS.accountBackupNow]: handler(CHANNELS.accountBackupNow, async () => { await need(deps.accountBackup).sync(); return buildStatus(deps) }),
    [CHANNELS.accountBringBack]: handler(CHANNELS.accountBringBack, async () => { await bringBack(need(deps.accountBackup), need(deps.accountMerge)); return buildStatus(deps) }),
    [CHANNELS.backups]: handler(CHANNELS.backups, () => need(deps.upgradeBackups).list()),
    [CHANNELS.backupsRestore]: handler(CHANNELS.backupsRestore, ({ id }) => need(deps.upgradeBackups).restore(id)),
    [CHANNELS.backupsDelete]: handler(CHANNELS.backupsDelete, ({ id }) => need(deps.upgradeBackups).delete(id)),
    [CHANNELS.accountHost]: handler(CHANNELS.accountHost, () => need(deps.accountHost).read()),
    [CHANNELS.accountHostOpen]: handler(CHANNELS.accountHostOpen, ({ origin }) => need(deps.accountHost).open(origin)),
    [CHANNELS.accountHostClose]: handler(CHANNELS.accountHostClose, () => need(deps.accountHost).close()),
    [CHANNELS.accountHostPassword]: handler(CHANNELS.accountHostPassword, () => need(deps.accountHost).password()),
    [CHANNELS.imeAsset]: handler(CHANNELS.imeAsset, async ({ name }) => {
      if (deps.imeAssets === undefined) throw new Error("This build has no built-in input method assets.")
      return deps.imeAssets.read(name)
    }),
    [CHANNELS.botsAdd]: handler(CHANNELS.botsAdd, async (input) => "acp" in input ? deps.bots.addAcp({ name: input.name, ...input.acp }) : deps.bots.add(input)),
    [CHANNELS.botsRemove]: handler(CHANNELS.botsRemove, async ({ botId }) => {
      if (deps.servers?.has(botId)) await deps.servers.remove(botId)
      else if (deps.account?.engine(botId) !== undefined) await deps.account.signOut()
      else { deps.bots.remove(botId); deps.qcaPeerAccess?.removedBot(botId) }
      return null
    }),
    [CHANNELS.botsRevokeCollab]: handler(CHANNELS.botsRevokeCollab, async ({ botId }) => { deps.bots.revokeCollab(botId); return null }),
    [CHANNELS.botsTest]: handler(CHANNELS.botsTest, (target) => deps.bots.test(target)),
    [CHANNELS.agentExchanges]: handler(CHANNELS.agentExchanges, async ({ botId = LOCAL_VOXLOOM_ID, ...ref }) => {
      const keyHolder = () => botId === LOCAL_VOXLOOM_ID ? deps.keys : deps.servers?.engine(botId)?.keys
      if (!keyHolder()) return []
      const rows = await registry.call(botId, async backend => {
        const owner = keyHolder()
        if (!owner || !backend.agentExchanges || owner.current()?.account.accountId !== ref.ownerAccountId) return []
        const receipts = await backend.agentExchanges(ref)
        return keyHolder() === owner && owner.current()?.account.accountId === ref.ownerAccountId ? receipts : []
      })
      if (!Array.isArray(rows)) return []
      const words = (value: unknown, max: number) => typeof value === "string" && value !== "" ? value.slice(0, max) : null
      return rows.slice(0, 60).flatMap((row) => {
        if (row === null || typeof row !== "object" || typeof row.id !== "string" || row.id.length > 128 ||
          typeof row.peerRef !== "string" || row.peerRef.length > 256 ||
          (row.direction !== "incoming" && row.direction !== "outgoing") ||
          !Number.isFinite(row.firstAt) || !Number.isFinite(row.lastAt) || row.firstAt < 1 || row.lastAt < row.firstAt ||
          !Number.isSafeInteger(row.count) || row.count < 1) return []
        return [{ id: row.id, peerRef: row.peerRef, peerName: typeof row.peerName === "string" ? row.peerName.slice(0, 128) : null,
          direction: row.direction, conversationId: typeof row.conversationId === "string" && /^[A-Za-z0-9._-]{1,64}$/u.test(row.conversationId) ? row.conversationId : null,
          firstAt: row.firstAt, lastAt: row.lastAt, count: row.count, state: typeof row.state === "string" ? row.state.slice(0, 32) : "unknown",
          request: words(row.request, 4_096), result: words(row.result, 8_192), question: words(row.question, 4_096),
          childRunId: typeof row.childRunId === "string" && /^[A-Za-z0-9._-]{1,128}$/u.test(row.childRunId) ? row.childRunId : null }]
      })
    }),
    [CHANNELS.a2aImport]: handler(CHANNELS.a2aImport, async () => {
      const connection = readConnection(await deps.clipboard.readText())
      const result = await deps.bots.test(connection)
      if (!result.ok) throw new AgentApiError(result.code, result.message, 0)
      if (!result.keyVerified) throw new AgentApiError("not_granted", "The published Agent did not verify this key.", 0)
      return deps.bots.connectVerified(connection)
    }),
    [CHANNELS.a2aPublish]: handler(CHANNELS.a2aPublish, (ref) => a2aTransfer.startShare(ref)),
    [CHANNELS.cardsDetectClipboard]: handler(CHANNELS.cardsDetectClipboard, async () => {
      const text = (await deps.clipboard.readText()).trim()
      if (text === "") return { kind: "empty" as const }
      const compact = text.replace(/\s+/gu, "")
      if (compact.startsWith("vxa1_")) return { kind: "a2a" as const }
      if (compact.startsWith("vxc1_")) return { kind: "contact" as const }
      if (compact.startsWith("vxgi1_")) return { kind: "group" as const }
      if (compact.startsWith("fly.pm.v1.")) return { kind: "pm" as const }
      try {
        readConnection(text)
        return { kind: "a2a" as const }
      } catch {
        return { kind: "unknown" as const }
      }
    }),
    [CHANNELS.a2aShareRefresh]: handler(CHANNELS.a2aShareRefresh, async ({ handle, revision }) => a2aTransfer.refreshShare(handle, revision)),
    [CHANNELS.a2aShareCopy]: handler(CHANNELS.a2aShareCopy, ({ handle }) => a2aTransfer.copyShare(handle)),
    [CHANNELS.a2aShareSaveFile]: handler(CHANNELS.a2aShareSaveFile, ({ handle }) => a2aTransfer.saveShareFile(handle)),
    [CHANNELS.a2aShareCancel]: handler(CHANNELS.a2aShareCancel, async ({ handle }) => { a2aTransfer.cancelShare(handle); return null }),
    [CHANNELS.a2aImportPreview]: handler(CHANNELS.a2aImportPreview, (source) => a2aTransfer.previewImport(source)),
    [CHANNELS.a2aImportConfirm]: handler(CHANNELS.a2aImportConfirm, (input) => a2aTransfer.confirmImport(input)),
    [CHANNELS.a2aImportCancel]: handler(CHANNELS.a2aImportCancel, async ({ handle }) => { a2aTransfer.cancelImport(handle); return null }),
    [CHANNELS.a2aRefreshAgent]: handler(CHANNELS.a2aRefreshAgent, async ({ botId, ref }) => decorateAgent(botId, await a2aTransfer.refreshA2aAgent(botId, ref, ownAccountOf(botId)))),
    [CHANNELS.a2aRemoveAgent]: handler(CHANNELS.a2aRemoveAgent, ({ botId, ref }) => a2aTransfer.removeA2aAgent(botId, ref)),
    [CHANNELS.a2aInvitesList]: handler(CHANNELS.a2aInvitesList, ({ botId }) => a2aTransfer.listInvites(botId)),
    [CHANNELS.a2aInvitesUpdate]: handler(CHANNELS.a2aInvitesUpdate, ({ botId, tokenId, label, wakeOnInbound }) => a2aTransfer.updateInvite(botId, tokenId, { ...(label === undefined ? {} : { label }), ...(wakeOnInbound === undefined ? {} : { wakeOnInbound }) })),
    [CHANNELS.a2aInvitesRevoke]: handler(CHANNELS.a2aInvitesRevoke, ({ botId, tokenId }) => a2aTransfer.revokeInvite(botId, tokenId)),
    [CHANNELS.a2aInboxList]: handler(CHANNELS.a2aInboxList, ({ botId, agent, limit, after, caller }) => a2aTransfer.listInbox(botId, agent, { ...(limit === undefined ? {} : { limit }), ...(after === undefined ? {} : { after }), ...(caller === undefined ? {} : { caller }) })),
    [CHANNELS.a2aInboxGet]: handler(CHANNELS.a2aInboxGet, ({ botId, agent, taskId }) => a2aTransfer.getInboxExchange(botId, agent, taskId)),
    [CHANNELS.a2aInboundPolicyGet]: handler(CHANNELS.a2aInboundPolicyGet, ({ botId }) => a2aTransfer.getInboundPolicy(botId)),
    [CHANNELS.a2aInboundPolicySet]: handler(CHANNELS.a2aInboundPolicySet, ({ botId, defaultMode, agentId, mode }) => a2aTransfer.setInboundPolicy(botId, { ...(defaultMode === undefined ? {} : { defaultMode }), ...(agentId === undefined ? {} : { agentId, mode: mode ?? null }) })),
    [CHANNELS.a2aMigrateLegacy]: handler(CHANNELS.a2aMigrateLegacy, ({ botId }) => a2aTransfer.migrateLegacyBots(botId)),
    [CHANNELS.a2aGrantsList]: handler(CHANNELS.a2aGrantsList, ({ botId, agent }) => a2aGrants.list(botId, agent)),
    [CHANNELS.a2aGrantsSet]: handler(CHANNELS.a2aGrantsSet, ({ botId, agent, caller, grant }) => a2aGrants.set(botId, agent, caller, grant)),
    [CHANNELS.settingsGet]: handler(CHANNELS.settingsGet, async () => await withLiveRelay(deps.settings.view())),
    [CHANNELS.checkForUpdates]: handler(CHANNELS.checkForUpdates, async () => {
      if (!desktop.checkForUpdates) throw new AgentApiError("unsupported", "Shared-directory updates require the packaged Linux x64 app.", 0)
      await desktop.checkForUpdates()
      return null
    }),
    [CHANNELS.updatesStatus]: handler(CHANNELS.updatesStatus, async () => {
      if (!desktop.releaseUpdates) throw new AgentApiError("unsupported", "Release update checking is unavailable in this environment.", 0)
      return desktop.releaseUpdates.status()
    }),
    [CHANNELS.updatesCheck]: handler(CHANNELS.updatesCheck, async () => {
      if (!desktop.releaseUpdates) throw new AgentApiError("unsupported", "Release update checking is unavailable in this environment.", 0)
      return await desktop.releaseUpdates.check()
    }),
    [CHANNELS.updatesDownload]: handler(CHANNELS.updatesDownload, async () => {
      if (!desktop.releaseUpdates) throw new AgentApiError("unsupported", "Release update downloading is unavailable in this environment.", 0)
      return await desktop.releaseUpdates.download()
    }),
    [CHANNELS.updatesOpenPage]: handler(CHANNELS.updatesOpenPage, async () => {
      if (!desktop.releaseUpdates) throw new AgentApiError("unsupported", "Release page link is unavailable in this environment.", 0)
      desktop.releaseUpdates.openPage()
      return null
    }),
    [CHANNELS.settingsUpdate]: handler(CHANNELS.settingsUpdate, async (patch) => await withLiveRelay(await deps.settings.update(patch))),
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
      withChanges(botId, async (backend, reading) => (await backend.listChanges({ state: state ?? "pending", limit: 100 }).catch((error: unknown) => { throw goneIfMissing(error) })).map((change) => changeViewOf(change, reading)))),
    [CHANNELS.changesGet]: handler(CHANNELS.changesGet, ({ botId, changeId }) =>
      withChanges(botId, async (backend, reading) => changeViewOf(await backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) }), reading))),
    [CHANNELS.changesDecide]: handler(CHANNELS.changesDecide, ({ botId, changeId, decision, digest, where }) => withChanges(botId, async (backend, reading): Promise<ChangeActionOutcome> => {
      // approve_always (design D5): the scope must be one the server marked eligible on the Change as it stands now, checked before anything is decided.
      let scope: StandingScopeView | null = null
      if (decision === "approve_always") {
        const raw = await backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) })
        scope = standingViewOf(raw as unknown as Record<string, unknown>, changeAgentOf(raw)).standingScope ?? null
        // A moved digest falls through: decideChange answers confirmation_mismatch and the card shows what the Change is now.
        if (scope === null && raw.digest === digest) throw new AgentApiError("invalid_request", "This kind of Change cannot be approved for always; approve or reject this one.", 0)
      }
      try {
        // A proposal to create an Agent on a named machine (`agentPlacement`): "there" creates it on that machine first; otherwise, when it
        // resolves to this machine (or the owner chose "Create here instead"), the decision says `placement: "here"`. Anything else is not overridden.
        let override: "here" | undefined
        if (decision === "approve" && reading.placementOf !== undefined) {
          const raw = await backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) })
          if (typeof raw.placement === "string") {
            if (where === "there") return await placeFromChange(backend, raw, digest, reading)
            if (where === "here" || reading.placementOf(raw.placement)?.target === "here") override = "here"
          } else if (where === "there") throw new AgentApiError("invalid_request", "This Change does not name a machine; approve it to apply it.", 0)
        } else if (where === "there") throw new AgentApiError("unsupported", "This VoxLoom cannot place Agents on other machines (it needs a newer version; voxloom update).", 0)
        const decided = await backend.decideChange(changeId, { decision: decision === "approve_always" ? "approve" : decision, digest, ...(override === undefined ? {} : { placement: override }) })
        const change = changeViewOf(decided, reading)
        await endSetupAfter(botId, decided, change, reading)
        if (decision !== "approve_always" || scope === null) return { status: "done", change }
        return { status: "done", change, standing: await createStanding(botId, scope) }
      } catch (error) {
        // The Change was re-frozen since the card was drawn (or the Agent moved): show what it is now and let the user decide again.
        const reason = moved(error)
        if (reason !== null) return await refreshed(backend, changeId, reason, reading)
        if (error instanceof AgentApiError && error.code === "placement_elsewhere") throw new AgentApiError("placement_elsewhere", PLACEMENT_ELSEWHERE_MESSAGE, 409)
        throw goneIfMissing(error)
      }
    })),
    [CHANNELS.changesUndo]: handler(CHANNELS.changesUndo, ({ botId, changeId }) => withChanges(botId, async (backend, reading): Promise<ChangeActionOutcome> => {
      try { return { status: "done", change: changeViewOf((await backend.undoChange(changeId)).change, reading) } } catch (error) {
        const reason = moved(error)
        if (reason !== null) return await refreshed(backend, changeId, reason, reading)
        throw goneIfMissing(error)
      }
    })),
    [CHANNELS.standingList]: handler(CHANNELS.standingList, ({ botId }) => standingOutcome(botId, () => listStanding(botId))),
    [CHANNELS.standingRevoke]: handler(CHANNELS.standingRevoke, ({ botId, approvalId }) => standingOutcome(botId, async () => {
      await invokeStanding(botId, REVOKE_STANDING_TOOL, { approvalId })
      return await listStanding(botId)
    })),
    [CHANNELS.standingSetTtl]: handler(CHANNELS.standingSetTtl, ({ botId, approvalId, ttlSeconds }) => standingOutcome(botId, async () => {
      // The scope comes from the server's own row, never from the page: the page names only the approval and the ttl.
      const row = standingRowsOf(await invokeStanding(botId, LIST_STANDING_TOOL, {}))?.find((entry) => entry.approvalId === approvalId)
      if (row === undefined) throw new AgentApiError("not_found", "VoxLoom no longer lists this standing approval; refresh the list.", 404)
      // A revoked grant is history: editing its expiry must never mint a fresh always-allow rule.
      if (row.revokedAt !== null) throw new AgentApiError("revoked", "This standing approval was revoked; it cannot be re-enabled by an expiry edit.", 409)
      await invokeStanding(botId, SET_STANDING_TOOL, { ownerAccountId: row.ownerAccountId, agentId: row.agentId, toolClass: row.toolClass, ttlSeconds })
      return await listStanding(botId)
    })),
    [CHANNELS.agentsCreate]: handler(CHANNELS.agentsCreate, async ({ botId, ...input }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CREATE, 0)
      // A chosen model must be one the server lists right now: a stale or made-up id is refused before anything is created.
      const model = input.model === undefined ? undefined : await catalog.check(botId, input.model)
      const effort = input.thinkingEffort === undefined ? undefined : await catalog.checkEffort(botId, model, input.thinkingEffort)
      return creation.create({ botId, ...input, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { thinkingEffort: effort }) })
    }),
    [CHANNELS.agentsDelete]: handler(CHANNELS.agentsDelete, async ({ botId, ref }) => {
      const bot = registry.get(botId)
      if (bot?.kind === "acp") {
        deps.bots.remove(botId)
        return null
      }
      if (isA2a(botId)) throw new AgentApiError("unsupported", "Remove an added A2A bot from Network or the agent menu.", 0)
      await creation.delete({ botId, ref })
      deps.store.update((raw) => {
        const current = deps.store.read()
        const key = agentIconKey(botId, ref)
        raw.agentIcons = Object.fromEntries(Object.entries(current.agentIcons).filter(([entryKey]) => entryKey !== key))
        const quick = current.quickAsk
        const conversations = Object.fromEntries(Object.entries(quick.conversations).filter(([entryKey]) => entryKey !== key))
        raw.quickAsk = {
          selection: quick.selection?.botId === botId && quick.selection.agentRef === ref ? null : quick.selection,
          conversations,
        }
      })
      return null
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
    [CHANNELS.marketplaceSearch]: handler(CHANNELS.marketplaceSearch, (input, { surface }) => {
      if (surface === "qca" && !("qcaBotId" in input.target)) throw new AgentApiError("forbidden", "Select a Bot in Qoder Cloud Agents.", 403)
      return requireMarketplace().search(input)
    }),
    [CHANNELS.marketplaceApply]: handler(CHANNELS.marketplaceApply, (input, { surface }) => {
      if (surface === "qca" && !("qcaBotId" in input.target)) throw new AgentApiError("forbidden", "Select a Bot in Qoder Cloud Agents.", 403)
      return requireMarketplace().apply(input)
    }),
    [CHANNELS.skillsList]: handler(CHANNELS.skillsList, async ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_CREATE, 0)
      return await creation.listSkills(botId)
    }),
    [CHANNELS.skillsInspect]: handler(CHANNELS.skillsInspect, ({ botId, name }) => extensions.inspectLibrarySkill(botId, name)),
    [CHANNELS.skillsAgentList]: handler(CHANNELS.skillsAgentList, ({ botId, agent }) => extensions.listAgentSkills(botId, agent)),
    [CHANNELS.skillsInstall]: handler(CHANNELS.skillsInstall, (input) => extensions.installSkill(input)),
    [CHANNELS.skillsPickLocal]: handler(CHANNELS.skillsPickLocal, ({ botId, target, force }) => extensions.pickLocalSkillFolder(botId, target, force === true)),
    [CHANNELS.skillsUpdate]: handler(CHANNELS.skillsUpdate, ({ botId, name }) => extensions.updateLibrarySkill(botId, name)),
    [CHANNELS.skillsRemove]: handler(CHANNELS.skillsRemove, async ({ botId, name }) => { await extensions.removeLibrarySkill(botId, name); return null }),
    [CHANNELS.skillsDetach]: handler(CHANNELS.skillsDetach, async ({ botId, ref, skills }) => { await extensions.detachAgentSkills(botId, ref, skills); return null }),
    [CHANNELS.skillsRemoveFromAgent]: handler(CHANNELS.skillsRemoveFromAgent, async ({ botId, ref, name }) => { await extensions.removeAgentSkill(botId, ref, name); return null }),
    [CHANNELS.skillsSourceHosts]: handler(CHANNELS.skillsSourceHosts, ({ botId }) => extensions.listSkillSourceHosts(botId)),
    [CHANNELS.skillsSetSourceHosts]: handler(CHANNELS.skillsSetSourceHosts, ({ botId, hosts }) => extensions.setSkillSourceHosts(botId, hosts)),
    [CHANNELS.mcpList]: handler(CHANNELS.mcpList, ({ botId }) => extensions.listMcpServers(botId)),
    [CHANNELS.mcpTest]: handler(CHANNELS.mcpTest, ({ botId, serverId }) => extensions.testMcpServer(botId, serverId)),
    [CHANNELS.mcpAdd]: handler(CHANNELS.mcpAdd, (input) => extensions.addMcpServer(input)),
    [CHANNELS.mcpUpdate]: handler(CHANNELS.mcpUpdate, (input) => extensions.updateMcpServer(input)),
    [CHANNELS.mcpRotateCredentials]: handler(CHANNELS.mcpRotateCredentials, ({ botId, serverId }) => extensions.rotateMcpCredentials(botId, serverId)),
    [CHANNELS.mcpRemove]: handler(CHANNELS.mcpRemove, async ({ botId, serverId }) => { await extensions.removeMcpServer(botId, serverId); return null }),
    [CHANNELS.mcpSetMounts]: handler(CHANNELS.mcpSetMounts, ({ botId, serverId, agentRefs }) => extensions.setMcpAgentMounts(botId, serverId, agentRefs)),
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
    [CHANNELS.modelsList]: handler(CHANNELS.modelsList, async ({ botId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      const listed = await catalog.list(botId)
      if (listed.status === "listed" && listed.models.some((model) => model.isDefault)) {
        sidecarFor(botId).noteModelAdded?.()
      }
      return listed
    }),
    [CHANNELS.modelsSetDefault]: handler(CHANNELS.modelsSetDefault, async ({ botId, modelId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      const result = await setDefaultModel(registry, catalog, { botId, modelId })
      sidecarFor(botId).noteModelAdded?.()
      return result
    }),
    [CHANNELS.providersList]: handler(CHANNELS.providersList, ({ botId }) => listProviders(registry, botId)),
    [CHANNELS.providersDiscover]: handler(CHANNELS.providersDiscover, ({ botId, providerId }) => discoverStoredProvider(registry, botId, providerId)),
    [CHANNELS.providersUpdate]: handler(CHANNELS.providersUpdate, (input) => updateProvider(registry, deps.models, input)),
    [CHANNELS.providersRotateKey]: handler(CHANNELS.providersRotateKey, ({ botId, providerId, revision }) => rotateProviderKey(registry, deps.secure, botId, providerId, revision)),
    [CHANNELS.providersRemove]: handler(CHANNELS.providersRemove, ({ botId, providerId, revision }) => removeProvider(registry, deps.models, botId, providerId, revision)),
    [CHANNELS.voiceList]: handler(CHANNELS.voiceList, async () => needVoice().list()),
    [CHANNELS.voiceSave]: handler(CHANNELS.voiceSave, async (input) => needVoice().save(input)),
    [CHANNELS.voiceKey]: handler(CHANNELS.voiceKey, async ({ id }) => needVoice().rotateKey(id)),
    [CHANNELS.voiceRemove]: handler(CHANNELS.voiceRemove, async ({ id }) => needVoice().remove(id)),
    [CHANNELS.voiceDefault]: handler(CHANNELS.voiceDefault, async (current) => needVoice().setDefault(current)),
    [CHANNELS.voiceRefreshModels]: handler(CHANNELS.voiceRefreshModels, ({ id }) => needVoice().refreshModels(id)),
    [CHANNELS.voiceStart]: handler(CHANNELS.voiceStart, (input, { sink }) => needVoice().start(sink, { send: (event) => sink.send(EVENT_VOICE, event as never) }, input)),
    [CHANNELS.voiceAudio]: handler(CHANNELS.voiceAudio, async ({ callId, pcm }, { sink }) => { needVoice().audio(sink, callId, pcm); return null }),
    [CHANNELS.voicePlayed]: handler(CHANNELS.voicePlayed, async ({ callId, itemId, ms }, { sink }) => { needVoice().played(sink, callId, itemId, ms); return null }),
    [CHANNELS.voiceAnswer]: handler(CHANNELS.voiceAnswer, async ({ callId, askId, text }, { sink }) => { needVoice().answer(sink, callId, askId, text); return null }),
    [CHANNELS.voiceStop]: handler(CHANNELS.voiceStop, async ({ callId }, { sink }) => { needVoice().stop(sink, callId); return null }),
    [CHANNELS.imagegenList]: handler(CHANNELS.imagegenList, ({ botId }) => listImagegenProviders(registry, botId)),
    [CHANNELS.imagegenAdd]: handler(CHANNELS.imagegenAdd, (input) => addImagegenProvider(registry, deps.secure, input)),
    [CHANNELS.imagegenUpdate]: handler(CHANNELS.imagegenUpdate, (input) => updateImagegenProvider(registry, input)),
    [CHANNELS.imagegenRotateKey]: handler(CHANNELS.imagegenRotateKey, ({ botId, providerId, revision }) => rotateImagegenProviderKey(registry, deps.secure, botId, providerId, revision)),
    [CHANNELS.imagegenRemove]: handler(CHANNELS.imagegenRemove, ({ botId, providerId, revision }) => removeImagegenProvider(registry, botId, providerId, revision)),
    [CHANNELS.imagegenSetDefault]: handler(CHANNELS.imagegenSetDefault, ({ botId, providerId, model }) => setDefaultImagegen(registry, botId, providerId, model)),
    [CHANNELS.schedulesList]: handler(CHANNELS.schedulesList, async ({ botId, agentId }) => {
      if (isA2a(botId)) return { status: "unsupported", reason: "Routines are only available for VoxLoom bots." }
      try {
        return await registry.call(botId, async (backend) => {
          const meta = await backend.meta()
          if (!supportsSchedules(meta) || backend.schedules === undefined) {
            return { status: "unsupported", reason: "Routine listing needs a newer VoxLoom (voxloom update)." }
          }
          const list = await backend.schedules(agentId === undefined ? undefined : { agentId })
          return { status: "ok", schedules: list.map(toScheduleView), canManage: meta.capabilities.scheduleManagement === true && backend.schedule !== undefined }
        })
      } catch (error) {
        if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
          return { status: "unsupported", reason: error.message }
        }
        throw error
      }
    }),
    [CHANNELS.dingTalkRobots]: handler(CHANNELS.dingTalkRobots, async ({ botId }) => await registry.call(botId, async (backend) => {
      if (backend.dingTalkRobots === undefined) throw new AgentApiError("unsupported", NO_DINGTALK_ROBOTS, 0)
      return (await backend.dingTalkRobots()).map(toRobotView)
    })),
    [CHANNELS.dingTalkRobotChat]: handler(CHANNELS.dingTalkRobotChat, async ({ botId, conversation }) => await registry.call(botId, async (backend) => {
      if (backend.dingTalkRobotChat === undefined) throw new AgentApiError("unsupported", NO_DINGTALK_ROBOTS, 0)
      return toRobotChatDetail(await backend.dingTalkRobotChat(conversation))
    })),
    [CHANNELS.dingTalkRobotChatClear]: handler(CHANNELS.dingTalkRobotChatClear, async ({ botId, conversation }) => await registry.call(botId, async (backend) => {
      if (backend.clearDingTalkRobotChat === undefined) throw new AgentApiError("unsupported", NO_DINGTALK_ROBOTS, 0)
      return toRobotChatDetail(await backend.clearDingTalkRobotChat(conversation))
    })),
    [CHANNELS.dingTalkDuties]: handler(CHANNELS.dingTalkDuties, input => manageDingTalkDuty(registry, input,
      () => (input.botId === LOCAL_VOXLOOM_ID ? deps.keys : deps.servers?.engine(input.botId)?.keys)?.current()?.account.accountId ?? null)),
    [CHANNELS.twinDraftsList]: handler(CHANNELS.twinDraftsList, async ({ botId, status }) => {
      if (isA2a(botId)) return { status: "unsupported", reason: "数字分身待审批回复仅在 VoxLoom 引擎上可用。" }
      try {
        return await registry.call(botId, async (backend) => {
          const meta = await backend.meta()
          if (!supportsTwinDrafts(meta) || backend.listTwinDrafts === undefined) {
            return { status: "unsupported", reason: "当前 VoxLoom 版本尚不支持在 Flybots 内直接审批数字分身回复，请升级引擎。" }
          }
          const state = backend.listTwinState !== undefined
            ? await backend.listTwinState(status === undefined ? undefined : { status })
            : { drafts: await backend.listTwinDrafts(status === undefined ? undefined : { status }), active: [] }
          return {
            status: "ok",
            drafts: state.drafts.map(row => ({
              id: row.id, kind: row.kind, taskId: row.taskId, twinId: row.twinId, twinName: row.twinName,
              agentId: row.agentId, agentName: row.agentName, groupId: row.groupId, groupName: row.groupName,
              text: row.text, digest: row.digest, revision: row.revision, status: row.status,
              createdAt: row.createdAt, updatedAt: row.updatedAt, expiresAt: row.expiresAt,
            })),
            active: state.active.map(row => ({
              taskId: row.taskId, twinId: row.twinId, twinName: row.twinName,
              agentId: row.agentId, agentName: row.agentName, groupId: row.groupId, groupName: row.groupName,
              replyMode: row.replyMode, stage: row.stage, startedAt: row.startedAt,
            })),
          }
        })
      } catch (error) {
        if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.code === "unavailable" || error.status === 403)) {
          return { status: "unsupported", reason: error.message }
        }
        throw error
      }
    }),
    [CHANNELS.twinDraftsDecide]: handler(CHANNELS.twinDraftsDecide, ({ botId, draftId, revision, digest, decision, text }) => registry.call(botId, async (backend) => {
      if (isA2a(botId) || backend.decideTwinDraft === undefined || !supportsTwinDrafts(await backend.meta())) {
        throw new AgentApiError("unsupported", "当前 VoxLoom 版本不支持在 Flybots 内审批数字分身回复。", 0)
      }
      const row = await backend.decideTwinDraft(draftId, { revision, digest, decision, ...(text === undefined ? {} : { text }) })
      return {
        id: row.id, kind: row.kind, taskId: row.taskId, twinId: row.twinId, twinName: row.twinName,
        agentId: row.agentId, agentName: row.agentName, groupId: row.groupId, groupName: row.groupName,
        text: row.text, digest: row.digest, revision: row.revision, status: row.status,
        createdAt: row.createdAt, updatedAt: row.updatedAt, expiresAt: row.expiresAt,
      }
    })),
    [CHANNELS.schedule]: handler(CHANNELS.schedule, ({ botId, ...command }) => registry.call(botId, async (backend) => {
      if (isA2a(botId) || backend.schedule === undefined || (await backend.meta()).capabilities.scheduleManagement !== true) {
        throw new AgentApiError("unsupported", "Schedule management requires a newer VoxLoom engine.", 0)
      }
      const agent = (await backend.agents()).find((row) => row.agentId === command.agentId)
      if (agent === undefined) throw new AgentApiError("not_found", "Agent not found.", 404)
      const result = await backend.schedule(command.operation === "create" ? { ...command, ownerAccountId: agent.ownerAccountId } : command)
      return result === null ? null : { ...toScheduleView(result), message: result.message, schedule: result.schedule }
    })),
    [CHANNELS.watchesList]: handler(CHANNELS.watchesList, async ({ botId, agentId, status }) => {
      if (isA2a(botId)) return { status: "unsupported", reason: "Background watches are only available for VoxLoom bots." }
      try {
        return await registry.call(botId, async (backend) => {
          const meta = await backend.meta()
          if (!supportsWatches(meta) || backend.listWatches === undefined) {
            return { status: "unsupported", reason: "Background watches need a newer VoxLoom (voxloom update)." }
          }
          const rows = await backend.listWatches({
            ...(agentId === undefined ? {} : { agentId }),
            ...(status === undefined ? {} : { status }),
          })
          return { status: "ok", watches: rows.map(toWatchView) }
        })
      } catch (error) {
        if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
          return { status: "unsupported", reason: error.message }
        }
        throw error
      }
    }),
    [CHANNELS.watchesCheck]: handler(CHANNELS.watchesCheck, ({ botId, watchId }) => registry.call(botId, async (backend) => {
      if (isA2a(botId) || backend.checkWatch === undefined || !supportsWatches(await backend.meta())) {
        throw new AgentApiError("unsupported", "Background watches require a newer VoxLoom engine.", 0)
      }
      return toWatchView(await backend.checkWatch(watchId))
    })),
    [CHANNELS.watchesCancel]: handler(CHANNELS.watchesCancel, ({ botId, watchId }) => registry.call(botId, async (backend) => {
      if (isA2a(botId) || backend.cancelWatch === undefined || !supportsWatches(await backend.meta())) {
        throw new AgentApiError("unsupported", "Background watches require a newer VoxLoom engine.", 0)
      }
      return toWatchView(await backend.cancelWatch(watchId))
    })),
    [CHANNELS.mcpOAuthStart]: handler(CHANNELS.mcpOAuthStart, async ({ botId, serverId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", "MCP OAuth is only available for VoxLoom bots.", 0)
      const started = await registry.call(botId, async (backend) => {
        const meta = await backend.meta()
        if (!supportsMcpOAuth(meta) || backend.startMcpOAuth === undefined) {
          throw new AgentApiError("unsupported", "MCP OAuth needs a newer VoxLoom (voxloom update).", 0)
        }
        return await backend.startMcpOAuth(serverId)
      })
      const safeUrl = validateExternalOAuthUrl(started.authorizationUrl)
      await deps.openExternal(safeUrl)
      return { serverId: started.serverId || serverId, status: "pending" as const, expiresAt: typeof started.expiresAt === "number" && Number.isFinite(started.expiresAt) ? started.expiresAt : 0 }
    }),
    [CHANNELS.mcpOAuthStatus]: handler(CHANNELS.mcpOAuthStatus, async ({ botId, serverId }) => {
      if (isA2a(botId)) return { status: "unsupported", reason: "MCP OAuth is only available for VoxLoom bots." }
      try {
        return await registry.call(botId, async (backend) => {
          const meta = await backend.meta()
          if (!supportsMcpOAuth(meta) || backend.mcpOAuthStatus === undefined) {
            return { status: "unsupported", reason: "MCP OAuth needs a newer VoxLoom (voxloom update)." }
          }
          return { status: "ok", oauth: toMcpOAuthStatusView(await backend.mcpOAuthStatus(serverId)) }
        })
      } catch (error) {
        if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
          return { status: "unsupported", reason: error.message }
        }
        throw error
      }
    }),
    // A pending Change with fields is opened in the secure window: the main process reads it from the server (the page names only its id).
    [CHANNELS.secureOpen]: handler(CHANNELS.secureOpen, async ({ botId, changeId }) => {
      if (isA2a(botId)) throw new AgentApiError("unsupported", NO_MODELS, 0)
      const features = await registry.features(botId, { fresh: true })
      if (!features.changes || !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_FIELDS, 0)
      const change = await withChanges(botId, (backend) => backend.getChange(changeId).catch((error: unknown) => { throw goneIfMissing(error) }))
      const kind = change.tool === ADD_MODEL_TOOL || change.tool === CONNECT_T_ONE_TOOL || change.tool === ROTATE_PROVIDER_KEY_TOOL ? "add_model" : "other"
      return deps.secure.open(botId, change, kind, { legacyLabels: false })
    }),
    [CHANNELS.secureRequest]: handler(CHANNELS.secureRequest, async () => deps.secure.view()),
    [CHANNELS.secureSubmit]: handler(CHANNELS.secureSubmit, ({ requestId, values }) => deps.secure.submit(requestId, values)),
    [CHANNELS.secureCancel]: handler(CHANNELS.secureCancel, async ({ requestId }) => { deps.secure.cancel(requestId); return null }),
    // The file is chosen and read here; the page is told its name and size.
    [CHANNELS.secureChooseFile]: handler(CHANNELS.secureChooseFile, ({ requestId, field }) => deps.secure.chooseFile(requestId, field)),
    [CHANNELS.secureClearFile]: handler(CHANNELS.secureClearFile, async ({ requestId, field }) => { deps.secure.clearFile(requestId, field); return null }),
    // ---- group chat (chat window only). Every answer is projected in groups.ts; the live events go to this window's sink on EVENT_GROUP.
    [CHANNELS.groupsList]: handler(CHANNELS.groupsList, () => groups().list()),
    [CHANNELS.groupsGet]: handler(CHANNELS.groupsGet, ({ botId, groupId }) => groups().get(botId, groupId)),
    [CHANNELS.groupsCreate]: handler(CHANNELS.groupsCreate, ({ botId, ...input }) => groups().create(botId, input)),
    [CHANNELS.groupsUpdate]: handler(CHANNELS.groupsUpdate, ({ botId, groupId, ...patch }) => groups().update(botId, groupId, patch)),
    [CHANNELS.groupsDelete]: handler(CHANNELS.groupsDelete, async ({ botId, groupId }) => { await groups().delete(botId, groupId); return null }),
    [CHANNELS.groupsMembersAdd]: handler(CHANNELS.groupsMembersAdd, ({ botId, groupId, agents }) => groups().addAgents(botId, groupId, agents)),
    [CHANNELS.groupsMembersRemove]: handler(CHANNELS.groupsMembersRemove, ({ botId, groupId, agent }) => groups().removeAgent(botId, groupId, agent)),
    [CHANNELS.groupsPost]: handler(CHANNELS.groupsPost, async ({ botId, groupId, eventId, text, mentions, replyTo, attachments }, { sink }) => {
      // The staged files are made ready (hashed, thumbnailed, uploaded to the engine the post goes through) here; the page only named their handles.
      const files = attachments === undefined ? null : await attach().prepareGroup(sink, { botId, groupId, handles: attachments })
      try {
        const posted = await groups().post(botId, groupId, { eventId, text, mentions: mentions ?? [], ...(replyTo === undefined ? {} : { replyTo }), ...(files === null ? {} : { attachments: files.attachments }) }, sink)
        files?.consume()
        return posted
      } catch (error) { throw files === null ? error : attach().wordRefusal(error) }
    }),
    [CHANNELS.groupsHistory]: handler(CHANNELS.groupsHistory, ({ botId, groupId, ...page }, { sink }) => groups().history(botId, groupId, page, sink)),
    [CHANNELS.groupsRead]: handler(CHANNELS.groupsRead, ({ botId, groupId, seq }) => groups().read(botId, groupId, seq)),
    [CHANNELS.groupsOpen]: handler(CHANNELS.groupsOpen, async ({ botId, groupId, after }, { sink }) => { await groups().openGroup(botId, groupId, groupSinkOf(sink), after); return null }),
    [CHANNELS.groupsClose]: handler(CHANNELS.groupsClose, async ({ botId, groupId }, { sink }) => { groups().closeGroup(botId, groupId, groupSinkOf(sink)); return null }),
    // The Qoder Cloud Agents of this Flybots that can be added to a group on this computer's VoxLoom (and why one cannot).
    [CHANNELS.groupsQcaTargets]: handler(CHANNELS.groupsQcaTargets, async () => deps.qcaTargets?.() ?? []),
    // A turn parked for its owner: the page names the wait; main maps it to the run (the run id never crosses) and checks it still waits.
    // Machines and links (phase G2): the machines a group can live on and how each is linked; moving the home; taking it over (the native
    // confirmation is shown by the group links service, never by the page); taking back a post that waits for the home.
    [CHANNELS.groupsLinks]: handler(CHANNELS.groupsLinks, async () => { const links = groups().links; if (!links.settled()) void links.sync().catch(() => undefined); return await links.view() }),
    [CHANNELS.groupsMove]: handler(CHANNELS.groupsMove, ({ groupId, to }) => groups().move(groupId, to)),
    [CHANNELS.groupsTakeover]: handler(CHANNELS.groupsTakeover, ({ groupId, to }) => groups().takeover(groupId, to)),
    [CHANNELS.groupsWithdraw]: handler(CHANNELS.groupsWithdraw, ({ botId, groupId, eventId }) => groups().withdraw(botId, groupId, eventId)),
    // Stop: any member ends what runs in the group; routed like a post (main/groups.ts `stop`).
    [CHANNELS.groupsStop]: handler(CHANNELS.groupsStop, ({ botId, groupId }) => groups().stopConversation(botId, groupId)),
    // Groups with other people (phase G5). The invitation code stays in the people service: the page names a handle, main copies.
    [CHANNELS.teamsList]: handler(CHANNELS.teamsList, () => need(deps.teams).list()),
    [CHANNELS.teamsCreate]: handler(CHANNELS.teamsCreate, ({ botId, ...input }) => need(deps.teams).create(botId, input)),
    [CHANNELS.teamsLeave]: handler(CHANNELS.teamsLeave, ({ botId, teamId }) => need(deps.teams).leave(botId, teamId)),
    [CHANNELS.teamsCode]: handler(CHANNELS.teamsCode, ({ botId, teamId }) => need(deps.teams).code(botId, teamId)),
    [CHANNELS.teamsCodeCopy]: handler(CHANNELS.teamsCodeCopy, ({ botId, teamId, reset }) => need(deps.teams).copyCode(botId, teamId, reset)),
    [CHANNELS.teamsCodeRevoke]: handler(CHANNELS.teamsCodeRevoke, ({ botId, teamId }) => need(deps.teams).revokeCode(botId, teamId)),
    [CHANNELS.teamsRead]: handler(CHANNELS.teamsRead, () => need(deps.teams).read()),
    [CHANNELS.teamsDiscard]: handler(CHANNELS.teamsDiscard, async ({ handle }) => need(deps.teams).discard(handle)),
    [CHANNELS.teamsJoin]: handler(CHANNELS.teamsJoin, ({ handle }) => need(deps.teams).join(handle)),
    [CHANNELS.teamsSignIn]: handler(CHANNELS.teamsSignIn, ({ handle, ...input }) => need(deps.teams).signIn(handle, input)),
    [CHANNELS.teamsDisconnect]: handler(CHANNELS.teamsDisconnect, () => need(deps.teams).disconnect()),
    [CHANNELS.teamsMemberRemove]: handler(CHANNELS.teamsMemberRemove, ({ botId, teamId, accountId }) => need(deps.teams).removeMember(botId, teamId, accountId)),
    [CHANNELS.teamsRole]: handler(CHANNELS.teamsRole, ({ botId, teamId, accountId, role }) => need(deps.teams).setRole(botId, teamId, accountId, role)),
    [CHANNELS.teamsBotOpen]: handler(CHANNELS.teamsBotOpen, ({ botId, teamId, agentId, dailyRuns }) => need(deps.teams).openBot(botId, teamId, agentId, dailyRuns)),
    [CHANNELS.teamsBotClose]: handler(CHANNELS.teamsBotClose, ({ botId, teamId, agent }) => need(deps.teams).closeBot(botId, teamId, agent)),
    [CHANNELS.teamsBotAsk]: handler(CHANNELS.teamsBotAsk, ({ botId, teamId, agent, ...input }) => need(deps.teams).askBot(botId, teamId, agent, input)),
    [CHANNELS.friendsList]: handler(CHANNELS.friendsList, () => need(deps.friends).list()),
    [CHANNELS.friendsAddressCopy]: handler(CHANNELS.friendsAddressCopy, ({ botId }) => need(deps.friends).copyAddress(botId)),
    [CHANNELS.friendsAsk]: handler(CHANNELS.friendsAsk, ({ botId, ...input }) => need(deps.friends).ask(botId, input)),
    [CHANNELS.friendsAccept]: handler(CHANNELS.friendsAccept, ({ botId, requestId }) => need(deps.friends).accept(botId, requestId)),
    [CHANNELS.friendsRemove]: handler(CHANNELS.friendsRemove, ({ botId, requestId }) => need(deps.friends).remove(botId, requestId)),
    [CHANNELS.friendsBlock]: handler(CHANNELS.friendsBlock, ({ botId, username, on }) => need(deps.friends).block(botId, username, on)),
    [CHANNELS.contactsList]: handler(CHANNELS.contactsList, () => contacts().list()),
    [CHANNELS.contactsSync]: handler(CHANNELS.contactsSync, () => contacts().sync()),
    [CHANNELS.contactsAccept]: handler(CHANNELS.contactsAccept, ({ contactId }) => contacts().accept(contactId)),
    [CHANNELS.contactsDecline]: handler(CHANNELS.contactsDecline, ({ contactId }) => contacts().decline(contactId)),
    [CHANNELS.contactsRemove]: handler(CHANNELS.contactsRemove, ({ contactId }) => contacts().remove(contactId)),
    [CHANNELS.contactsCardCreate]: handler(CHANNELS.contactsCardCreate, (input) => contacts().createCard(input)),
    [CHANNELS.contactsCardCopy]: handler(CHANNELS.contactsCardCopy, ({ handle }) => contacts().copyCard(handle)),
    [CHANNELS.contactsCardDiscard]: handler(CHANNELS.contactsCardDiscard, async ({ handle }) => contacts().discard(handle)),
    [CHANNELS.contactsCards]: handler(CHANNELS.contactsCards, () => contacts().cards()),
    [CHANNELS.contactsCardRevoke]: handler(CHANNELS.contactsCardRevoke, ({ inviteId }) => contacts().revokeCard(inviteId)),
    [CHANNELS.contactsPreview]: handler(CHANNELS.contactsPreview, ({ source }) => contacts().preview(source)),
    [CHANNELS.contactsRequest]: handler(CHANNELS.contactsRequest, ({ address, note }) => contacts().request(address, note)),
    [CHANNELS.contactsConnect]: handler(CHANNELS.contactsConnect, ({ handle, allowPrivate }) => contacts().connect(handle, { allowPrivate })),
    [CHANNELS.contactsOpenChat]: handler(CHANNELS.contactsOpenChat, ({ contactId }) => contacts().openChat(contactId)),
    [CHANNELS.contactsGrantsGet]: handler(CHANNELS.contactsGrantsGet, ({ contactId }) => contacts().grants(contactId)),
    [CHANNELS.contactsGrantsSet]: handler(CHANNELS.contactsGrantsSet, ({ contactId, ...input }) => contacts().setGrants(contactId, input)),
    [CHANNELS.contactsPeerAgents]: handler(CHANNELS.contactsPeerAgents, ({ contactId }) => contacts().peerAgents(contactId)),
    [CHANNELS.contactsPeerAsk]: handler(CHANNELS.contactsPeerAsk, ({ contactId, agentId, message, conversationId }) => contacts().askPeerAgent(contactId, agentId, { message, ...(conversationId === undefined ? {} : { conversationId }) })),
    [CHANNELS.contactsGroupInvite]: handler(CHANNELS.contactsGroupInvite, ({ contactId, groupId, note, expiresInDays }) => contacts().inviteToGroup(contactId, { groupId, ...(note === undefined ? {} : { note }), ...(expiresInDays === undefined ? {} : { expiresInDays }) })),
    [CHANNELS.contactsGroupInvites]: handler(CHANNELS.contactsGroupInvites, () => contacts().groupInvites()),
    [CHANNELS.contactsGroupInviteAccept]: handler(CHANNELS.contactsGroupInviteAccept, ({ inviteId, agents, asHumanOnly }) => contacts().acceptGroupInvite(inviteId, { agents, asHumanOnly })),
    [CHANNELS.contactsGroupInviteDecline]: handler(CHANNELS.contactsGroupInviteDecline, ({ inviteId }) => contacts().declineGroupInvite(inviteId)),
    [CHANNELS.groupsInvite]: handler(CHANNELS.groupsInvite, ({ botId, groupId, ...input }) => people().invite(botId, groupId, input)),
    [CHANNELS.groupsInviteCopy]: handler(CHANNELS.groupsInviteCopy, ({ handle }) => people().copyInvite(handle)),
    [CHANNELS.groupsInviteDiscard]: handler(CHANNELS.groupsInviteDiscard, async ({ handle }) => people().discard(handle)),
    [CHANNELS.groupsInvitations]: handler(CHANNELS.groupsInvitations, ({ botId, groupId }) => people().invitations(botId, groupId)),
    [CHANNELS.groupsInvitationRevoke]: handler(CHANNELS.groupsInvitationRevoke, ({ botId, groupId, invitationId }) => people().revoke(botId, groupId, invitationId)),
    [CHANNELS.groupsJoinPreview]: handler(CHANNELS.groupsJoinPreview, ({ source, ...options }) => people().preview(source, options)),
    [CHANNELS.groupsJoinAccept]: handler(CHANNELS.groupsJoinAccept, ({ handle, ...input }) => people().accept(handle, input)),
    [CHANNELS.groupsJoinDecline]: handler(CHANNELS.groupsJoinDecline, ({ handle }) => people().decline(handle)),
    [CHANNELS.groupsPeople]: handler(CHANNELS.groupsPeople, ({ botId, groupId }) => people().people(botId, groupId)),
    [CHANNELS.groupsPeopleRole]: handler(CHANNELS.groupsPeopleRole, ({ botId, groupId, person, role }) => people().setRole(botId, groupId, person, role)),
    [CHANNELS.groupsPeopleRemove]: handler(CHANNELS.groupsPeopleRemove, ({ botId, groupId, person }) => people().removePerson(botId, groupId, person)),
    [CHANNELS.groupsLeave]: handler(CHANNELS.groupsLeave, ({ botId, groupId }) => people().leave(botId, groupId)),
    [CHANNELS.groupsMyAgentsAdd]: handler(CHANNELS.groupsMyAgentsAdd, ({ botId, groupId, agents }) => people().addMyAgents(botId, groupId, agents)),
    [CHANNELS.groupsMyAgentsRemove]: handler(CHANNELS.groupsMyAgentsRemove, ({ botId, groupId, agent }) => people().removeMyAgent(botId, groupId, agent)),
    [CHANNELS.groupsControlsGet]: handler(CHANNELS.groupsControlsGet, ({ botId, groupId, agent }) => people().controls(botId, groupId, agent)),
    [CHANNELS.groupsControlsSet]: handler(CHANNELS.groupsControlsSet, ({ botId, groupId, agent, controls }) => people().setControls(botId, groupId, agent, controls)),
    [CHANNELS.groupsDraftsList]: handler(CHANNELS.groupsDraftsList, ({ botId, groupId, agent }) => people().drafts(botId, groupId, agent)),
    [CHANNELS.groupsDraftsHeld]: handler(CHANNELS.groupsDraftsHeld, async () => people().heldDrafts()),
    [CHANNELS.groupsDraftsDecide]: handler(CHANNELS.groupsDraftsDecide, ({ botId, groupId, agent, grantSeq, decision }) => people().decideDraft(botId, groupId, agent, grantSeq, decision)),
    [CHANNELS.groupsWaitingGet]: handler(CHANNELS.groupsWaitingGet, ({ botId, groupId, agent, grantSeq }) => groups().waitingGet(botId, groupId, agent, grantSeq)),
    [CHANNELS.groupsWaitingDecide]: handler(CHANNELS.groupsWaitingDecide, ({ botId, groupId, agent, grantSeq, ...decision }) => groups().waitingDecide(botId, groupId, agent, grantSeq, decision)),
    [CHANNELS.groupsWaitingReply]: handler(CHANNELS.groupsWaitingReply, ({ botId, groupId, agent, grantSeq, ...reply }) => groups().waitingReply(botId, groupId, agent, grantSeq, reply)),
    // Group memory (phase G3): the room's pins, the group's policy and one's own Agents' settings, forgetting, the Dream report, and `shareable`.
    [CHANNELS.groupsPinsDecide]: handler(CHANNELS.groupsPinsDecide, ({ botId, groupId, pinId, decision }) => groups().pinDecide(botId, groupId, pinId, decision)),
    [CHANNELS.groupsPinsRemove]: handler(CHANNELS.groupsPinsRemove, ({ botId, groupId, pinId }) => groups().pinRemove(botId, groupId, pinId)),
    [CHANNELS.groupsMemoryGet]: handler(CHANNELS.groupsMemoryGet, ({ botId, groupId }) => memory().overview(botId, groupId)),
    [CHANNELS.groupsMemorySet]: handler(CHANNELS.groupsMemorySet, (input) => "policy" in input ? memory().setPolicy(input.botId, input.groupId, input.policy) : memory().setAgent(input.botId, input.groupId, input.agent, { ...(input.promote === undefined ? {} : { promote: input.promote }), ...(input.onLeave === undefined ? {} : { onLeave: input.onLeave }) })),
    [CHANNELS.groupsMemoryForget]: handler(CHANNELS.groupsMemoryForget, ({ botId, groupId, agent, alsoPromoted }) => memory().forget(botId, groupId, agent, alsoPromoted)),
    [CHANNELS.dreamReportGet]: handler(CHANNELS.dreamReportGet, ({ botId, agent }) => memory().dreamReport(botId, agent)),
    [CHANNELS.dreamReportDecide]: handler(CHANNELS.dreamReportDecide, ({ botId, agent, ...input }) => memory().dreamDecide(botId, agent, input)),
    [CHANNELS.memoryShareableSet]: handler(CHANNELS.memoryShareableSet, ({ botId, agent, entryId, shareable }) => memory().setShareable(botId, agent, entryId, shareable)),
    // Personal memory inspection & management (chat window only).
    [CHANNELS.personalMemoryList]: handler(CHANNELS.personalMemoryList, ({ botId, agent }) => personalMemory.list(botId, agent)),
    [CHANNELS.personalMemoryRemember]: handler(CHANNELS.personalMemoryRemember, ({ botId, agent, text, scope }) => personalMemory.remember(botId, agent, { text, scope })),
    [CHANNELS.personalMemoryEdit]: handler(CHANNELS.personalMemoryEdit, ({ botId, agent, candidateId, content, expectedRevision }) => personalMemory.edit(botId, agent, { candidateId, content, expectedRevision })),
    [CHANNELS.personalMemoryConfirm]: handler(CHANNELS.personalMemoryConfirm, ({ botId, agent, candidateId, expectedRevision, use }) => personalMemory.confirm(botId, agent, { candidateId, expectedRevision, ...(use === undefined ? {} : { use }) })),
    [CHANNELS.personalMemoryForget]: handler(CHANNELS.personalMemoryForget, ({ botId, agent, candidateId, expectedRevision }) => personalMemory.forget(botId, agent, { candidateId, expectedRevision })),
    [CHANNELS.personalMemoryDream]: handler(CHANNELS.personalMemoryDream, ({ botId, agent }) => personalMemory.dream(botId, agent)),
    // Files and pictures (phase G4). Handles in, words out: no path, hash or byte crosses to the page.
    [CHANNELS.attachChoose]: handler(CHANNELS.attachChoose, ({ scope }, { sink }) => attach().choose(sink, scope)),
    [CHANNELS.attachPaste]: handler(CHANNELS.attachPaste, ({ scope }, { sink }) => attach().paste(sink, scope)),
    [CHANNELS.attachDrop]: handler(CHANNELS.attachDrop, ({ scope, paths }, { sink }) => attach().stagePaths(sink, scope, paths)),
    [CHANNELS.attachRemove]: handler(CHANNELS.attachRemove, async ({ handle }, { sink }) => { attach().remove(sink, handle); return null }),
    [CHANNELS.attachList]: handler(CHANNELS.attachList, async ({ scope }, { sink }) => attach().list(sink, scope)),
    [CHANNELS.attachPrivate]: handler(CHANNELS.attachPrivate, async ({ handle, private: value }, { sink }) => attach().setPrivate(sink, handle, value)),
    [CHANNELS.attachClear]: handler(CHANNELS.attachClear, async ({ scope }, { sink }) => { attach().clear(sink, scope); return null }),
    [CHANNELS.attachSave]: handler(CHANNELS.attachSave, ({ handle }, { sink }) => attach().save(sink, handle)),
    [CHANNELS.attachSaveAll]: handler(CHANNELS.attachSaveAll, ({ handles }, { sink }) => attach().saveAll(sink, handles)),
    [CHANNELS.attachOpen]: handler(CHANNELS.attachOpen, ({ handle }, { sink }) => attach().open(sink, handle)),
    [CHANNELS.attachRemoveFile]: handler(CHANNELS.attachRemoveFile, ({ handle }, { sink }) => attach().removeFile(sink, handle)),
    [CHANNELS.quickOpen]: handler(CHANNELS.quickOpen, async (target) => {
      if (!registry.has(target.botId)) throw new AgentApiError("not_found", "No such bot.", 404)
      desktop.openInFlybots(target)
      return null
    }),
    // ------------------------------------------------------------ qcaShell (Task 2): main-window only, PAT and origin stay here
    [CHANNELS.qcaShellAddConnection]: handler(CHANNELS.qcaShellAddConnection, (input) => qcaShell.addConnection(input)),
    [CHANNELS.qcaShellWorkspaceConnections]: handler(CHANNELS.qcaShellWorkspaceConnections, (input) => qcaShell.workspaceConnections(input)),
    [CHANNELS.qcaShellConnectionHelp]: handler(CHANNELS.qcaShellConnectionHelp, async (input) => { await qcaShell.openConnectionHelp(input); return null }),
    [CHANNELS.qcaShellOpenCollaboration]: handler(CHANNELS.qcaShellOpenCollaboration, async ({ qcaBotId, phase }, { sink }) => {
      await qcaShell.navigateToCollaboration(qcaBotId, phase, sink, registry, desktop)
      return null
    }),
    [CHANNELS.qcaShellCatalog]: handler(CHANNELS.qcaShellCatalog, (input) => qcaShell.catalog(input ?? {})),
    [CHANNELS.qcaShellAgentSettings]: handler(CHANNELS.qcaShellAgentSettings, ({ qcaBotId }) => qcaShell.agentSettings(qcaBotId)),
    [CHANNELS.qcaShellUpdateAgentSettings]: handler(CHANNELS.qcaShellUpdateAgentSettings, ({ qcaBotId, change }) => qcaShell.updateAgentSettings(qcaBotId, change)),
    [CHANNELS.qcaShellCreateEnvironment]: handler(CHANNELS.qcaShellCreateEnvironment, (input) => qcaShell.createEnvironment(input)),
    [CHANNELS.qcaShellCreateBot]: handler(CHANNELS.qcaShellCreateBot, (input) => qcaShell.createBot(input)),
    [CHANNELS.qcaShellSessions]: handler(CHANNELS.qcaShellSessions, ({ qcaBotId }) => qcaShell.sessions({ botId: qcaBotId })),
    [CHANNELS.qcaShellSession]: handler(CHANNELS.qcaShellSession, (input) => qcaShell.session(input)),
    [CHANNELS.qcaShellHistory]: handler(CHANNELS.qcaShellHistory, (input) => qcaShell.history(input)),
    [CHANNELS.qcaShellSessionModels]: handler(CHANNELS.qcaShellSessionModels, (input) => "qcaBotId" in input ? qcaShell.sessionModels(input.qcaBotId) : qcaShell.botModels(input.region)),
    [CHANNELS.qcaShellCreateSession]: handler(CHANNELS.qcaShellCreateSession, ({ qcaBotId, ...input }) => qcaShell.createSession({ botId: qcaBotId, ...input })),
    [CHANNELS.qcaShellSend]: handler(CHANNELS.qcaShellSend, (input) => qcaShell.send(input)),
    [CHANNELS.qcaShellConfirm]: handler(CHANNELS.qcaShellConfirm, (input) => qcaShell.confirm(input)),
    [CHANNELS.qcaShellCancel]: handler(CHANNELS.qcaShellCancel, (input) => qcaShell.cancel(input)),
    [CHANNELS.qcaShellAttach]: handler(CHANNELS.qcaShellAttach, async ({ sessionId, after }, { sink }) => { qcaShell.attachFor(sink, sessionId, after); return null }),
    [CHANNELS.qcaShellDetach]: handler(CHANNELS.qcaShellDetach, async ({ sessionId }) => { qcaShell.detachSession(sessionId); return null }),
    [CHANNELS.qcaShellCredentialState]: handler(CHANNELS.qcaShellCredentialState, (input) => qcaShell.credentialState(input)),
    [CHANNELS.qcaShellConnect]: handler(CHANNELS.qcaShellConnect, (input) => qcaShell.connect(input)),
    [CHANNELS.qcaShellDisconnect]: handler(CHANNELS.qcaShellDisconnect, (input) => qcaShell.disconnect(input)),
    [CHANNELS.qcaShellNotificationState]: handler(CHANNELS.qcaShellNotificationState, () => qcaShell.notificationState()),
    [CHANNELS.qcaShellRegisterNotifications]: handler(CHANNELS.qcaShellRegisterNotifications, () => qcaShell.registerNotifications()),
    [CHANNELS.qcaShellUnregisterNotifications]: handler(CHANNELS.qcaShellUnregisterNotifications, () => qcaShell.unregisterNotifications()),
    // ------------------------------------------------------------ a2aShell (mobile-A2A Task 3): main window only; the key, pin and Authorization stay here
    [CHANNELS.a2aShellBots]: handler(CHANNELS.a2aShellBots, () => a2aShell.a2aBots()),
    [CHANNELS.a2aShellPmChat]: handler(CHANNELS.a2aShellPmChat, input => workspacePmChat(desktop.pmLink, input, desktop.pmHub)),
    [CHANNELS.a2aShellPaste]: handler(CHANNELS.a2aShellPaste, async () => {
      const text = (await deps.clipboard.readText()).trim()
      if (!text.startsWith("fly.pm.v1.")) return a2aShell.a2aPaste(text)
      const contactId = await acceptPmClipboard(text, desktop.importPmInvitation)
      return { pmOpened: true as const, contactId }
    }),
    [CHANNELS.a2aShellRemove]: handler(CHANNELS.a2aShellRemove, async ({ botId }) => { await a2aShell.a2aRemove({ botId }); return null }),
    [CHANNELS.a2aShellCard]: handler(CHANNELS.a2aShellCard, ({ botId }) => a2aShell.card(botId)),
    [CHANNELS.a2aPickFiles]: handler(CHANNELS.a2aPickFiles, ({ botId }, { sink }) => a2aShell.pickFiles(botId, sink)),
    [CHANNELS.a2aShowFile]: handler(CHANNELS.a2aShowFile, async input => { await a2aShell.showFile(input); return null }),
    [CHANNELS.a2aSaveFiles]: handler(CHANNELS.a2aSaveFiles, async input => { await a2aShell.saveFiles(input); return null }),
    [CHANNELS.a2aShellRun]: handler(CHANNELS.a2aShellRun, (input, { sink }) => a2aShell.run(input, sink)),
    [CHANNELS.a2aShellEvents]: handler(CHANNELS.a2aShellEvents, async (input, { sink }) => { a2aShell.attachEvents(input, a2aSinkOf(sink)); return null }),
    [CHANNELS.a2aShellCancel]: handler(CHANNELS.a2aShellCancel, ({ botId, runId }) => a2aShell.cancelRun(botId, runId)),
    [CHANNELS.a2aShellHistoryRead]: handler(CHANNELS.a2aShellHistoryRead, () => a2aShell.a2aLoadHistory()),
    [CHANNELS.a2aShellHistoryWrite]: handler(CHANNELS.a2aShellHistoryWrite, async (input) => { await a2aShell.a2aSaveHistory(input); return null }),
  }
}
