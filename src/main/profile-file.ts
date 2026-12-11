import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { bestEffortFsync, writeBundleFile } from "./bundle-files.ts"

/** The rename succeeded. Callers must keep any credentials referenced by the visible file. */
export class ProfileSyncError extends AgentApiError {
  constructor() {
    super("unavailable", "The profile was updated, but the filesystem could not confirm it is on disk. Check the volume and reopen Flybots to verify the saved settings.", 0)
  }
}

export function readProfileFile(file: string): string | null {
  try {
    return readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // A dangling profile-file symlink must not be replaced with an empty configuration.
      try { if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return null } catch { /* report a read failure */ }
    }
    throw new AgentApiError("unavailable", "Flybots could not read the saved profile. Check that its directory is mounted and readable, then try again.", 0)
  }
}

export function writeProfileFile(file: string, text: string, options: { dirFsync?: (fd: number) => void; platform?: NodeJS.Platform } = {}): void {
  const directory = dirname(file)
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    // Exclusive 0600 temporary file in the same directory, fsync, close, then atomic rename.
    writeBundleFile(file, Buffer.from(text), { overwrite: true })
  } catch {
    throw new AgentApiError("unavailable", "Flybots could not save the profile. Check free space and write access, then try again.", 0)
  }
  if ((options.platform ?? process.platform) === "linux") {
    try {
      const fd = openSync(directory, "r")
      try { bestEffortFsync(fd, options.dirFsync ?? fsyncSync) } finally { closeSync(fd) }
    } catch { throw new ProfileSyncError() }
  }
}
