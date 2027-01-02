import { describe, expect, test } from "bun:test"
import {
  buildNetworkStorageAdvice,
  detectNetworkStorage,
  findMountForPath,
  isNetworkFsType,
  isNetworkSingleInstanceFailure,
  parseDarwinMountOutput,
  parseLinuxMountInfo,
  parseLinuxProcMounts,
  resolveExistingAncestor,
  shouldWarnForSidecarFailure,
  unescapeMountField,
} from "../src/main/network-storage.ts"

const LINUX_MOUNTINFO = [
  "24 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
  "52 24 0:41 / /home rw,relatime shared:22 - autofs systemd-1 rw",
  "53 52 0:42 / /home rw,relatime shared:23 - nfs4 10.10.0.5:/export/home rw,vers=4.1",
  "61 24 0:50 / /mnt/share\\040drive rw,relatime - cifs //nas.corp/team rw",
  "74 24 0:60 / /cpfs rw,relatime - cpfs cpfs-cluster:/data rw",
  "75 24 0:61 / /work/gpfs rw,relatime - gpfs /dev/gpfs0 rw",
  "76 24 0:62 / /tmp rw,nosuid,nodev - tmpfs tmpfs rw",
  "77 24 0:63 / /mnt/oss rw,relatime - fuse.ossfs ossfs rw",
].join("\n")

const LINUX_PROC_MOUNTS = [
  "/dev/nvme0n1p1 / xfs rw,relatime 0 0",
  "systemd-1 /home autofs rw 0 0",
  "10.0.0.8:/lustre/home /home lustre rw 0 0",
  "sshuser@host:/srv /mnt/remote fuse.sshfs rw 0 0",
].join("\n")

const DARWIN_MOUNT = [
  "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
  "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
  "//alice@nas.local/home on /Volumes/CorpHome (smbfs, nodev, nosuid, mounted by alice)",
  "10.1.2.3:/exports/users on /Volumes/NfsUsers (nfs, nodev, nosuid)",
].join("\n")

