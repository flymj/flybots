import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)

export function writableMacBundle(executable: string): string | null {
  const bundle = dirname(dirname(dirname(executable)))
  if (basename(bundle) !== "Flybots.app" || bundle.includes("/AppTranslocation/") || bundle.startsWith("/Volumes/")) return null
  try {
    accessSync(dirname(bundle), constants.W_OK)
    return realpathSync(bundle) === bundle ? bundle : null
  } catch { return null }
}

// Keep both bundles on one filesystem. Only the detached helper survives Electron's exit.
export const replaceAfterExit = `
parent=$1 target=$2 work=$3 staged=$4
shift 4
while kill -0 "$parent" 2>/dev/null; do /bin/sleep 0.2; done
backup="$work/previous.app"
if /bin/mv "$target" "$backup"; then
  if /bin/mv "$staged" "$target"; then
    if /usr/bin/open -n "$target" --args "$@"; then
      /bin/rm -rf "$work"
      exit 0
    fi
    /bin/mv "$target" "$staged" || exit 1
  fi
  /bin/mv "$backup" "$target" || exit 1
fi
/usr/bin/open -n "$target" --args "$@"
/bin/rm -rf "$work"
/usr/bin/osascript -e 'display alert "Flybots 更新失败" message "无法替换或打开新版本。请检查应用程序目录的权限后重试。"'
exit 1
`

export async function installMacUpdate(bundle: string, archivePath: string, version: string, args: string[], quitting: () => boolean): Promise<void> {
  const work = mkdtempSync(join(dirname(bundle), ".flybots-update-"))
  try {
    const staged = join(work, `Flybots-${version}-macOS15-arm64`, "Flybots.app")
    await exec("/usr/bin/ditto", ["-x", "-k", archivePath, work])
    if (realpathSync(staged) !== staged) throw new Error()
    const plist = join(staged, "Contents", "Info.plist")
    for (const [key, expected] of [["CFBundleIdentifier", "family.fly.flybots"], ["CFBundleShortVersionString", version]] as const) {
      const result = await exec("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist])
      if (result.stdout.trim() !== expected) throw new Error()
    }
    await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", staged])
    if (quitting()) throw new Error()
    const helper = spawn("/bin/sh", ["-c", replaceAfterExit, "flybots-update", String(process.pid), bundle, work, staged, ...args], {
      detached: true, stdio: "ignore", cwd: "/",
    })
    await once(helper, "spawn")
    helper.unref()
  } catch {
    rmSync(work, { recursive: true, force: true })
    throw new Error("无法解压或验证新版应用，请检查磁盘空间后重试，或从发布页重新安装。")
  }
}
