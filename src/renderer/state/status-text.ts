// The status line in words: what the sidecar is doing, what is wrong and what to do about it.
import type { AppStatus } from "../../shared/model.ts"
import { modelFixCommand } from "./failure.ts"

export type Tone = "ok" | "busy" | "warn" | "bad"
export interface StatusLine { tone: Tone; text: string; detail?: string; /** A command the user can copy. */ command?: string; retry: boolean; /** The line offers the in-app Add a model button. */ addModel?: boolean; /** Models already exist, only the default model is unset: jump to Models. */ chooseDefaultModel?: boolean }

/** `canAddModel`: this server can take a model from Flybots (capability `changeFields`); `hasConfiguredModels`: shared models already exist on this bot. */
export function describeStatus(status: AppStatus | null, options: { canAddModel?: boolean; hasConfiguredModels?: boolean } = {}): StatusLine {
  if (status === null) return { tone: "busy", text: "Starting…", retry: false }
  const { sidecar } = status
  if (sidecar.remote !== undefined) return describeServer(status, sidecar.remote, options)
  switch (sidecar.state) {
    case "not_installed":
      return {
        tone: "bad", text: "VoxLoom is not installed.", retry: true,
        detail: `Install it so that \`voxloom\` is on your PATH, or set voxloomBin in settings.json (or FLYBOTS_VOXLOOM_BIN). Looked in: ${(sidecar.searched ?? []).join("; ")}.`,
      }
    case "starting":
      if (sidecar.step === "backup") return { tone: "busy", text: "正在备份旧版本的数据，完成后自动启动…", retry: false }
      return { tone: "busy", text: sidecar.reason === undefined ? "Starting VoxLoom…" : `Restarting VoxLoom (${sidecar.reason})…`, retry: false }
    case "failed": return { tone: "bad", text: "VoxLoom did not start.", ...(sidecar.reason === undefined ? {} : { detail: sidecar.reason }), retry: true }
    case "already_running_elsewhere": return { tone: "warn", text: "Another VoxLoom holds this data directory but is not reachable yet.", detail: "Wait a moment, then retry.", retry: true }
    case "stopped": return { tone: "warn", text: "VoxLoom is stopped.", retry: true }
    case "attached":
    case "running": {
      // The packaged VoxLoom says so (its checksum was verified before it started): "VoxLoom (bundled 1.2.3) is running".
      const tag = sidecar.bundled === undefined ? "" : ` (bundled${sidecar.bundled.version === null ? "" : ` ${sidecar.bundled.version}`})`
      const where = sidecar.state === "attached" ? "Connected to the VoxLoom that is already running" : `VoxLoom${tag} is running`
      // The packaged engine is never fixed from a terminal: a `voxloom` typed there is whatever other VoxLoom the system has, on that one's data.
      const packaged = sidecar.bundled !== undefined
      if (status.login === "not_logged_in") {
        return packaged
          ? { tone: "warn", text: `${where}, but it did not hand out its key.`, detail: "Retry; if it stays like this, restart Flybots.", retry: true }
          : { tone: "warn", text: `${where}, but this machine is not logged in.`, command: "voxloom login", detail: "Run this in a terminal, then retry.", retry: true }
      }
      const ready = sidecar.ready
      if (ready?.model === "missing") {
        if (options.hasConfiguredModels === true) {
          return { tone: "warn", text: `${where}, but no default model is set yet.`, detail: "Choose a default model in 设置 → 模型 so new Agents use it automatically.", retry: false, chooseDefaultModel: true }
        }
        if (packaged) {
          return options.canAddModel === true
            ? { tone: "warn", text: `${where}, but it has no shared model yet.`, detail: "Add one here. VoxLoom picks it up within a few seconds.", retry: false, addModel: true }
            : { tone: "warn", text: `${where}, but it has no shared model yet.`, detail: "Add a model provider in 设置 → 模型.", retry: false }
        }
        if (options.canAddModel === true) return { tone: "warn", text: `${where}, but it has no shared model yet.`, command: modelFixCommand(status.dataDir), detail: "Add one here, or run this in a terminal. VoxLoom picks it up within a few seconds.", retry: false, addModel: true }
        return { tone: "warn", text: `${where}, but it has no shared model yet.`, command: modelFixCommand(status.dataDir), detail: "Then restart this app so VoxLoom picks the model up.", retry: false }
      }
      if (ready !== undefined && ready.executor !== "connected" && ready.executor !== "external") {
        return { tone: ready.executor === "failed" ? "bad" : "busy", text: `${where}; the executor is ${ready.executor === "starting" ? "connecting…" : ready.executor}.`, retry: false }
      }
      return { tone: "ok", text: `${where}`, retry: false }
    }
  }
}

