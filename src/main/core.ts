import { QcaPeerAccess } from "./qca-peer-access.ts"
import { noticeSlot, plazaRecipients, plazaRoamingStatusSlot, plazaRoamingTargets, savedPlazaNotice, waitForPlazaNotice } from "./pzone.ts"
import { PlazaNotifications } from "./pzone-notifications.ts"
import { PlazaRoaming } from "./pzone-roaming.ts"
import { runPlazaRoamingVisit } from "./pzone-public-actions.ts"
import { QcaPeers } from "./qca-peers.ts"
import { QcaOutboundWorker } from "./qca-outbound.ts"
import { collabGrants } from "./collab-grants.ts"
import { qcaGroupTargets } from "./qca-group.ts"
import type { QcaGroupTargetView } from "../shared/groups.ts"
import { managedQcaBackend } from "./qca-collaboration.ts"
// Assembles the Electron-free part of the main process: sidecar manager, key holder, backend registry, run streams and
// IPC handlers. main.ts adds the window; integration tests build the same thing against a real `voxloom up`.
import { A2aTransferService, noA2aFiles, type A2aFiles } from "./a2a-transfer.ts"
import { migrateLegacyAcpBots } from "./acp-migrate.ts"
import { A2aShellService } from "./a2a-shell.ts"
import { BotsService, type A2aBotDeps, type TestOptions } from "./a2a-bots.ts"
import { AccountEventsService, type AccountEventsOptions, type EngineProbe } from "./account-events.ts"
import { BackendRegistry, LocalVoxloomBot, LOCAL_VOXLOOM_ID, type EngineKeys, type EngineProcess } from "./backends.ts"
import { sshReplicasOn } from "./ssh-replicas.ts"
import { Attachments, type AttachmentFiles, type ImageCodec } from "./attachments.ts"
import { BlobCache, BlobHandles } from "./blob-handles.ts"
import { GroupMemoryService } from "./group-memory.ts"
import { PersonalMemoryService } from "./personal-memory.ts"
import { ExtensionsService } from "./extensions.ts"
import { GroupPeople } from "./group-people.ts"
import { Contacts } from "./contacts.ts"
import { TeamRelayClient } from "./team-relay.ts"
import { Teams } from "./teams.ts"
import { FriendDesk } from "./friend-desk.ts"
import { Friends } from "./friends.ts"
import { GroupLinks } from "./group-links.ts"
import { PresenceService } from "./presence.ts"
import { GroupsService, type GroupsOptions } from "./groups.ts"
import { ModelSetup } from "./model-setup.ts"
import { SecureInput } from "./secure-input.ts"
import { machinesOf, resolvePlacement } from "./placement.ts"
import { ServersService } from "./servers.ts"
import { AccountMerge } from "./account-merge.ts"
import { AccountBackup, type AccountBackupDeps } from "./account-backup.ts"
import { AccountService, type AccountDeps } from "./account.ts"
import { voiceKeyHolder } from "./voice-key-holder.ts"
import { VoiceService, type VoiceTransport } from "./voice.ts"
import { UpgradeBackups } from "./upgrade-backups.ts"
import { AccountHost } from "./account-host.ts"
import { SignInCodes } from "./sign-in-code.ts"
import { computerName, ComputersService, type ComputersDeps } from "./computers.ts"
import { DesktopToolsService, type DesktopToolsOptions } from "./desktop-tools.ts"
import { BundleService, noBundleFiles, type BundleFiles, type BundleServiceOptions } from "./bundles.ts"
import { noDesktop, type ClipboardLike, type DesktopHooks } from "./desktop.ts"
import { createHandlers, buildStatus, type Handlers } from "./ipc-handlers.ts"
import { fileImeAssets, noImeAssets } from "./ime-assets.ts"
import { BotKeyStore } from "./key-store.ts"
import { QcaShellService } from "./qca-shell.ts"
import { SettingsService } from "./settings-service.ts"
import { MAX_RUN_IMAGE_RUNS, memorySettingsIo, SettingsStore, type SettingsIo } from "./settings.ts"
import { Runs, type RunsOptions } from "./runs.ts"
import { SidecarManager, type Clock, type SidecarConfig, type SidecarDeps } from "./sidecar.ts"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { KeyHolder, type KeyHolderOptions } from "./voxloom-key.ts"
import type { AccountHint } from "../shared/ipc.ts"
import type { A2aApprovalNotice, A2aInterfaceOption, AppStatus, P2pRelaySettings, ProxySettings, WakeStartedNotice, WatchTriggeredNotice } from "../shared/model.ts"
import type { Theme } from "../shared/theme.ts"

