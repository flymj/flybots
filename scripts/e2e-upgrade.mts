// A computer whose data was left by an earlier version: it opens with everything in it, the conversation goes on, and the copy that was made
// before is one button away. Run with NODE after `bun run build` (see scripts/e2e-smoke.mts): node scripts/e2e-upgrade.mts.
import { check, person, play, refs, REPLY } from "./e2e-people.mts"

await play(async () => {
  const me = await person("me", "voxloom-0.1.7-9b299cb.tar.gz"), { page } = me
  check((await refs(page)).length === 2, "the Agents are there")
  await page.locator(".agent-line", { hasText: "小蓝" }).locator("button.agent").click()
  await page.getByText("今天的暗号是蓝鲸七十七").waitFor()
  await page.getByRole("button", { name: "项目群" }).waitFor()
  check(true, "so are the conversation and the group")
  await page.getByRole("textbox").last().fill("升级以后的第一句话")
  await page.keyboard.press("Enter")
  await page.getByText(REPLY).first().waitFor({ timeout: 60_000 })
  await me.shot("1-upgraded")

  await page.locator("details.views-menu summary").click()
  await page.locator("nav.views button", { hasText: "Settings" }).click()
  await page.getByRole("tab", { name: "Engine" }).click()
  await page.getByRole("heading", { name: "升级备份" }).scrollIntoViewIfNeeded()
  const restore = page.getByRole("button", { name: /^恢复.+的备份$/u })
  await restore.first().waitFor()
  check(await restore.count() === 1, "one copy was made before the upgrade")
  await me.shot("2-backups")
  await restore.first().click()
  await page.getByText("恢复之前自动保存").waitFor({ timeout: 90_000 })
  check(await restore.count() === 2, "restoring it keeps what it replaced")
  await me.shot("3-restored")
  const turns = await page.evaluate(async () => {
    const { flybots } = globalThis as unknown as { flybots: import("../src/shared/ipc.ts").FlybotsApi }
    const agents = await flybots.agents("voxloom")
    if (!agents.ok) throw new Error(agents.error.message)
    const blue = agents.value.find((agent) => agent.name === "小蓝")!, runs = await flybots.conversationRuns("voxloom", `agent.${blue.agentId}`)
    if (!runs.ok) throw new Error(runs.error.message)
    return runs.value.map((turn) => turn.input)
  })
  check(JSON.stringify(turns) === JSON.stringify(["今天的暗号是蓝鲸七十七", "帮我记一下明天开会"]), "the conversation is as it was before the upgrade")
})
