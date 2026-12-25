// The account's server goes away and comes back: the laptop, which has a copy of the account's Agent, goes on with it, and what was said there is
// brought into the account's own conversation with one button. Two real engines; the server's is really stopped.
// Run with NODE after `bun run build` (see scripts/e2e-smoke.mts): node scripts/e2e-away.mts. FLYBOTS_E2E_SHOTS=<dir> keeps screenshots.
import type { Page } from "playwright-core"
import type { FlybotsApi } from "../src/shared/ipc.ts"
import type { AppStatus } from "../src/shared/model.ts"
import { asks, check, enterPassword, person, play, refs, REPLY } from "./e2e-people.mts"

type Win = { flybots: FlybotsApi }
const say = async (page: Page, text: string): Promise<void> => {
  const before = await page.getByText(REPLY).count()
  await page.getByRole("textbox").last().fill(text)
  await page.keyboard.press("Enter")
  await page.getByText(REPLY).nth(before).waitFor({ timeout: 60_000 })
}
const statusOf = async (page: Page): Promise<AppStatus> => {
  const status = await page.evaluate(async () => await (globalThis as unknown as Win).flybots.status())
  if (!status.ok) throw new Error(status.error.message)
  return status.value
}
const until = async (what: string, page: Page, met: (status: AppStatus) => boolean): Promise<AppStatus> => {
  for (let left = 90; ; left -= 1) {
    const status = await statusOf(page)
    if (met(status)) { check(true, what); return status }
    if (left === 0) throw new Error(`FAILED: ${what}: ${JSON.stringify(status.accountBackup)}`)
    await new Promise((done) => setTimeout(done, 1_000))
  }
}
const inputs = async (page: Page, botId: string, agentId: string): Promise<string[]> => await page.evaluate(async ([bot, agent]) => {
  const runs = await (globalThis as unknown as Win).flybots.conversationRuns(bot!, `agent.${agent}`)
  if (!runs.ok) throw new Error(runs.error.message)
  return runs.value.map((turn) => turn.input)
}, [botId, agentId])

await play(async () => {
  let studio = await person("studio")
  const origin = "http://127.0.0.1:47825"
  const opened = await studio.page.evaluate(async (at) => await (globalThis as unknown as Win).flybots.openAccountHost(at), origin)
  if (!opened.ok) throw new Error(opened.error.message)
  await studio.page.evaluate(async () => { await (globalThis as unknown as Win).flybots.setAccountHostPassword() })
  await enterPassword(studio, "studio-password-1")
  await studio.page.locator(".agent-line button.agent").first().click({ timeout: 60_000 })
  await say(studio.page, "今天的暗号是蓝鲸七十七")

  const laptop = await person("laptop"), page = laptop.page
  const signIn = await page.evaluate(async ([at, name]) => await (globalThis as unknown as Win).flybots.accountSignIn({ origin: at!, username: name! }), [origin, opened.value.username!])
  check(signIn.ok, "the laptop asks for the password")
  await enterPassword(laptop, "studio-password-1")
  const ready = await until("the account's Agent is copied by itself", page, (status) => status.accountBackup?.at !== undefined && status.accountBackup.copies.length === 1)
  const { there, here } = ready.accountBackup!.copies[0]!, home = ready.account!.botId
  check(JSON.stringify(await inputs(page, "voxloom", here)) === JSON.stringify(["今天的暗号是蓝鲸七十七"]), "with its conversation")
  await page.getByRole("button", { name: "连接", exact: true }).click()
  await page.getByRole("button", { name: /^电脑/ }).first().click()
  await page.getByText("已备份 1 个 Agent").waitFor({ timeout: 15_000 })
  await page.getByText("在这台电脑上保留账号的备份").scrollIntoViewIfNeeded()
  await laptop.shot("1-backup")
  await page.getByRole("button", { name: "会话", exact: true }).click()
  const line = page.locator(".agent-line button.agent", { has: page.locator(".agent-server") })
  await line.first().click({ timeout: 30_000 })
  await page.getByText("今天的暗号是蓝鲸七十七").waitFor()
  check(await page.getByText("本机备份", { exact: true }).count() === 0, "the copy is not in the way while the account answers")

  await studio.app.close()
  await page.getByText("连不上 ").first().waitFor({ timeout: 60_000 })
  await laptop.shot("2-lost")
  await page.getByRole("button", { name: "用本机继续" }).click()
  await page.getByText("现在用的是这台电脑上的备份").waitFor()
  await page.getByText("今天的暗号是蓝鲸七十七").waitFor()
  await say(page, "断线了，暗号是什么？")
  await laptop.shot("3-going-on")
  check(asks.some(({ text, tools }) => tools.length > 0 && text.includes("断线了") && text.includes("蓝鲸七十七")), "the copy knows what was said in the account")

  studio = await person("studio")
  await page.getByText("又连上了").waitFor({ timeout: 90_000 })
  await laptop.shot("4-back")
  await page.getByRole("button", { name: "带回账号" }).click()
  await until("nothing is left to bring back", page, (status) => status.accountBackup?.away.length === 0)
  check(JSON.stringify(await inputs(page, home, there)) === JSON.stringify(["今天的暗号是蓝鲸七十七", "断线了，暗号是什么？"]), "the account's own conversation goes on with it")
  const agents = await page.evaluate(async (bot) => { const list = await (globalThis as unknown as Win).flybots.agents(bot); return list.ok ? list.value.length : -1 }, home)
  check(agents === 1 && (await refs(studio.page)).length === 1, "and the account has no second Agent")
  await page.locator('[data-account-away]').waitFor({ state: "detached", timeout: 15_000 })
  await page.getByText("断线了，暗号是什么？").waitFor()
  await say(page, "连上以后接着说")
  await laptop.shot("5-returned")
  check(asks.some(({ text, tools }) => tools.length > 0 && text.includes("连上以后接着说") && text.includes("断线了")), "the Agent in the account knows what was said meanwhile")
  check((await inputs(studio.page, "voxloom", there)).length === 3, "the server has all of it")
})