describe("network storage mount parsing and classification", () => {
  test("unescapes octal mount fields and parses Linux mountinfo / proc mounts / macOS mount", () => {
    expect(unescapeMountField("/mnt/share\\040drive")).toBe("/mnt/share drive")

    const info = parseLinuxMountInfo(LINUX_MOUNTINFO)
    expect(info.find((m) => m.mountPoint === "/mnt/share drive")?.fsType).toBe("cifs")
    // Autofs followed by nfs4 on the exact same mount point resolves to the topmost nfs4 mount.
    expect(findMountForPath("/home/alice/.config/flybots", info)?.fsType).toBe("nfs4")
    expect(findMountForPath("/cpfs/alice/flybots", info)?.fsType).toBe("cpfs")
    expect(findMountForPath("/work/gpfs/u/flybots", info)?.fsType).toBe("gpfs")
    expect(findMountForPath("/mnt/oss/flybots", info)?.fsType).toBe("fuse.ossfs")
    expect(findMountForPath("/tmp/flybots", info)?.fsType).toBe("tmpfs")
    expect(findMountForPath("/var/local/flybots", info)?.fsType).toBe("ext4")

    const proc = parseLinuxProcMounts(LINUX_PROC_MOUNTS)
    expect(findMountForPath("/home/bob/.config/flybots", proc)?.fsType).toBe("lustre")
    expect(findMountForPath("/mnt/remote/flybots", proc)?.fsType).toBe("fuse.sshfs")

    const mac = parseDarwinMountOutput(DARWIN_MOUNT)
    expect(findMountForPath("/Volumes/CorpHome/flybots", mac)?.fsType).toBe("smbfs")
    expect(findMountForPath("/Volumes/NfsUsers/alice/flybots", mac)?.fsType).toBe("nfs")
    expect(findMountForPath("/Users/alice/Library/Application Support/Flybots", mac)?.fsType).toBe("apfs")
  })

  test("distinguishes network/cluster filesystems from local filesystems", () => {
    for (const fsType of ["nfs", "nfs4", "cifs", "smbfs", "gpfs", "lustre", "cpfs", "ceph", "glusterfs", "beegfs", "afs", "fuse.sshfs", "fuse.ossfs", "fuse.juicefs", "9p", "vboxsf"]) {
      expect(isNetworkFsType(fsType)).toBe(true)
    }
    expect(isNetworkFsType("fuse", "10.0.0.9:/vol/home")).toBe(true)
    expect(isNetworkFsType("fuse", "//fileserver/share")).toBe(true)

    for (const local of ["ext4", "xfs", "btrfs", "zfs", "tmpfs", "overlay", "apfs", "hfs", "ntfs", "vfat", "autofs"]) {
      expect(isNetworkFsType(local)).toBe(false)
    }
  })

  test("detects Linux, macOS, Windows UNC, and symlinked non-existent paths without false positives", () => {
    const readLinux = (file: string) => {
      if (file === "/proc/self/mountinfo") return LINUX_MOUNTINFO
      throw new Error("not found")
    }
    const symlinkRealpath = (p: string) => {
      if (p === "/opt/user") return "/home/alice"
      if (p === "/home/alice" || p === "/local/disk") return p
      throw new Error("ENOENT")
    }
    expect(resolveExistingAncestor("/opt/user/.config/flybots", symlinkRealpath)).toBe("/home/alice/.config/flybots")

    const viaSymlink = detectNetworkStorage("/opt/user/.config/flybots", {
      platform: "linux",
      readFile: readLinux,
      realpath: symlinkRealpath,
    })
    expect(viaSymlink).toEqual({
      path: "/opt/user/.config/flybots",
      mountPoint: "/home",
      fsType: "nfs4",
      source: "10.10.0.5:/export/home",
    })

    const localLinux = detectNetworkStorage("/local/disk/flybots", {
      platform: "linux",
      readFile: readLinux,
      realpath: (p) => p,
    })
    expect(localLinux).toBeNull()

    const fallbackProc = detectNetworkStorage("/home/bob/.config/flybots", {
      platform: "linux",
      readFile: (file) => {
        if (file === "/proc/mounts") return LINUX_PROC_MOUNTS
        throw new Error("no mountinfo")
      },
      realpath: (p) => p,
    })
    expect(fallbackProc?.fsType).toBe("lustre")

    const macSmb = detectNetworkStorage("/Volumes/CorpHome/flybots", {
      platform: "darwin",
      execMount: () => DARWIN_MOUNT,
      realpath: (p) => p,
    })
    expect(macSmb?.fsType).toBe("smbfs")

    const macLocal = detectNetworkStorage("/Users/alice/Library/Application Support/Flybots", {
      platform: "darwin",
      execMount: () => DARWIN_MOUNT,
      realpath: (p) => p,
    })
    expect(macLocal).toBeNull()

    const winUnc = detectNetworkStorage("\\\\fileserver\\home\\alice\\flybots", { platform: "win32" })
    expect(winUnc?.fsType).toBe("unc")
    expect(detectNetworkStorage("C:\\Users\\alice\\AppData\\Roaming\\Flybots", { platform: "win32" })).toBeNull()
  })
})

