// Bundles the three parts with Bun: main and preload for Electron (CommonJS, `electron` left external), the renderer
// for the browser (one classic script, so a `file:` page can load it under the strict CSP). Output: dist/.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { copyMathAssets } from "./math-assets.ts"
import { checkPmSdk } from "./stage-pm-link.ts"
import { parseAccountServer } from "../src/shared/account-server.ts"

const root = resolve(import.meta.dir, "..")
const dist = join(root, "dist")

async function bundle(label: string, config: Parameters<typeof Bun.build>[0]): Promise<void> {
  const result = await Bun.build(config)
  if (!result.success) {
    for (const log of result.logs) console.error(String(log))
    throw new Error(`build of ${label} failed`)
  }
}

/** `git <args>` in this checkout, or null when git or the repository is not there (a source tarball). */
function git(args: string[]): string | null {
  try {
    const result = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" })
    return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : null
  } catch { return null }
}

/** `dist/build-info.json`: what this build is. `package.json` is the only place the version is written down. */
export function writeBuildInfo(): void {
  const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version
  const commit = git(["rev-parse", "--short=12", "HEAD"])
  const dirty = commit !== null && (git(["status", "--porcelain", "--untracked-files=no"]) ?? "") !== ""
  // The publisher's account server: where the sign-in form of this build starts. The person can type another one.
  const given = process.env.FLYBOTS_DEFAULT_SERVER?.trim() ?? "", accountServer = parseAccountServer(given)
  if (given !== "" && accountServer === null) throw new Error("FLYBOTS_DEFAULT_SERVER must be an https origin, e.g. https://bots.example.com")
  writeFileSync(join(dist, "build-info.json"), `${JSON.stringify({ version, commit, dirty, builtAt: new Date().toISOString(), ...(accountServer === null ? {} : { accountServer }) }, null, 2)}\n`)
}

export async function build(): Promise<void> {
  checkPmSdk()
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(join(dist, "renderer"), { recursive: true })
  await bundle("main", { entrypoints: [join(root, "src/main/main.ts")], outdir: dist, naming: "main.cjs", target: "node", format: "cjs", external: ["electron"] })
  await bundle("preload", { entrypoints: [join(root, "src/preload/preload.ts")], outdir: dist, naming: "preload.cjs", target: "node", format: "cjs", external: ["electron"] })
  await bundle("renderer", {
    entrypoints: [join(root, "src/renderer/main.tsx")], outdir: join(dist, "renderer"), naming: "app.[ext]", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  await bundle("quick-ask", {
    entrypoints: [join(root, "src/renderer/quick/main.tsx")], outdir: join(dist, "renderer"), naming: "quick.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  await bundle("secure-input", {
    entrypoints: [join(root, "src/renderer/secure/main.tsx")], outdir: join(dist, "renderer"), naming: "secure.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  await bundle("qca-workspace", {
    entrypoints: [join(root, "src/renderer/qca-main.tsx")], outdir: join(dist, "renderer"), naming: "qca.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  // The same shared workspace, bundled for the Capacitor host (Task 5 syncs dist/mobile).
  mkdirSync(join(dist, "mobile"), { recursive: true })
  await bundle("qca-mobile", {
    entrypoints: [join(root, "src/mobile/main.tsx")], outdir: join(dist, "mobile"), naming: "app.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  // The built-in fonts: only the font files travel with the pages (licences stay in vendor/fonts).
  mkdirSync(join(dist, "renderer", "fonts"), { recursive: true })
  for (const file of readdirSync(join(root, "vendor/fonts"))) if (file.endsWith(".woff2")) copyFileSync(join(root, "vendor/fonts", file), join(dist, "renderer", "fonts", file))
  for (const file of ["index.html", "fonts.css", "styles.css", "ime.css", "navigation.css", "conversation.css", "contacts.css", "sharing.css", "network.css", "settings.css", "desktop-window.css"]) copyFileSync(join(root, "src/renderer", file), join(dist, "renderer", file))
  // The voice call's audio worklet: a script the page loads by itself, so it stays a file beside it.
  copyFileSync(join(root, "src/renderer/voice-capture.js"), join(dist, "renderer", "voice-capture.js"))
  copyFileSync(join(root, "src/renderer/quick/index.html"), join(dist, "renderer", "quick.html"))
  copyFileSync(join(root, "src/renderer/secure/index.html"), join(dist, "renderer", "secure.html"))
  copyFileSync(join(root, "src/renderer/qca.html"), join(dist, "renderer", "qca.html"))
  copyFileSync(join(root, "src/qca-ui/qca.css"), join(dist, "renderer", "qca.css"))
  copyFileSync(join(root, "src/agent-settings/agent-settings.css"), join(dist, "renderer", "agent-settings.css"))
  copyFileSync(join(root, "src/mobile/index.html"), join(dist, "mobile", "index.html"))
  copyFileSync(join(root, "src/qca-ui/qca.css"), join(dist, "mobile", "qca.css"))
  copyFileSync(join(root, "src/agent-settings/agent-settings.css"), join(dist, "mobile", "agent-settings.css"))
  copyMathAssets(join(dist, "renderer"))
  copyMathAssets(join(dist, "mobile"))
  writeBuildInfo()
}

if (import.meta.main) {
  await build()
  console.log("built dist/main.cjs, dist/preload.cjs, dist/renderer/ (chat + quick ask + secure input + QCA workspace), dist/mobile/")
}
