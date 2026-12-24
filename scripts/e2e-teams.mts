// Two copies of the built app on this machine, each with its own real `voxloom up` from the sibling checkout, as two people: Ann opens her
// computer for sign-in, makes a team and opens a bot to it; Bo joins with nothing but the text Ann copied, chats with the bot, and opens one
// that runs on his own computer. Then they become friends, and she brings him into a group.
// Run with NODE after `bun run build` (see scripts/e2e-smoke.mts): node scripts/e2e-teams.mts. FLYBOTS_E2E_SHOTS=<dir> keeps screenshots.
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"
import type { FlybotsApi } from "../src/shared/ipc.ts"
import { openLocalAgents } from "./e2e-local.mts"

const root = resolve(import.meta.dirname, "..")
if (process.platform === "linux" && process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FLYBOTS_E2E_XVFB: "1" } })
  process.exit(result.status ?? 1)
}
const engine = resolve(process.env.FLYBOTS_E2E_VOXLOOM ?? join(root, "..", "voxloom"))
if (!existsSync(join(root, "dist", "main.cjs")) || !existsSync(join(engine, "src", "main.ts"))) { console.error("this needs `bun run build` and the sibling voxloom checkout"); process.exit(2) }

const base = mkdtempSync("/tmp/fbt-"), shots = process.env.FLYBOTS_E2E_SHOTS, REPLY = "这是测试模型的回答。"
const bin = join(base, "voxloom")
writeFileSync(bin, `#!/bin/sh\nexec bun ${JSON.stringify(join(engine, "src", "main.ts"))} "$@"\n`)
chmodSync(bin, 0o755)
const check = (condition: boolean, what: string): void => { if (!condition) throw new Error(`FAILED: ${what}`); console.log(`ok: ${what}`) }

/** Installed plugins are read-only folders. */
function writable(path: string): void { if (!lstatSync(path).isDirectory()) return; chmodSync(path, 0o700); for (const name of readdirSync(path)) writable(join(path, name)) }

// A model that answers everything with one sentence, and keeps what each group turn could use.
const groupTurns: Array<{ text: string; tools: string[] }> = []
const model = createServer((request, response) => {
  let text = ""
  request.on("data", (chunk) => { text += chunk }).on("end", () => {
    const asked = JSON.parse(text || "{}") as { stream?: boolean; tools?: Array<{ function?: { name?: string } }> }
    if (text.includes("a member of the group chat")) groupTurns.push({ text, tools: (asked.tools ?? []).map((tool) => tool.function?.name ?? "") })
    const streamed = asked.stream !== false
    const choice = (key: string, reason: string | null, message: object) => ({ id: "u", created: 1, model: "m", object: streamed ? "chat.completion.chunk" : "chat.completion", choices: [{ index: 0, [key]: message, finish_reason: reason }] })
    response.writeHead(200, { "content-type": streamed ? "text/event-stream" : "application/json" })
    response.end(streamed ? `data: ${JSON.stringify(choice("delta", null, { role: "assistant", content: REPLY }))}\n\ndata: ${JSON.stringify(choice("delta", "stop", {}))}\n\ndata: [DONE]\n\n` : JSON.stringify(choice("message", "stop", { role: "assistant", content: REPLY })))
  })
})
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done))

