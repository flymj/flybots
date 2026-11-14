// Settings the user can set by editing `settings.json` in the app's user-data directory (there is no settings UI in F1),
// and how they combine with the environment. Anything malformed is ignored rather than trusted.
import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"

export interface Settings {
  /** Path (or command name) of the voxloom binary. */
  voxloomBin?: string
  /** Data directory handed to `voxloom --data-dir`. Absolute. */
  dataDir?: string
}

const MAX = 4_096

export function readSettings(file: string): Settings {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, "utf8")) } catch { return {} }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const out: Settings = {}
  if (typeof record.voxloomBin === "string" && record.voxloomBin.trim() !== "" && record.voxloomBin.length <= MAX && !record.voxloomBin.includes("\0")) out.voxloomBin = record.voxloomBin.trim()
  if (typeof record.dataDir === "string" && isAbsolute(record.dataDir) && record.dataDir.length <= MAX && !record.dataDir.includes("\0")) out.dataDir = record.dataDir
  return out
}

/** Setting first, then the environment variable (empty values do not count). */
export function resolveDataDir(settings: Settings, env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (settings.dataDir !== undefined) return settings.dataDir
  const fromEnv = env.FLYBOTS_VOXLOOM_DATA_DIR?.trim()
  return fromEnv !== undefined && fromEnv !== "" && isAbsolute(fromEnv) ? fromEnv : undefined
}