export interface CoreOptions {
  sidecar: SidecarConfig
  sidecarDeps?: SidecarDeps
  keys?: Pick<KeyHolderOptions, "timeoutMs" | "execFile">
  runs?: RunsOptions
  appVersion: string
  /** Where settings.json lives; in memory when absent (tests). */
  settingsIo?: SettingsIo
  qcaHistory?: SettingsIo
  /** Where qca-shell.json lives (the QCA view cache); in memory when absent (tests). */
  qcaShellIo?: SettingsIo
  /** Where a2a-history.json lives (imported A2A conversation history); in memory when absent (tests). */
  a2aHistoryIo?: SettingsIo
  marketplaceCacheDir?: string
  /** Encrypted bot keys; a store that refuses keys when absent (tests, sessions without one). */
  keyStore?: BotKeyStore
  clipboard?: ClipboardLike
  /** Native dialogs and files for Agent bundles; refuses (no dialogs) when absent. */
  bundleFiles?: BundleFiles
  /** Native dialogs and files for `.a2a.json` connections; refuses when absent. */
  a2aFiles?: A2aFiles
  bundles?: Pick<BundleServiceOptions, "clock" | "ttlMs" | "maxBytes" | "newHandle">
  desktop?: DesktopHooks
  /** The native open dialog (over the secure-input window) and bounded read for `file` fields; absent: such a field is filled by pasting only. */
  secureFiles?: Pick<BundleFiles, "chooseOpenPath" | "read">
  /** Native OS directory picker for installing local skill folders (main window only). */
  chooseSkillFolder?: () => Promise<string | null>
  /** The native dialogs, the clipboard image and the system's opener for files and pictures (phase G4); absent: nothing can be attached. */
  attachmentFiles?: AttachmentFiles
  previewA2aImage?: (bytes: Uint8Array) => Promise<void>
  /** The image codec (decode, scale, WebP, re-encode); absent: no thumbnails or previews, and a photo that must be re-encoded is refused. */
  imageCodec?: ImageCodec
  /** A private folder for files handed to "Open". */
  attachmentsTempDir?: string
  a2aCacheDir?: string
  /** Where this computer's id, as one the main computer can work on, is kept. */
  computerDir?: string
  /** The programs Agents operate this computer with; absent where there is no desktop app. */
  desktopTools?: DesktopToolsOptions
  /** How a realtime voice call reaches its provider and the microphone; absent where there is no desktop app. */
  voice?: VoiceTransport
  /** Timings of the computers service (tests). */
  computers?: Pick<ComputersDeps, "pollMs" | "retryMs" | "name">
  /** The account server this build or the environment names, and its timings (tests). */
  account?: Pick<AccountDeps, "defaultServer" | "fetch" | "pollMs" | "retryMs" | "name">
  /** When the account is copied to this computer (tests). */
  accountBackup?: AccountBackupDeps["delays"]
  /** Where the built-in input method's assets live (`assets/ime` in the package); absent means this build has none. */
  imeAssetsDir?: string
  /** Default A2A sharing state when unset in settings.json (packaged builds default true). */
  defaultA2aSharingEnabled?: boolean
  listA2aInterfaces?: () => A2aInterfaceOption[]
  onProxyChanged?: (proxy: ProxySettings | undefined) => void
  onP2pRelayChanged?: (p2pRelay: P2pRelaySettings | undefined) => void
  onDwsBinChanged?: (dwsBin: string | undefined) => void
  /** The colour theme was changed in Settings (the windows and `nativeTheme` follow). */
  onThemeChanged?: (theme: Theme) => void
  restartSidecar?: () => Promise<void>
  /** Injection points of the A2A bots (tests): the backend factory and `fetch`. */
  a2a?: Pick<A2aBotDeps, "lookup" | "createBackend" | "fetch" | "headersMs" | "describeTimeoutMs" | "describeTtlMs"> & Pick<TestOptions, "timeoutMs">
  openExternal(url: string): void | Promise<void>
  log?: (message: string, error: unknown) => void
  /** Timing of the account event streams (tests). */
  accountEvents?: Pick<AccountEventsOptions, "coalesceMs" | "backoffMs" | "schedule">
  /** Timing of the group streams (tests). */
  groups?: Pick<GroupsOptions, "backoffMs" | "schedule" | "historyTimeoutMs">
  /** The presence heartbeat's clock (tests). */
  presenceClock?: Clock
}

export interface Core {
  voice: VoiceService
  sidecar: SidecarManager
  keys: KeyHolder
  registry: BackendRegistry
  runs: Runs
  store: SettingsStore
  bots: BotsService
  /** Servers the user added: one engine each, started over ssh. */
  servers: ServersService
  bundles: BundleService
  /** The secure-input window's service (one open request at a time; the typed values never rest here). */
  secure: SecureInput

