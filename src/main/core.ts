// Assembles the Electron-free part of the main process: sidecar manager, key holder, backend registry, run streams and
// IPC handlers. main.ts adds the window; integration tests build the same thing against a real `voxloom up`.
import { BackendRegistry, LocalVoxloomBot } from "./backends.ts"
import { createHandlers, buildStatus, type Handlers } from "./ipc-handlers.ts"
import { Runs, type RunsOptions } from "./runs.ts"
import { SidecarManager, type SidecarConfig, type SidecarDeps } from "./sidecar.ts"
import { KeyHolder, type KeyHolderOptions } from "./voxloom-key.ts"
import type { AppStatus } from "../shared/model.ts"

export interface CoreOptions {
  sidecar: SidecarConfig
  sidecarDeps?: SidecarDeps
  keys?: Pick<KeyHolderOptions, "timeoutMs" | "execFile">
  runs?: RunsOptions
  appVersion: string
  openExternal(url: string): void | Promise<void>
  log?: (message: string, error: unknown) => void
}

export interface Core {
  sidecar: SidecarManager
  keys: KeyHolder
  registry: BackendRegistry
  runs: Runs
  handlers: Handlers
  status(): AppStatus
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
    binary: () => sidecar.binary,
    dataDir: () => sidecar.dataDir,
    env: options.sidecar.env,
    ...options.keys,
  })
  const registry = new BackendRegistry([new LocalVoxloomBot({ sidecar, keys })])
  const runs = new Runs(registry, options.runs)
  const deps = { sidecar, keys, registry, runs, appVersion: options.appVersion, openExternal: options.openExternal, ...(options.log === undefined ? {} : { log: options.log }) }
  const status = (): AppStatus => buildStatus(deps)

  const listeners = new Set<(status: AppStatus) => void>()
  const emit = (): void => { const current = status(); for (const listener of [...listeners]) listener(current) }
  // Once a server is reachable, learn the login state right away so the status line can say what to do about it.
  sidecar.onChange((view) => {
    emit()
    if (view.state === "running" || view.state === "attached") void keys.refresh().catch(() => undefined)
  })
  keys.onChange(emit)

  return {
    sidecar, keys, registry, runs,
    handlers: createHandlers(deps),
    status,
    onStatus(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async start() { await sidecar.start() },
    async stop() { runs.stopAll(); await sidecar.stop() },
  }
}
