// Smoke test of the Linux package: unpack the tar.gz into a temp dir, run its install.sh into a temp HOME, start the
// INSTALLED app through its launcher under xvfb and look at it with Playwright (run with node, like `bun run e2e`):
//   - the window loads from app.asar; the sidecar is the bundled VoxLoom, its checksum was verified, the status line says so;
//   - a fresh install opens on the welcome (add a model provider), and the bundled VoxLoom lists its (no) models;
//   - Settings -> launch at login writes the XDG autostart entry for the installed launcher, and reads it back;
//   - `--hidden` keeps the window away when a tray exists; the About text names the bundled VoxLoom;
//   - a tampered bundled binary is refused (explicit failed state) and never runs;
//   - uninstall.sh removes exactly what install.sh made and leaves ~/.voxloom and the app's user data.
// Usage: node scripts/package-smoke.mts [path/to/Flybots-<version>-linux-x64.tar.gz]
// The sidecar is whatever the package bundles: the smoke does not care, but it expects `voxloom up` to work (it asserts the
// bundled version recorded in the manifest and that the running state says "bundled").
import { spawnSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"

const root = resolve(import.meta.dirname, "..")
if (process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FLYBOTS_E2E_XVFB: "1" } })
  if (result.error !== undefined) { console.error("no display and xvfb-run is not available; set DISPLAY"); process.exit(2) }
  process.exit(result.status ?? 1)
}
const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version
const artifact = resolve(process.argv[2] ?? join(root, "release", `Flybots-${version}-linux-x64.tar.gz`))
if (!existsSync(artifact)) { console.error(`${artifact} is missing: run \`bun run package:linux\` first`); process.exit(2) }

const temps: string[] = []
const tmp = (): string => { const dir = mkdtempSync("/tmp/fb-"); temps.push(dir); return dir }
function writable(path: string): void { try { chmodSync(path, 0o700); if (statSync(path).isDirectory()) for (const name of readdirSync(path)) writable(join(path, name)) } catch { /* gone */ } }
function check(condition: boolean, what: string): void { if (!condition) throw new Error(`FAILED: ${what}`); console.log(`ok: ${what}`) }
const sh = (file: string, env: Record<string, string>, args: string[] = []) => spawnSync("/bin/sh", [file, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env } })

const work = tmp()
const home = join(work, "home")
mkdirSync(home)
mkdirSync(join(home, ".voxloom"))
writeFileSync(join(home, ".voxloom", "keep"), "k")
const installedEnv = { HOME: home }

// 1. Unpack and install, as a user would.
mkdirSync(join(work, "unpack"))
check(spawnSync("tar", ["xzf", artifact, "-C", join(work, "unpack")]).status === 0, "the archive unpacks")
const top = readdirSync(join(work, "unpack"))
check(top.length === 1 && top[0] === `Flybots-${version}-linux-x64`, `the archive has one top directory, Flybots-${version}-linux-x64 (${top.join(", ")})`)
const pkg = join(work, "unpack", top[0]!)
const installed = sh(join(pkg, "install.sh"), installedEnv)
check(installed.status === 0, `install.sh succeeds (${installed.stderr.trim()})`)
const app = join(home, ".local", "share", "flybots", version)
const launcher = join(home, ".local", "bin", "flybots")
check(existsSync(join(app, "flybots-bin")) && existsSync(join(app, "resources", "app.asar")), "the app is installed under ~/.local/share/flybots/<version>")
const manifest = JSON.parse(readFileSync(join(app, "resources", "voxloom", "manifest.json"), "utf8")) as { version: string | null; sha256: string }
check(existsSync(join(app, "resources", "voxloom", "voxloom")) && typeof manifest.sha256 === "string", `the package bundles a VoxLoom (manifest version ${manifest.version ?? "unknown"})`)

type HookName = "hasTray" | "mainVisible" | "sidecarBinary" | "sidecarView" | "about" | "launchAtLogin" | "appPath" | "trayAction"
const hook = (app: ElectronApplication, name: HookName, ...args: unknown[]): Promise<any> => app.evaluate((_electron, [method, rest]) => (globalThis as any).__flybots[method as string](...(rest as unknown[])), [name, args] as [string, unknown[]])