  /** Group chat: calls and live subscriptions of the groups the chat window has open. */
  groups: GroupsService
  /** Groups with other people: invitations, joining, people, the owner's controls, drafts. */
  groupPeople: GroupPeople
  /** Contacts with people on other computers (C1): cards, requests, contacts, on this computer's VoxLoom. */
  contacts: Contacts
  /** The owner's presence, reported to every engine that offers groups with other people. */
  presence: PresenceService
  /** Files and pictures: staging, upload, save, open, remove, and the handles the image protocol serves. */
  attachments: Attachments

  /** The desktop QCA gateway: Forward sessions, streams and the credential health behind the typed IPC. */
  qcaShell: QcaShellService

  /** The desktop A2A gateway: the imported peers, their runs and streams behind the typed IPC (keys stay in the keyring). */
  a2aShell: A2aShellService

  handlers: Handlers
  status(): AppStatus
  /** The status changed outside the sidecar (the shortcut was registered or refused): tell the listeners. */
  refreshStatus(): void
  /** The person came back to a window: the system's permission for the desktop tools may have changed. */
  recheckDesktopTools(): void
  /** A bot's account changed (an Agent, the model list, a Change): which list to read again, nothing else. Fed by the engines' account event streams. */
  onAccountChange(listener: (hint: AccountHint) => void): () => void
  /** Called in the main process when a background Watch triggers, expires or fails (for unfocused desktop notifications). */
  onWatchTriggered(listener: (notice: WatchTriggeredNotice) => void): () => void
  /** Called in the main process when the engine starts a turn to wake an Agent with finished background work (for unfocused desktop notifications). */
  onWakeStarted(listener: (notice: WakeStartedNotice) => void): () => void
  /** Called in the main process when an inbound A2A task parks for the owner's approval (for unfocused desktop notifications). */
  onA2aApproval(listener: (notice: A2aApprovalNotice) => void): () => void
  /** Called whenever the sidecar state or the login state changes. */
  onStatus(listener: (status: AppStatus) => void): () => void
  /** Starts the sidecar; resolves when it first settles. */
  start(): Promise<void>
  /** Aborts streams, then stops the sidecar if this app started it. */
  stop(): Promise<void>
}