describe("startup failure classification and user guidance copy", () => {
  test("isNetworkSingleInstanceFailure only flags missing or foreign-host locks on network mounts", () => {
    const baseDeps = {
      platform: "linux" as const,
      readFile: () => LINUX_MOUNTINFO,
      realpath: (p: string) => p,
      hostname: () => "vdi-02",
    }
    // Same host already running -> normal second launch, do NOT pop up error.
    expect(isNetworkSingleInstanceFailure("/home/alice/.config/flybots", {
      ...baseDeps,
      readlink: () => "vdi-02-12345",
    })).toBeNull()

    // Lock held by another host sharing NFS home -> network storage failure!
    expect(isNetworkSingleInstanceFailure("/home/alice/.config/flybots", {
      ...baseDeps,
      readlink: () => "vdi-01-9988",
    })?.fsType).toBe("nfs4")

    // Lock file could not be created / read on SMB/NFS -> network storage failure!
    expect(isNetworkSingleInstanceFailure("/mnt/share drive/flybots", {
      ...baseDeps,
      readlink: () => { throw new Error("ENOENT") },
    })?.fsType).toBe("cifs")

    // Local disk lock failure -> never attributed to network storage.
    expect(isNetworkSingleInstanceFailure("/var/local/flybots", {
      ...baseDeps,
      readlink: () => { throw new Error("ENOENT") },
    })).toBeNull()
  })

  test("shouldWarnForSidecarFailure distinguishes service failures from missing/corrupt installs", () => {
    expect(shouldWarnForSidecarFailure({ state: "running" })).toBe(false)
    expect(shouldWarnForSidecarFailure({ state: "starting" })).toBe(false)
    expect(shouldWarnForSidecarFailure({ state: "not_installed" })).toBe(false)
    expect(shouldWarnForSidecarFailure({ state: "failed", reason: "Checksum mismatch. Reinstall Flybots, or set voxloomBin." })).toBe(false)
    expect(shouldWarnForSidecarFailure({ state: "failed", reason: "could not start /opt/voxloom: ENOENT" })).toBe(false)
    expect(shouldWarnForSidecarFailure({ state: "failed", reason: "voxloom up exited (code 1): SQLITE_BUSY: database is locked" })).toBe(true)
    expect(shouldWarnForSidecarFailure({ state: "failed", reason: "Another program is using Flybots' data directory" })).toBe(true)
    expect(shouldWarnForSidecarFailure({ state: "already_running_elsewhere" })).toBe(true)
  })

  test("buildNetworkStorageAdvice produces concise Chinese guidance with both bash and csh commands", () => {
    const nfsMatch = { path: "/home/alice/.config/flybots", mountPoint: "/home", fsType: "nfs4" }
    const advice = buildNetworkStorageAdvice({
      userData: "/home/alice/.config/flybots",
      engineDataDir: "/home/alice/.config/flybots/voxloom",
      detect: (p) => p.startsWith("/home/") ? { ...nfsMatch, path: p } : null,
    })
    expect(advice).not.toBeNull()
    expect(advice!.envVars).toEqual(["FLYBOTS_USER_DATA"])
    expect(advice!.bashCommand).toBe("export FLYBOTS_USER_DATA=/本地磁盘路径/flybots")
    expect(advice!.cshCommand).toBe("setenv FLYBOTS_USER_DATA /本地磁盘路径/flybots")
    expect(advice!.detail).toContain("nfs4")
    expect(advice!.detail).toContain("bash / zsh")
    expect(advice!.detail).toContain("csh / tcsh")
    expect(advice!.detail).toContain(advice!.bashCommand)
    expect(advice!.detail).toContain(advice!.cshCommand)
    expect(advice!.settingsOverrideNote).toBe(false)

    // Local userData with network engine dataDir saved in Settings -> advises FLYBOTS_VOXLOOM_DATA_DIR + settings note.
    const engineOnly = buildNetworkStorageAdvice({
      userData: "/local/flybots",
      engineDataDir: "/cpfs/alice/voxloom",
      settingsDataDir: "/cpfs/alice/voxloom",
      detect: (p) => p.startsWith("/cpfs/") ? { path: p, mountPoint: "/cpfs", fsType: "cpfs" } : null,
    })
    expect(engineOnly).not.toBeNull()
    expect(engineOnly!.envVars).toEqual(["FLYBOTS_VOXLOOM_DATA_DIR"])
    expect(engineOnly!.bashCommand).toBe("export FLYBOTS_VOXLOOM_DATA_DIR=/本地磁盘路径/voxloom")
    expect(engineOnly!.cshCommand).toBe("setenv FLYBOTS_VOXLOOM_DATA_DIR /本地磁盘路径/voxloom")
    expect(engineOnly!.settingsOverrideNote).toBe(true)
    expect(engineOnly!.detail).toContain("设置 → 引擎与备份")

    // Both local -> null (no popup).
    expect(buildNetworkStorageAdvice({
      userData: "/local/flybots",
      engineDataDir: "/local/flybots/voxloom",
      detect: () => null,
    })).toBeNull()
  })
})
