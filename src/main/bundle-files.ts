// The file side of Agent bundles: bounded reads and atomic, private writes. The page never names a path; the path comes
// from a native dialog in main.ts, and these functions only ever see that path. Plain node:fs, so tests use temp dirs.
import { closeSync, constants, fstatSync, fsyncSync, linkSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { randomBytes } from "node:crypto"

const FSYNC_UNSUPPORTED_CODES: ReadonlySet<string> = new Set(["EINVAL", "EOPNOTSUPP", "ENOTSUP", "EROFS", "EBADF"])
const LINK_UNSUPPORTED_CODES: ReadonlySet<string> = new Set(["EPERM", "EOPNOTSUPP", "ENOTSUP", "EXDEV", "EINVAL"])

/** Calls `fsyncSync(fd)` while tolerating errno codes returned by network/FUSE filesystems that do not support fsync. */
export function bestEffortFsync(fd: number, fsync: (descriptor: number) => void = fsyncSync): void {
  try {
    fsync(fd)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (typeof code === "string" && FSYNC_UNSUPPORTED_CODES.has(code)) return
    throw error
  }
}

/**
 * Publishes `temp` to `target` without replacing an existing entry. Uses a hard link when supported, and falls back
 * to an `O_CREAT | O_EXCL` copy when the filesystem does not support hard links (e.g., SMB/FUSE/shared mounts).
 */
export function publishWithoutOverwrite(
  temp: string,
  target: string,
  link: (existingPath: string, newPath: string) => void = linkSync,
): void {
  try {
    link(temp, target)
    unlinkSync(temp)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (typeof code !== "string" || !LINK_UNSUPPORTED_CODES.has(code)) throw error
  }
  const bytes = readFileSync(temp)
  const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    let offset = 0
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
    bestEffortFsync(fd)
  } finally {
    closeSync(fd)
  }
  unlinkSync(temp)
}

/** The Agent API contract's limit for a bundle upload (`AGENT_API_BUNDLE.maxBytes`, 72 MiB). */
export const BUNDLE_MAX_BYTES = 72 * 1024 * 1024
export const BUNDLE_EXTENSION = ".vxagent"

export type ReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "too_large"; size: number }
  | { ok: false; reason: "not_a_file" | "unreadable" }

/**
 * Reads a regular file of at most `maxBytes`. The size is checked on the open descriptor and the read itself stops one
 * byte past the limit, so a file that grows after the check still cannot exceed the bound in memory.
 */
export function readBundleFile(path: string, maxBytes: number = BUNDLE_MAX_BYTES): ReadResult {
  let fd: number
  try { fd = openSync(path, constants.O_RDONLY) } catch { return { ok: false, reason: "unreadable" } }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { ok: false, reason: "not_a_file" }
    if (stat.size > maxBytes) return { ok: false, reason: "too_large", size: stat.size }
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, maxBytes) + 1)
    let length = 0
    while (length < buffer.length) {
      const got = readSync(fd, buffer, length, buffer.length - length, null)
      if (got === 0) break
      length += got
    }
    if (length > maxBytes) return { ok: false, reason: "too_large", size: length }
    return { ok: true, bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, length) }
  } catch { return { ok: false, reason: "unreadable" } } finally { closeSync(fd) }
}

/**
 * Writes `bytes` to `path` through a temporary file in the same directory (mode 0600, flushed), so a reader never sees
 * half a file. Without `overwrite` the final step is a hard link, which fails with EEXIST when anything is at `path`:
 * the file the user did not agree to replace is never replaced, even if it appeared after the dialog closed.
 */
export function writeBundleFile(path: string, bytes: Uint8Array, options: { overwrite: boolean }): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`)
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
  try {
    try {
      let offset = 0
      while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
      bestEffortFsync(fd)
    } finally { closeSync(fd) }
    if (options.overwrite) renameSync(temp, path)
    else publishWithoutOverwrite(temp, path)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* already moved or gone */ }
    throw error
  }
}

/** A file name safe to offer in a save dialog: no directories, no control characters, ends in `.vxagent`. */
export function suggestedBundleName(serverName: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  let name = basename((serverName ?? "").replace(/\\/gu, "/")).replace(/[\u0000-\u001f\u007f<>:"|?*]/gu, "_").trim().replace(/^\.+/u, "")
  if (name === "") name = "agent"
  if (!name.toLowerCase().endsWith(BUNDLE_EXTENSION)) name = `${name}${BUNDLE_EXTENSION}`
  return name.slice(-120)
}