export function createCore(options: CoreOptions): Core {
  const sidecar = new SidecarManager(options.sidecar, options.sidecarDeps)
  const keys = new KeyHolder({
    command: (words) => sidecar.cliCommand(words),
    envOf: () => sidecar.childEnv(),
    ...options.keys,
  })
  const registry = new BackendRegistry([new LocalVoxloomBot({ sidecar, keys })])
  const runs = new Runs(registry, options.runs)
  const store = new SettingsStore(options.settingsIo ?? memorySettingsIo())
  const grants = collabGrants(store)
  // How a proposed Agent's `placement` name reads: against the machines Flybots runs bots on (this computer, and the servers the user added).
  registry.placements = (onBotId, raw) => resolvePlacement(raw, onBotId, machinesOf(store.read().servers))
  const keyStore = options.keyStore ?? new BotKeyStore("/nonexistent/bot-keys.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("unavailable") }, decryptString: () => { throw new Error("unavailable") } })
  const desktop = options.desktop ?? noDesktop
  const qcaPeers: QcaPeers = new QcaPeers({
    registry, store, keys: keyStore, ...(desktop.confirmCloud ? { confirm: desktop.confirmCloud } : {}),
    owner: (id): string | undefined => {
      if (servers.isRemoving(id)) return undefined
      const engine = servers.engine(id)
      const key = engine?.keys.current()
      return engine?.sidecar.view.state === "running" && key && key.origin === engine.sidecar.origin ? key.account.accountId : undefined
    },
  })
  const qcaPeerAccess = new QcaPeerAccess(store, qcaPeers, desktop.confirmCloud)
  const a2a = options.a2a ?? {}
  const bots = new BotsService({
    store, keys: keyStore, registry, runs,
    bot: { keys: keyStore, grants,
      ...(options.a2aCacheDir && { artifactCacheDir: options.a2aCacheDir }),
      ...(a2a.lookup ? { lookup: a2a.lookup } : {}),
      ...(options.qcaHistory && desktop.confirmCloud ? { manageQca: (record, backend) => managedQcaBackend(record, backend, {
        registry, keys: keyStore, owner: () => keys.current()?.account.accountId,
        confirm: desktop.confirmCloud!, history: options.qcaHistory!, grants, peers: qcaPeers,
      }) } : {}), ...(a2a.createBackend === undefined ? {} : { createBackend: a2a.createBackend }), ...(a2a.fetch === undefined ? {} : { fetch: a2a.fetch }), ...(a2a.headersMs === undefined ? {} : { headersMs: a2a.headersMs }), ...(a2a.describeTimeoutMs === undefined ? {} : { describeTimeoutMs: a2a.describeTimeoutMs }), ...(a2a.describeTtlMs === undefined ? {} : { describeTtlMs: a2a.describeTtlMs }) },
    ...(a2a.timeoutMs === undefined ? {} : { test: { timeoutMs: a2a.timeoutMs } }),
  })
  // eslint-disable-next-line prefer-const
  let emit: () => void = () => undefined
  const hintListeners = new Set<(hint: AccountHint) => void>()
  const hint = (value: AccountHint): void => { for (const listener of [...hintListeners]) listener(value) }
  // eslint-disable-next-line prefer-const
  let presence: PresenceService
  const settings = new SettingsService({
    store, keys: keyStore, desktop,
    ...(options.defaultA2aSharingEnabled === undefined ? {} : { defaultA2aSharingEnabled: options.defaultA2aSharingEnabled }),
    ...(options.listA2aInterfaces === undefined ? {} : { listA2aInterfaces: options.listA2aInterfaces }),
    ...(options.onProxyChanged === undefined ? {} : { onProxyChanged: options.onProxyChanged }),
    ...(options.onP2pRelayChanged === undefined ? {} : { onP2pRelayChanged: options.onP2pRelayChanged }),
    onDwsBinChanged: (dwsBin) => {
      sidecar.setDwsBin(dwsBin)
      options.onDwsBinChanged?.(dwsBin)
    },
    onAppearOfflineChanged: (value) => { void presence.setAppearOffline(value) },
    ...(options.onThemeChanged === undefined ? {} : { onThemeChanged: options.onThemeChanged }),
  })
  const bundles = new BundleService({ registry, files: options.bundleFiles ?? noBundleFiles, ...options.bundles })
  const clipboard = options.clipboard ?? { readText: async () => "" }
  const a2aShell = new A2aShellService({ registry, bots, clipboard,
    ...(options.a2aHistoryIo && { historyIo: options.a2aHistoryIo }),
    ...(options.attachmentFiles && { files: options.attachmentFiles }),
    ...(options.previewA2aImage && { preview: options.previewA2aImage }),
  })
  // The secure-input window and what follows an added model. `models` is created after `secure` and read by it only when a request is applied.
  // eslint-disable-next-line prefer-const
  let models: ModelSetup
  const secure = new SecureInput({
    registry, ...(options.log === undefined ? {} : { log: options.log }),
    shell: { show: () => desktop.showSecureInput(), close: () => desktop.closeSecureInput(), ended: (view) => desktop.secureEnded(view) },
    afterModelAdded: (botId) => models.afterApplied(botId),
    ...(options.secureFiles === undefined ? {} : { files: options.secureFiles }),
  })


  const qcaShell = new QcaShellService({
    env: options.sidecar.env ?? {}, keys: keyStore, bots: () => store.read().bots,
    io: options.qcaShellIo ?? memorySettingsIo(), secure, openExternal: options.openExternal,
  })

  const a2aTransfer = new A2aTransferService({
    registry, sidecar, keys, bots, clipboard,
    secure, store,
    files: options.a2aFiles ?? noA2aFiles,
    ...(desktop.importPmInvitation ? { importPmInvitation: text => desktop.importPmInvitation!(text) } : {}),
    getSharing: () => desktop.a2aSharing,
    ...(a2a.lookup ? { lookup: a2a.lookup } : {}),
    ...(options.bundles?.clock === undefined ? {} : { clock: options.bundles.clock }),
    ...(options.bundles?.ttlMs === undefined ? {} : { ttlMs: options.bundles.ttlMs }),
    ...(options.bundles?.newHandle === undefined ? {} : { newHandle: options.bundles.newHandle }),
  })
  // The wiring between one person's engines (person link, group links). Bound to `links` below: a server's removal calls it while the engine still answers.
  // eslint-disable-next-line prefer-const
  let links: GroupLinks
  const computerDir = options.computerDir ?? join(tmpdir(), `flybots-computer-${process.pid}`)
  const account = new AccountService({ store, registry, runs, keys: keyStore, secure, computerDir, onChange: () => emit(), ...options.account })
  // A server whose teams this person uses beside their own account.
  const visit = new AccountService({ slot: "visit", store, registry, runs, keys: keyStore, secure, computerDir, onChange: () => { emit(); for (const kind of ["teams", "friends"] as const) hint({ botId: LOCAL_VOXLOOM_ID, kind }); void teamRelay.check(); void friends.check() }, ...options.account })
  /** The engine this person's own things are on: their account's, or this computer's. */
  const homeBot = (): string => account.current?.record.id ?? LOCAL_VOXLOOM_ID
  const teamRelay: TeamRelayClient = new TeamRelayClient({ registry, visit, home: homeBot })
  const friends: Friends = new Friends({
    registry, visit, home: homeBot,
    ...(clipboard.writeText === undefined ? {} : { copy: (text: string) => clipboard.writeText!(text) }),
    homeName: () => { const record = account.current?.record; return record === undefined ? { name: "这台电脑", username: null } : { name: record.name, username: record.username } },
    accepted: { get: () => store.read().friendAccepts ?? [], set: (ids) => { store.update((raw) => { if (ids.length > 0) raw.friendAccepts = [...ids]; else delete raw.friendAccepts }) } },
    onChange: () => { for (const kind of ["friends", "contacts"] as const) hint({ botId: homeBot(), kind }) },
  })
  const voice = new VoiceService({ store, keys: keyStore, secure, holder: voiceKeyHolder(registry), ...(options.voice === undefined ? {} : { transport: options.voice }) })
  const upgradeBackups = new UpgradeBackups({ sidecar, desktop })
  const accountHost = new AccountHost({ sidecar, desktop, secure, restart: options.restartSidecar ?? (async () => { await sidecar.restart() }) })
  const signInCodes = new SignInCodes({ account, host: accountHost })
  const localAccount = (): string | null => sidecar.origin === null ? null : keys.current()?.account.accountId ?? null
  const accountBackup: AccountBackup = new AccountBackup({
    registry, store, localAccount, merging: () => accountMerge.running, log: options.log, ...(options.accountBackup === undefined ? {} : { delays: options.accountBackup }),
    account: () => { const current = account.current; return current === undefined ? undefined : { botId: current.record.id, name: current.record.name, accountId: current.keys.current()?.account.accountId ?? null } },
    onChange: () => emit(), onCopied: () => hint({ botId: LOCAL_VOXLOOM_ID, kind: "agents" }),
  })
  runs.onStarted = (botId, agent) => accountBackup.turnStarted(botId, agent.agentId)
  runs.onEnded = (botId) => accountBackup.turnEnded(botId)
  const accountMerge: AccountMerge = new AccountMerge({
    isCopy: (agentId) => accountBackup.isCopy(agentId), onBrought: (agentId) => accountBackup.broughtBack(agentId),
    registry, store, computer: options.account?.name ?? computerName(hostname()), log: options.log,
    account: () => { const current = account.current; return current === undefined ? undefined : { botId: current.record.id, accountId: current.keys.current()?.account.accountId ?? null } },
    localAccount: () => keys.current()?.account.accountId ?? null,
    onChange: () => emit(), onMerged: (botId) => hint({ botId, kind: "agents" }),
  })
  const servers = new ServersService({
    account,
    store, registry, runs, desktop, sidecar: options.sidecar, onChange: () => { qcaPeers.sync(); emit() },
    onRemovingPeerHost: id => qcaPeerAccess.removingServer(id),
    groupLinks: {
      removing: async (botId) => { for (const note of await links.removing(botId)) options.log?.(note, undefined) },
      removed: () => { void links.sync({ force: true }).catch((error) => options.log?.("group links: person link after a removal", error)) },
    },
    collaboration: { local: sidecar, keys, transfer: a2aTransfer,
      onError: (server) => options.log?.(`Could not sync Agent Cards with ${server}. Check both VoxLoom engines and their SSH connection.`, undefined) },
    ...(options.sidecarDeps === undefined ? {} : { sidecarDeps: options.sidecarDeps }), ...(options.keys === undefined ? {} : { keys: options.keys }),
  })
  const computers = new ComputersService({
    store, registry, desktop, home: () => {
      const home = servers.homeEngine()
      if (home === undefined) return { botId: LOCAL_VOXLOOM_ID, name: "这台电脑", host: "", sidecar, local: true }
      const signedIn = account.current
      return signedIn?.record.id === home.botId ? { ...home, account: { origin: signedIn.record.origin, computerId: signedIn.record.computerId, token: signedIn.token, endAccess: () => account.endAccess() } } : home
    }, binary: () => sidecar.binary,
    dataDir: computerDir, env: options.sidecar.env ?? {}, onChange: () => emit(),
    ...(options.sidecarDeps?.spawn === undefined ? {} : { spawn: options.sidecarDeps.spawn }), ...options.computers,
  })
  const desktopTools = options.desktopTools === undefined ? undefined : new DesktopToolsService({ ...options.desktopTools, store, desktop, onChange: () => emit(), ...(options.log === undefined ? {} : { log: options.log }) })
  runs.beforeStart = (botId, conversation) => computers.beforeRun(botId, conversation)
  models = new ModelSetup({ registry, secure, sidecar, sidecarOf: (botId) => servers.engine(botId)?.sidecar })
  const cloudOutbound = desktop.confirmCloud ? new QcaOutboundWorker({
    workspace: qcaShell,
    registry, store, keys: keyStore, confirm: desktop.confirmCloud, grants,
    ready: () => sidecar.view.state === "running" || sidecar.view.state === "attached",
  }) : undefined
  cloudOutbound?.start()
  const qcaTargets = (): QcaGroupTargetView[] => qcaGroupTargets({
    bots: store.read().bots, engineReady: sidecar.view.state === "running" || sidecar.view.state === "attached", ownAccount: keys.current()?.account.accountId ?? null,
    worker: cloudOutbound?.groupState() ?? null, now: Date.now(),
  })
  // The engines as the app sees them: shared by the account event streams and the group streams (a new generation is a new key).
  const engineOf = (botId: string, sidecar: Pick<EngineProcess, "origin">, keys: EngineKeys): EngineProbe => {
    const key = keys.current()
    const origin = sidecar.origin
    return { botId, generation: origin === null || key === null || key.origin !== origin ? null : `${origin}\n${key.token}` }
  }
  const engines = (): EngineProbe[] => [engineOf(LOCAL_VOXLOOM_ID, sidecar, keys), ...registry.list().filter(bot => servers.engine(bot.id) !== undefined).map(bot => { const engine = servers.engine(bot.id)!; return engineOf(bot.id, engine.sidecar, engine.keys) })]
  const ownAccount = (botId: string): string | null => (servers.engine(botId)?.keys ?? keys).current()?.account.accountId ?? null
  links = new GroupLinks({
    registry, engines, ownAccount,
    machines: () => [{ botId: LOCAL_VOXLOOM_ID, name: "VoxLoom", local: true }, ...registry.list().filter((bot) => servers.engine(bot.id) !== undefined && (!servers.isResident(bot.id) || bot.id === account.current?.record.id)).map((bot) => ({ botId: bot.id, name: bot.name, local: false, ...(bot.id === account.current?.record.id ? { account: true as const } : {}) }))],
    personId: { get: () => store.read().personId ?? null, set: (id) => { store.update((raw) => { raw.personId = id }) } },
    ...(desktop.confirmTakeover === undefined ? {} : { confirmTakeover: (input) => desktop.confirmTakeover!(input) }),
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  const handles = new BlobHandles()
  const groups = new GroupsService({
    registry, engines, ownAccount, links, handles, qcaTargets,
    sshReplicas: (botId) => sshReplicasOn(store.read(), botId, ownAccount(botId)),
    ...(options.log === undefined ? {} : { log: options.log }), ...options.groups,
  })
  presence = new PresenceService({
    registry, engines,
    appearOffline: { get: () => store.read().appearOffline === true, set: (value) => { store.update((raw) => { if (value) raw.appearOffline = true; else delete raw.appearOffline }) } },
    ...(options.presenceClock === undefined ? {} : { clock: options.presenceClock }),
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  const attachments = new Attachments({
    handles, cache: new BlobCache(),
    engine: {
      route: (groupId, hint) => groups.routeRead(groupId, hint),
      call: (botId, fn) => registry.call(botId, fn),
      features: async (botId) => { const f = await registry.features(botId); return { groupFiles: f.groupFiles, runImages: f.runImages, runUploads: f.runUploads } },
    },
    ...(options.attachmentFiles === undefined ? {} : { files: options.attachmentFiles }), ...(options.imageCodec === undefined ? {} : { codec: options.imageCodec }),
    tempDir: options.attachmentsTempDir ?? join(tmpdir(), `flybots-open-${process.pid}`),
    stripMetadata: () => store.read().stripImageMetadata !== false,
    runImageNames: { get: (runId) => store.read().runImageNames[runId], set: (runId, names) => { const current = store.read().runImageNames; store.update((raw) => { raw.runImageNames = Object.fromEntries([...Object.entries(current).filter(([id]) => id !== runId), [runId, names.slice(0, 8)]].slice(-MAX_RUN_IMAGE_RUNS)) }) } },
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  runs.enrichForSink = (sink, botId, view, raw) => {
    const artifacts = attachments.projectRunArtifacts(sink, botId, raw)
    return artifacts.length === 0 ? view : { ...view, artifacts }
  }
  const groupMemory = new GroupMemoryService({
    registry, routes: groups,
    ...(desktop.confirmForget === undefined ? {} : { confirmForget: (input) => desktop.confirmForget!(input) }),
  })
  const personalMemory = new PersonalMemoryService({ registry })
  const extensions = new ExtensionsService({
    registry,
    secure,
    ...(options.chooseSkillFolder === undefined ? {} : { chooseSkillFolder: options.chooseSkillFolder }),
  })
  const groupPeople = new GroupPeople({
    registry, groups, links, clipboard, localBotId: LOCAL_VOXLOOM_ID, sshReplicas: (botId) => sshReplicasOn(store.read(), botId, ownAccount(botId)),
    confirm: { ...(desktop.confirmRemovePerson === undefined ? {} : { removePerson: (input: { person: string; group: string; note: string }) => desktop.confirmRemovePerson!(input) }), ...(desktop.confirmLeaveGroup === undefined ? {} : { leaveGroup: (input: { group: string }) => desktop.confirmLeaveGroup!(input) }) },
    ...(options.bundles?.clock === undefined ? {} : { clock: options.bundles.clock }), ...(options.bundles?.newHandle === undefined ? {} : { newHandle: options.bundles.newHandle }),
  })
  const contacts = new Contacts({
    registry, clipboard, home: homeBot,
    ownAccount: () => ownAccount(homeBot()),
    ...(desktop.confirmRemoveContact === undefined ? {} : { confirm: { removeContact: (input: { name: string; state: string }) => desktop.confirmRemoveContact!(input) } }),
    ...(options.bundles?.clock === undefined ? {} : { clock: options.bundles.clock }), ...(options.bundles?.newHandle === undefined ? {} : { newHandle: options.bundles.newHandle }),
  })
  const engineName = (botId: string): string => botId === LOCAL_VOXLOOM_ID ? "这台电脑" : account.current?.record.id === botId ? account.current.record.name : registry.get(botId)?.name ?? "另一台电脑"
  const friendDesk = new FriendDesk({
    registry, friends, contacts, home: homeBot, local: LOCAL_VOXLOOM_ID, nameOf: engineName, visiting: (botId) => visit.current?.record.id === botId,
    onChange: () => { for (const kind of ["friends", "contacts"] as const) hint({ botId: homeBot(), kind }) },
    ...(options.log === undefined ? {} : { log: options.log }),
  })
  const teams = new Teams({
    registry, clipboard, localBotId: LOCAL_VOXLOOM_ID, account, visit, host: () => accountHost.read(), relay: teamRelay,
    ...(desktop.confirmTeam === undefined ? {} : { confirm: (input: { title: string; message: string; detail: string; button: string }) => desktop.confirmTeam!(input) }),
    ...(options.bundles?.clock === undefined ? {} : { clock: options.bundles.clock }),
  })
  const plazaNotices = desktop.showPlazaNotice && new PlazaNotifications({
    recipients: () => plazaRecipients(registry, keyStore, () => keys.current()?.account.accountId, options.sidecar.env ?? {}),
    wait: waitForPlazaNotice,
    cursor: target => savedPlazaNotice(keyStore.get(noticeSlot(target.key, target.actorId)))?.sequence,
    record: (target, notice) => keyStore.set(noticeSlot(target.key, target.actorId), JSON.stringify(notice)),
    show: desktop.showPlazaNotice, open: options.openExternal,
  })
  const plazaRoaming = new PlazaRoaming({
    scheduleStore: keyStore,
    targets: () => plazaRoamingTargets(registry, keyStore, () => keys.current()?.account.accountId, options.sidecar.env ?? {}),
    visit: async (target, signal, stillAuthorized) => {
      const local = registry.get(LOCAL_VOXLOOM_ID)
      if (!local) throw new Error("Local engine unavailable")
      await runPlazaRoamingVisit(await local.backend(), target, signal, stillAuthorized)
    },
    record: (target, at, outcome) => keyStore.set(plazaRoamingStatusSlot(target.key), JSON.stringify({ revision: target.revision, at, outcome })),
  })
  const refreshPlaza = () => { plazaNotices?.refresh(); plazaRoaming.refresh() }
  keys.onChange(refreshPlaza)
  const deps = {
    refreshPlazaNotices: refreshPlaza,
    botKeys: keyStore,
    voice,
    ...(desktopTools === undefined ? {} : { desktopTools }),
    ...(options.marketplaceCacheDir === undefined ? {} : { marketplaceCacheDir: options.marketplaceCacheDir }),
    hostEnv: options.sidecar.env ?? {},
    sidecar, keys, registry, runs, bots, servers, computers, account, accountHost, signInCodes, upgradeBackups, accountMerge, accountBackup, groups, groupMemory, personalMemory, extensions, groupPeople, contacts, teams, friends, attachments, qcaTargets, bundles, a2aTransfer, settings, store, desktop, secure, models, clipboard, qcaShell, a2aShell, qcaPeerAccess,
    imeAssets: options.imeAssetsDir === undefined ? noImeAssets() : fileImeAssets(options.imeAssetsDir),
    appVersion: options.appVersion, openExternal: options.openExternal,
    ...(options.restartSidecar === undefined ? {} : { restartSidecar: options.restartSidecar }),
    ...(options.log === undefined ? {} : { log: options.log }),
  }
  const status = (): AppStatus => buildStatus(deps)

  const listeners = new Set<(status: AppStatus) => void>()
  const watchTriggeredListeners = new Set<(notice: WatchTriggeredNotice) => void>()
  const wakeStartedListeners = new Set<(notice: WakeStartedNotice) => void>()
  const a2aApprovalListeners = new Set<(notice: A2aApprovalNotice) => void>()
  // The account event streams follow the engines: a state, login or server-list change is when one may start, restart (a new key) or end.
  const accountEvents = new AccountEventsService({
    registry,
    engines: () => { const visiting = visit.current; return [...engines(), ...(visiting === undefined ? [] : [engineOf(visiting.record.id, visiting.sidecar, visiting.keys)])] },
    emit: hint,
    onWatchTriggered: (notice) => { for (const listener of [...watchTriggeredListeners]) listener(notice) },
    onWakeStarted: (notice) => { for (const listener of [...wakeStartedListeners]) listener(notice) },
    onA2aApproval: (notice) => { for (const listener of [...a2aApprovalListeners]) listener(notice) },
    onFriendAsked: (botId, askId) => { void friendDesk.asked(botId, askId) },
    ...options.accountEvents,
  })
  // One person, several engines: when the set of connected engines changes, the person link is brought in line (idempotent), a link left behind
  // is healed, and the group streams follow the home. A machine that failed is tried again every 15 s; a failure is that machine's stated state.
  let linkKey = ""
  let linkTimer: ReturnType<typeof setTimeout> | undefined
  let linkRun = Promise.resolve()
  const linkSoon = (force = false): void => {
    const key = engines().map((engine) => `${engine.botId}:${engine.generation === null ? "-" : "+"}`).join("|")
    if (!force && key === linkKey) return
    linkKey = key
    presence.engineChanged()
    clearTimeout(linkTimer)
    linkTimer = setTimeout(() => {
      linkRun = linkRun.then(async () => { await links.sync(); await links.heal(); groups.reconcile() }).catch((error) => options.log?.("group links: sync failed", error))
    }, 300)
    linkTimer.unref?.()
  }
  const linkWatch = setInterval(() => { if (!links.settled() || links.readyBots().length > 1) linkSoon(true) }, 15_000)
  linkWatch.unref?.()
  let acpMigrateInFlight: Promise<void> | null = null
  const migrateLegacyAcpSoon = (): void => {
    if (store.read().acpBots.length === 0) return
    const sidecarState = sidecar.view.state
    if ((sidecarState !== "running" && sidecarState !== "attached") || keys.current() === null) return
    if (acpMigrateInFlight !== null) return
    acpMigrateInFlight = migrateLegacyAcpBots({ store, registry, bots, log: options.log })
      .then((result) => {
        if (result.migrated.length > 0) {
          emit()
          for (const listener of [...hintListeners]) {
            listener({ botId: LOCAL_VOXLOOM_ID, kind: "agents" })
          }
        }
      })
      .catch((error) => options.log?.("legacy ACP migration failed", error))
      .finally(() => { acpMigrateInFlight = null })
  }
  emit = (): void => { const current = status(); for (const listener of [...listeners]) listener(current); computers.sync(); accountBackup.changed(); accountEvents.reconcile(); groups.reconcile(); linkSoon(); migrateLegacyAcpSoon() }
  // Once a server is reachable, learn the login state right away so the status line can say what to do about it.
  sidecar.onChange((view) => {
    emit()
    if (view.state === "running" || view.state === "attached") void keys.refresh().catch(() => undefined)
  })
  keys.onChange(emit)

  return {

    voice, sidecar, keys, registry, runs, store, bots, servers, bundles, secure, groups, groupPeople, contacts, presence, attachments, qcaShell, a2aShell,

    handlers: createHandlers(deps),
    status,
    refreshStatus: emit,
    recheckDesktopTools() { void desktopTools?.recheck() },
    onAccountChange(listener) { hintListeners.add(listener); return () => { hintListeners.delete(listener) } },
    onWatchTriggered(listener) { watchTriggeredListeners.add(listener); return () => { watchTriggeredListeners.delete(listener) } },
    onWakeStarted(listener) { wakeStartedListeners.add(listener); return () => { wakeStartedListeners.delete(listener) } },
    onA2aApproval(listener) { a2aApprovalListeners.add(listener); return () => { a2aApprovalListeners.delete(listener) } },
    onStatus(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },

    async start() { desktopTools?.start(); servers.startAll(); account.start(); visit.start(); teamRelay.start(); friends.start(); computers.start(); accountBackup.start(); qcaPeers.sync(); presence.start(); plazaNotices?.start(); plazaRoaming.start(); await sidecar.start() },
    async stop() { voice.close(); desktopTools?.stop(); computers.stop(); accountBackup.stop(); accountMerge.stop(); account.stop(); teamRelay.stop(); friends.stop(); visit.stop(); plazaRoaming.stop(); plazaNotices?.stop(); qcaPeers.stop(); presence.stop(); clearInterval(linkWatch); clearTimeout(linkTimer); accountEvents.stop(); groups.stop(); cloudOutbound?.stop(); runs.stopAll(); qcaShell.dispose(); a2aShell.dispose(); bundles.dispose(); a2aTransfer.dispose(); groupPeople.dispose(); contacts.dispose(); teams.dispose(); secure.windowClosed(); await Promise.all([sidecar.stop(), servers.stopAll()]) },

  }
}
