// Launches the built app (dist/) in real Electron and drives it with Playwright's Electron support. Run it with NODE
// (`bun run e2e` does): Playwright's Electron launcher does not work under Bun (it hangs before the app starts). It uses
// only erasable TypeScript syntax, which Node 22.6+ strips itself. Needs a display: without one the script re-runs
// itself under `xvfb-run`. Run `bun run build` first; case 2 also needs `bun` on PATH (the sibling voxloom runs on it).
//
// Case 1: no `voxloom` anywhere: the status line says so and offers Retry.
// Case 2: the real `voxloom up` from the sibling checkout (when it exists): the status line, the default Agent and its one
//         long-term conversation (shared with quick ask), a message, and the "no usable model" failure card; plus the renderer's isolation properties.
//         F2, in the same app: the quick-ask window (opened by the real global shortcut through xdotool when the X server
//         delivers it, else through the hook that runs the shortcut's own code path), its security properties, input,
//         the failure state, Esc, the clipboard toggle; the Bots view adding an A2A bot that points at a local fake agent
//         (scripts/e2e-fake-a2a.mts, protocol-faithful but not VoxLoom's server), testing it, chatting with it (answer,
//         question and reply), quick ask to it and "Open in Flybots"; the Settings view's shortcut; the tray hooks;
//         closing the window to the tray and quitting from it (the sidecar this app started stops).
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"
import { openLocalAgents, openPage } from "./e2e-local.mts"
import { startFakeA2a } from "./e2e-fake-a2a.mts"
import { bridgeProblems, describeBridge } from "./e2e-bridge.mts"

const root = resolve(import.meta.dirname, "..")
if (process.platform === "linux" && process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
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

async function launch(env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const dir = tmp()
  const app = await electron.launch({
    executablePath: electronBinary,
    // The Chromium sandbox of the *browser* needs a setuid helper that containers lack; the renderer's own `sandbox: true` is unaffected.
    args: [root, "--no-sandbox", ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])],
    env: { ...process.env, ...env, FLYBOTS_USER_DATA: join(dir, "ud"), FLYBOTS_E2E: "1", HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "" } as Record<string, string>,
  })
  try {
    const page = await openLocalAgents(app)
    return { app, page, userData: join(dir, "ud") }
  } catch (error) {
    await app.close()
    throw error
  }
}

/** The window whose page URL ends with `file` (the chat window is index.html, quick ask is quick.html). Hidden windows count. */
async function pageWith(app: ElectronApplication, file: string): Promise<Page> {
  for (let i = 0; i < 100; i += 1) {
    const found = app.windows().find((candidate) => candidate.url().endsWith(file))
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`no window for ${file}`)
}

type HookName = "secureOpen" | "toggleQuick" | "showMain" | "trayAction" | "hasTray" | "quickVisible" | "quickBounds" | "shortcut" | "mainVisible" | "keyStorage"
const hook = (app: ElectronApplication, name: HookName, ...args: unknown[]): Promise<any> =>
  app.evaluate((_electron, [method, rest]) => (globalThis as any).__flybots[method as string](...(rest as unknown[])), [name, args] as [string, unknown[]])
async function until(what: string, test: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await test())) { if (Date.now() > deadline) throw new Error(`FAILED: timed out waiting for ${what}`); await new Promise((resolve) => setTimeout(resolve, 150)) }
}

/** "导入…" opens a dialog with three tabs (remote A2A, Qoder, a local copy): the bundle import is the "Local .vxagent copy" tab, whose button closes the dialog and runs the native file chooser. */
async function chooseBundleToImport(page: Page): Promise<void> {
  await page.click("button.rail-import")
  await page.getByRole("tab", { name: "Local .vxagent copy" }).click()
  await page.getByRole("button", { name: "Choose .vxagent file…" }).click()
}

// Dialogs are counted by `[role=dialog]:visible`: every Agent row carries its actions menu as a (hidden) popover with role=dialog.
/**
 * What a page can load as a picture or fetch, probed from inside it: the CSP must let it draw from `flybots-blob:` and nothing else (no data:, blob:, http, file),
 * and no fetch may reach any origin or file (connect-src 'none'). Returns "allowed" or "blocked" per probe.
 */