async function launch(extraArgs: string[] = []): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const userData = join(work, "ud")
  const app = await electron.launch({
    executablePath: launcher,
    args: extraArgs,
    // No `voxloom` on PATH: the only VoxLoom the app can find is the one in the package.
    env: {
      PATH: "/usr/bin:/bin", HOME: home, DISPLAY: process.env.DISPLAY ?? "", FLYBOTS_E2E: "1", FLYBOTS_USER_DATA: userData, FLYBOTS_VOXLOOM_DATA_DIR: join(work, "data"),
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "", ...(process.env.FLYBOTS_NO_SANDBOX === undefined ? {} : { FLYBOTS_NO_SANDBOX: process.env.FLYBOTS_NO_SANDBOX }),
    },
  })
  try {
    const page = await app.firstWindow({ timeout: 60_000 })
    await page.waitForURL("**/renderer/qca.html")
    // Switching to the local workspace makes the window visible. Preserve --hidden for the tray check.
    if (!extraArgs.includes("--hidden")) {
      await page.getByLabel("Local agents", { exact: true }).click()
      await page.waitForURL("**/renderer/index.html")
    }
    return { app, page, userData }
  } catch (error) {
    await app.close().catch(() => undefined)
    throw error
  }
}

try {
  mkdirSync(join(work, "data"))
  // 2. The installed app, started through its launcher.
  const first = await launch()
  try {
    check(first.page.url().includes("/resources/app.asar/dist/renderer/index.html"), `the window loads from the asar (${first.page.url().replace(home, "~")})`)
    check((await hook(first.app, "appPath")).endsWith("/resources/app.asar"), "app.getAppPath() is the asar")
    await first.page.waitForSelector(".status-text:has-text('is running')", { timeout: 90_000 })
    const text = await first.page.locator(".status-text").innerText()
    check(text.startsWith(`VoxLoom (bundled${manifest.version === null ? "" : ` ${manifest.version}`}) is running`), `the status line says the bundled VoxLoom runs: "${text}"`)
    check((await hook(first.app, "sidecarBinary")) === join(app, "resources", "voxloom", "voxloom"), "the sidecar resolver picked the bundled binary")
    const view = await hook(first.app, "sidecarView")
    check(view.state === "running" && view.bundled !== undefined && view.bundled.version === manifest.version, "its checksum was verified (state running, bundled version from the manifest)")
    // The first run as a new user sees it: VoxLoom came with the app, and the one step left is a model provider.
    const welcome = first.page.locator(".card.welcome")
    await welcome.waitFor({ timeout: 60_000 })
    const welcomeText = (await welcome.innerText()).replace(/\s+/gu, " ")
    const providerSetup = welcome.getByRole("button", { name: "Connect a provider manually…" })
    check(welcomeText.includes("came with Flybots") && (await providerSetup.count()) === 1, `a fresh install offers model discovery and manual provider setup ("${welcomeText.slice(0, 160)}")`)
    const listed = await first.page.evaluate(async () => await (window as any).flybots.listModels("voxloom"))
    check(listed.ok === true && listed.value.status === "listed" && listed.value.models.length === 0, "the bundled VoxLoom lists its models, and there are none yet")
    const workspace = first.page.getByRole("navigation", { name: "工作区" })
    await workspace.getByRole("button", { name: "联系人" }).click()
    await first.page.getByRole("heading", { name: "联系人", exact: true }).waitFor()
    await workspace.getByRole("button", { name: "连接" }).click()
    await first.page.getByRole("button", { name: "网络设置", exact: true }).click()
    await first.page.getByRole("checkbox", { name: "开启局域网共享" }).waitFor()
    await workspace.getByRole("button", { name: "会话" }).click()
    check(await welcome.isVisible(), "contacts and A2A settings open from the installed app and return to the same workspace")
    await providerSetup.click()
    await first.page.waitForSelector("[role=dialog][aria-modal=true] input", { timeout: 30_000 })
    // The stored provider key is collected in the secure-input window, never here. The form may show one optional,
    // unsaved key used only to list models (discoverProviderModels); no other password field belongs in the page.
    const dialogPasswords = first.page.locator("[role=dialog][aria-modal=true] input[type=password]")
    const discoveryKeyOnly = first.page.locator('[role=dialog][aria-modal=true] input[type=password][placeholder="Used only to fetch /models below; not saved here"]')
    check((await dialogPasswords.count()) === (await discoveryKeyOnly.count()), "the welcome's button opens the Add a model provider form, which never asks for the stored key in the page")
    await first.page.locator("[role=dialog][aria-modal=true] input").first().focus()
    await first.page.keyboard.press("Escape")
    await first.page.waitForSelector("[role=dialog][aria-modal=true]", { state: "detached", timeout: 10_000 })
    const about = await hook(first.app, "about")
    check(about.message === `Flybots ${version}` && about.detail.includes("Electron ") && about.detail.includes("contract revision") && about.detail.includes(`Bundled VoxLoom: ${manifest.version ?? "version unknown"}`) && !about.detail.includes("running from source"), `About reports the versions and the bundled VoxLoom (${about.detail.split("\n").join(" / ")})`)

    // Launch at login, through the Settings page.
    check((await hook(first.app, "launchAtLogin")).supported === true, "launch at login is available in the installed app")
    await first.page.getByLabel("Navigation", { exact: true }).click()
    await first.page.click("nav.views button:has-text('Settings')")
    const settings = first.page.getByRole("dialog", { name: "Flybots settings" })
    const box = settings.getByRole("checkbox", { name: "Start Flybots when I log in" })
    await box.waitFor({ timeout: 10_000 })
    check(await box.isEnabled() && !(await box.isChecked()), "the launch-at-login switch is enabled and off by default")
    await box.click()
    await settings.getByRole("status").filter({ hasText: "start in the tray" }).waitFor({ timeout: 10_000 })
    const entryPath = join(home, ".config", "autostart", "flybots.desktop")
    const entry = readFileSync(entryPath, "utf8")
    check(entry.includes(`Exec="${app}/flybots" --hidden`), "the autostart entry starts the installed launcher with --hidden")
    check((await hook(first.app, "launchAtLogin")).enabled === true && await box.isChecked(), "the state reads back as on")
    rmSync(entryPath)
    check((await hook(first.app, "launchAtLogin")).enabled === false, "deleting the entry outside the app reads back as off (no cached wish)")
    await first.page.reload()
    await first.page.getByLabel("Navigation", { exact: true }).click()
    await first.page.click("nav.views button:has-text('Settings')")
    check(!(await box.isChecked()), "the page shows what the system says after a reload")
  } finally { await first.app.close().catch(() => undefined) }

  // 3. --hidden: tray only (where a tray can be created; without one the flag is ignored).
  const hidden = await launch(["--hidden"])
  try {
    await new Promise((r) => setTimeout(r, 3_000))
    const tray = await hook(hidden.app, "hasTray")
    const visible = await hook(hidden.app, "mainVisible")
    check(tray ? visible === false : visible === true, tray ? "--hidden: no window is shown, the tray is there" : "--hidden is ignored when no tray could be created (the window is shown)")
    if (tray) { await hook(hidden.app, "trayAction", "show"); check(await hook(hidden.app, "mainVisible"), "Show Flybots in the tray brings the window up") }
  } finally { await hidden.app.close().catch(() => undefined) }

  // 4. A tampered bundled VoxLoom is refused and never executed.
  appendFileSync(join(app, "resources", "voxloom", "voxloom"), "\n# tampered\n")
  const tampered = await launch()
  try {
    await tampered.page.waitForSelector(".status-text:has-text('VoxLoom did not start.')", { timeout: 60_000 })
    const detail = await tampered.page.locator(".status-detail").innerText()
    check(detail.includes("does not match its checksum") && detail.includes("Reinstall Flybots"), `a changed bundled binary is refused in words: "${detail}"`)
    check((await hook(tampered.app, "sidecarBinary")) === null, "no binary was resolved, so nothing was started")
  } finally { await tampered.app.close().catch(() => undefined) }

  // 5. Uninstall.
  const removed = sh(join(app, "uninstall.sh"), installedEnv)
  check(removed.status === 0, `uninstall.sh succeeds (${removed.stderr.trim()})`)
  check(!existsSync(app) && !existsSync(join(home, ".local", "share", "flybots")) && !existsSync(launcher) && !existsSync(join(home, ".local", "share", "applications", "flybots.desktop")), "uninstall removes the app, the link and the menu entry")
  check(readFileSync(join(home, ".voxloom", "keep"), "utf8") === "k" && existsSync(join(work, "ud")), "~/.voxloom and the app's user data are untouched")
  console.log("package smoke passed")
} finally {
  for (const dir of temps) { writable(dir); rmSync(dir, { recursive: true, force: true }) }
}
