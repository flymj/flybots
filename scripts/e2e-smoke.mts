// Launches the built app (dist/) in real Electron and drives it with Playwright's Electron support. Run it with NODE
// (`bun run e2e` does): Playwright's Electron launcher does not work under Bun (it hangs before the app starts). It uses
// only erasable TypeScript syntax, which Node 22.6+ strips itself. Needs a display: without one the script re-runs
// itself under `xvfb-run`. Run `bun run build` first; case 2 also needs `bun` on PATH (the sibling voxloom runs on it).
//
// Case 1: no `voxloom` anywhere: the status line says so and offers Retry.
// Case 2: the real `voxloom up` from the sibling checkout (when it exists): the status line, the default Agent, a new
//         conversation, a message, and the "no usable model" failure card; plus the renderer's isolation properties.
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"

const root = resolve(import.meta.dirname, "..")
if (process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FLYBOTS_E2E_XVFB: "1" } })
  if (result.error !== undefined) { console.error("no display and xvfb-run is not available; set DISPLAY"); process.exit(2) }
  process.exit(result.status ?? 1)
}
if (!existsSync(join(root, "dist", "main.cjs"))) { console.error("dist/ is missing: run `bun run build` first"); process.exit(2) }

const electronBinary = join(root, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron")
const sibling = join(root, "..", "voxloom", "src", "main.ts")
const temps: string[] = []
const tmp = (): string => { const dir = mkdtempSync("/tmp/fb-"); temps.push(dir); return dir }
function writable(path: string): void { try { chmodSync(path, 0o700); if (statSync(path).isDirectory()) for (const name of readdirSync(path)) writable(join(path, name)) } catch { /* gone */ } }

async function launch(env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const dir = tmp()
  const app = await electron.launch({
    executablePath: electronBinary,
    // The Chromium sandbox of the *browser* needs a setuid helper that containers lack; the renderer's own `sandbox: true` is unaffected.
    args: [root, "--no-sandbox"],
    env: { ...process.env, ...env, FLYBOTS_USER_DATA: join(dir, "ud"), HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "" } as Record<string, string>,
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  return { app, page }
}

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`FAILED: ${what}`)
  console.log(`ok: ${what}`)
}

async function caseNotInstalled(): Promise<void> {
  const empty = tmp()
  const { app, page } = await launch({ PATH: empty, FLYBOTS_VOXLOOM_BIN: "" })
  try {
    await page.waitForSelector(".status-text:has-text('VoxLoom is not installed.')", { timeout: 20_000 })
    check((await page.locator("footer.status button", { hasText: "Retry" }).count()) === 1, "not installed: the status line offers Retry")
    check((await page.locator(".status-detail").innerText()).includes("on PATH"), "not installed: it says where it looked")
  } finally { await app.close() }
}

async function caseReal(): Promise<void> {
  const dir = tmp()
  const wrapper = join(dir, "voxloom")
  writeFileSync(wrapper, `#!/bin/sh\nexec bun ${sibling} "$@"\n`)
  chmodSync(wrapper, 0o755)
  mkdirSync(join(dir, "data"))
  const { app, page } = await launch({ FLYBOTS_VOXLOOM_BIN: wrapper, FLYBOTS_VOXLOOM_DATA_DIR: join(dir, "data") })
  try {
    // The page's isolation properties.
    const isolation = await page.evaluate(async () => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      process: typeof (window as unknown as { process?: unknown }).process,
      api: Object.keys((window as unknown as { flybots: object }).flybots).sort(),
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",
      fetch: await fetch("http://127.0.0.1:9/").then(() => "allowed", () => "blocked"),
    }))
    check(isolation.require === "undefined" && isolation.process === "undefined", "renderer has no require/process (no Node integration)")
    check(isolation.fetch === "blocked", "renderer fetch is blocked by the CSP")
    check(isolation.csp.includes("default-src 'none'") && !isolation.csp.includes("unsafe-inline"), "strict CSP is in force")
    check(!isolation.api.some((key) => /origin|token|key/iu.test(key)), `the bridge exposes no origin or key (${isolation.api.join(", ")})`)

    // The sidecar comes up (the real `voxloom up`).
    await page.waitForSelector(".status-text:has-text('VoxLoom is running')", { timeout: 60_000 })
    await page.waitForSelector(".status-text:has-text('no shared model')", { timeout: 20_000 })
    check((await page.locator("footer .command").innerText()).includes("provisions add-provider"), "no model: the status line shows the add-provider fix")
    await page.waitForSelector(".agents button:has-text('Assistant')", { timeout: 30_000 })
    check(true, "the default Agent is listed")

    await page.click("button:has-text('New conversation')")
    await page.fill("textarea[aria-label='Message']", "hello")
    await page.press("textarea[aria-label='Message']", "Enter")
    await page.waitForSelector(".card.failure", { timeout: 60_000 })
    check((await page.locator(".card.failure").innerText()).includes("no usable model"), "a run without a model ends with the clear model failure card")
    check((await page.locator(".bubble.user").innerText()) === "hello", "the sent message is shown")
    check(await page.locator("textarea[aria-label='Message']").isEnabled(), "the composer is enabled again after the run ended")

    // Last, because Playwright keeps waiting for a navigation that the app (correctly) never lets commit.
    const before = page.url()
    await page.evaluate(() => { window.location.href = "https://example.com/" })
    await page.waitForTimeout(500)
    check(page.url() === before, "navigation away from the app page is denied")
  } finally { await app.close() }
}

try {
  await caseNotInstalled()
  const haveBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0
  if (haveBun && existsSync(sibling) && existsSync(join(root, "..", "voxloom", "node_modules"))) await caseReal()
  else console.log("skipped: real voxloom case (needs bun on PATH and a ../voxloom checkout with its dependencies)")
  console.log("e2e smoke passed")
} finally {
  for (const dir of temps) { writable(dir); rmSync(dir, { recursive: true, force: true }) }
}
