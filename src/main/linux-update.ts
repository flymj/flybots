import { execFile } from "node:child_process"
import { promisify } from "node:util"

type Reply = { status: "current" | "available" | "installed"; version: string }
type Notice = { message: string; detail: string; action?: string }
const exec = promisify(execFile)
const stableVersion = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/

/** Runs the installed build's own updater. No renderer-supplied path, version or options. */
export async function runPackageUpdate(launcher: string, expected?: string): Promise<Reply> {
  const args = expected === undefined ? ["update", "--json", "--check"] : ["update", "--json", "--expect-version", expected]
  let stdout: string
  try {
    ;({ stdout } = await exec(launcher, args, { encoding: "utf8", maxBuffer: 64 * 1024 }))
  } catch (err) {
    const detail = (err as { stderr?: string }).stderr?.trim().slice(0, 2048)
    throw new Error(detail || "The update helper could not run. Check that the Flybots launcher and Python 3 are installed.")
  }
  const reply = JSON.parse(stdout)
  if (!reply || !["current", "available", "installed"].includes(reply.status) || typeof reply.version !== "string" || !stableVersion.test(reply.version)) {
    throw new Error("The installed update helper returned an unrecognized result.")
  }
  return { status: reply.status, version: reply.version }
}

export function linuxUpdateAction(opts: {
  runningVersion: string
  run(expected?: string): Promise<Reply>
  notice(notice: Notice): Promise<boolean>
  restart(version: string): void
}): () => Promise<void> {
  let active: Promise<void> | undefined
  const check = async () => {
    try {
      const release = await opts.run()
      if (release.status === "current" && release.version === opts.runningVersion) {
        await opts.notice({ message: `Flybots ${release.version} is up to date.`, detail: "The shared release directory has no newer version." })
        return
      }
      if (release.status === "installed") throw new Error("Checking for updates returned an unexpected installation result.")
      const installed = release.status === "current"
      const approved = await opts.notice({
        message: installed ? `Restart to use Flybots ${release.version}?` : `Install Flybots ${release.version} and restart?`,
        detail: `You are running ${opts.runningVersion}. ${installed ? "The new version is already installed." : "Flybots will verify the package and install it in your user directory."} Restarting stops the engines started by this app and can interrupt active tasks.`,
        action: installed ? "Restart" : "Install and restart",
      })
      if (!approved) return
      if (!installed) {
        const result = await opts.run(release.version)
        if ((result.status !== "installed" && result.status !== "current") || result.version !== release.version) {
          throw new Error("The installed version changed during the update. Check for updates again.")
        }
      }
      opts.restart(release.version)
    } catch (err) {
      await opts.notice({ message: "Flybots could not complete the update.", detail: `${err instanceof Error ? err.message : "The updater did not complete."}\n\nCheck that the family share is mounted and that your local install directory is writable, then try again.` })
    }
  }
  return () => active ??= check().finally(() => { active = undefined })
}
