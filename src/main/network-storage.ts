// Detects when Flybots' data directory lives on a network/shared filesystem (NFS, SMB/CIFS, GPFS, Lustre, CPFS,
// FUSE object/remote mounts, etc.) and formats concise recovery instructions with both bash and csh commands.
// Pure Node.js (no Electron import) so every detection and formatting rule is unit-tested directly.
import { execFileSync } from "node:child_process"
import { readFileSync, readlinkSync, realpathSync } from "node:fs"
import { hostname as osHostname } from "node:os"
import { dirname, join, resolve } from "node:path"

export interface MountEntry {
  mountPoint: string
  fsType: string
  source: string
}

export interface NetworkStorageMatch {
  path: string
  mountPoint: string
  fsType: string
  source?: string
}

export interface NetworkStorageAdvice {
  match: NetworkStorageMatch
  envVars: readonly ("FLYBOTS_USER_DATA" | "FLYBOTS_VOXLOOM_DATA_DIR")[]
  bashCommand: string
  cshCommand: string
  title: string
  message: string
  detail: string
  settingsOverrideNote: boolean
}

export interface DetectDeps {
  platform?: NodeJS.Platform
  readFile?: (file: string) => string
  execMount?: () => string
  realpath?: (target: string) => string
}

const LOCAL_FS_TYPES = new Set([
  "ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "reiserfs",
  "tmpfs", "ramfs", "overlay", "overlayfs", "squashfs",
  "vfat", "fat", "exfat", "msdos", "ntfs", "ntfs3",
  "apfs", "hfs", "hfs+", "devfs", "devtmpfs", "proc", "sysfs", "cgroup", "cgroup2", "autofs", "tracefs", "debugfs",
])

const NETWORK_FS_TYPES = new Set([
  // NFS / SMB / AFP / WebDAV
  "nfs", "nfs4", "nfsd", "fuse.nfs",
  "cifs", "smb", "smb2", "smb3", "smbfs", "fuse.smbnetfs",
  "afpfs", "webdav", "davfs", "fuse.davfs", "ncpfs", "coda", "ftp", "fuse.curlftpfs",
  // Enterprise / HPC / EDA / Cloud cluster filesystems
  "gpfs", "spectrumscale", "lustre", "cpfs",
  "ceph", "fuse.ceph", "glusterfs", "fuse.glusterfs",
  "beegfs", "panfs", "afs", "openafs", "kafs",
  "ocfs2", "gfs", "gfs2",
  // Shared VM / FUSE remote & object-storage mounts
  "9p", "vboxsf", "vmhgfs", "fuse.vmhgfs-fuse",
  "sshfs", "fuse.sshfs", "ossfs", "fuse.ossfs", "s3fs", "fuse.s3fs",
  "gcsfuse", "fuse.gcsfuse", "rclone", "fuse.rclone",
  "juicefs", "fuse.juicefs", "jindofs", "fuse.jindofs", "alluxio", "fuse.alluxio",
  "fuse.alinas", "fuse.nas", "fuse.cfs", "fuse.cfs-turbo", "fuse.eofs", "fuse.pfs", "fuse.sfs",
  "fuse.goofys", "fuse.mountpoint-s3", "fuse.gvfsd-fuse", "fuse.kio-fuse",
])

const NETWORK_SOURCE_PATTERN = /^(?:\/\/[^/]+\/|(?:[a-zA-Z0-9._-]{2,}|\[[0-9a-fA-F:]+\]):\/)/u
const WINDOWS_UNC_PATTERN = /^(\\\\[^\\]+\\[^\\]+)(?:\\|$)/u

/** Decodes octal escape sequences emitted by the Linux kernel in /proc/self/mountinfo and /proc/mounts. */
export function unescapeMountField(raw: string): string {
  return raw.replace(/\\([0-7]{3})/gu, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)))
}

/** Parses Linux `/proc/self/mountinfo` entries in mount order. */
export function parseLinuxMountInfo(text: string): MountEntry[] {
  const entries: MountEntry[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed === "") continue
    const sep = trimmed.indexOf(" - ")
    if (sep < 0) continue
    const left = trimmed.slice(0, sep).split(" ")
    const right = trimmed.slice(sep + 3).split(" ")
    if (left.length < 5 || right.length < 2) continue
    entries.push({
      mountPoint: unescapeMountField(left[4]!),
      fsType: unescapeMountField(right[0]!),
      source: unescapeMountField(right[1]!),
    })
  }
  return entries
}

/** Parses Linux `/proc/mounts` entries in mount order. */
export function parseLinuxProcMounts(text: string): MountEntry[] {
  const entries: MountEntry[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const fields = trimmed.split(/\s+/u)
    if (fields.length < 3) continue
    entries.push({
      source: unescapeMountField(fields[0]!),
      mountPoint: unescapeMountField(fields[1]!),
      fsType: unescapeMountField(fields[2]!),
    })
  }
  return entries
}