async function probeLoads(page: Page): Promise<Record<string, string>> {
  return await page.evaluate(async () => {
    const picture = (src: string): Promise<string> => new Promise((done) => { const image = new Image(); const timer = setTimeout(() => done("blocked"), 4000); image.onload = () => { clearTimeout(timer); done("allowed") }; image.onerror = () => { clearTimeout(timer); done("blocked") }; image.src = src })
    const fetched = (url: string): Promise<string> => fetch(url).then(() => "allowed", () => "blocked")
    const dot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
    return {
      pictureData: await picture(dot), pictureHttp: await picture("http://127.0.0.1:9/x.png"), pictureFile: await picture("file:///etc/hostname"), pictureBlobUrl: await picture(URL.createObjectURL(new Blob([new Uint8Array([1])], { type: "image/png" }))),
      fetchHttp: await fetched("http://127.0.0.1:9/"), fetchFile: await fetched("file:///etc/passwd"), fetchBlobScheme: await fetched("flybots-blob://" + "A".repeat(22)),
    }
  })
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

/** The app's real navigation, settings IPC and renderer on the minimum desktop-sized viewport. */
async function caseSettings(): Promise<void> {
  const { app, page, userData } = await launch({ PATH: tmp(), FLYBOTS_VOXLOOM_BIN: "" })
  try {
    await page.setViewportSize({ width: 800, height: 600 })
    const menu = page.getByRole("navigation", { name: "设置", exact: true })
    const entry = (name: string) => menu.getByRole("button", { name, exact: true })
    // One page shows at a time; the others are mounted and hidden.
    const panel = page.getByRole("region", { name: "设置", exact: true }).locator(".app-settings-panel:visible")
    const names = async (rows: string) => (await page.locator(rows).allTextContents()).map(text => text.trim()).join(",")
    const desktopLinks = process.platform === "darwin"
    const expected = "会话,联系人,Qoder 云端,设置"
    check((await names(".sidebar-menu .row:visible")).replace(",待确认", "") === expected, "the sidebar names each place once")
    if (desktopLinks) {
      await page.getByRole("navigation", { name: "工作区" }).getByRole("button", { name: "联系人", exact: true }).click()
      await page.locator(".ct-tabs").getByRole("button", { name: "Agent links", exact: true }).click()
      const links = page.getByRole("region", { name: "Agent links", exact: true })
      await links.getByText("Add connections from Agents → Import").waitFor()
      check(await links.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Agent links fits at 800×600")
      await page.locator(".ct-tabs").getByRole("button", { name: "好友" }).click()
      await page.locator(".ct-tabs").getByRole("button", { name: "Agent links", exact: true }).click()
      await links.waitFor()
      await page.getByRole("navigation", { name: "工作区" }).getByRole("button", { name: "会话", exact: true }).click()
    }
    await openPage(page, "通用")
    await panel.getByRole("radio", { name: "跟随系统" }).waitFor()
    check((await names(".settings-menu section .row")).replace(",模型,技能与工具", "") === "通用,输入与快捷键,我的电脑,分享与网络,引擎与备份", "the settings menu lists every settings page")
    check(await entry("通用").getAttribute("aria-current") === "page" && await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "通用 is open and fits at 800×600")
    const [left, right] = [await menu.boundingBox(), await panel.boundingBox()]
    check(left !== null && right !== null && left.x + left.width <= right.x + 1 && right.x + right.width <= 801, "the menu stands left of the page")
    if (process.env.FLYBOTS_E2E_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.FLYBOTS_E2E_SETTINGS_SCREENSHOT })
    await entry("输入与快捷键").click()
    const shortcut = panel.getByRole("textbox", { name: "快捷键", exact: true })
    await shortcut.fill("Alt+Shift+F9")
    await entry("通用").click()
    await panel.getByRole("radio", { name: "Nord", exact: true }).click()
    await until("the chosen theme is saved", () => existsSync(join(userData, "settings.json")) && JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).theme === "nord")
    await entry("输入与快捷键").click()
    check(await shortcut.inputValue() === "Alt+Shift+F9", "changing a different setting preserves the unsubmitted shortcut")
    await shortcut.press("Escape")
    check(await menu.isVisible() && await shortcut.inputValue() === "Alt+Shift+F9", "Escape in a field does not leave the settings")
    await entry("通用").click()
    await panel.getByRole("region", { name: "自动批准", exact: true }).waitFor()
    check(await panel.getByRole("radio", { name: "Nord", exact: true }).isChecked(), "the saved appearance is retained across pages")

    await page.setViewportSize({ width: 520, height: 350 })
    await entry("引擎与备份").click()
    await panel.getByRole("button", { name: /^引擎详情/u }).click()
    await panel.getByRole("button", { name: /^自定义路径/u }).click()
    await panel.getByRole("textbox", { name: "数据目录", exact: true }).waitFor()
    await panel.evaluate(el => { el.scrollTop = 0 })
    check(await panel.evaluate(el => el.scrollHeight > el.clientHeight), "advanced engine settings scroll in the constrained viewport")
    const menuAt = () => menu.evaluate(el => [el.scrollTop, el.getBoundingClientRect().top])
    const before = await menuAt()
    await panel.hover()
    await page.mouse.wheel(0, 370)
    await until("scroll within the selected page", () => panel.evaluate(el => el.scrollTop > 0))
    check(JSON.stringify(await menuAt()) === JSON.stringify(before), "scrolling a page leaves the menu in place")
    await entry("引擎与备份").focus()
    await page.keyboard.press("Escape")
    await menu.waitFor({ state: "detached" })
    check(await page.locator(".sidebar-foot").getByRole("button", { name: "设置" }).evaluate(el => document.activeElement === el), "Escape goes back and restores focus to 设置")
    await page.setViewportSize({ width: 800, height: 600 })
    await openPage(page, "联系人")
    await openPage(page, "我的电脑")
    await page.getByRole("heading", { name: "我的电脑", exact: true }).waitFor()
    await menu.getByRole("button", { name: "返回", exact: true }).click()
    check(await page.getByRole("navigation", { name: "工作区" }).getByRole("button", { name: "联系人" }).getAttribute("aria-current") === "page", "back returns to the page the settings were opened from")
    if (desktopLinks) {
      await page.getByRole("button", { name: "Qoder 云端", exact: true }).click()
      const open = page.getByRole("button", { name: "Connection settings", exact: true })
      await page.waitForURL(/\/qca\.html$/u)
      await open.click()
      await page.waitForURL(/\/index\.html#agent-links$/u)
      await page.getByRole("region", { name: "Agent links", exact: true }).waitFor()
    }
  } finally { await app.close() }
}

async function checkGroupDeleteConfirmation(page: Page): Promise<void> {
  const names = ["Delete confirmation A", "Delete confirmation B"] as const
  await page.evaluate(async (names) => {
    const flybots = (window as unknown as { flybots: import("../src/shared/ipc.ts").FlybotsApi }).flybots
    const agents = await flybots.agents("voxloom")
    if (!agents.ok) throw new Error(agents.error.message)
    const assistant = agents.value.find((agent) => agent.name === "Assistant")
    if (assistant === undefined) throw new Error("Assistant is missing from the group fixture.")
    const { ownerAccountId, agentId } = assistant
    for (const name of names) {
      const made = await flybots.createGroup("voxloom", { name, agents: [{ ownerAccountId, agentId }] })
      if (!made.ok) throw new Error(made.error.message)
    }
    window.dispatchEvent(new Event("focus"))
  }, names)
  const groupA = page.locator(".group-row").filter({ hasText: names[0] })
  const groupB = page.locator(".group-row").filter({ hasText: names[1] })
  const members = page.getByRole("complementary", { name: "群成员" })
  const confirmation = page.getByRole("alertdialog", { name: "删除群聊" })
  const openMembers = () => page.locator(".group-members-toggle").click({ timeout: 15_000 })
  const armDelete = () => members.getByRole("button", { name: "删除群聊…", exact: true }).click({ timeout: 15_000 })

  // Load B's detail first so the switch tests two fully loaded rooms.
  await groupB.click({ timeout: 20_000 })
  await openMembers()
  await members.getByRole("button", { name: "关闭群成员" }).click()
  await groupA.click({ timeout: 20_000 })
  await openMembers()
  await armDelete()
  check((await confirmation.innerText()).includes(names[0]), "the delete confirmation names the room where it was opened")
  await groupB.click({ timeout: 15_000 })
  await page.locator(".group-header .title").filter({ hasText: names[1] }).waitFor({ timeout: 15_000 })
  check((await confirmation.count()) === 0, "switching rooms discards the previous room's delete confirmation")
  await openMembers()
  check(await members.locator(".group-rename input").inputValue() === names[1], "the other room opens its own members settings")
  check((await confirmation.count()) === 0, "deleting the other room requires a fresh confirmation")
  await groupA.click({ timeout: 15_000 })
  await openMembers()
  await armDelete()
  await confirmation.getByRole("button", { name: "删除群聊", exact: true }).click({ timeout: 15_000 })
  await groupA.waitFor({ state: "detached", timeout: 15_000 })
  check(await groupB.isVisible(), "confirming deletion in the original room removes that room only")
}

async function caseReal(): Promise<void> {
  const dir = tmp()
  const wrapper = join(dir, "voxloom")
  writeFileSync(wrapper, `#!/bin/sh\nexec bun ${sibling} "$@"\n`)
  chmodSync(wrapper, 0o755)
  mkdirSync(join(dir, "data"))
  const { app, page, userData } = await launch({ FLYBOTS_VOXLOOM_BIN: wrapper, FLYBOTS_VOXLOOM_DATA_DIR: join(dir, "data") })
  const fake = await startFakeA2a()
  let quitViaTray = false
  try {
    // The page's isolation properties.
    const isolation = await page.evaluate(async () => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      process: typeof (window as unknown as { process?: unknown }).process,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",
      fetch: await fetch("http://127.0.0.1:9/").then(() => "allowed", () => "blocked"),
    }))
    const members = await page.evaluate(describeBridge, await page.evaluateHandle(() => (window as unknown as { flybots: object }).flybots))
    check(isolation.require === "undefined" && isolation.process === "undefined", "renderer has no require/process (no Node integration)")
    check(isolation.fetch === "blocked", "renderer fetch is blocked by the CSP")
    check(isolation.csp.includes("default-src 'none'") && !isolation.csp.includes("unsafe-inline"), "strict CSP is in force")
    // Phase G4: the chat window's CSP names exactly one scheme, in img-src, and the page still cannot fetch an origin or read a file.
    check(isolation.csp.includes("img-src flybots-blob:;") && isolation.csp.split("flybots-blob").length === 2 && isolation.csp.includes("connect-src 'none'") && !/(?<![-\w])(?:data|blob|https?|file):/u.test(isolation.csp), `the chat window's CSP adds only flybots-blob: to img-src (${isolation.csp})`)
    const loads = await probeLoads(page)
    check(Object.entries(loads).every(([, answer]) => answer === "blocked"), `the chat window cannot draw a data:, blob:, http or file picture, nor fetch an origin, a file or the picture scheme (${JSON.stringify(loads)})`)
    // Every member is a method, and a method with origin, token or key in its name must be on the reviewed list (scripts/e2e-bridge.mts).
    check(bridgeProblems(members).length === 0, `the bridge exposes no origin, token or key: only methods, and none with those words in its name beyond the reviewed ones (${bridgeProblems(members).join("; ") || members.length + " methods"})`)

    // The sidecar comes up (the real `voxloom up`).
    await page.waitForSelector(".status-text:has-text('VoxLoom is running')", { timeout: 60_000 })
    await page.waitForSelector(".status-text:has-text('no shared model')", { timeout: 20_000 })
    check((await page.locator("footer .command").innerText()).includes("provisions add-provider"), "no model: the status line shows the add-provider fix")
    await page.waitForSelector(".agents button:has-text('Assistant')", { timeout: 30_000 })
    check(true, "the default Agent is listed")
    await checkGroupDeleteConfirmation(page)
    await page.click(".agents button.agent:has-text('Assistant')")
    // The status line is about the engine only (the selected Agent is the conversation's header, not a trailing "· Agent: ..."), and nothing is waiting for the reader yet.
    const statusLine = await page.locator("footer.status").innerText()
    check(!statusLine.includes("· Agent:") && !/Agent: /u.test(statusLine), `the status line names the engine, not a trailing "· Agent: …" (${statusLine.replace(/\s+/gu, " ").slice(0, 120)})`)
    check((await page.locator("section.approval-dock").count()) === 0, "no approval dock while nothing waits for the reader")

    // Selecting the Agent is talking to it: its one long-term conversation is open, there is no "New conversation".
    check((await page.locator("button:has-text('New conversation')").count()) === 0, "the Agent is the conversation: no New conversation button")
    await page.waitForSelector("textarea[aria-label='Message']:not([disabled])", { timeout: 30_000 })
    await page.fill("textarea[aria-label='Message']", "hello")
    await page.press("textarea[aria-label='Message']", "Enter")
    await page.waitForSelector(".card.failure", { timeout: 60_000 })
    check((await page.locator(".card.failure").innerText()).includes("no usable model"), "a run without a model ends with the clear model failure card")
    check((await page.locator(".bubble.user").innerText()) === "hello", "the sent message is shown")
    check(await page.locator("textarea[aria-label='Message']").isEnabled(), "the composer is enabled again after the run ended")

    // ---------------------------------------------------------------- F2: shortcut, tray, quick ask
    const DEFAULT_ACCELERATOR = "CommandOrControl+Shift+Space"
    const registered = await app.evaluate(({ globalShortcut }, accelerator) => globalShortcut.isRegistered(accelerator), DEFAULT_ACCELERATOR)
    check(registered === true, "the default global shortcut is registered with the system (globalShortcut.isRegistered)")
    check((await hook(app, "shortcut")).state === "registered", "the app reports the shortcut as registered")
    const trayCreated: boolean = await hook(app, "hasTray")
    console.log(`info: tray created under this display: ${trayCreated}; safeStorage usable: ${await hook(app, "keyStorage")}`)

    check(!(await hook(app, "quickVisible")), "the quick-ask window is hidden at start")
    check(!app.windows().some(win => win.url().endsWith("quick.html")), "startup leaves quick ask and its authenticated bot discovery unopened")
    // The real shortcut: a synthetic key press through the X server (XTEST), which the X11 grab behind globalShortcut receives.
    const xdotool = spawnSync("xdotool", ["key", "--clearmodifiers", "ctrl+shift+space"], { env: process.env })
    let viaShortcut = false
    if (xdotool.status === 0) { try { await until("quick ask shown by the real shortcut", () => hook(app, "quickVisible"), 4_000); viaShortcut = true } catch { viaShortcut = false } }
    if (!viaShortcut) await hook(app, "toggleQuick")
    await until("quick ask visible", () => hook(app, "quickVisible"))
    console.log(`info: quick ask was opened by ${viaShortcut ? "the REAL global shortcut (xdotool key press)" : "the test hook calling the shortcut's own toggle (the key press did not reach the grab)"}`)
    const quick = await pageWith(app, "quick.html")
    const placed = await hook(app, "quickBounds")
    check(placed.width === 640 && placed.y < 200, `the quick-ask window has its fixed width and sits near the top (${JSON.stringify(placed)})`)

    // The same renderer isolation and strict CSP in the quick-ask window.
    const qIsolation = await quick.evaluate(async () => ({
      require: typeof (window as any).require, process: typeof (window as any).process,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",
      fetch: await fetch("http://127.0.0.1:9/").then(() => "allowed", () => "blocked"),
    }))
    const qMembers = await quick.evaluate(describeBridge, await quick.evaluateHandle(() => (window as any).flybots))
    check(qIsolation.require === "undefined" && qIsolation.process === "undefined", "quick ask: no require/process")
    check(qIsolation.fetch === "blocked", "quick ask: fetch is blocked by the CSP")
    check(qIsolation.csp.includes("default-src 'none'") && !qIsolation.csp.includes("unsafe-inline"), "quick ask: strict CSP")
    check(qIsolation.csp.includes("img-src 'none'") && !qIsolation.csp.includes("flybots-blob"), "quick ask: no pictures at all (img-src 'none', no flybots-blob)")
    check(Object.entries(await probeLoads(quick)).every(([, answer]) => answer === "blocked"), "quick ask cannot load any picture or fetch anything")
    const quickFiles = await quick.evaluate(async () => { const f = (window as any).flybots; return { choose: await f.attachChoose("group:" + "g".repeat(26)), save: await f.saveAttachment("a".repeat(22)), list: await f.attachList("run:conv-1234567890") } })
    check([quickFiles.choose, quickFiles.save, quickFiles.list].every((answer) => answer.error?.code === "not_granted"), "quick ask may not attach, save or list files")
    check(bridgeProblems(qMembers).length === 0, `quick ask: the bridge exposes no origin, token or key (${bridgeProblems(qMembers).join("; ") || qMembers.length + " methods"})`)
    const refused = await quick.evaluate(async () => ({
      add: await (window as any).flybots.addBot({ name: "x", agentUrl: "https://example.com/a" }),
      settings: await (window as any).flybots.getSettings(),
      approve: await (window as any).flybots.approve("voxloom", "r", "a", { expectedRevision: 0, decision: "approve" }),
    }))
    check(refused.add.error?.code === "not_granted" && refused.settings.error?.code === "not_granted" && refused.approve.error?.code === "not_granted", "quick ask may not add bots, read settings or decide approvals")
    const mainRefused = await page.evaluate(async () => ({ hide: await (window as any).flybots.quickHide(), clip: await (window as any).flybots.quickClipboardChars() }))
    check(mainRefused.hide.error?.code === "not_granted" && mainRefused.clip.error?.code === "not_granted", "the chat window may not use the quick-ask calls")

    // Input, send, the failure state, the same conversation continuing.
    await quick.waitForSelector("textarea[aria-label='Ask']:not([disabled])", { timeout: 40_000 })
    check((await quick.locator(".quick-title").innerText()).includes("Assistant"), "quick ask defaults to the local VoxLoom's Assistant")
    // Quick ask talks to the same Agent conversation: the message sent in the chat window is there.
    await until("quick ask shows the Agent's conversation (the chat window's message)", async () => (await quick.locator(".bubble.user:has-text('hello')").count()) === 1, 30_000)
    check(true, "quick ask continues the Agent's long-term conversation started in the chat window")
    const failuresBefore = await quick.locator(".card.failure").count()
    await quick.fill("textarea[aria-label='Ask']", "hello from quick ask")
    await quick.press("textarea[aria-label='Ask']", "Enter")
    // The chat window's turn may already show its failure card; this send adds one more.
    try { await quick.waitForFunction((before) => document.querySelectorAll(".card.failure").length === before + 1, failuresBefore, { timeout: 60_000 }) }
    catch (error) { console.error(`quick ask after send (failure cards before: ${failuresBefore}):\n${(await quick.locator(".quick").innerHTML()).replace(/<svg[\s\S]*?<\/svg>/gu, "").slice(0, 4000)}`); throw error }
    check((await quick.locator(".card.failure").last().innerText()).includes("no usable model"), "quick ask streams the failure state when no model is configured")
    const grown = await hook(app, "quickBounds")
    check(grown.height > 96, `the window grew with its content (height ${grown.height})`)
    await quick.fill("textarea[aria-label='Ask']", "second message")
    await quick.press("textarea[aria-label='Ask']", "Enter")
    await until("two more turns in the same conversation", async () => (await quick.locator(".bubble.user").count()) === 3, 60_000)
    await quick.waitForFunction(() => document.querySelectorAll(".card.failure").length === 3, undefined, { timeout: 60_000 })
    check(true, "Enter again continues the same conversation (two more turns)")
    const savedQuick = JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).quickAsk
    check(JSON.stringify(savedQuick).indexOf("hello") < 0 && Object.keys(savedQuick.conversations ?? {}).length === 0, "quick ask saves no conversation id (the Agent's conversation is derived) and no message text")
    // The chat window shows the same conversation: what quick ask added is there once the window is back in front.
    await openPage(page, "会话")
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await until("the chat window shows the quick-ask turns", async () => (await page.locator(".bubble.user").count()) === 3, 30_000)
    check(true, "the chat window shows the turns sent from quick ask (one conversation per Agent)")

    // Clipboard: off by default; only a count; sent through the main process.
    await app.evaluate(({ clipboard }) => clipboard.writeText("0123456789 clipboard words"))
    check((await quick.locator(".clip input").isChecked()) === false, "the clipboard toggle is off by default")
    await quick.check(".clip input")
    await quick.waitForFunction(() => /26 characters/u.test(document.querySelector(".clip")?.textContent ?? ""), undefined, { timeout: 10_000 })
    check(!(await quick.locator("body").innerText()).includes("0123456789"), "only the clipboard's character count is shown, never its text")
    await until("the run to finish", async () => (await quick.locator("textarea[aria-label='Ask']:not([disabled])").count()) === 1, 30_000)
    await quick.fill("textarea[aria-label='Ask']", "with clipboard")
    await quick.press("textarea[aria-label='Ask']", "Enter")
    await until("fourth turn", async () => (await quick.locator(".bubble.user").count()) === 4, 60_000)
    await until("the toggle to switch itself off", async () => !(await quick.locator(".clip input").isChecked()), 10_000)
    check(true, "the clipboard toggle switched itself off after the send was accepted")

    // Esc hides; a run keeps going; showing again restores it.
    await quick.press("textarea[aria-label='Ask']", "Escape")
    await until("quick ask hidden by Esc", async () => !(await hook(app, "quickVisible")))
    check(true, "Esc hides the quick-ask window")
    await hook(app, "toggleQuick")
    await until("quick ask shown again", () => hook(app, "quickVisible"))
    check((await quick.locator(".bubble.user").count()) === 4, "shown again, the conversation is as it was")
    check(await quick.locator("button:has-text('Open in Flybots')").isEnabled(), "Open in Flybots is available for the quick-ask conversation")
    check((await quick.locator("button:has-text('New')").count()) === 0, "quick ask has no New: it always talks to the Agent's one conversation")
    await quick.press("textarea[aria-label='Ask']", "Escape")
    await until("hidden", async () => !(await hook(app, "quickVisible")))

    // ---------------------------------------------------------------- F2: the Bots view with an A2A bot
    await openPage(page, "分享与网络")
    await page.click("[role='group'][aria-label='分享与网络'] button:has-text('已添加')")
    // The old "Bots" view is the Network page now: the address form of an external A2A bot is its folded "advanced" section.
    check(await page.locator("button[aria-expanded='false']:has-text('手动添加连接')").count() === 1, "the Network page offers connecting an external A2A bot as an advanced section")
    check(!(await page.locator("form[aria-label='手动添加连接']").isVisible()), "the address form of a bot hosted elsewhere is folded away until asked for")
    await page.click("button:has-text('手动添加连接')")
    await page.waitForSelector("form[aria-label='手动添加连接']")
    const storageUsable: boolean = await hook(app, "keyStorage")
    await until("the key field to reflect safeStorage", async () => (await page.locator("input[type='password']").isDisabled()) === !storageUsable)
    const keyDisabled = !storageUsable
    check(true, `the key field is ${keyDisabled ? "disabled with the keyring explanation" : "enabled"} to match safeStorage`)
    if (keyDisabled) check((await page.locator("form[aria-label='手动添加连接']").innerText()).includes("密钥存储不可用"), "without secure storage the form says why a key cannot be saved")
    await page.fill("form[aria-label='手动添加连接'] label:has-text('名称') input", "Fake")
    await page.fill("form[aria-label='手动添加连接'] label:has-text('Agent 地址') input", "http://example.com/a2a")
    await page.click("form[aria-label='手动添加连接'] button:has-text('添加连接')")
    check((await page.locator("form[aria-label='手动添加连接'] [role='alert']").innerText()).includes("https"), "a plain-http remote address is refused with the reason")
    await page.fill("form[aria-label='手动添加连接'] label:has-text('Agent 地址') input", fake.url)
    if (!keyDisabled) await page.fill("input[type='password']", "e2e-secret-key-value")
    await page.click("form[aria-label='手动添加连接'] button:has-text('测试连接')")
    await page.waitForSelector("form[aria-label='手动添加连接'] [role='status']:has-text('Fake Agent')", { timeout: 15_000 })
    check(true, "Test reads the agent card of the local fake agent")
    await page.click("form[aria-label='手动添加连接'] button:has-text('添加连接')")
    await page.waitForSelector("[data-bot='Fake'] .pill:has-text('直连')", { timeout: 15_000 })
    check((await page.locator("input[type='password']").inputValue()) === "", "the key field is cleared after submit")
    const settingsText = readFileSync(join(userData, "settings.json"), "utf8")
    check(settingsText.includes(fake.url) && !settingsText.includes("e2e-secret-key-value"), "the bot is in settings.json and no key is")
    if (!keyDisabled) {
      const keysText = readFileSync(join(userData, "bot-keys.json"), "utf8")
      check(!keysText.includes("e2e-secret-key-value") && (statSync(join(userData, "bot-keys.json")).mode & 0o777) === 0o600, "the key is only in bot-keys.json, encrypted, mode 0600")
    }
    await page.click("[data-bot='Fake'] button:has-text('管理')")
    await page.click("[data-bot='Fake'] button:has-text('测试连接')")
    await page.waitForSelector("[data-bot='Fake'] [role='status']:has-text('已连上')", { timeout: 15_000 })
    check((await page.locator("[data-bot='Fake']").innerText()).includes("写完后一次显示回答"), "the bot's capabilities are described from its card: whole messages, no approvals")

    // Chat with it from the chat window.
    await openPage(page, "会话")
    await page.click(".agents button.agent:has-text('Fake')")
    await page.waitForSelector(".conversation-header:has-text('Fake Agent')", { timeout: 15_000 })
    // The rail's "+" is the engine's New Agent (it creates on the local VoxLoom whatever bot is selected); the A2A bot's own conversation has none.
    check((await page.locator(".conversation-header button[aria-label='新建 Agent'], .conversation button[aria-label='新建 Agent']").count()) === 0 && (await page.locator(".management-switch, .setup-hint").count()) === 0, "an A2A bot's conversation shows no New Agent, no management switch and no setup hint")
    // Groups belong to the person: with an A2A bot selected, the Groups rail is still there, still lists the person's groups and its + is still enabled (it never depended on the selected bot).
    check((await page.locator("section.rail-groups[aria-label='群聊']").count()) === 1 && (await page.locator("section.rail-groups button[aria-label='新建群聊']").isEnabled()), "the Groups rail does not depend on the selected bot: with an A2A bot selected it is still there with New group enabled")
    check((await page.locator("button.primary.new").count()) === 0, "an A2A bot's Agent is one conversation too: no New chat, no conversation list")
    check((await page.locator(".conversations").innerText()).includes("不保存对话历史"), "the quiet line says the bot keeps no history")
    await page.waitForSelector("textarea[aria-label='Message']:not([disabled])", { timeout: 15_000 })
    await page.fill("textarea[aria-label='Message']", "hi bot")
    await page.press("textarea[aria-label='Message']", "Enter")
    await page.waitForSelector(".bubble.agent:has-text('Echo: hi bot')", { timeout: 30_000 })
    check((await page.locator(".bubble.agent.streaming").count()) === 0 && (await page.locator(".card.approval").count()) === 0, "the answer arrives whole; there is no approval card")
    await page.fill("textarea[aria-label='Message']", "ask: which one")
    await page.press("textarea[aria-label='Message']", "Enter")
    await page.waitForSelector(".card.question:has-text('Which one?')", { timeout: 30_000 })
    await page.fill("textarea[aria-label='Your answer']", "the first")
    await page.press("textarea[aria-label='Your answer']", "Enter")
    await page.waitForSelector(".bubble.agent:has-text('Echo: the first')", { timeout: 30_000 })
    check(true, "a question card works against the A2A bot (reply continues the task)")
    check(fake.requests.some((request) => request.method === "SendMessage") && fake.requests.every((request) => keyDisabled ? request.auth === null : request.auth === "Bearer e2e-secret-key-value"), "the fake agent received the requests with the key on every one (or none when there is no key)")

    // Quick ask to the A2A bot, then Open in Flybots.
    await hook(app, "toggleQuick")
    await until("quick ask visible", () => hook(app, "quickVisible"))
    await quick.waitForSelector("select[aria-label='Bot and Agent']", { timeout: 20_000 })
    await quick.selectOption("select[aria-label='Bot and Agent']", { label: "Fake · Fake Agent" })
    await quick.fill("textarea[aria-label='Ask']", "quick hello")
    await quick.press("textarea[aria-label='Ask']", "Enter")
    await quick.waitForSelector(".bubble.agent:has-text('Echo: quick hello')", { timeout: 30_000 })
    check((await quick.locator(".quick").innerText()).includes("does not keep conversation history"), "quick ask says the A2A bot keeps no history")
    await quick.click("button:has-text('Open in Flybots')")
    await until("quick ask hidden after Open in Flybots", async () => !(await hook(app, "quickVisible")))
    await page.waitForSelector(".turn .bubble.user:has-text('quick hello')", { timeout: 20_000 })
    check(true, "Open in Flybots focuses the chat window on the quick-ask conversation (history read back through ListTasks)")

    // Removal needs a confirmation and removes the key and the settings entry.
    await openPage(page, "分享与网络")
    await page.click("[role='group'][aria-label='分享与网络'] button:has-text('已添加')")
    await page.click("[data-bot='Fake'] button:has-text('管理')")
    await page.click("[data-bot='Fake'] button:has-text('移除')")
    check((await page.locator("[data-bot='Fake']").count()) === 1, "Remove asks first")
    await page.click("[data-bot='Fake'] button:has-text('确认移除')")
    await until("bot removed", async () => (await page.locator("[data-bot='Fake']").count()) === 0)
    check(!readFileSync(join(userData, "settings.json"), "utf8").includes(fake.url), "removing a bot removes it from settings.json")
    const listed = await page.evaluate(async () => (await (window as any).flybots.bots("voxloom")).value as Array<{ id: string; kind: string; removable: boolean }>)
    check(listed.some((bot) => bot.kind === "voxloom" && bot.removable === false) && listed.every((bot) => bot.kind !== "a2a" || bot.removable), "the local VoxLoom cannot be removed; an added bot can")

    // ---------------------------------------------------------------- F2: the Settings dialog
    await openPage(page, "通用")
    const settings = page.getByRole("region", { name: "设置", exact: true })
    await openPage(page, "引擎与备份")
    await settings.getByRole("button", { name: /^引擎详情/u }).click()
    // The Engine card says which VoxLoom this window talks to, where its data is, and what it can do.
    const engineCard = await settings.locator(".app-settings-panel:visible").innerText()
    check(engineCard.includes("你指定的 VoxLoom") && engineCard.includes("数据目录：") && engineCard.includes("Agent API") && engineCard.includes("通过对话修改配置") && engineCard.includes("在 Flybots 里审批"), "Settings has the Engine card: whose engine, its data directory, the versions and what it can do")
    await openPage(page, "输入与快捷键")
    await page.fill("form[aria-label='快速提问快捷键'] input", "oops")
    await page.click("form[aria-label='快速提问快捷键'] button:has-text('保存')")
    await settings.getByRole("alert").filter({ hasText: "modifiers and a key" }).waitFor({ timeout: 10_000 })
    check(true, "an invalid shortcut is explained")
    await page.fill("form[aria-label='快速提问快捷键'] input", "Alt+Shift+F9")
    await page.click("form[aria-label='快速提问快捷键'] button:has-text('保存')")
    await settings.getByRole("status").filter({ hasText: "快捷键已生效" }).waitFor({ timeout: 10_000 })
    check((await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Alt+Shift+F9"))) === true && (await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("CommandOrControl+Shift+Space"))) === false, "the new shortcut replaced the old one")
    // A shortcut that is already taken: the app itself holds one, so the second registration is refused by the system.
    await app.evaluate(({ globalShortcut }) => globalShortcut.register("Alt+Shift+F8", () => undefined))
    await page.fill("form[aria-label='快速提问快捷键'] input", "Alt+Shift+F8")
    await page.click("form[aria-label='快速提问快捷键'] button:has-text('保存')")
    await settings.getByRole("alert").filter({ hasText: "Another application already uses" }).first().waitFor({ timeout: 10_000 })
    check((await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("Alt+Shift+F9"))) === true, "a refused shortcut leaves the previous one active")
    await page.waitForSelector("footer.status .status-shortcut:has-text('Alt+Shift+F8')", { timeout: 10_000 })
    check(true, "the failure is shown in the status line and in the Settings view")
    check(!readFileSync(join(userData, "settings.json"), "utf8").includes("F8"), "a refused shortcut is not saved")
    await openPage(page, "引擎与备份")
    await settings.getByRole("button", { name: /^自定义路径/u }).click()
    await page.fill("form[aria-label='VoxLoom'] label:has-text('数据目录') input", "relative/path")
    await page.click("form[aria-label='VoxLoom'] button:has-text('保存')")
    await settings.getByRole("alert").filter({ hasText: /absolute/i }).waitFor({ timeout: 10_000 })
    check(true, "a relative data directory is refused")
    await openPage(page, "会话")

    // Navigation is denied in both windows (the chat window last: Playwright keeps waiting for a navigation that never commits).
    await hook(app, "toggleQuick")
    await until("quick ask visible", () => hook(app, "quickVisible"))
    const quickBefore = quick.url()
    await quick.evaluate(() => { window.location.href = "https://example.com/" })
    await quick.waitForTimeout(500)
    check(quick.url() === quickBefore, "navigation away from the quick-ask page is denied")
    await hook(app, "toggleQuick")

    // ---------------------------------------------------------------- F2: tray
    if (trayCreated) {
      await hook(app, "trayAction", "quick")
      await until("tray: Quick ask", () => hook(app, "quickVisible"))
      check(true, "the tray's Quick ask item shows the quick-ask window")
      await hook(app, "toggleQuick")
      await until("hidden again", async () => !(await hook(app, "quickVisible")))
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith("index.html"))?.close() })
      await until("closing the window hides it", async () => !(await hook(app, "mainVisible")))
      check(true, "closing the main window hides it to the tray; the app keeps running")
      await hook(app, "trayAction", "show")
      await until("Show Flybots", () => hook(app, "mainVisible"))
      check(true, "Show Flybots in the tray menu brings the window back")
      quitViaTray = true
    } else {
      console.log("info: no tray in this session: the tray hooks were not exercised; closing the window quits (F1 behaviour)")
    }

    // ---------------------------------------------------------------- F4b: New Agent without a model (real VoxLoom; no model is configured)
    await openPage(page, "会话")
    await page.click(".agents button.agent:has-text('Assistant')")
    await page.waitForSelector(".agents button:has-text('Assistant')", { timeout: 15_000 })
    check((await page.locator(".rail[aria-label='Agents'] button.rail-add").innerText()).trim() === "+", "New Agent is a small + above the agent list in the left panel")
    // The Groups section sits under Agents with its own + (a VoxLoom with group chat): New group is available and says nothing is wrong.
    check((await page.locator("section.rail-groups[aria-label='群聊'] button[aria-label='新建群聊']").isEnabled()) && (await page.locator("section.rail-groups").count()) === 1, "the Groups rail is under the Agents with a New group +, enabled for this VoxLoom")
    await page.click("button[aria-label='新建 Agent']")
    await page.waitForSelector("[role=dialog] h2:has-text('New Agent')", { timeout: 10_000 })
    check((await page.locator("[role=dialog] input").count()) === 1 && (await page.locator("[role=dialog] [role=radiogroup][aria-label='Icon'] [role=radio]").count()) >= 8, "the dialog asks for a name and an icon, nothing else")
    check(!(await page.locator("[role=dialog] button.primary:has-text('Create')").isEnabled()), "Create needs a name")
    await page.fill("[role=dialog] label:has-text('Name') input", "Scout")
    // VoxLoom lists its models, so the dialog knows before Create that there is none: it says so and offers the fix instead.
    await page.waitForSelector("[role=dialog] [role=alert]:has-text('VoxLoom has no model yet')", { timeout: 30_000 })
    check(!(await page.locator("[role=dialog] button.primary:has-text('Create')").isEnabled()) && (await page.locator("[role=dialog] button:has-text('Add a model provider')").count()) === 1, "no model: the dialog says so up front, Create is off, and Add a model provider is offered")
    check((await page.locator(".agents .row.agent").count()) === 1, "no Agent was added to the rail")

    // ---------------------------------------------------------------- F5: Add a model through the real UI, key typed in the secure-input window
    check(await page.locator("footer.status button:has-text('Add a model')").count() === 1, "the status line offers Add a model while no model is configured")
    await page.click("[role=dialog] button:has-text('Add a model')")
    await page.waitForSelector("[role=dialog] h2:has-text('添加服务商')", { timeout: 15_000 })
    await page.waitForSelector("[role=dialog] label:has-text('编号') input", { timeout: 15_000 })
    await page.fill("[role=dialog] label:has-text('编号') input", "bad id")
    await page.fill("[role=dialog] label:has-text('名称') input", "Local test")
    await page.fill("[role=dialog] label:has-text('接口地址') input", "http://127.0.0.1:9/v1")
    await page.fill("[role=dialog] label:has-text('模型') textarea", "test-model")
    await page.click("[role=dialog] button:has-text('下一步')")
    await page.waitForSelector("[role=dialog] [role=alert]:has-text('providerId must be')", { timeout: 20_000 })
    check(!(await hook(app, "secureOpen")), "the server's validation is shown inline and no secure window opened")
    await page.fill("[role=dialog] label:has-text('编号') input", "local-test")
    await page.click("[role=dialog] button:has-text('下一步')")
    const secureKey = "sk-e2e-canary-91c2"
    const secure = await pageWith(app, "secure.html")
    await secure.waitForSelector("input[type=password]", { timeout: 20_000 })
    check(await hook(app, "secureOpen"), "the secure-input window opened")
    const surface = await secure.evaluate(async () => ({
      require: typeof (window as unknown as { require?: unknown }).require, text: document.body.innerText,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",
      chat: await (window as unknown as { flybots: { status(): Promise<{ ok: boolean; error?: { code: string } }> } }).flybots.status(),
      fetch: await fetch("http://127.0.0.1:9/").then(() => "allowed", () => "blocked"),
    }))
    check(surface.require === "undefined" && surface.fetch === "blocked" && surface.csp.includes("default-src 'none'"), "the secure window has no Node, no network and the strict CSP")
    check(surface.csp.includes("img-src 'none'") && Object.values(await probeLoads(secure)).every((answer) => answer === "blocked"), "the secure window draws no pictures")
    check(surface.chat.ok === false && surface.chat.error?.code === "not_granted", "the secure window cannot call the chat window's channels")
    check(surface.text.includes("Local test") && !surface.text.includes("Assistant"), "the secure window shows the Change's own facts and no chat content")
    const chatCannot = await page.evaluate(async () => (await (window as unknown as { flybots: { secureSubmit(id: string, v: Record<string, string>): Promise<{ ok: boolean; error?: { code: string } }> } }).flybots.secureSubmit("a".repeat(32), { apiKey: "x" })))
    check(chatCannot.ok === false && chatCannot.error?.code === "not_granted", "the chat window cannot submit a secret")
    check((await secure.locator("input[type=password]").count()) === 1, "one masked input for the one declared field")
    await secure.fill("input[type=password]", secureKey)
    await secure.click("button:has-text('Approve and send')")
    await until("the secure window closes after approval", async () => !(await hook(app, "secureOpen")), 30_000)
    await page.waitForSelector("[role=dialog]:has-text('模型已添加')", { timeout: 30_000 })
    check(!(await page.locator("body").innerText()).includes(secureKey) && !(await page.content()).includes(secureKey), "the key never appears in the chat window")
    check(!readFileSync(join(userData, "settings.json"), "utf8").includes(secureKey), "the key is not in settings.json")
    await page.click("[role=dialog] button:has-text('关闭')")
    await page.waitForSelector("[role=dialog]:has-text('A model was added')", { timeout: 15_000 })
    await until("the status line stops saying there is no model", async () => !(await page.locator("footer.status").innerText()).includes("no shared model"), 30_000)
    check(await page.locator("footer.status button:has-text('Add a model')").count() === 0, "the Add a model button leaves the status line")
    check(!(await page.locator("[role=dialog] [role=alert]:has-text('no Agent was created')").count()), "the New Agent dialog dropped the no-model failure and can retry")
    await page.waitForSelector("[role=dialog] button.primary:has-text('Create'):not([disabled])", { timeout: 30_000 })
    check(true, "Create is enabled again once the added model is listed")
    await page.click("[role=dialog] button:has-text('Cancel')")
    check((await page.locator("[role=dialog]:visible").count()) === 0, `cancel closes the New Agent dialog (left: ${(await page.locator("[role=dialog]:visible").allInnerTexts()).join(" | ").slice(0, 400)})`)

    // ---------------------------------------------------------------- F3: Agent bundles and launch at login (real VoxLoom, native dialogs answered by the test)
    // Last of the functional checks: it adds a second Agent, which changes what the quick-ask selector shows.
    // The native dialogs cannot be clicked headlessly: the main process's `dialog` is told which file to answer with. Everything
    // else (the page, IPC, the real file layer, the real server) is the production path.
    const bundleFile = join(dir, "exported.vxagent")
    await app.evaluate(({ dialog }, file) => {
      const d = dialog as any
      d.showSaveDialog = async () => ({ canceled: false, filePath: file })
      d.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, bundleFile)
    check((await page.locator(".agents .row.agent").count()) === 1, "one Agent before the bundle round trip")
    check(!(await page.getByRole("button", { name: "导出成文件…" }).isVisible()), "Export stays out of the Agent row")
    const actions = page.getByRole("button", { name: "Assistant 的操作" })
    await actions.click()
    const agentMenu = page.getByRole("dialog", { name: "Assistant 的操作" })
    await agentMenu.getByRole("button", { name: "分享给别人…" }).waitFor()
    await page.keyboard.press("Escape")
    await agentMenu.waitFor({ state: "hidden" })
    await actions.click()
    await agentMenu.getByRole("button", { name: "导出成文件…" }).click()
    await page.waitForSelector("[role=dialog] h2:has-text('Export')", { timeout: 10_000 })
    const exportText = await page.locator("[role=dialog]:visible").innerText()
    check(exportText.includes("Nothing the Agent remembered leaves this machine.") && exportText.includes("Never in the file: credentials") && exportText.includes("not signed"), "the export dialog says what leaves the machine, what never does and that the file is unsigned")
    check(await page.locator("[role=dialog] input[name=Memory]").first().isChecked() && await page.locator("[role=dialog] input[name=Knowledge]").first().isChecked(), "memory and knowledge both default to none")
    await page.click("[role=dialog] label:has-text('This Agent') input")
    check(await page.locator("[role=dialog] label:has-text('This Agent') input").isChecked(), "choosing the Agent's memory is possible")
    await page.click("[role=dialog] label:has-text('No memory') input")
    await page.click("[role=dialog] button:has-text('Choose where to save')")
    await page.waitForSelector("[role=dialog] [role=status]:has-text('Saved exported.vxagent')", { timeout: 30_000 })
    check(existsSync(bundleFile) && (statSync(bundleFile).mode & 0o777) === 0o600 && readFileSync(bundleFile).subarray(0, 2).toString() === "PK", "the file was written by the main process: a zip, mode 0600")
    await page.click("[role=dialog] button:has-text('Close')")
    check((await page.locator("[role=dialog]:visible").count()) === 0, "closing the export dialog")

    await chooseBundleToImport(page)
    await page.waitForSelector("[role=dialog] button:has-text('Import')", { timeout: 30_000 })
    const planText = await page.locator("[role=dialog]:visible").innerText()
    check(planText.includes("A new Agent named “Assistant” will be created") && planText.includes("No memory in this file.") && planText.includes("sha256-pinned, unsigned") && planText.includes("not signed"), "the import dialog shows the plan in plain language with the unsigned-integrity line")
    check(!planText.includes(dir), "the plan shows no file path")
    await page.click("[role=dialog] button:has-text('Cancel')")
    check((await page.locator("[role=dialog]:visible").count()) === 0, "cancel closes the import dialog (and drops the file in the main process)")
    await chooseBundleToImport(page)
    await page.waitForSelector("[role=dialog] button:has-text('Import')", { timeout: 30_000 })
    await page.click("[role=dialog] .choices button.primary")
    await page.waitForSelector("[role=dialog]:has-text('was created and selected')", { timeout: 60_000 })
    await page.click("[role=dialog] button:has-text('Close')")
    await until("a second Agent appears in the rail", async () => (await page.locator(".agents .row.agent").count()) === 2)
    check((await page.locator(".agents .row.agent.selected").count()) === 1, "the imported Agent is selected")
    await app.evaluate(({ dialog }) => { (dialog as any).showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
    await chooseBundleToImport(page)
    await page.waitForTimeout(500)
    check((await page.locator("[role=dialog]:visible").count()) === 0, "cancelling the native open dialog leaves nothing open")

    await openPage(page, "通用")
    const loginBox = page.locator("section[aria-label='开机启动'] input[type=checkbox]")
    await loginBox.waitFor({ timeout: 10_000 })
    check(!(await loginBox.isEnabled()) && (await page.locator("section[aria-label='开机启动']").innerText()).includes("not when Flybots runs from source"), "running from source: launch at login is disabled, with the reason")
    await openPage(page, "会话")

    // Last, because Playwright keeps waiting for a navigation that the app (correctly) never lets commit.
    const before = page.url()
    await page.evaluate(() => { window.location.href = "https://example.com/" })
    await page.waitForTimeout(500)
    check(page.url() === before, "navigation away from the app page is denied")
    if (quitViaTray) {
      const closed = new Promise<void>((resolve) => app.on("close", () => resolve()))
      await hook(app, "trayAction", "quit").catch(() => undefined)
      await Promise.race([closed, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("FAILED: the app did not quit from the tray")), 30_000))])
      check(true, "Quit in the tray menu really quits")
      const left = spawnSync("pgrep", ["-f", join(dir, "data")], { encoding: "utf8" })
      check(left.stdout.trim() === "", "the sidecar this app started is gone after quitting")
    }
  } finally { await fake.close(); await app.close().catch(() => undefined) }
}

