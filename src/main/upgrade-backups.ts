// What was set aside before a new version opened the data on this computer. The engine copies Agents, conversations and keys
// (`voxloom backup`); the app's own small files are copied here. Restoring stops the engine, puts a copy back and starts it again.
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { UpgradeBackupsView, UpgradeBackupView } from "../shared/model.ts"
import type { DesktopHooks } from "./desktop.ts"
import { engineCommand } from "./engine-command.ts"
import { readProfileFile, writeProfileFile } from "./profile-file.ts"
import type { Spawn } from "./remote.ts"
import type { SidecarManager } from "./sidecar.ts"

const APP_FILES = ["settings.json", "bot-keys.json", "last-engine-directory.json", "managed-qca-history.json", "qca-shell.json", "a2a-history.json", "a2a", "ssh-a2a"]
const APP_BACKUPS = "upgrade-backups", APP_BACKUP = /^\d{8}-\d{6}$/u, APP_BUILD = "last-app-build.json", KEPT = 3

/** Before anything reads or changes the profile: copies the app's own files when another build used them last. Never a reason not to start. */
export function backupAppFiles(userData: string, build: string, now = new Date()): void {
  try {
    const stamp = join(userData, APP_BUILD), text = `${JSON.stringify(build)}\n`
    if (readProfileFile(stamp) === text) return
    const files = APP_FILES.filter((name) => existsSync(join(userData, name)))
    if (files.length > 0) {
      const dir = join(userData, APP_BACKUPS), target = join(dir, now.toISOString().replace(/[-:]/gu, "").replace("T", "-").slice(0, 15)), partial = `${target}.partial`
      mkdirSync(partial, { recursive: true, mode: 0o700 })
      for (const name of files) cpSync(join(userData, name), join(partial, name), { recursive: true, preserveTimestamps: true })
      rmSync(target, { recursive: true, force: true })
      renameSync(partial, target)
      for (const name of readdirSync(dir).filter((item) => APP_BACKUP.test(item)).sort().slice(0, -KEPT)) rmSync(join(dir, name), { recursive: true, force: true })
    }
    writeProfileFile(stamp, text)
  } catch (error) { console.error(`[flybots] The app's own files could not be backed up: ${(error as NodeJS.ErrnoException).code ?? "error"}`) }
}

const BACKUP_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/u
export interface UpgradeBackupsDeps {
  sidecar: Pick<SidecarManager, "cliCommand" | "childEnv" | "view" | "stop" | "start">
  desktop: Pick<DesktopHooks, "confirmBackup">
  spawn?: Spawn
}

export class UpgradeBackups {
  readonly #deps: UpgradeBackupsDeps
  #busy = false
  constructor(deps: UpgradeBackupsDeps) { this.#deps = deps }

  #run(words: readonly string[], timeoutMs?: number): Promise<Record<string, unknown>> {
    const { sidecar, spawn } = this.#deps
    return engineCommand({ sidecar, failure: "备份没有处理成功", ...(spawn === undefined ? {} : { spawn }), ...(timeoutMs === undefined ? {} : { timeoutMs }) }, ["backup", ...words])
  }

  async list(): Promise<UpgradeBackupsView> {
    const { backups, skipped } = await this.#run(["list"])
    const rows = (Array.isArray(backups) ? backups : []) as Array<Record<string, unknown>>
    const missed = skipped as { at?: unknown; neededBytes?: unknown } | null | undefined
    return {
      backups: rows.filter(({ id, at, bytes }) => typeof id === "string" && BACKUP_ID.test(id) && typeof at === "number" && typeof bytes === "number")
        .map(({ id, at, bytes, reason }): UpgradeBackupView => ({ id: id as string, at: at as number, bytes: bytes as number, reason: reason === "restore" ? "restore" : "upgrade" })),
      ...(typeof missed?.at === "number" && typeof missed.neededBytes === "number" ? { skipped: { at: missed.at, neededBytes: missed.neededBytes } } : {}),
    }
  }

  async #confirmed(id: string, action: "restore" | "delete"): Promise<void> {
    const backup = (await this.list()).backups.find((item) => item.id === id)
    if (backup === undefined) throw new AgentApiError("not_found", "这个备份已经不在了。", 0)
    if (!(await (this.#deps.desktop.confirmBackup?.({ action, at: backup.at }) ?? false))) throw new AgentApiError("not_granted", "没有确认，所以什么都没有改变。", 0)
  }

  /** The engine is stopped meanwhile and started again whatever happens. */
  async restore(id: string): Promise<UpgradeBackupsView> {
    const { sidecar } = this.#deps
    // One that Flybots only attached to is not Flybots' to stop.
    if (sidecar.view.state === "attached") throw new AgentApiError("unavailable", "引擎不是由 Flybots 启动的。请先关闭它，再重新打开 Flybots 处理备份。", 0)
    if (this.#busy) throw new AgentApiError("unavailable", "正在恢复另一个备份，请稍等。", 0)
    this.#busy = true
    try {
      await this.#confirmed(id, "restore")
      await sidecar.stop()
      try { await this.#run(["restore", id], 60 * 60_000) } finally { await sidecar.start() }
      return await this.list()
    } finally { this.#busy = false }
  }

  async delete(id: string): Promise<UpgradeBackupsView> {
    await this.#confirmed(id, "delete")
    await this.#run(["delete", id])
    return await this.list()
  }
}