/** The same line for a bot that runs on a server: it names the server, never the engine, and never a command for this machine. */
function describeServer(status: AppStatus, host: string, options: { canAddModel?: boolean; hasConfiguredModels?: boolean }): StatusLine {
  const { sidecar } = status
  switch (sidecar.state) {
    case "not_installed": return { tone: "bad", text: `Flybots has nothing to set ${host} up with.`, detail: "This Flybots was started without its engine. Install the packaged Flybots, then retry.", retry: true }
    case "starting":
      if (sidecar.step === "installing") return { tone: "busy", text: `Setting up ${host} (the first time takes a moment)…`, retry: false }
      if (sidecar.step === "backup") return { tone: "busy", text: `正在备份 ${host} 上旧版本的数据，完成后自动启动…`, retry: false }
      return { tone: "busy", text: sidecar.reason === undefined ? `Connecting to ${host}…` : `Reconnecting to ${host} (${sidecar.reason})…`, retry: false }
    case "failed": return { tone: "bad", text: `${host} could not be used.`, ...(sidecar.reason === undefined ? {} : { detail: sidecar.reason }), retry: true }
    case "already_running_elsewhere": return { tone: "warn", text: `Your bots on ${host} are already in use by another Flybots.`, detail: "Close the other Flybots (or the terminal that runs them there), then retry. To use it from several computers at once, make it your main computer under 连接 → 电脑.", retry: true }
    case "stopped": return { tone: "warn", text: `Not connected to ${host}.`, retry: true }
    case "attached":
    case "running": {
      const where = `Connected to ${host}`
      if (status.login === "not_logged_in") return { tone: "warn", text: `${where}, but it did not hand out its key.`, detail: "Retry; if it stays like this, remove the server and add it again.", retry: true }
      const ready = sidecar.ready
      if (ready?.model === "missing") {
        if (options.hasConfiguredModels === true) {
          return { tone: "warn", text: `${where}, but no default model is set yet.`, detail: "Choose a default model in 设置 → 模型 so new Agents on this server use it automatically.", retry: false, chooseDefaultModel: true }
        }
        if (options.canAddModel === true) return { tone: "warn", text: `${where}, but it has no model yet.`, detail: "Add one here. Each server keeps its own models.", retry: false, addModel: true }
        return { tone: "warn", text: `${where}, but it has no model yet.`, detail: "Update VoxLoom on that server (`voxloom update`) so Flybots can add a model.", retry: false }
      }
      if (ready !== undefined && ready.executor !== "connected" && ready.executor !== "external") {
        return { tone: ready.executor === "failed" ? "bad" : "busy", text: `${where}; the executor is ${ready.executor === "starting" ? "connecting…" : ready.executor}.`, retry: false }
      }
      return { tone: "ok", text: `${where}`, retry: false }
    }
  }
}

/** The quick-ask shortcut note for the status line and the Settings view: only when the system refused it. */
export function shortcutNote(status: AppStatus | null): string | null {
  const shortcut = status?.shortcut
  if (shortcut === undefined || shortcut.state !== "failed") return null
  return `The quick-ask shortcut ${shortcut.accelerator} is not active. ${shortcut.reason ?? ""}`.trim()
}