/** Parses macOS `/sbin/mount` output (`<source> on <mountPoint> (<fsType>, ...)`). */
export function parseDarwinMountOutput(text: string): MountEntry[] {
  const entries: MountEntry[] = []
  for (const line of text.split("\n")) {
    const match = /^(.+?)\s+on\s+(.+?)\s+\(([^,)]+)/u.exec(line.trim())
    if (match === null) continue
    entries.push({
      source: match[1]!,
      mountPoint: match[2]!,
      fsType: match[3]!.trim(),
    })
  }
  return entries
}

export function isNetworkFsType(fsType: string, source = ""): boolean {
  const lower = fsType.trim().toLowerCase()
  if (lower === "" || LOCAL_FS_TYPES.has(lower)) return false
  if (NETWORK_FS_TYPES.has(lower)) return true
  if (lower.startsWith("nfs") || lower.startsWith("smb") || lower.startsWith("cifs")) return true
  if (NETWORK_SOURCE_PATTERN.test(source.trim())) return true
  return false
}

/** Finds the deepest matching mount for a POSIX path; on identical mount points (e.g. autofs + nfs4), the last entry wins. */
export function findMountForPath(targetPath: string, mounts: readonly MountEntry[]): MountEntry | null {
  const normalized = targetPath.length > 1 ? targetPath.replace(/\/+$/u, "") : targetPath
  let best: MountEntry | null = null
  let bestLen = -1
  for (const entry of mounts) {
    const mp = entry.mountPoint.length > 1 ? entry.mountPoint.replace(/\/+$/u, "") : entry.mountPoint
    const matched = mp === "/"
      ? normalized.startsWith("/")
      : normalized === mp || normalized.startsWith(`${mp}/`)
    if (!matched) continue
    if (mp.length >= bestLen) {
      best = entry
      bestLen = mp.length
    }
  }
  return best
}

/** Resolves symlinks on the deepest existing ancestor so non-existent leaf paths under a symlinked network home still match. */
export function resolveExistingAncestor(targetPath: string, realpath: (p: string) => string = realpathSync): string {
  const abs = resolve(targetPath)
  const tail: string[] = []
  let current = abs
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = realpath(current)
      return tail.length === 0 ? real : join(real, ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return abs
      const base = current.slice(parent === "/" ? 1 : parent.length + 1)
      if (base !== "") tail.push(base)
      current = parent
    }
  }
  return abs
}

/** Detects whether `targetPath` sits on a network or shared filesystem. Never throws. */
export function detectNetworkStorage(targetPath: string, deps: DetectDeps = {}): NetworkStorageMatch | null {
  if (typeof targetPath !== "string" || targetPath.trim() === "") return null
  const platform = deps.platform ?? process.platform

  if (platform === "win32") {
    const unc = WINDOWS_UNC_PATTERN.exec(targetPath)
    if (unc === null) return null
    return { path: targetPath, mountPoint: unc[1]!, fsType: "unc", source: unc[1]! }
  }

  const resolvedPath = resolveExistingAncestor(targetPath, deps.realpath)

  if (platform === "linux") {
    const readFile = deps.readFile ?? ((file: string) => readFileSync(file, "utf8"))
    let mounts: MountEntry[] = []
    try { mounts = parseLinuxMountInfo(readFile("/proc/self/mountinfo")) } catch { /* fallback below */ }
    if (mounts.length === 0) {
      try { mounts = parseLinuxProcMounts(readFile("/proc/mounts")) } catch { return null }
    }
    const found = findMountForPath(resolvedPath, mounts)
    if (found === null || !isNetworkFsType(found.fsType, found.source)) return null
    return {
      path: targetPath,
      mountPoint: found.mountPoint,
      fsType: found.fsType,
      ...(found.source !== "" ? { source: found.source } : {}),
    }
  }

  if (platform === "darwin") {
    const execMount = deps.execMount ?? (() => execFileSync("/sbin/mount", [], { encoding: "utf8", timeout: 2_000 }))
    let output: string
    try { output = execMount() } catch { return null }
    const mounts = parseDarwinMountOutput(output)
    const found = findMountForPath(resolvedPath, mounts)
    if (found === null || !isNetworkFsType(found.fsType, found.source)) return null
    return {
      path: targetPath,
      mountPoint: found.mountPoint,
      fsType: found.fsType,
      ...(found.source !== "" ? { source: found.source } : {}),
    }
  }

  return null
}

/**
 * Called only after `app.requestSingleInstanceLock()` returned false.
 * Returns a NetworkStorageMatch when the lock failed because `userData` is on a network drive
 * (lock symlink missing/uncreatable, or held by another host sharing the same network home),
 * and returns null for a normal second launch on the same machine.
 */
