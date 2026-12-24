// Two computers of one person: the studio holds the account and is in use, the laptop has an Agent of its own. The laptop signs in and brings
// that Agent into the account with one button, twice, and goes on talking to it there.
// Run with NODE after `bun run build` (see scripts/e2e-smoke.mts): node scripts/e2e-merge.mts. FLYBOTS_E2E_SHOTS=<dir> keeps screenshots.
import type { Page } from "playwright-core"
import type { FlybotsApi } from "../src/shared/ipc.ts"
import type { TurnView } from "../src/shared/model.ts"
import { asks, check, enterPassword, person, play, refs, REPLY } from "./e2e-people.mts"

type Win = { flybots: FlybotsApi }
const say = async (page: Page, text: string): Promise<void> => {
  const before = await page.getByText(REPLY).count()
  await page.getByRole("textbox").last().fill(text)
  await page.keyboard.press("Enter")
  await page.getByText(REPLY).nth(before).waitFor({ timeout: 60_000 })
}
const turnsOf = async (page: Page, botId: string, agentId: string): Promise<TurnView[]> => await page.evaluate(async ([bot, agent]) => {
  const runs = await (globalThis as unknown as Win).flybots.conversationRuns(bot!, `agent.${agent}`)
  if (!runs.ok) throw new Error(runs.error.message)
  return runs.value
}, [botId, agentId])

await play(async () => {
  const studio = await person("studio")
  const origin = "http://127.0.0.1:47825"
  const opened = await studio.page.evaluate(async (at) => await (globalThis as unknown as Win).flybots.openAccountHost(at), origin)
  if (!opened.ok) throw new Error(opened.error.message)
  const username = opened.value.username!
  await studio.page.evaluate(async () => { await (globalThis as unknown as Win).flybots.setAccountHostPassword() })
  await enterPassword(studio, "studio-password-1")
  await studio.page.locator(".agent-line button.agent").first().click({ timeout: 60_000 })
  await say(studio.page, "账号里原来就有的对话")
  check(true, "the account is in use")

  const laptop = await person("laptop"), page = laptop.page
  const [local] = await refs(page)
  const agentId = local!.split("/")[1]!
  await page.locator(".agent-line button.agent").first().click()
  await say(page, "今天的暗号是蓝鲸七十七")
  await say(page, "帮我记一下明天开会")
  const before = await turnsOf(page, "voxloom", agentId)
  check(before.length === 2, "the laptop has an Agent of its own with a conversation")

  const signIn = await page.evaluate(async ([at, name]) => await (globalThis as unknown as Win).flybots.accountSignIn({ origin: at!, username: name! }), [origin, username])
  check(signIn.ok, "the laptop asks for the password")
  await enterPassword(laptop, "studio-password-1")
  await page.getByRole("button", { name: "连接", exact: true }).click()
  await page.getByRole("button", { name: /^电脑/ }).first().click()
  const merge = page.getByRole("button", { name: "一键并入账号" })
  await merge.waitFor({ timeout: 30_000 })
  await merge.scrollIntoViewIfNeeded()
  await laptop.shot("1-offer")
  await merge.click()
  await page.getByText("并好了：1 个 Agent，这次搬了 2 轮对话。").waitFor({ timeout: 60_000 })
  await page.getByRole("button", { name: "再合并一次" }).scrollIntoViewIfNeeded()
  await laptop.shot("2-done")
  check(true, "one button brings it over")

  const status = await page.evaluate(async () => await (globalThis as unknown as Win).flybots.status())
  if (!status.ok) throw new Error(status.error.message)
  const home = status.value.account!.botId
  const there = await page.evaluate(async (bot) => { const agents = await (globalThis as unknown as Win).flybots.agents(bot); return agents.ok ? agents.value : [] }, home)
  check(there.length === 2, "the account has its own Agent and the one from the laptop")
  const moved = there.find((agent) => agent.name !== "Assistant")!
  const after = await turnsOf(page, home, moved.agentId)
  check(JSON.stringify(after.map((turn) => [turn.input, turn.run.status, turn.run.resultText])) === JSON.stringify(before.map((turn) => [turn.input, turn.run.status, turn.run.resultText])), "the conversation is the same there")

  await page.getByRole("button", { name: "再合并一次" }).click()
  await page.getByText("并好了：1 个 Agent，这次搬了 0 轮对话。").waitFor({ timeout: 60_000 })
  check((await turnsOf(page, home, moved.agentId)).length === 2, "a second merge makes nothing twice")

  await page.getByRole("button", { name: "会话", exact: true }).click()
  const row = page.locator(".agent-line", { hasText: moved.name })
  await row.waitFor({ timeout: 30_000 })
  check(await row.getByLabel("New activity").count() === 0, "what was brought over is not shown as news")
  await row.locator("button.agent").click()
  await page.getByText("今天的暗号是蓝鲸七十七").waitFor()
  await say(page, "暗号是什么？")
  await laptop.shot("3-chat")
  check(asks.some(({ text, tools }) => tools.length > 0 && text.includes("暗号是什么") && text.includes("蓝鲸七十七")), "the Agent in the account knows what was said on the laptop")
  check((await turnsOf(page, "voxloom", agentId)).length === 2, "the original on the laptop is as it was")
  await studio.page.locator(".agent-line", { hasText: moved.name }).locator("button.agent").click({ timeout: 40_000 })
  await studio.page.getByText("暗号是什么？").waitFor({ timeout: 15_000 })
  await studio.shot("4-studio")
  check(true, "the studio sees it too")
})
