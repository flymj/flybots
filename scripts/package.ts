// Packages the built app: `bun scripts/package.ts linux|macos [--voxloom PATH | --no-voxloom] [--build-voxloom] [--allow-no-a2a] [--no-server-engines]` (or `bun run package:linux|macos`).
//
//   linux  release/Flybots-<version>-linux-x64.tar.gz (+ .sha256): the app, a launcher, install.sh and uninstall.sh.
//   macos  release/Flybots-<version>-macOS15-arm64.{zip,dmg} (+ .sha256), ad-hoc signed. Runs to completion on macOS only:
//          on another system it builds the unsigned .app with electron-builder (that validates the configuration) and stops.
//
// The VoxLoom binary is an INPUT, never built here. By default it is the A2A-enabled build in the sibling checkout
// (`defaultVoxloomBinary`: VoxLoom's main line plus `a2a`, made there with `BUNDLE_COMPILE_COMMAND`); `--voxloom <path>` or
// FLYBOTS_VOXLOOM_BINARY names another one. Whichever it is must say it was compiled with A2A (`version --json`), or the
// app's Share… would not work: `--allow-no-a2a` packages one without. It is copied to resources/voxloom/voxloom with a
// manifest (sha256, size, version) that the app checks before it ever starts it. `--no-voxloom` packages none, and says so.
// Both packages carry agent-desktop and playwright-cli from node_modules (scripts/lib/desktop-tools.ts).
// The macOS package also carries VoxLoom for Linux x64 and arm64 (`serverVoxloomBinary`), which Flybots copies to an ssh server of that kind.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { build } from "./build.ts"
import { createInterface } from "node:readline/promises"
import { BUNDLED_RUNTIME_REVISION, BUNDLE_COMPILE_COMMAND, BUNDLE_FEATURES, defaultVoxloomBinary, readFeatures, readSourceRevision, SERVER_TARGETS, serverVoxloomBinary, stageLinuxFiles, stageServerEngines, stageVoxloom, type TargetPlatform } from "./lib/package-lib.ts"
import { stageDesktopTools } from "./lib/desktop-tools.ts"
import { assertAppIcon } from "./make-tray-icons.ts"
import { stagePmLink } from "./stage-pm-link.ts"
import { verifyPmHelper } from "../src/main/pm-link.ts"

const root = resolve(import.meta.dir, "..")
const stage = join(root, ".package")
const release = join(root, "release")
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }

function fail(message: string): never { console.error(`package: ${message}`); process.exit(1) }

const args = process.argv.slice(2)
const platform = args[0] as TargetPlatform | undefined
if (platform !== "linux" && platform !== "macos") fail("usage: bun scripts/package.ts <linux|macos> [--voxloom PATH | --no-voxloom] [--build-voxloom] [--allow-no-a2a] [--no-server-engines] [--validate-only] [--zip-only]")
const valueOf = (flag: string): string | undefined => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined }
const voxloomArg = valueOf("--voxloom") ?? (process.env.FLYBOTS_VOXLOOM_BINARY?.trim() || undefined)
if (args.includes("--voxloom") && voxloomArg === undefined) fail("--voxloom needs a path")
const noVoxloom = args.includes("--no-voxloom")
if (noVoxloom && args.includes("--voxloom")) fail("--voxloom and --no-voxloom cannot be used together")
const buildVoxloom = args.includes("--build-voxloom")
if (buildVoxloom && (noVoxloom || voxloomArg !== undefined)) fail("--build-voxloom requires the default VoxLoom input")
// Only with the default VoxLoom: another one has no builds for servers beside it.
const serverEngines = platform === "macos" && !noVoxloom && voxloomArg === undefined && !args.includes("--no-server-engines")
const allowNoA2a = args.includes("--allow-no-a2a")
const validateOnly = args.includes("--validate-only")
const zipOnly = args.includes("--zip-only")
if (zipOnly && platform !== "macos") fail("--zip-only requires macos")
const onMac = process.platform === "darwin"
const identity = process.env.FLYBOTS_CODESIGN_IDENTITY?.trim() || "-"

