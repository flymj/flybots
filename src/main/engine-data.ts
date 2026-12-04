import { lstatSync, readdirSync, statSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { readProfileFile, writeProfileFile } from "./profile-file.ts"

const recover = "Check that the original data directory is mounted and selected in Settings, or restore it from backup, then retry."
interface EngineDirectoryRecord { file: string; reportWriteFailure: (message: string) => void }
const sqliteSideFiles = ["registry.sqlite-wal", "registry.sqlite-shm", "registry.sqlite-journal"]
const hasSqliteSideFile = (entries: string[]): boolean => sqliteSideFiles.some(name => entries.includes(name))
const hasRegistry = (dir: string): boolean => {
  const registry = statSync(join(dir, "registry.sqlite"))
  return registry.isFile() && registry.size > 0
}

function accountRegistryProblem(users: string): string | null {
  for (const owner of readdirSync(users, { withFileTypes: true })) {
    if (!owner.isDirectory()) continue
    const dir = join(users, owner.name)
    const files = readdirSync(dir)
    if (files.includes("registry.sqlite")) {
      if (!hasRegistry(dir)) return `A VoxLoom account registry is empty or is not a regular file. ${recover}`
    } else if (hasSqliteSideFile(files) ||
               (files.includes("agent-homes") && readdirSync(join(dir, "agent-homes")).length > 0)) {
      return `A VoxLoom account has saved Agent data or SQLite side files but its registry.sqlite is missing. ${recover}`
    }
    // A newly registered account can legitimately have home/, tmp/, projects/ and settings.json before its first registry.
  }
  return null
}

// `voxloom up` creates its registry when missing. Inspect only directory entries and file metadata before spawning it.
export class EngineDataGuard {
  #establishedDir: string | undefined
  readonly #record: EngineDirectoryRecord | undefined

  constructor(record?: EngineDirectoryRecord) { this.#record = record }

  #lastReadyDir(): string | null {
    if (!this.#record) return null
    const text = readProfileFile(this.#record.file)
    if (text === null) return null // profiles from before the record was introduced
    const dir: unknown = JSON.parse(text)
    if (typeof dir !== "string" || !isAbsolute(dir) || dir.includes("\0")) throw new Error("Invalid engine directory record")
    return resolve(dir)
  }

  // A successful personal-engine startup creates a registry even when its first preflight saw a fresh directory.
  markReady(dir: string): void {
    this.#establishedDir = resolve(dir)
    if (!this.#record) return
    try {
      if (this.#lastReadyDir() !== this.#establishedDir) writeProfileFile(this.#record.file, `${JSON.stringify(this.#establishedDir)}\n`)
    } catch {
      this.#record.reportWriteFailure("Flybots could not save the engine data directory for the next launch. Check free space and profile permissions, then restart Flybots while the original data directory is mounted.")
    }
  }

  problem(dir: string, implicitDefault = false): string | null {
    dir = resolve(dir)
    let lastReady: string | null
    try { lastReady = this.#lastReadyDir() } catch {
      return "Flybots could not read the saved engine data directory record. Check profile permissions or restore last-engine-directory.json from backup, then retry."
    }
    try {
      const entries = lstatSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir) : []
      if (entries.includes("registry.sqlite")) {
        if (!hasRegistry(dir)) return `The VoxLoom registry is empty or is not a regular file. ${recover}`
        this.#establishedDir = dir
        return entries.includes("users") ? accountRegistryProblem(join(dir, "users")) : null
      }
      if (lastReady === dir || this.#establishedDir === dir || entries.includes("credentials.json") || hasSqliteSideFile(entries) ||
          (entries.includes("users") && readdirSync(join(dir, "users")).length > 0)) {
        return `The VoxLoom data directory has evidence of an earlier installation but registry.sqlite is missing. ${recover}`
      }
      if (implicitDefault && lastReady !== null && lastReady !== dir) {
        return "VoxLoom last ran in a different data directory. Select the original directory in Settings, or explicitly select the intended new directory, then restart Flybots."
      }
      return null
    } catch {
      return `Flybots could not inspect the VoxLoom data directory or its registry. Check directory permissions. ${recover}`
    }
  }
}
