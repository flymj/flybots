import { QcaOutboundWorker } from "./qca-outbound.ts"
import { collabGrants } from "./collab-grants.ts"
import { managedQcaBackend } from "./qca-collaboration.ts"
// Assembles the Electron-free part of the main process: sidecar manager, key holder, backend registry, run streams and
// IPC handlers. main.ts adds the window; integration tests build the same thing against a real `voxloom up`.
import { A2aTransferService, noA2aFiles, type A2aFiles } from "./a2a-transfer.ts"
import { BotsService, type A2aBotDeps, type TestOptions } from "./a2a-bots.ts"
import { BackendRegistry, LocalVoxloomBot } from "./backends.ts"
import { ModelSetup } from "./model-setup.ts"
import { SecureInput } from "./secure-input.ts"
import { ServersService } from "./servers.ts"
import { BundleService, noBundleFiles, type BundleFiles, type BundleServiceOptions } from "./bundles.ts"
import { noDesktop, type ClipboardLike, type DesktopHooks } from "./desktop.ts"
import { createHandlers, buildStatus, type Handlers } from "./ipc-handlers.ts"
import { fileImeAssets, noImeAssets } from "./ime-assets.ts"
import { BotKeyStore } from "./key-store.ts"
import { QcaShellService } from "./qca-shell.ts"
import { SettingsService } from "./settings-service.ts"
import { memorySettingsIo, SettingsStore, type SettingsIo } from "./settings.ts"
import { Runs, type RunsOptions } from "./runs.ts"
import { SidecarManager, type SidecarConfig, type SidecarDeps } from "./sidecar.ts"
import { KeyHolder, type KeyHolderOptions } from "./voxloom-key.ts"
import type { A2aInterfaceOption, AppStatus, ProxySettings } from "../shared/model.ts"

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
  /** Encrypted bot keys; a store that refuses keys when absent (tests, sessions without one). */
  keyStore?: BotKeyStore
  clipboard?: ClipboardLike
  /** Native dialogs and files for Agent bundles; refuses (no dialogs) when absent. */
  bundleFiles?: BundleFiles
  /** Native dialogs and files for `.a2a.json` connections; refuses when absent. */
  a2aFiles?: A2aFiles
  bundles?: Pick<BundleServiceOptions, "clock" | "ttlMs" | "maxBytes" | "newHandle">
  desktop?: DesktopHooks
  /** Where the built-in input method's assets live (`assets/ime` in the package); absent means this build has none. */
  imeAssetsDir?: string
  /** Default A2A sharing state when unset in settings.json (packaged builds default true). */
  defaultA2aSharingEnabled?: boolean
  listA2aInterfaces?: () => A2aInterfaceOption[]
  onProxyChanged?: (proxy: ProxySettings | undefined) => void
  restartSidecar?: () => Promise<void>
  /** Injection points of the A2A bots (tests): the backend factory and `fetch`. */
  a2a?: Pick<A2aBotDeps, "createBackend" | "fetch" | "headersMs" | "describeTimeoutMs" | "describeTtlMs"> & Pick<TestOptions, "timeoutMs">
  openExternal(url: string): void | Promise<void>
  log?: (message: string, error: unknown) => void
}

