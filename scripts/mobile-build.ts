// Builds the shared QCA workspace into dist/mobile and syncs it into the
// Capacitor iOS host (Task 5). The WebView only ever loads these packaged
// assets; the native FlybotsQca plugin owns every network call.
//
//   bun scripts/mobile-build.ts               build + cap sync ios
//   bun scripts/mobile-build.ts --no-sync     build only
//   bun scripts/mobile-build.ts --sync-only   sync the existing dist/mobile
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { copyMathAssets } from "./math-assets.ts"

const root = resolve(import.meta.dir, "..")
const out = join(root, "dist", "mobile")
const args = process.argv.slice(2)
const syncOnly = args.includes("--sync-only")
const noSync = args.includes("--no-sync")

if (syncOnly && noSync) {
  throw new Error("--sync-only and --no-sync contradict each other: pass only one, or neither to build and sync.")
}

if (!syncOnly) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const result = await Bun.build({
    entrypoints: [join(root, "src/mobile/main.tsx")], outdir: out, naming: "app.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  if (!result.success) {
    for (const log of result.logs) console.error(String(log))
    throw new Error("build of the mobile workspace failed")
  }
  copyFileSync(join(root, "src/mobile/index.html"), join(out, "index.html"))
  copyFileSync(join(root, "src/qca-ui/qca.css"), join(out, "qca.css"))
  copyFileSync(join(root, "src/agent-settings/agent-settings.css"), join(out, "agent-settings.css"))
  copyMathAssets(out)
  console.log("built dist/mobile/ (index.html, app.js, qca.css, agent-settings.css, math.css, fonts/)")
}

if (!noSync) {
  if (!existsSync(join(root, "ios/App"))) {
    throw new Error("the iOS host is missing. Run `bunx cap add ios --packagemanager CocoaPods` first.")
  }
  if (!existsSync(join(out, "index.html"))) {
    throw new Error("dist/mobile is empty. Run without --sync-only to build it first.")
  }
  // CocoaPods (invoked by cap sync) needs a UTF-8 locale; a bare ASCII environment
  // makes `pod install` crash with an Encoding::CompatibilityError.
  const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" }
  const cap = join(root, "node_modules", ".bin", "cap")
  const run = (cmd: string, args: string[], cwd: string): void => {
    const result = Bun.spawnSync([cmd, ...args], { cwd, stdout: "inherit", stderr: "inherit", env })
    if (result.exitCode !== 0) throw new Error(`${cmd} ${args.join(" ")} failed; fix the reported problem and retry`)
  }
  // `cap sync ios` ends with `xcodebuild clean`, which needs full Xcode. On a
  // CommandLineTools-only machine that step cannot run; the Xcode-free equivalent
  // (cap copy + pod install) still syncs assets, config and native dependencies.
  let hasXcodebuild = false
  try {
    hasXcodebuild = Bun.spawnSync(["xcodebuild", "-version"], { stdout: "pipe", stderr: "pipe", env }).exitCode === 0
  } catch { /* xcodebuild is not on PATH at all */ }
  if (hasXcodebuild) {
    run(cap, ["sync", "ios"], root)
  } else {
    console.warn("full Xcode is unavailable (xcodebuild needs Xcode, not CommandLineTools); syncing with `cap copy ios` + `pod install` instead of `cap sync ios`")
    run(cap, ["copy", "ios"], root)
    run("pod", ["install"], join(root, "ios/App"))
  }
  console.log("synced dist/mobile into ios/App/App/public")
}