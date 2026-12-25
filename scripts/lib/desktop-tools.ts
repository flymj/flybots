// Stages the two programs Agents operate a computer with (src/main/desktop-tools.ts) from node_modules, where the lockfile pins them:
//   desktop-tools/agent-desktop/   agent-desktop and its helper for the target platform (the npm package has every platform's)
//   desktop-tools/playwright-cli/  @playwright/cli with the playwright-core it needs; the app runs it as Node, with a browser that is installed
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { hashFile } from "../../src/main/bundled-voxloom.ts"
import { AGENT_DESKTOP_FILE } from "../../src/shared/desktop-tools.ts"
import { checkBinaryForPlatform, type TargetPlatform } from "./package-lib.ts"

/** Packaged name -> name in the npm package. The program looks for its helper beside itself, under this name. */
export const AGENT_DESKTOP_FILES: Record<TargetPlatform, Record<string, string>> = {
  linux: { "agent-desktop": "agent-desktop-linux-x64", "agent-desktop-linux-clipboard-owner": "agent-desktop-linux-clipboard-owner-linux-x64" },
  macos: { "agent-desktop": "agent-desktop-darwin-arm64", "agent-desktop-macos-helper": "agent-desktop-macos-helper-darwin-arm64" },
}

/** The process that keeps the browser open. Its argument parser counts Electron's arguments differently from Node's unless this says how the script was started. */
const DAEMON = "lib/entry/cliDaemon.js"
/** The same file in the package. */
export const DAEMON_FILE = `playwright-cli/node_modules/playwright-core/${DAEMON}`
const DAEMON_LINE = "process.defaultApp = true; // Flybots: run by Electron as Node\n"

export function stageDesktopTools(dir: string, modules: string, platform: TargetPlatform): void {
  rmSync(dir, { recursive: true, force: true })
  const desktop = join(modules, "agent-desktop"), cli = join(modules, "@playwright", "cli")
  // The CLI needs its own version of playwright-core, not the one Flybots' tests use.
  const core = join(cli, "node_modules", "playwright-core")
  for (const path of [desktop, cli, core]) if (!existsSync(path)) throw new Error(`${path} is missing: run \`bun install --frozen-lockfile\``)

  const bin = join(dir, dirname(AGENT_DESKTOP_FILE))
  mkdirSync(bin, { recursive: true })
  for (const [name, source] of Object.entries(AGENT_DESKTOP_FILES[platform])) {
    const from = join(desktop, "bin", source)
    checkBinaryForPlatform(from, platform)
    if (hashFile(from).sha256 !== readFileSync(`${from}.sha256`, "utf8").trim()) throw new Error(`${from} does not match its checksum: remove node_modules/agent-desktop and run \`bun install --frozen-lockfile\``)
    copyFileSync(from, join(bin, name))
    chmodSync(join(bin, name), 0o755)
  }

  const target = join(dir, "playwright-cli", "node_modules")
  cpSync(cli, join(target, "@playwright", "cli"), { recursive: true, filter: (path) => path !== join(cli, "node_modules") })
  cpSync(core, join(target, "playwright-core"), { recursive: true, dereference: true })
  const daemon = join(dir, DAEMON_FILE)
  writeFileSync(daemon, DAEMON_LINE + readFileSync(daemon, "utf8"))

  const version = (path: string): string => (JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as { version: string }).version
  // agent-desktop's npm package names its licence and carries no copy of the text, which is the same one.
  copyFileSync(join(cli, "LICENSE"), join(dir, "LICENSE"))
  writeFileSync(join(dir, "NOTICE"), `Flybots includes these programs under the Apache License 2.0 (see LICENSE):\n\nagent-desktop ${version(desktop)}, https://github.com/vercel-labs/agent-desktop (unmodified)\n@playwright/cli ${version(cli)}, https://github.com/microsoft/playwright-cli (unmodified)\nplaywright-core ${version(core)}, https://github.com/microsoft/playwright (one line added at the top of ${DAEMON})\n`)
}
