// Files and pictures (phase G4) through the real UI of the built app in real Electron, with the real `voxloom up` from the sibling checkout. Run it with NODE
// (`node scripts/e2e-files.mts`; it re-runs itself under xvfb-run without a display). Run `bun run build` first.
//
// Real here: the app, the real engine, the page, IPC, the preload (a drop is a real drop: Chromium's own drag events with files, through CDP, so
// `webUtils.getPathForFile` answers), the main process, the hidden codec window (a real WebP thumbnail made by Chromium), the `flybots-blob` protocol and the
// CSP, files on disk, hashing and the engine's upload. Stubbed: the native dialogs (as scripts/e2e-smoke.mts stubs them: the main process's `dialog` is told
// what to answer) and the system's opener (`shell.openPath`), which records the path instead of starting a program.
// Not covered: the OS-level file manager drag (CDP stands in for it), a model that sees (no model is configured here), two machines.
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { deflateSync } from "node:zlib"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"

import { openLocalAgents } from "./e2e-local.mts"

const root = resolve(import.meta.dirname, "..")
if (process.platform === "linux" && process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FLYBOTS_E2E_XVFB: "1" } })
  if (result.error !== undefined) { console.error("no display and xvfb-run is not available; set DISPLAY"); process.exit(2) }
  process.exit(result.status ?? 1)
}
if (!existsSync(join(root, "dist", "main.cjs"))) { console.error("dist/ is missing: run `bun run build` first"); process.exit(2) }
const shots = process.env.FLYBOTS_SHOTS ?? "/tmp/claude-1000/-workspace-fly-family-flybots/8005bddc-03f3-4736-ab01-13821096faee/scratchpad"
mkdirSync(shots, { recursive: true })

const electronBinary = join(root, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron")
const sibling = join(root, "..", "voxloom", "src", "main.ts")
const temps: string[] = []
const tmp = (): string => { const dir = mkdtempSync("/tmp/fb-"); temps.push(dir); return dir }
function writable(path: string): void { try { chmodSync(path, 0o700); if (statSync(path).isDirectory()) for (const name of readdirSync(path)) writable(join(path, name)) } catch { /* gone */ } }
function check(condition: boolean, what: string): void { if (!condition) throw new Error(`FAILED: ${what}`); console.log(`ok: ${what}`) }
async function until(what: string, test: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await test())) { if (Date.now() > deadline) throw new Error(`FAILED: timed out waiting for ${what}`); await new Promise((resolve) => setTimeout(resolve, 150)) }
}

// ---- pictures made here: real PNGs (a gradient of the given size), so thumbnails and layouts mean something
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (bytes: Buffer): number => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer): Buffer => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(8 + data.length + 4); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length); return out }
function png(width: number, height: number, tint: [number, number, number], text?: string): Buffer {
  const row = 1 + width * 3
  const raw = Buffer.alloc(row * height)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * row + 1 + x * 3
    raw[at] = Math.round(tint[0] * (x / width)); raw[at + 1] = Math.round(tint[1] * (y / height)); raw[at + 2] = tint[2]
    if ((x + y) % 40 < 3) { raw[at] = 255; raw[at + 1] = 255; raw[at + 2] = 255 }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...(text === undefined ? [] : [chunk("tEXt", Buffer.from(`Comment\0${text}`))]), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
}