function run(command: string, commandArgs: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const result = spawnSync(command, commandArgs, { cwd: options.cwd ?? root, env: options.env ?? process.env, stdio: "inherit" })
  if (result.status !== 0) fail(`${command} ${commandArgs.slice(0, 2).join(" ")} failed (${result.status ?? result.signal})`)
}
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex")

async function confirmBuild(message: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await rl.question(message)).trim().toLowerCase()
    return answer === "y" || answer === "yes"
  } finally {
    rl.close()
  }
}

// The input is checked before anything is built: a missing default is the commonest mistake.
const voxloom = noVoxloom ? null : resolve(voxloomArg ?? defaultVoxloomBinary(root))
const siblingVoxloom = resolve(root, "..", "voxloom")
if (voxloom !== null && voxloomArg === undefined && (buildVoxloom || !existsSync(voxloom))) {
  const canBuild = existsSync(join(siblingVoxloom, "package.json"))
  if (buildVoxloom && !canBuild) fail(`cannot build VoxLoom: ${siblingVoxloom}/package.json is missing`)
  const shouldBuild = canBuild && (buildVoxloom || await confirmBuild(
    `package: the default VoxLoom (A2A-enabled) is not at ${voxloom}.\nBuild it now in ${siblingVoxloom} (${BUNDLE_COMPILE_COMMAND})? [y/N] `,
  ))
  if (shouldBuild) {
    console.log(`package: compiling A2A-enabled VoxLoom in ${siblingVoxloom}`)
    const env = { ...process.env, VOXLOOM_FEATURES: BUNDLE_FEATURES.join(",") }
    run("bun", ["run", "compile"], { cwd: siblingVoxloom, env })
    if (serverEngines) for (const { target } of SERVER_TARGETS) run("bun", ["run", "compile"], { cwd: siblingVoxloom, env: { ...env, VOXLOOM_BUILD_TARGET: `bun-${target}` } })
  }
  if (!existsSync(voxloom)) {
    fail(`the default VoxLoom to bundle (the A2A-enabled build) is not at ${voxloom}.\n  Build it:   cd ../voxloom && ${BUNDLE_COMPILE_COMMAND}\n  or pass:    --build-voxloom\n  or name one: --voxloom PATH (FLYBOTS_VOXLOOM_BINARY)\n  or bundle none: --no-voxloom`)
  }
}

// 1. The app itself.
console.log("package: building dist/")
await build()
if (platform === "macos") {
  // Match the existing package identity. The integrity manifest covers the final signed helper.
  stagePmLink(onMac ? path => run("/usr/bin/codesign", ["--force", "--sign", identity, path]) : undefined)
}
if (!existsSync(join(root, "assets", "icons", "512x512.png")) || !existsSync(join(root, "assets", "icon.icns"))) fail("the app icons are missing; run `bun scripts/make-tray-icons.ts`")
try { assertAppIcon(join(root, "assets", "icon.icns")) } catch (error) { fail(error instanceof Error ? error.message : String(error)) }

// 2. The VoxLoom sidecar, as an input.
let manifest: ReturnType<typeof stageVoxloom>
try {
  manifest = stageVoxloom(join(stage, "voxloom"), voxloom, {
    platform,
    arch: platform === "linux" ? "x64" : "arm64",
    requiredFeatures: allowNoA2a ? [] : BUNDLE_FEATURES,
    requiredRuntimeRevision: voxloomArg === undefined ? BUNDLED_RUNTIME_REVISION : undefined,
    // On macOS a binary needs a signature to run on Apple silicon, and signing rewrites the file, so it happens before the manifest hashes it.
    prepare: platform === "macos" && onMac ? (path) => run("/usr/bin/codesign", ["--force", "--sign", identity, path]) : undefined,
  })
  if (serverEngines && !validateOnly) stageServerEngines(join(stage, "voxloom"), SERVER_TARGETS.map(({ arch, target }) => ({ arch, path: serverVoxloomBinary(root, target) })), readSourceRevision(join(stage, "voxloom", "voxloom")))
} catch (error) { fail(error instanceof Error ? error.message : String(error)) }
if (manifest === null) console.log("package: NO VoxLoom is bundled (--no-voxloom). The app will use the `voxloom` on the user's PATH.")
else if (allowNoA2a) console.log(`package: A2A was not required (--allow-no-a2a); the bundled VoxLoom's features: ${readFeatures(join(stage, "voxloom", "voxloom"))?.join(", ") ?? "unknown"}`)
if (manifest !== null) console.log(`package: bundled VoxLoom ${manifest.version ?? "(version unknown: --version printed nothing usable)"} sha256 ${manifest.sha256} (${manifest.size} bytes)`)