export function isNetworkSingleInstanceFailure(
  userData: string,
  deps: DetectDeps & { readlink?: (file: string) => string; hostname?: () => string } = {},
): NetworkStorageMatch | null {
  const platform = deps.platform ?? process.platform
  if (platform !== "linux") return null
  const match = detectNetworkStorage(userData, deps)
  if (match === null) return null

  const readlink = deps.readlink ?? ((file: string) => readlinkSync(file, "utf8"))
  const host = (deps.hostname ?? osHostname)()
  try {
    const target = readlink(join(userData, "SingletonLock"))
    // Chromium writes `<hostname>-<pid>` into SingletonLock on Linux.
    const lockHost = target.replace(/-\d+$/u, "")
    if (lockHost !== "" && lockHost !== host) return match
    return null
  } catch {
    // Missing or unreadable SingletonLock after requestSingleInstanceLock() failed indicates FS lock/symlink failure.
    return match
  }
}

/** True when a local VoxLoom sidecar failure indicates the engine cannot serve (excluding missing/corrupt binary errors). */
export function shouldWarnForSidecarFailure(view: { state: string; reason?: string }): boolean {
  if (view.state === "already_running_elsewhere") return true
  if (view.state !== "failed") return false
  const reason = view.reason ?? ""
  if (/Reinstall Flybots|could not start .*ENOENT/iu.test(reason)) return false
  return true
}

const SAMPLE_USER_DATA = "/本地磁盘路径/flybots"
const SAMPLE_VOXLOOM_DATA = "/本地磁盘路径/voxloom"

/**
 * Checks whether Flybots' active data directories live on network storage and builds a concise user-facing warning
 * with both `bash / zsh` and `csh / tcsh` commands.
 */
export function buildNetworkStorageAdvice(options: {
  userData: string
  engineDataDir?: string | undefined
  explicitEnvDataDir?: string | undefined
  settingsDataDir?: string | undefined
  detect?: ((targetPath: string) => NetworkStorageMatch | null) | undefined
}): NetworkStorageAdvice | null {
  const detect = options.detect ?? ((p: string) => detectNetworkStorage(p))
  const userMatch = detect(options.userData)
  const explicitEnvMatch = options.explicitEnvDataDir !== undefined && options.explicitEnvDataDir !== ""
    ? detect(options.explicitEnvDataDir)
    : null
  const engineMatch = options.engineDataDir !== undefined && options.engineDataDir !== ""
    ? detect(options.engineDataDir)
    : null

  if (userMatch === null && engineMatch === null && explicitEnvMatch === null) return null

  const envVars: ("FLYBOTS_USER_DATA" | "FLYBOTS_VOXLOOM_DATA_DIR")[] = []
  const bashLines: string[] = []
  const cshLines: string[] = []

  if (userMatch !== null) {
    envVars.push("FLYBOTS_USER_DATA")
    bashLines.push(`export FLYBOTS_USER_DATA=${SAMPLE_USER_DATA}`)
    cshLines.push(`setenv FLYBOTS_USER_DATA ${SAMPLE_USER_DATA}`)
  }
  const needEngineVar = (userMatch === null && engineMatch !== null) || explicitEnvMatch !== null
  if (needEngineVar) {
    envVars.push("FLYBOTS_VOXLOOM_DATA_DIR")
    bashLines.push(`export FLYBOTS_VOXLOOM_DATA_DIR=${SAMPLE_VOXLOOM_DATA}`)
    cshLines.push(`setenv FLYBOTS_VOXLOOM_DATA_DIR ${SAMPLE_VOXLOOM_DATA}`)
  }

  const primary = userMatch ?? explicitEnvMatch ?? engineMatch!
  const bashCommand = bashLines.join("\n")
  const cshCommand = cshLines.join("\n")
  const settingsOverrideNote = userMatch === null && options.settingsDataDir !== undefined && engineMatch !== null

  const indent = (cmd: string) => cmd.split("\n").map((line) => `  ${line}`).join("\n")
  const detailLines = [
    `当前目录：${primary.path}（${primary.fsType}）`,
    "",
    "网盘不支持本地数据库锁等特性，会导致 Flybots 无法正常服务。",
    "请在本地磁盘找一个可写目录（如 /local/flybots 或 /data/flybots），设置环境变量后重启：",
    "",
    "bash / zsh：",
    indent(bashCommand),
    "",
    "csh / tcsh：",
    indent(cshCommand),
    "",
    "写入 ~/.bashrc 或 ~/.cshrc 后可长期生效。",
  ]
  if (settingsOverrideNote) {
    detailLines.push("注：你之前在「设置 → 引擎与备份」中手动指定了网盘目录，请一并改选本地路径或清空。")
  }

  return {
    match: primary,
    envVars,
    bashCommand,
    cshCommand,
    title: "Flybots 无法在网盘中正常服务",
    message: "检测到数据目录位于网盘，无法正常启动服务",
    detail: detailLines.join("\n"),
    settingsOverrideNote,
  }
}