const apps: ElectronApplication[] = []
const refs = async (page: Page): Promise<string[]> => await page.evaluate(async () => { const agents = await (globalThis as unknown as { flybots: FlybotsApi }).flybots.agents("voxloom"); return agents.ok ? agents.value.map((agent) => agent.ref) : [] })
async function person(name: string): Promise<{ app: ElectronApplication; page: Page; shot(what: string): Promise<void> }> {
  const dir = join(base, name), data = join(dir, "data")
  mkdirSync(data, { recursive: true })
  mkdirSync(join(dir, "home"))
  {
    const provisions = { schemaVersion: 1, revision: 1, channels: [], defaultModel: { providerId: "fixture", model: "model" }, providers: [{ providerId: "fixture", label: "Fixture", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, apiKey: "fixture-key-0123456789", apiFormat: "openai", models: ["model"], sharedModels: ["model"] }] }
    const made = spawnSync("bun", ["-e", `(await import(${JSON.stringify(join(engine, "src/config/provisions.ts"))})).writeProvisionsRoot(${JSON.stringify(data)}, ${JSON.stringify(provisions)})`], { encoding: "utf8" })
    if (made.status !== 0) throw new Error(made.stderr)
  }
  const app = await electron.launch({ executablePath: join(root, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron"), args: [root, "--no-sandbox", "--password-store=basic"],
    env: { ...process.env, FLYBOTS_USER_DATA: join(dir, "ud"), FLYBOTS_E2E: "1", HOME: join(dir, "home"), FLYBOTS_VOXLOOM_BIN: bin, FLYBOTS_VOXLOOM_DATA_DIR: data, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "" } as Record<string, string> })
  apps.push(app)
  // Every native question is answered with its first button, which is the one that goes on.
  // A machine for tests has no keyring, without which nobody can sign in, so Electron's plain storage stands in for it.
  await app.evaluate(({ dialog, safeStorage }) => {
    if (process.platform === "linux") { safeStorage.setUsePlainTextEncryption(true); safeStorage.getSelectedStorageBackend = () => "gnome_libsecret" }
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
  })
  const page = await openLocalAgents(app)
  await page.setViewportSize({ width: 1180, height: 780 })
  for (let left = 90; (await refs(page)).length === 0; left -= 1) { if (left === 0) throw new Error(`FAILED: ${name}'s engine did not start`); await new Promise((done) => setTimeout(done, 1_000)) }
  return { app, page, shot: async (what) => { if (shots !== undefined) await page.screenshot({ path: join(shots, `${what}.png`) }) } }
}

try {
  const ann = await person("ann")
  const origin = "http://127.0.0.1:47825"
  const opened = await ann.page.evaluate(async (at) => await (globalThis as unknown as { flybots: FlybotsApi }).flybots.openAccountHost(at), origin)
  check(opened.ok && opened.value.origin === origin && opened.value.noNewAccounts !== true, "Ann's computer takes sign-ins and new accounts")
  // Her engine starts again for that and wants its port back, so his starts after it.
  const bo = await person("bo")

  const teams = async (page: Page) => { await page.getByRole("button", { name: "联系人", exact: true }).click(); await page.getByRole("button", { name: "Team", exact: true }).click() }
  await teams(ann.page)
  await ann.page.getByRole("heading", { name: "还没有 team" }).waitFor({ timeout: 30_000 })
  await ann.shot("1-empty")
  await ann.page.getByRole("button", { name: "新建 team", exact: true }).first().click()
  await ann.page.getByLabel("名称", { exact: true }).fill("设计小组")
  await ann.shot("2-create")
  await ann.page.getByRole("button", { name: "新建", exact: true }).click()
  await ann.page.getByRole("heading", { name: "设计小组" }).waitFor()
  await ann.page.getByRole("button", { name: "开放我的 bot" }).click()
  await ann.page.getByRole("button", { name: /^开放 / }).first().click()
  await ann.page.getByText("我开放的", { exact: true }).waitFor()
  await ann.page.getByRole("button", { name: "复制邀请" }).click()
  await ann.page.getByText("邀请已复制，直接发给想邀请的人。").waitFor()
  await ann.shot("3-invite")
  const invitation = await ann.app.evaluate(({ clipboard }) => clipboard.readText())
  check(invitation.includes(origin) && invitation.includes("vxt1_"), "the invitation has the address and the team code")
  check(!(await ann.page.content()).includes("vxt1_"), "the page never shows the team code")

  const before = await refs(bo.page)
  await bo.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), invitation)
  await teams(bo.page)
  await bo.page.getByRole("button", { name: "加入 team", exact: true }).click()
  await bo.page.getByRole("button", { name: "从剪贴板读取" }).click()
  await bo.page.getByLabel("用户名").fill("bobby")
  await bo.shot("4-join")
  await bo.page.getByRole("button", { name: "继续", exact: true }).click()
  let secure: Page | undefined
  for (let left = 100; left > 0 && secure === undefined; left -= 1) { secure = bo.app.windows().find((item) => item.url().endsWith("secure.html")); await new Promise((done) => setTimeout(done, 100)) }
  if (secure === undefined) throw new Error("FAILED: the password window did not open")
  await secure.locator("input[type=password]").first().fill("bo-password-123")
  if (shots !== undefined) await secure.screenshot({ path: join(shots, "5-password.png") })
  await secure.locator("button.primary, button[type=submit]").first().click()
  await bo.page.getByRole("heading", { name: "设计小组" }).waitFor({ timeout: 30_000 })
  check(true, "Bo is in the team with nothing but the copied text, a name and a password")
  check(String(await refs(bo.page)) === String(before) && (await bo.page.locator(".rail-agents").innerText()).split("Assistant").length === 2, "Bo's own bots stay as they were")
  await bo.page.getByRole("button", { name: "发消息" }).click()
  await bo.page.getByRole("textbox", { name: /发消息$/ }).fill("你好，介绍一下自己")
  await bo.page.getByRole("button", { name: "发送", exact: true }).click()
  await bo.page.getByText(REPLY).waitFor({ timeout: 60_000 })
  check(true, "Ann's bot answers Bo")
  await bo.page.getByText("今天还剩 39 次", { exact: false }).waitFor({ timeout: 15_000 })
  check(true, "the request is counted")
  await bo.shot("6-chat")

  await bo.page.getByRole("button", { name: "开放我的 bot" }).click()
  await bo.shot("6a-open-own")
  await bo.page.getByRole("button", { name: /^开放 / }).first().click()
  await bo.page.getByText("我开放的", { exact: true }).waitFor({ timeout: 15_000 })
  await bo.shot("6b-own-open")
  const his = ann.page.locator(".ct-peer", { hasText: "bobby 开放" })
  await his.getByRole("button", { name: "发消息" }).click({ timeout: 15_000 })
  await his.getByText("离线").waitFor({ state: "detached", timeout: 20_000 })
  await his.getByRole("textbox", { name: /发消息$/ }).fill("你在哪台电脑上？")
  await his.getByRole("button", { name: "发送", exact: true }).click()
  await his.getByText(REPLY).waitFor({ timeout: 60_000 })
  check(true, "Bo's bot, on his own computer, answers Ann")
  await ann.shot("6c-remote-chat")

  // Friends: Bo asks from the member list, Ann accepts, and she brings him into a group without him doing anything.
  await bo.page.getByRole("button", { name: "成员 2" }).click()
  await bo.page.getByRole("button", { name: /^加 .+ 为好友$/ }).click({ timeout: 15_000 })
  await bo.page.getByText("等待对方接受", { exact: true }).waitFor({ timeout: 15_000 })
  await bo.shot("9-asked")
  await ann.page.getByLabel("1 个好友申请").waitFor({ timeout: 15_000 })
  await ann.page.getByRole("button", { name: "好友", exact: true }).click()
  await ann.page.getByText("想加你为好友", { exact: false }).first().waitFor()
  await ann.shot("10-request")
  await ann.page.getByRole("button", { name: "接受", exact: true }).click()
  await ann.page.getByText("你和 bobby 已经是好友了。").waitFor({ timeout: 30_000 })
  await ann.page.getByRole("button", { name: "与 bobby 私聊" }).waitFor()
  await ann.shot("11-friends")
  await bo.page.getByText("成员 · 好友", { exact: false }).or(bo.page.getByText("创建人 · 好友")).waitFor({ timeout: 15_000 })
  check(true, "Ann and Bo are friends on both computers")
  await ann.page.getByRole("button", { name: "加好友", exact: true }).click()
  await ann.page.getByLabel("对方的用户名").fill("nobody-here")
  await ann.page.getByRole("button", { name: "发送申请" }).click()
  await ann.page.getByText("没有找到这个用户名", { exact: false }).waitFor()
  await ann.shot("12-add")
  await ann.page.getByRole("button", { name: "关闭", exact: true }).click()

  await ann.page.getByRole("button", { name: "New group", exact: true }).click()
  await ann.page.getByText("New group…", { exact: true }).click()
  await ann.page.getByLabel("Name", { exact: true }).fill("只有我")
  await ann.page.locator(".group-agent").getByRole("checkbox").first().check()
  await ann.page.getByRole("button", { name: "Create", exact: true }).click()
  await ann.page.getByRole("button", { name: /只有我/ }).first().click({ timeout: 30_000 })
  await ann.page.getByRole("textbox").last().fill("看看我的文件")
  await ann.page.keyboard.press("Enter")
  await ann.page.locator(".group-msg", { hasText: REPLY }).waitFor({ timeout: 60_000 })
  const alone = groupTurns.filter((turn) => turn.text.includes("看看我的文件")).at(-1)
  check(alone !== undefined && ["bash", "read_file", "write_file"].every((tool) => alone.tools.includes(tool)), "in a group of her own Ann's bot keeps its files and commands")
  await ann.page.getByRole("button", { name: "New group", exact: true }).click()
  await ann.page.getByText("New group…", { exact: true }).click()
  await ann.page.getByLabel("Name", { exact: true }).fill("周末爬山")
  await ann.page.locator(".group-friend", { hasText: "bobby" }).getByRole("checkbox").check()
  await ann.page.locator(".group-agent").getByRole("checkbox").first().check()
  await ann.shot("13-new-group")
  await ann.page.getByRole("button", { name: "Create", exact: true }).click()
  await bo.page.getByRole("button", { name: /周末爬山/ }).first().click({ timeout: 30_000 })
  check(true, "Bo is in Ann's group at once")
  await bo.page.getByRole("textbox").last().fill("我到了")
  await bo.page.keyboard.press("Enter")
  await ann.page.locator(".group-msg", { hasText: "我到了" }).waitFor({ timeout: 30_000 })
  check(true, "what Bo writes in the group reaches Ann")
  await ann.page.locator(".group-msg", { hasText: REPLY }).waitFor({ timeout: 60_000 })
  check(true, "Ann's bot answers Bo in the group")
  const together = groupTurns.filter((turn) => turn.text.includes("我到了")).at(-1)
  check(together !== undefined && !together.tools.some((tool) => /^(bash|read_file|write_file|edit_file|grep|glob|machines_|mcp_mcp_)/u.test(tool)), "with Bo in the group it can only chat")
  await ann.shot("14-group")
  await bo.shot("15-group")

  await teams(ann.page)
  await teams(bo.page)
  await ann.page.getByRole("button", { name: "成员 2" }).click({ timeout: 15_000 })
  await ann.shot("7-members")
  await ann.page.getByRole("button", { name: "移出", exact: true }).click()
  await bo.page.getByText("还没有 team。", { exact: false }).waitFor({ timeout: 30_000 })
  check(true, "removing Bo takes the team away at once")
  await bo.shot("8-removed")
} catch (error) {
  for (const [index, app] of apps.entries()) if (shots !== undefined) for (const [at, page] of app.windows().entries()) await page.screenshot({ path: join(shots, `failed-${index}-${at}.png`), timeout: 3_000 }).catch(() => undefined)
  console.error(error)
  process.exitCode = 1
} finally {
  await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
  model.close()
  writable(base)
  rmSync(base, { recursive: true, force: true })
}
