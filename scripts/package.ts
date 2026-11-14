// Packages the built app: `bun scripts/package.ts linux|macos [--voxloom PATH]` (or `bun run package:linux|macos`).
//
//   linux  release/Flybots-<version>-linux-x64.tar.gz (+ .sha256): the app, a launcher, install.sh and uninstall.sh.
//   macos  release/Flybots-<version>-macOS15-arm64.{zip,dmg} (+ .sha256), ad-hoc signed. Runs to completion on macOS only:
//          on another system it builds the unsigned .app with electron-builder (that validates the configuration) and stops.
//
// The VoxLoom binary is an INPUT, never built here: `--voxloom <path>` or FLYBOTS_VOXLOOM_BINARY names a binary built with
// VoxLoom's own `bun run compile`. It is copied to resources/voxloom/voxloom with a manifest (sha256, size, version) that
// the app checks before it ever starts it. Without one the package has no bundled VoxLoom and says so.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { build } from "./build.ts"
import { stageLinuxFiles, stageVoxloom, type TargetPlatform } from "./lib/package-lib.ts"

const root = resolve(import.meta.dir, "..")
const stage = join(root, ".package")
const release = join(root, "release")
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }

function fail(message: string): never { console.error(`package: ${message}`); process.exit(1) }

const args = process.argv.slice(2)
const platform = args[0] as TargetPlatform | undefined
if (platform !== "linux" && platform !== "macos") fail("usage: bun scripts/package.ts <linux|macos> [--voxloom PATH] [--validate-only]")
const valueOf = (flag: string): string | undefined => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined }
const voxloomArg = valueOf("--voxloom") ?? (process.env.FLYBOTS_VOXLOOM_BINARY?.trim() || undefined)
if (args.includes("--voxloom") && voxloomArg === undefined) fail("--voxloom needs a path")
const validateOnly = args.includes("--validate-only")
const onMac = process.platform === "darwin"
const identity = process.env.FLYBOTS_CODESIGN_IDENTITY?.trim() || "-"

function run(command: string, commandArgs: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const result = spawnSync(command, commandArgs, { cwd: options.cwd ?? root, env: options.env ?? process.env, stdio: "inherit" })
  if (result.status !== 0) fail(`${command} ${commandArgs.slice(0, 2).join(" ")} failed (${result.status ?? result.signal})`)
}
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex")

// 1. The app itself.
console.log("package: building dist/")
await build()
if (!existsSync(join(root, "assets", "icons", "512x512.png")) || !existsSync(join(root, "assets", "icon.icns"))) fail("the app icons are missing; run `bun scripts/make-tray-icons.ts`")

// 2. The VoxLoom sidecar, as an input.
const voxloom = voxloomArg === undefined ? null : resolve(voxloomArg)
const manifest = stageVoxloom(join(stage, "voxloom"), voxloom, {
  platform,
  arch: platform === "linux" ? "x64" : "arm64",
  // On macOS a binary needs a signature to run on Apple silicon, and signing rewrites the file, so it happens before the manifest hashes it.
  prepare: platform === "macos" && onMac ? (path) => run("/usr/bin/codesign", ["--force", "--sign", identity, path]) : undefined,
})
if (manifest === null) console.log("package: NO VoxLoom is bundled (no --voxloom / FLYBOTS_VOXLOOM_BINARY). The app will use the `voxloom` on the user's PATH.")
else console.log(`package: bundled VoxLoom ${manifest.version ?? "(version unknown: --version printed nothing usable)"} sha256 ${manifest.sha256} (${manifest.size} bytes)`)

// 3. electron-builder.
const builder = join(root, "node_modules", ".bin", "electron-builder")
if (!existsSync(builder)) fail("electron-builder is not installed; run `bun install`")
const electronDist = join(root, "node_modules", "electron", "dist")
const builderEnv = { ...process.env }
if (platform === "linux") {
  stageLinuxFiles(join(stage, "linux"), root, version)
  rmSync(join(release, `Flybots-${version}-linux-x64.tar.gz`), { force: true })
  // The Electron binary installed for `bun run start` is the right one for a Linux x64 build: no second download.
  const local = process.platform === "linux" && process.arch === "x64" && existsSync(join(electronDist, "electron"))
  run(builder, ["--config", "electron-builder.linux.yml", "--linux", "tar.gz", "--x64", "--publish", "never", ...(local ? [`-c.electronDist=${electronDist}`] : [])], { env: builderEnv })
  const artifact = join(release, `Flybots-${version}-linux-x64.tar.gz`)
  if (!existsSync(artifact)) fail(`electron-builder did not produce ${artifact}`)
  const hash = sha256(artifact)
  writeFileSync(`${artifact}.sha256`, `${hash}  Flybots-${version}-linux-x64.tar.gz\n`)
  console.log(`package: ${artifact}\npackage: sha256 ${hash}\npackage: ${manifest === null ? "WITHOUT a bundled VoxLoom" : `with the bundled VoxLoom ${manifest.version ?? "(version unknown)"}`}`)
} else {
  rmSync(join(release, "mac-arm64"), { recursive: true, force: true })
  run(builder, ["--config", "electron-builder.yml", "--mac", "dir", "--arm64", "--publish", "never"], { env: builderEnv })
  const app = join(release, "mac-arm64", "Flybots.app")
  if (!existsSync(app)) fail(`electron-builder did not produce ${app}`)
  if (!onMac) {
    console.log(`package: built the unsigned ${app} on a non-macOS system (the configuration loaded and electron-builder accepted it).`)
    if (validateOnly) process.exit(0)
    console.error("package: stopping here: signing, the zip and the dmg need macOS (codesign, ditto, hdiutil). THIS IS NOT A DISTRIBUTABLE PACKAGE.")
    process.exit(3)
  }
  run("/usr/bin/codesign", ["--force", "--deep", "--sign", identity, app])
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app])
  const name = `Flybots-${version}-macOS15-arm64`
  const folder = join(release, name)
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  run("/usr/bin/ditto", [app, join(folder, "Flybots.app")])
  writeFileSync(join(folder, "Read me.txt"), `Flybots ${version}\nmacOS 15+ - Apple silicon\n\nInstall: drag Flybots.app into Applications. The app is signed ad hoc (not notarized): the first time, open it with right-click, Open.\nSettings, bot keys and logs: ~/Library/Application Support/Flybots.\n`)
  const zip = join(release, `${name}.zip`)
  const dmg = join(release, `${name}.dmg`)
  rmSync(zip, { force: true }); rmSync(dmg, { force: true })
  run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", folder, zip])
  run("/bin/ln", ["-s", "/Applications", join(folder, "Applications")])
  run("/usr/bin/hdiutil", ["create", "-volname", "Flybots", "-srcfolder", folder, "-format", "UDZO", "-ov", dmg])
  for (const file of [zip, dmg]) { const hash = sha256(file); writeFileSync(`${file}.sha256`, `${hash}  ${file.split("/").pop()}\n`); console.log(`package: ${file}\npackage: sha256 ${hash}`) }
  console.log(`package: ${manifest === null ? "WITHOUT a bundled VoxLoom" : `with the bundled VoxLoom ${manifest.version ?? "(version unknown)"}`}; signed ad hoc, not notarized`)
}