/**
 * F4b with a model: a second app on a data directory that already has a shared default model (a provider that is never called:
 * creating an Agent needs the default to exist, not to answer). Real VoxLoom (the sibling's working tree), the production path
 * through the page, IPC and the main process. No model ever runs, so the interview itself is not exercised: the page's side of
 * setup mode (the hint, the one-click start, End setup) and the skills step (listed, ticked, attached and approved) are.
 */
async function caseModel(): Promise<void> {
  const dir = tmp()
  const wrapper = join(dir, "voxloom")
  writeFileSync(wrapper, `#!/bin/sh\nexec bun ${sibling} "$@"\n`)
  chmodSync(wrapper, 0o755)
  const data = join(dir, "data")
  mkdirSync(data)
  const cli = (...args: string[]): string => {
    const r = spawnSync("bun", [sibling, "--data-dir", data, ...args], { encoding: "utf8", env: { ...process.env, HOME: join(dir, "cli-home"), VOXLOOM_DATA_DIR: "" } })
    if (r.status !== 0) throw new Error(`FAILED: voxloom ${args.join(" ")}: ${r.stderr}`)
    return r.stdout
  }
  cli("provisions", "add-provider", "--provider", "fakep", "--label", "Fake", "--base-url", "http://127.0.0.1:9/v1", "--api-key", "k", "--models", "m1,m2", "--json")
  cli("provisions", "set-default-model", "--provider", "fakep", "--model", "m1", "--json")
  const { app, page } = await launch({ FLYBOTS_VOXLOOM_BIN: wrapper, FLYBOTS_VOXLOOM_DATA_DIR: data })
  try {
    await page.waitForSelector(".status-text:has-text('VoxLoom is running')", { timeout: 60_000 })
    await page.waitForSelector(".agents button:has-text('Assistant')", { timeout: 30_000 })
    // A library skill, installed through VoxLoom's own CLI for the owner account.
    const owner = await page.evaluate(async () => ((await (window as any).flybots.agents("voxloom")).value as Array<{ ownerAccountId: string }>)[0]!.ownerAccountId)
    const skill = join(dir, "skills", "pdf-reader")
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, "SKILL.md"), "---\nname: pdf-reader\ndescription: Reads PDFs\n---\nRead PDFs carefully.\n")
    cli("skill-library", "install", skill, "--account", owner, "--json")

    await page.click("button[aria-label='新建 Agent']")
    check((await page.locator("[role=dialog] label:has-text('pdf-reader')").count()) === 0, "the dialog does not list skills: they are given in conversation")
    await page.fill("[role=dialog] label:has-text('Name') input", "Scout")
    // The built-in input method's hint (on by default on Linux, shown once a text field has focus) covers part of the dialog at this window size and
    // takes the pointer: the radio is activated by its own click event instead of a mouse press at its coordinates.
    await page.getByRole("radio", { name: "mint kite" }).dispatchEvent("click")
    // The model is chosen from what VoxLoom lists, the default picked; never typed.
    const modelSelect = page.locator("[role=dialog] label:has-text('Model') select")
    await modelSelect.waitFor({ timeout: 15_000 })
    const options = await modelSelect.locator("option").allInnerTexts()
    check(options.length === 2 && options.filter((text) => text.endsWith("(default)")).length === 1 && (await page.locator("[role=dialog] input:not([type=radio])").count()) === 1, "the dialog offers the two models, the default picked, and no model text field")
    const pinnedId = await modelSelect.locator("option:not(:checked)").getAttribute("value")
    await modelSelect.selectOption(pinnedId!)
    await page.click("[role=dialog] button.primary:has-text('Create')")
    await page.waitForSelector(".agents button:has-text('Scout')", { timeout: 60_000 })
    check((await page.locator("[role=dialog]:visible").count()) === 0, "the dialog closes when the Agent is complete")
    check((await page.locator(".agents .row.agent.selected").innerText()).includes("Scout"), "the new Agent is in the rail and selected")
    check((await page.locator(".agents .row.agent.selected .agent-avatar").getAttribute("data-icon")) === "mint-kite" && (await page.locator(".conversation-header .agent-avatar").getAttribute("data-icon")) === "mint-kite", "the picked icon shows in the rail and the conversation header")
    const headerModel = page.locator(".conversation-header select[aria-label='Model']")
    await headerModel.waitFor({ timeout: 15_000 })
    check((await headerModel.inputValue()) === pinnedId, "the header shows the model chosen in the dialog")
    await headerModel.selectOption("")
    await page.waitForFunction(async (ref) => ((await (window as any).flybots.agents("voxloom")).value as Array<{ name: string; model?: { kind: string } }>).find((a) => a.name === ref)?.model?.kind === "default", "Scout", { timeout: 30_000 })
    await page.waitForFunction(() => (document.querySelector(".conversation-header select[aria-label='Model']") as HTMLSelectElement | null)?.value === "", undefined, { timeout: 15_000 })
      .catch(async () => { throw new Error(`the header did not show Default; error: ${await page.locator(".header-model-error").allInnerTexts()}`) })
    check((await page.locator(".header-model-error").count()) === 0, "switching to Default in the header lets the Agent follow the default model")
    // The conversation opens in setup mode: a visible hint, a one-click start, nothing sent yet.
    await page.waitForSelector(".setup-hint:has-text('Scout is getting to know you')", { timeout: 15_000 })
    check((await page.locator(".bubble.user").count()) === 0, "nothing was sent automatically")
    check(await page.locator(".setup-start button:has-text('Start setup')").isEnabled(), "Start setup is offered as one click")
    // The management switch was removed end to end: configuration by conversation is always on, and the header's toggle names what it opens, with counts.
    check((await page.locator(".management-switch").count()) === 0, "there is no management switch: configuration by conversation is always available")
    const capToggle = (await page.locator(".conversation-header .header-cap-toggle").first().innerText()).trim()
    check(/^Skills( \d+)? · MCP( \d+)? · Routines( \d+)?$/u.test(capToggle), `the capabilities toggle always reads "Skills n · MCP n · Routines n" (${capToggle})`)
    // Creating an Agent proposes nothing: no Change waits in the inbox.
    const pending = await page.evaluate(async () => ((await (window as any).flybots.changes("voxloom")).value as unknown[]).length)
    check(pending === 0, "creating the Agent left no Change pending")
    // Starting setup sends the one fixed sentence (the run ends at the missing model: no model ever answers here).
    await page.click(".setup-start button:has-text('Start setup')")
    await page.waitForSelector(".bubble.user:has-text('You are brand new')", { timeout: 15_000 })
    check((await page.locator(".setup-start").count()) === 0, "the start card goes once a message exists")
    await until("the first run to end", async () => (await page.locator("textarea[aria-label='Message']").isEnabled()), 60_000)
    check((await page.locator(".setup-hint").count()) === 1, "setup mode lasts across runs")
    check(!(await page.locator(".bubble.user").innerText()).includes("Setup mode."), "the interview note never shows as the user's message")
    // Ending setup is one click and sticks.
    await page.click(".setup-hint button:has-text('End setup')")
    check((await page.locator(".setup-hint").count()) === 0, "End setup removes the hint")
    const kept = await page.evaluate(async () => (await (window as any).flybots.onboarding()).value.conversations.length)
    check(kept === 0, "the main process no longer holds the conversation in setup mode")
  } finally { await app.close().catch(() => undefined) }
}

try {
  await caseSettings()
  if (!process.argv.includes("--settings")) {
    await caseNotInstalled()
    const haveBun = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0
    if (haveBun && existsSync(sibling) && existsSync(join(root, "..", "voxloom", "node_modules"))) { await caseReal(); await caseModel() }
    else console.log("skipped: real voxloom case (needs bun on PATH and a ../voxloom checkout with its dependencies)")
  }
  console.log("e2e smoke passed")
} finally {
  for (const dir of temps) { writable(dir); rmSync(dir, { recursive: true, force: true }) }
}