export interface Core {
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
  /** The desktop QCA gateway: Forward sessions, streams and the credential health behind the typed IPC. */
  qcaShell: QcaShellService
  handlers: Handlers
  status(): AppStatus
  /** The status changed outside the sidecar (the shortcut was registered or refused): tell the listeners. */
  refreshStatus(): void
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
    env: options.sidecar.env,
    ...options.keys,
  })
  const registry = new BackendRegistry([new LocalVoxloomBot({ sidecar, keys })])
  const runs = new Runs(registry, options.runs)
  const store = new SettingsStore(options.settingsIo ?? memorySettingsIo())
  const grants = collabGrants(store)
  const keyStore = options.keyStore ?? new BotKeyStore("/nonexistent/bot-keys.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("unavailable") }, decryptString: () => { throw new Error("unavailable") } })
  const desktop = options.desktop ?? noDesktop
  const a2a = options.a2a ?? {}
  const bots = new BotsService({
    store, keys: keyStore, registry, runs,
    bot: { keys: keyStore, grants,
      ...(options.qcaHistory && desktop.confirmCloud ? { manageQca: (record, backend) => managedQcaBackend(record, backend, {
        registry, keys: keyStore, owner: () => keys.current()?.account.accountId,
        confirm: desktop.confirmCloud!, history: options.qcaHistory!, grants,
      }) } : {}), ...(a2a.createBackend === undefined ? {} : { createBackend: a2a.createBackend }), ...(a2a.fetch === undefined ? {} : { fetch: a2a.fetch }), ...(a2a.headersMs === undefined ? {} : { headersMs: a2a.headersMs }), ...(a2a.describeTimeoutMs === undefined ? {} : { describeTimeoutMs: a2a.describeTimeoutMs }), ...(a2a.describeTtlMs === undefined ? {} : { describeTtlMs: a2a.describeTtlMs }) },
    ...(a2a.timeoutMs === undefined ? {} : { test: { timeoutMs: a2a.timeoutMs } }),
  })
  // eslint-disable-next-line prefer-const
  let emit: () => void = () => undefined
  const servers = new ServersService({
    store, registry, runs, desktop, sidecar: options.sidecar, onChange: () => emit(),
    ...(options.sidecarDeps === undefined ? {} : { sidecarDeps: options.sidecarDeps }), ...(options.keys === undefined ? {} : { keys: options.keys }),
  })
  const settings = new SettingsService({
    store, keys: keyStore, desktop,
    ...(options.defaultA2aSharingEnabled === undefined ? {} : { defaultA2aSharingEnabled: options.defaultA2aSharingEnabled }),
    ...(options.listA2aInterfaces === undefined ? {} : { listA2aInterfaces: options.listA2aInterfaces }),
    ...(options.onProxyChanged === undefined ? {} : { onProxyChanged: options.onProxyChanged }),
  })
  const bundles = new BundleService({ registry, files: options.bundleFiles ?? noBundleFiles, ...options.bundles })
  const clipboard = options.clipboard ?? { readText: async () => "" }
  // The secure-input window and what follows an added model. `models` is created after `secure` and read by it only when a request is applied.
  // eslint-disable-next-line prefer-const
  let models: ModelSetup
  const secure = new SecureInput({
    registry, ...(options.log === undefined ? {} : { log: options.log }),
    shell: { show: () => desktop.showSecureInput(), close: () => desktop.closeSecureInput(), ended: (view) => desktop.secureEnded(view) },
    afterModelAdded: (botId) => models.afterApplied(botId),
  })
  models = new ModelSetup({ registry, secure, sidecar, sidecarOf: (botId) => servers.engine(botId)?.sidecar })
  const qcaShell = new QcaShellService({
    env: options.sidecar.env ?? {}, keys: keyStore, bots: () => store.read().bots,
    io: options.qcaShellIo ?? memorySettingsIo(), secure, openExternal: options.openExternal,
  })
  const a2aTransfer = new A2aTransferService({
    registry, sidecar, keys, bots, clipboard,
    secure, store, botKeys: keyStore,
    files: options.a2aFiles ?? noA2aFiles,
    getSharing: () => desktop.a2aSharing,
    ...(options.bundles?.clock === undefined ? {} : { clock: options.bundles.clock }),
    ...(options.bundles?.ttlMs === undefined ? {} : { ttlMs: options.bundles.ttlMs }),
    ...(options.bundles?.newHandle === undefined ? {} : { newHandle: options.bundles.newHandle }),
  })
  const cloudOutbound = desktop.confirmCloud ? new QcaOutboundWorker({
    registry, store, keys: keyStore, confirm: desktop.confirmCloud, grants,
    ready: () => sidecar.view.state === "running" || sidecar.view.state === "attached",
  }) : undefined
  cloudOutbound?.start()
  const deps = {
    botKeys: keyStore,
    hostEnv: options.sidecar.env ?? {},
    sidecar, keys, registry, runs, bots, servers, bundles, a2aTransfer, settings, store, desktop, secure, models, clipboard, qcaShell,
    imeAssets: options.imeAssetsDir === undefined ? noImeAssets() : fileImeAssets(options.imeAssetsDir),
    appVersion: options.appVersion, openExternal: options.openExternal,
    ...(options.restartSidecar === undefined ? {} : { restartSidecar: options.restartSidecar }),
    ...(options.log === undefined ? {} : { log: options.log }),
  }
  const status = (): AppStatus => buildStatus(deps)

  const listeners = new Set<(status: AppStatus) => void>()
  emit = (): void => { const current = status(); for (const listener of [...listeners]) listener(current) }
  // Once a server is reachable, learn the login state right away so the status line can say what to do about it.
  sidecar.onChange((view) => {
    emit()
    if (view.state === "running" || view.state === "attached") void keys.refresh().catch(() => undefined)
  })
  keys.onChange(emit)

  return {
    sidecar, keys, registry, runs, store, bots, servers, bundles, secure, qcaShell,
    handlers: createHandlers(deps),
    status,
    refreshStatus: emit,
    onStatus(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async start() { servers.startAll(); await sidecar.start() },
    async stop() { cloudOutbound?.stop(); runs.stopAll(); qcaShell.dispose(); bundles.dispose(); a2aTransfer.dispose(); secure.windowClosed(); await Promise.all([sidecar.stop(), servers.stopAll()]) },
  }
}