async function main(): Promise<void> {
  const dir = tmp()
  const wrapper = join(dir, "voxloom")
  writeFileSync(wrapper, `#!/bin/sh\nexec bun ${sibling} "$@"\n`)
  chmodSync(wrapper, 0o755)
  mkdirSync(join(dir, "data"))
  const files = join(dir, "files")
  mkdirSync(files)
  const sunset = join(files, "sunset.png"), harbour = join(files, "harbour.png"), tall = join(files, "tall.png"), notes = join(files, "notes.txt"), report = join(files, "quarterly-report.pdf"), lone = join(files, "lone.png"), pasted = png(320, 200, [40, 200, 120])
  writeFileSync(sunset, png(800, 600, [255, 120, 60], "GPS 51.5N 0.1W")); writeFileSync(harbour, png(640, 480, [60, 120, 255])); writeFileSync(tall, png(300, 500, [200, 60, 200])); writeFileSync(lone, png(600, 400, [30, 160, 90]))
  writeFileSync(notes, "Release notes\n".repeat(400)); writeFileSync(report, "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n" + "x".repeat(60_000))
  const saveTarget = join(dir, "saved-notes.txt")
  const oversized = join(files, "oversized.txt")
  writeFileSync(oversized, Buffer.alloc(11 * 1024 * 1024, "x"))

  const userData = join(dir, "ud")
  const app: ElectronApplication = await electron.launch({
    executablePath: electronBinary, args: [root, "--no-sandbox"],
    env: { ...process.env, FLYBOTS_USER_DATA: userData, FLYBOTS_E2E: "1", HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "", FLYBOTS_VOXLOOM_BIN: wrapper, FLYBOTS_VOXLOOM_DATA_DIR: join(dir, "data") } as Record<string, string>,
  })
  try {
    const win = await openLocalAgents(app)
    const size = async (width: number, height: number): Promise<void> => { await app.evaluate(({ BrowserWindow }, [w, h]) => { const [window] = BrowserWindow.getAllWindows().filter((x) => x.webContents.getURL().endsWith("index.html")); window!.setContentSize(w!, h!) }, [width, height]) }
    await size(1100, 760)

    // The native parts, answered as a person would; the system's opener records instead of starting a program.
    await app.evaluate(({ dialog, shell }, saveTo) => {
      const g = globalThis as any
      g.__next = []; g.__opened = []; g.__boxes = []
      const d = dialog as any
      d.showOpenDialog = async () => ({ canceled: g.__next.length === 0, filePaths: g.__next.shift() ?? [] })
      d.showSaveDialog = async () => ({ canceled: false, filePath: saveTo })
      d.showMessageBox = async (...args: any[]) => { g.__boxes.push(args.at(-1)); return { response: 0 } }
      ;(shell as any).openPath = async (path: string) => { g.__opened.push(path); return "" }
    }, saveTarget)
    const answerNextDialogWith = (paths: string[]) => app.evaluate((_e, list) => { (globalThis as any).__next.push(list) }, paths)

    await win.waitForSelector(".status-text:has-text('VoxLoom is running')", { timeout: 60_000 })
    await win.waitForSelector(".agents button:has-text('Assistant')", { timeout: 30_000 })

    // ---- a group with the Assistant, made through the app's own call (the New group dialog is covered by the smoke script)
    const made = await win.evaluate(async () => {
      const f = (window as any).flybots
      const agents = await f.agents("voxloom")
      const a = agents.value.find((x: any) => x.name === "Assistant")
      return await f.createGroup("voxloom", { name: "Release crew", agents: [{ ownerAccountId: a.ownerAccountId, agentId: a.agentId }] })
    })
    check(made.ok === true && made.value.files.supported === true, "the group is made and its engine takes files")
    await win.waitForSelector("section.rail-groups button:has-text('Release crew')", { timeout: 20_000 })
    await win.click("section.rail-groups button:has-text('Release crew')")
    await win.waitForSelector(".group-view textarea[aria-label='Message']:not([disabled])", { timeout: 20_000 })
    check((await win.locator("button[aria-label='Attach files']").isEnabled()), "the composer has an Attach button")

    // ---- Attach… : the native dialog (several files); chips with thumbnails; remove one; mark one private
    await answerNextDialogWith([sunset, harbour, tall, notes])
    await win.click("button[aria-label='Attach files']")
    await win.waitForSelector(".staged-chip", { timeout: 15_000 })
    check((await win.locator(".staged-chip").count()) === 4, "four files are staged from one dialog")
    await until("previews of the pictures", async () => (await win.locator(".staged-chip img.staged-preview").count()) === 3, 20_000)
    const previewState = await win.evaluate(() => Array.from(document.querySelectorAll<HTMLImageElement>(".staged-chip img.staged-preview")).map((i) => ({ ok: i.complete && i.naturalWidth > 0, src: i.src.startsWith("flybots-blob://") })))
    check(previewState.every((p) => p.ok && p.src), "the staged previews are drawn from flybots-blob:// (made by the hidden codec window)")
    check((await win.locator(".staged-chip", { hasText: "notes.txt" }).innerText()).includes("text file"), "a text file's chip says what it is")
    const stagedText = await win.locator(".staged-list").innerText()
    check(!stagedText.includes(files) && !(await win.locator(".group-view").innerHTML()).includes(files), "the group view shows names and sizes, never a path of the files")
    await win.locator(".staged-chip", { hasText: "tall.png" }).locator("button.staged-remove").click()
    check((await win.locator(".staged-chip").count()) === 3, "a staged file is removed with its ×")
    await win.locator(".staged-chip", { hasText: "notes.txt" }).locator("input[type=checkbox]").click()
    await until("the file is marked private", () => win.locator(".staged-chip", { hasText: "notes.txt" }).locator("input[type=checkbox]").isChecked(), 10_000)
    check(true, "a file can be marked: Agents must not learn from it")
    await win.screenshot({ path: join(shots, "composer-staged-1100.png") })

    // ---- a paste: a picture on the clipboard is read by the main process
    await app.evaluate(async (electron, base64) => {
      const bytes = Uint8Array.from(Buffer.from(base64, "base64"))
      const { clipboard, ClipboardItem } = electron as any
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })])
    }, pasted.toString("base64"))
    await win.focus("textarea[aria-label='Message']")
    await win.keyboard.press("Control+V")
    await until("the pasted picture is staged", async () => (await win.locator(".staged-chip", { hasText: "pasted-image-" }).count()) === 1, 15_000)
    check(true, "a pasted picture is staged as pasted-image-….png (read from the clipboard by the main process)")

    // ---- a drop: Chromium's own drag events carrying a real file (CDP), resolved by the preload's webUtils.getPathForFile
    await win.evaluate(() => { (window as any).__drag = []; for (const type of ["dragenter", "dragover", "drop"]) document.addEventListener(type, (event) => { (window as any).__drag.push([type, Array.from((event as DragEvent).dataTransfer?.types ?? []), (event as DragEvent).dataTransfer?.files.length]) }, true) })
    const cdp = await win.context().newCDPSession(win)
    const box = (await win.locator(".group-view").boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const dragData = { items: [], files: [lone, report], dragOperationsMask: 1 }
    await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...at, data: dragData })
    await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...at, data: dragData })
    await win.waitForTimeout(300)
    const overlay = await win.locator(".drop-zone").count()
    await win.screenshot({ path: join(shots, "drop-zone-1100.png") })
    await cdp.send("Input.dispatchDragEvent", { type: "drop", ...at, data: dragData })
    check(overlay === 1, `dragging files over the group shows one drop zone (found ${overlay})`)
    await until("the dropped files are staged", async () => (await win.locator(".staged-chip", { hasText: "lone.png" }).count()) === 1 && (await win.locator(".staged-chip", { hasText: "quarterly-report.pdf" }).count()) === 1, 15_000)
    check((await win.locator(".drop-zone").count()) === 0, "the drop zone is gone after the drop")
    check((await win.locator(".staged-chip", { hasText: "quarterly-report.pdf" }).innerText()).includes("PDF document"), "a dropped PDF is a PDF document")
    // Take the lone picture and the pasted one off again: the message goes with three pictures-ish and files.
    await win.locator(".staged-chip", { hasText: "lone.png" }).locator("button.staged-remove").click()

    // ---- send
    await win.fill("textarea[aria-label='Message']", "Pictures from the harbour, the notes and the report")
    await win.click("button.primary:has-text('Send')")
    await win.waitForSelector(".group-you .picture-grid", { timeout: 60_000 })
    await until("the posted message is in the log", async () => (await win.locator(".group-you[data-seq] .attachments").count()) >= 1, 60_000)
    const grid = win.locator(".group-you[data-seq] .picture-grid")
    check((await grid.locator(".picture-tile").count()) === 3, "three pictures are a grid of three tiles")
    const pictures = await grid.evaluate((el) => Array.from(el.querySelectorAll("img")).map((i) => ({ ok: (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0, src: (i as HTMLImageElement).src.startsWith("flybots-blob://"), width: (i as HTMLImageElement).naturalWidth })))
    check(pictures.length === 3 && pictures.every((p) => p.ok && p.src), `the thumbnails render through flybots-blob:// (${JSON.stringify(pictures)})`)
    check(pictures.every((p) => p.width <= 1024), "the thumbnails are the small WebP made for the event (at most 1024 px)")
    const chips = win.locator(".group-you[data-seq] .file-chip")
    check((await chips.count()) === 2 && (await chips.first().innerText()).includes("notes.txt") && (await chips.first().innerText()).includes("private"), "the text file and the PDF are chips; the private one says so")
    check((await win.locator(".staged-chip").count()) === 0, "the composer is empty after the send")
    await win.screenshot({ path: join(shots, "group-message-1100.png") })

    // ---- the lightbox: the full picture, pixels only
    await grid.locator(".picture-tile").first().click()
    await win.waitForSelector(".lightbox[role=dialog]", { timeout: 10_000 })
    await until("the full picture", async () => await win.locator(".lightbox img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 15_000)
    const full = await win.locator(".lightbox img").evaluate((i: HTMLImageElement) => ({ w: i.naturalWidth, src: i.src.startsWith("flybots-blob://") }))
    check(full.src && (full.w === 800 || full.w === 640), `the lightbox shows the full picture, not the thumbnail (${full.w} px wide)`)
    await win.screenshot({ path: join(shots, "lightbox-1100.png") })
    await win.keyboard.press("Escape")
    check((await win.locator(".lightbox").count()) === 0, "Escape closes the lightbox")

    // ---- the page cannot make the protocol give it anything else
    const probes = await win.evaluate(async () => {
      const load = (src: string): Promise<string> => new Promise((done) => { const i = new Image(); const t = setTimeout(() => done("blocked"), 3000); i.onload = () => { clearTimeout(t); done("allowed") }; i.onerror = () => { clearTimeout(t); done("blocked") }; i.src = src })
      return { guessed: await load("flybots-blob://" + "B".repeat(22)), path: await load("flybots-blob:///etc/hostname"), traversal: await load("flybots-blob://../../etc/hostname"), file: await load("file:///etc/hostname") }
    })
    check(Object.values(probes).every((answer) => answer === "blocked"), `a guessed handle, a path and a traversal give the page nothing (${JSON.stringify(probes)})`)

    // ---- Save as, Open (with the native confirmation), Remove file
    const noteChip = chips.first()
    await noteChip.getByRole("button", { name: "Save notes.txt as…" }).click()
    await until("the file is saved", () => existsSync(saveTarget), 20_000)
    check(readFileSync(saveTarget, "utf8") === "Release notes\n".repeat(400), "Save as wrote the file the group holds, byte for byte, where the dialog said")
    await win.waitForSelector(".file-note:has-text('Saved saved-notes.txt')", { timeout: 10_000 })
    await noteChip.getByRole("button", { name: /^Open notes\.txt/u }).click()
    await until("the opener was called", async () => (await app.evaluate(() => (globalThis as any).__opened.length)) === 1, 20_000)
    const boxes = await app.evaluate(() => (globalThis as any).__boxes as Array<{ title: string; message: string; buttons: string[] }>)
    check(boxes.length === 1 && boxes[0]!.message.includes("notes.txt") && boxes[0]!.buttons[0] === "Open", "Open asked a native confirmation naming the file before the system opened it")
    const openedPath = (await app.evaluate(() => (globalThis as any).__opened as string[]))[0]!
    check(openedPath.includes("flybots-open-") && readFileSync(openedPath, "utf8").startsWith("Release notes"), "the system was handed a copy in the app's private temporary folder")
    await win.screenshot({ path: join(shots, "file-chips-1100.png") })
    await noteChip.getByRole("button", { name: "Remove file" }).click()
    await noteChip.getByRole("button", { name: "Remove", exact: true }).click()
    await win.waitForSelector(".file-removed:has-text('File removed: notes.txt')", { timeout: 20_000 })
    check(true, "Remove file leaves 'File removed: notes.txt' in the message (the log's file.removed)")

    // ---- Members, Files
    await win.click("button.group-members-toggle")
    await win.waitForSelector("section.group-files", { timeout: 10_000 })
    const filesText = await win.locator("section.group-files").innerText()
    check(filesText.includes("of 1 GB used") && (await win.locator("section.group-files [role=progressbar]").count()) === 1, `the Files section shows the usage against the quota (${filesText.replace(/\s+/gu, " ").slice(0, 120)})`)
    await win.selectOption("select[aria-label='Largest file']", String(10 * 1024 * 1024))
    await until("the limit was saved", async () => (await win.locator("select[aria-label='Largest file']").inputValue()) === String(10 * 1024 * 1024), 15_000)
    await win.selectOption("select[aria-label='How long files are kept']", "30d")
    await win.locator("section.group-files").scrollIntoViewIfNeeded()
    await win.screenshot({ path: join(shots, "members-files-1100.png") })
    await win.click("button.group-members-toggle")

    // ---- a refused group post owns its files for Retry until it is dismissed
    const leaveGroup = () => win.locator(".agents button:has-text('Assistant')").click()
    const reopenGroup = () => win.locator("section.rail-groups .group-row", { hasText: "Release crew" }).click()
    await answerNextDialogWith([oversized])
    await win.getByRole("button", { name: "Attach files", exact: true }).click()
    await win.locator(".group-composer .staged-chip", { hasText: "oversized.txt" }).waitFor()
    await win.fill("textarea[aria-label='Message']", "Discard the oversized attachment")
    await win.locator(".group-composer button.primary").click()
    const refused = win.locator(".group-msg.pending.failed", { hasText: "Discard the oversized attachment" })
    await refused.waitFor()
    await refused.getByRole("alert").filter({ hasText: /11 MB.*10 MB/ }).waitFor()
    await leaveGroup()
    await reopenGroup()
    await refused.waitFor()
    check(await win.locator(".group-composer .staged-chip", { hasText: "oversized.txt" }).count() === 0, "a failed post owns the attachment after reopening the group")
    await win.click("button.group-members-toggle")
    const limitPicker = win.getByRole("combobox", { name: "Largest file" })
    const smallerLimit = String(5 * 1024 * 1024)
    await limitPicker.selectOption(smallerLimit)
    await until("the revised file limit was saved", async () => await limitPicker.isEnabled() && await limitPicker.inputValue() === smallerLimit)
    await win.click("button.group-members-toggle")
    await refused.getByRole("button", { name: "Retry" }).click()
    await refused.getByRole("alert").filter({ hasText: /11 MB.*5 MB/ }).waitFor()
    check(true, "retry used the original 11 MB attachment against the new 5 MB limit")
    await refused.getByRole("button", { name: "Dismiss" }).click()
    await refused.waitFor({ state: "detached" })
    await leaveGroup()
    await reopenGroup()
    const stillStaged = await win.evaluate(async groupId => {
      const flybots = (window as unknown as { flybots: import("../src/shared/ipc.ts").FlybotsApi }).flybots
      const result = await flybots.attachList(`group:${groupId}`)
      if (!result.ok) throw new Error(result.error.message)
      return result.value.map(file => file.name)
    }, made.value.groupId)
    check(!stillStaged.includes("oversized.txt"), "dismissing the failed post releases its attachment before reopening")

    // ---- the narrow window (720 px): the same message, the composer with chips
    await size(720, 760)
    await answerNextDialogWith([sunset, notes])
    await win.click("button[aria-label='Attach files']")
    await win.waitForSelector(".staged-chip", { timeout: 15_000 })
    await win.waitForTimeout(600)
    await win.screenshot({ path: join(shots, "composer-staged-720.png") })
    await win.locator(".group-chat").evaluate((el) => { el.scrollTop = 0 })
    await win.waitForTimeout(200)
    await win.screenshot({ path: join(shots, "group-message-720.png") })
    await win.click("button.group-members-toggle")
    await win.waitForSelector("section.group-files")
    await win.locator("section.group-files").scrollIntoViewIfNeeded()
    await win.screenshot({ path: join(shots, "members-files-720.png") })
    await win.click("button.group-members-toggle")
    // Leave the group: what is still staged is dropped, one by one.
    await win.locator(".agents button:has-text('Assistant')").click()
    await win.waitForSelector("textarea[aria-label='Message']:not([disabled])", { timeout: 20_000 })

    // ---- an Agent's own conversation: pictures as run images. A model is added through the app (its key typed in the secure window, as in the smoke script) and its
    // catalog entry declared vision-capable (`image_input`), the way VoxLoom's own tests do; its URL is dead, so the run itself ends in a failure card.
    await size(1100, 760)
    const added = await win.evaluate(async () => (await (window as any).flybots.addModel("voxloom", { providerId: "scripted", label: "Scripted", baseUrl: "http://127.0.0.1:9/v1", models: ["fake-1"] })))
    check(added.ok === true && added.value.status === "awaiting_key", "a model is added through the app, waiting for its key")
    let secure: Page | undefined
    await until("the secure window", () => { secure = app.windows().find((w) => w.url().endsWith("secure.html")); return secure !== undefined })
    await secure!.waitForSelector("input[type=password]", { timeout: 20_000 })
    await secure!.fill("input[type=password]", "sk-e2e-files-canary")
    await secure!.click("button:has-text('Approve and send')")
    await until("the status line stops saying there is no model", async () => !(await win.locator("footer.status").innerText()).includes("no shared model"), 60_000)
    const catalogs: string[] = []
    const walk = (folder: string, depth: number): void => { if (depth > 6) return; for (const entry of readdirSync(folder, { withFileTypes: true })) { const path = join(folder, entry.name); if (entry.isDirectory()) walk(path, depth + 1); else if (entry.name === "runtime-models.json") catalogs.push(path) } }
    walk(join(dir, "data"), 0)
    for (const file of catalogs) { const parsed = JSON.parse(readFileSync(file, "utf8")); for (const entry of Object.values<any>(parsed.catalog)) entry.capabilities = [...new Set([...(entry.capabilities ?? ["text_generation"]), "image_input"])]; writeFileSync(file, JSON.stringify(parsed)) }
    check(catalogs.length > 0, "the model's catalog entry was declared vision-capable")
    check(await win.locator("button[aria-label='Attach files or pictures']").isEnabled(), "the Agent's conversation has an attachment button (the engine takes run images)")
    await answerNextDialogWith([harbour])
    await win.click("button[aria-label='Attach files or pictures']")
    await win.waitForSelector(".staged-chip", { timeout: 15_000 })
    check((await win.locator(".staged-chip input[type=checkbox]").count()) === 0, "no private choice in an ordinary conversation")
    // An auxiliary view preserves the current draft without accepting drops into it.
    const showView = async (name: string): Promise<void> => {
      await win.locator("details.views-menu summary").click()
      await win.getByRole("navigation", { name: "Views" }).getByRole("button", { name }).click()
    }
    await showView("Changes")
    const aux = (await win.locator("main.main").boundingBox())!
    const auxAt = { x: aux.x + aux.width / 2, y: aux.y + aux.height / 2 }
    const auxDrag = { items: [], files: [lone], dragOperationsMask: 1 }
    await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...auxAt, data: auxDrag })
    await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...auxAt, data: auxDrag })
    await cdp.send("Input.dispatchDragEvent", { type: "drop", ...auxAt, data: auxDrag })
    const dropRefusal = win.getByRole("alert").filter({ hasText: "Drop files into a conversation to attach them." })
    await dropRefusal.waitFor({ timeout: 10_000 })
    await showView("Chat")
    check(await dropRefusal.count() === 0 && await win.locator(".composer .staged-chip").count() === 1
      && await win.locator(".composer .staged-chip", { hasText: "harbour.png" }).count() === 1, "drops outside Chat leave only the original staged file and no stale notice")
    await win.fill("textarea[aria-label='Message']", "What is in this picture?")
    await win.click("button.primary:has-text('Send')")
    await win.waitForSelector(".turn-images .turn-image img", { timeout: 60_000 })
    const shown = await win.locator(".turn-images .turn-image img").first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0 && i.src.startsWith("flybots-blob://"))
    await win.screenshot({ path: join(shots, "conversation-bubble-1100.png") })
    check(shown, "the picture is in the user's bubble, drawn through flybots-blob://")
    await win.screenshot({ path: join(shots, "conversation-picture-1100.png") })

    // ---- the page holds no path and no hash
    const html = await win.locator("body").innerHTML()
    check(!html.includes(files) && !/[a-f0-9]{64}/u.test(html), "the page's markup holds no path of the files and no hash")
  } finally {
    await app.close().catch(() => undefined)
    for (const dir of temps) { writable(dir); rmSync(dir, { recursive: true, force: true }) }
  }
}

main().then(() => { console.log("all file checks passed"); process.exit(0) }, (error) => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