// 3. What Agents operate this computer with.
try { stageDesktopTools(join(stage, "desktop-tools"), join(root, "node_modules"), platform) } catch (error) { fail(error instanceof Error ? error.message : String(error)) }

// 4. electron-builder.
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
  // The Electron binary installed for `bun run start` is the right one for a macOS arm64 build: no second download.
  const local = onMac && process.arch === "arm64" && existsSync(join(electronDist, "Electron.app"))
  run(builder, ["--config", "electron-builder.yml", "--mac", "dir", "--arm64", "--publish", "never", ...(local ? [`-c.electronDist=${electronDist}`] : [])], { env: builderEnv })
  const app = join(release, "mac-arm64", `Flybots.app`)
  if (!existsSync(app)) fail(`electron-builder did not produce ${app}`)
  try { assertAppIcon(join(app, "Contents", "Resources", "icon.icns")) } catch (error) { fail(`the built app carries the wrong icon: ${error instanceof Error ? error.message : String(error)}`) }
  verifyPmHelper(join(app, "Contents", "Resources"))
  if (!onMac) {
    console.log(`package: built the unsigned ${app} on a non-macOS system (the configuration loaded and electron-builder accepted it).`)
    if (validateOnly) process.exit(0)
    console.error("package: stopping here: signing, the zip and the dmg need macOS (codesign, ditto, hdiutil). THIS IS NOT A DISTRIBUTABLE PACKAGE.")
    process.exit(3)
  }
  run("/usr/bin/codesign", ["--force", "--deep", "--sign", identity, app])
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app])
  verifyPmHelper(join(app, "Contents", "Resources"))
  const name = `Flybots-${version}-macOS15-arm64`
  const folder = join(release, name)
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  run("/usr/bin/ditto", [app, join(folder, `Flybots.app`)])
  try { assertAppIcon(join(folder, `Flybots.app`, "Contents", "Resources", "icon.icns")) } catch (error) { fail(`the staged app carries the wrong icon: ${error instanceof Error ? error.message : String(error)}`) }
  writeFileSync(join(folder, "Read me.txt"), `Flybots ${version}\nmacOS 15+ - Apple silicon\n\nInstall: drag Flybots.app into Applications. The app is signed ad hoc (not notarized): the first time, open it with right-click, Open.\nSettings, bot keys and logs: ~/Library/Application Support/Flybots.\n`)
  const zip = join(release, `${name}.zip`)
  const dmg = join(release, `${name}.dmg`)
  rmSync(zip, { force: true })
  run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", folder, zip])
  if (!zipOnly) {
    rmSync(dmg, { force: true })
    run("/bin/ln", ["-s", "/Applications", join(folder, "Applications")])
    run("/usr/bin/hdiutil", ["create", "-volname", "Flybots", "-srcfolder", folder, "-format", "UDZO", "-ov", dmg])
  }
  for (const file of zipOnly ? [zip] : [zip, dmg]) { const hash = sha256(file); writeFileSync(`${file}.sha256`, `${hash}  ${file.split("/").pop()}\n`); console.log(`package: ${file}\npackage: sha256 ${hash}`) }
  console.log(`package: ${manifest === null ? "WITHOUT a bundled VoxLoom" : `with the bundled VoxLoom ${manifest.version ?? "(version unknown)"}`}; signed ad hoc, not notarized`)
}
