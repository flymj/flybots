// A Linux server for everybody: packaging/server/install.sh sets one up in a folder of this machine, on this machine's LAN address and with plain
// http. Two people, each with a copy of the built app, make their accounts there, become friends, write to each other and share a group; a third,
// who keeps to her own computer, is a friend by address and by a team, and all three talk in one group with a bot each. Then
// the server moves to another address, and each signs in once more and finds everything.
// Run with NODE on Linux after `bun run build` (see scripts/e2e-smoke.mts), and with the engine that linux-server.sh builds:
//   FLYBOTS_E2E_ENGINE=../voxloom/dist/voxloom-linux-x64-baseline-… node scripts/e2e-server.mts. FLYBOTS_E2E_SHOTS=<dir> keeps screenshots.
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { join, resolve } from "node:path"
import type { FlybotsApi } from "../src/shared/ipc.ts"
import { base, check, enterPassword, modelUrl, person, play, REPLY, script, type Person } from "./e2e-people.mts"

const engine = process.env.FLYBOTS_E2E_ENGINE
if (process.platform !== "linux" || engine === undefined) { console.error("this needs Linux and FLYBOTS_E2E_ENGINE"); process.exit(2) }
const lan = Object.values(networkInterfaces()).flat().find((item) => item?.family === "IPv4" && !item.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./u.test(item.address))?.address
if (lan === undefined) { console.error("this machine has no address of an internal network"); process.exit(2) }
const home = join(base, "server"), folder = join(home, ".flybots-server")
/** Runs a command on the server. It has no systemd there: XDG_RUNTIME_DIR names none. */
function server(file: string, ...args: string[]): string {
  const done = spawnSync(file, args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: base } as unknown as NodeJS.ProcessEnv })
  if (done.status !== 0) throw new Error(`FAILED: ${file} ${args.join(" ")}\n${done.stdout}\n${done.stderr}`)
  return done.stdout
}
const install = (origin: string): string => {
  copyFileSync(resolve(engine), join(home, "new-engine"))
  return server("sh", resolve(import.meta.dirname, "../packaging/server/install.sh"), join(home, "new-engine"), "--origin", origin)
}
const voxloom = (...args: string[]): string => server(join(folder, "voxloom"), ...args)

const computers = async ({ page }: Person): Promise<void> => {
  await page.getByRole("button", { name: "连接", exact: true }).click()
  await page.getByRole("button", { name: /^电脑/ }).first().click()
}
/** Signs in with the form, as a person does; `code` makes a new account. */
async function signIn(who: Person, address: string, username: string, code?: string, shot?: string): Promise<void> {
  await computers(who)
  const form = who.page.getByRole("form", { name: "登录账号" })
  await form.getByLabel("服务器地址").fill(address)
  await form.getByLabel("用户名").fill(username)
  if (code !== undefined) await form.getByRole("checkbox").check()
  if (shot !== undefined) await who.shot(shot)
  await form.getByRole("button", { name: code === undefined ? "登录…" : "注册…" }).click()
  await enterPassword(who, `${username}-password-1`, undefined, code)
  await form.waitFor({ state: "detached", timeout: 40_000 })
}
const accountOf = async ({ page }: Person) => {
  const status = await page.evaluate(async () => await (globalThis as unknown as { flybots: FlybotsApi }).flybots.status())
  if (!status.ok) throw new Error(status.error.message)
  return status.value.account
}
const send = async ({ page }: Person, to: string, text: string): Promise<void> => { const box = page.getByPlaceholder(new RegExp(`^(Message|发消息给) ${to}`, "u")); await box.fill(text, { timeout: 30_000 }); await box.press("Enter") }

// The model of these tests is told what to do in the message: it calls the tool, and then says what came back.
script.answer = (messages) => {
  const text = (content: unknown): string => typeof content === "string" ? content : JSON.stringify(content ?? "")
  const at = messages.findLastIndex((message) => message.role === "user"), wanted = /【(加|处理申请)(?: (\S+))?】/u.exec(text(messages[at]?.content)), last = messages.at(-1)!
  if (wanted === null) return undefined
  const came = last.role === "tool" ? text(last.content).replace(/\\"/gu, '"') : null
  if (wanted[1] === "加") return came === null ? { tool: "add_friend", args: { friend: wanted[2]!, note: "我是同事" } } : `工具说：${/"result":\s*"([^"]+)"/u.exec(came)?.[1] ?? came.slice(0, 600)}`
  if (came === null) return { tool: "list_friends", args: {} }
  const request = /"request":\s*"([^"]+)"[^{}]*"direction":\s*"in"/u.exec(came)?.[1]
  return request !== undefined ? { tool: "answer_friend_request", args: { request, answer: "accept" } } : `工具说：${/"result":\s*"([^"]+)"/u.exec(came)?.[1] ?? came.slice(0, 600)}`
}
/** Tells the person's Agent on the server, or on their own computer, something, says yes to what it wants to do, and waits for what it reports. */
async function tell(who: Person, where: "server" | "own computer", text: string, report: string, shot: string): Promise<void> {
  await who.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
  await who.page.locator(".agent-line", where === "server" ? { hasText: "vm" } : { hasNotText: "vm" }).locator("button.agent").first().click({ timeout: 60_000 })
  await send(who, "Assistant", text)
  await who.page.getByRole("button", { name: /^(Approve|批准)$/u }).first().click({ timeout: 60_000, trial: true })
  await who.shot(`${shot}-ask`)
  await who.page.getByRole("button", { name: /^(Approve|批准)$/u }).first().click()
  await who.page.getByText(report).last().waitFor({ timeout: 60_000 })
  await who.shot(`${shot}-done`)
}

await play(async () => {
  mkdirSync(home)
  try {
    const first = `http://${lan}:47825`
    const said = install(first)
    check(said.includes(`Other computers sign in at ${first}`) && said.includes("provisions add-provider"), "one command sets the server up on its LAN address and says what is left to do")
    voxloom("provisions", "add-provider", "--provider", "main", "--label", "Main", "--base-url", modelUrl, "--api-key", "fixture-key-0123456789", "--models", "model")
    voxloom("provisions", "set-default-model", "--provider", "main", "--model", "model")
    const code = (): string => /vli_\S+/u.exec(voxloom("account-server", "invite"))![0]

    const ann = await person("ann"), bo = await person("bo")
    await signIn(ann, lan, "ann", code(), "1-sign-up")
    await signIn(bo, lan, "bobby", code())
    check((await accountOf(ann))?.origin === first && (await accountOf(bo))?.username === "bobby", "both have an account of their own there, with nothing but the server's IP address and a code")
    await ann.shot("2-signed-in")

    const chat = ann.page.locator(".agent-line button.agent")
    await ann.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
    // The bot of her own computer is there too; the account came with one.
    const there = (await accountOf(ann))!.botId
    const agents = async (): Promise<number> => await ann.page.evaluate(async (bot) => { const listed = await (globalThis as unknown as { flybots: FlybotsApi }).flybots.agents(bot); return listed.ok ? listed.value.length : 0 }, there)
    for (let left = 60; (await agents()) === 0; left -= 1) { if (left === 0) throw new Error("FAILED: the new account has no bot"); await new Promise((done) => setTimeout(done, 500)) }
    await ann.page.locator(".agent-line", { hasText: "vm" }).locator("button.agent").click({ timeout: 60_000 })
    await send(ann, "Assistant", "你好")
    await ann.page.getByText(REPLY).waitFor({ timeout: 60_000 })
    check(true, "Ann's bot on the server answers")

    const friends = async ({ page }: Person): Promise<void> => { await page.getByLabel("工作区").getByRole("button", { name: "联系人" }).click(); await page.getByRole("button", { name: "好友", exact: true }).click() }
    await friends(bo)
    await bo.page.getByRole("button", { name: "加好友", exact: true }).first().click()
    await bo.page.getByLabel("对方的用户名").fill("ann")
    await bo.shot("3-add-friend")
    await bo.page.getByRole("button", { name: "关闭", exact: true }).last().click()
    // He asks his bot on the server instead. The window does the same.
    await tell(bo, "server", "帮我加个好友【加 an】", "工具说：没有找到这个用户名", "3b-wrong-name")
    await tell(bo, "server", "帮我加个好友【加 ann】", "工具说：The request was sent.", "3a-agent-adds")
    check(true, "Bo tells his bot to add Ann, says yes once, and the request is out")
    await friends(bo)
    await friends(ann)
    await ann.page.getByText("想加你为好友", { exact: false }).first().waitFor({ timeout: 30_000 })
    await ann.page.getByRole("button", { name: "接受", exact: true }).click()
    await ann.page.getByText("你和 bobby 已经是好友了。").waitFor({ timeout: 30_000 })
    await ann.shot("4-friends")
    await ann.page.getByRole("button", { name: "与 bobby 私聊" }).click()
    await send(ann, "bobby", "周末去爬山吗")
    await bo.page.getByRole("button", { name: "与 ann 私聊" }).click({ timeout: 30_000 })
    await bo.page.getByText("周末去爬山吗").last().waitFor({ timeout: 30_000 })
    await send(bo, "ann", "去，几点")
    await ann.page.getByText("去，几点").last().waitFor({ timeout: 30_000 })
    check(true, "the two are friends and write to each other")
    await bo.shot("5-direct")

    // Cy never signs in anywhere: her own computer only, and Ann's address.
    const cy = await person("cy")
    await friends(cy)
    await cy.page.getByRole("button", { name: "加好友", exact: true }).first().click()
    await cy.page.getByLabel("对方的好友地址").fill(`ann@${lan}`)
    await cy.shot("11-add-by-address")
    await cy.page.getByRole("button", { name: "发送申请" }).click()
    await cy.page.getByText("申请已发给 ann。").waitFor({ timeout: 30_000 })
    await friends(ann)
    await ann.page.getByRole("button", { name: "加好友", exact: true }).first().click()
    await ann.page.getByText(`ann@${lan}`).waitFor()
    await ann.shot("12-own-address")
    await ann.page.getByRole("button", { name: "复制", exact: true }).click()
    check(await ann.app.evaluate(({ clipboard }) => clipboard.readText()) === `ann@${lan}`, "Ann copies her address with one press")
    await ann.page.getByRole("button", { name: "关闭", exact: true }).last().click()
    await ann.page.locator(".ct-entry", { hasText: "申请添加你" }).click()
    await ann.page.getByRole("button", { name: "接受申请" }).click()
    await cy.page.getByRole("button", { name: "与 ann 私聊" }).waitFor({ timeout: 10_000 })
    await cy.page.getByRole("button", { name: "与 ann 私聊" }).click()
    await cy.page.getByPlaceholder(/^发消息给 ann/u).fill("我是 Cy", { timeout: 30_000 })
    await cy.page.getByPlaceholder(/^发消息给 ann/u).press("Enter")
    const cyContact = ann.page.locator(".ct-directory .ct-entry", { hasNotText: "bobby" })
    await cyContact.first().click()
    await ann.page.locator(".ct-detail").getByRole("button", { name: "私聊" }).click()
    await ann.page.getByText("我是 Cy").last().waitFor({ timeout: 30_000 })
    check(true, "somebody without an account adds Ann by address, and they write to each other")
    await friends(cy)
    await friends(ann)
    await cyContact.first().click()
    await ann.page.getByRole("button", { name: "连接详情" }).click()
    await ann.page.getByRole("button", { name: "移除联系人" }).click()
    await cyContact.waitFor({ state: "detached", timeout: 10_000 })
    await cy.page.getByText("添加第一位好友").waitFor({ timeout: 15_000 })
    check(true, "Ann ends it, and both lists are clean at once")
    await cy.shot("13-ended")
    // This time both leave it to a bot. Ann's is the one on her own computer, which is not where her friends are.
    await tell(cy, "own computer", `帮我加个好友【加 ann@${lan}】`, "工具说：The request was sent.", "13a-agent-adds-by-address")
    await cyContact.first().waitFor({ timeout: 30_000 })
    await tell(ann, "own computer", "谁想加我？都接受【处理申请】", "工具说：They are friends now", "13b-agent-accepts")
    await friends(cy)
    await friends(ann)
    await cy.page.getByRole("button", { name: "与 ann 私聊" }).waitFor({ timeout: 10_000 })
    check(await cyContact.count() === 1 && await cy.page.locator(".ct-directory .ct-entry").count() === 1, "added again, each has the other once")
    await cy.shot("14-again")

    await ann.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
    await ann.page.getByRole("button", { name: "新建群聊", exact: true }).click()
    await ann.page.getByText("新建群聊…", { exact: true }).click()
    await ann.page.getByLabel("群名", { exact: true }).fill("周末爬山")
    await ann.page.locator(".group-friend", { hasText: "bobby" }).getByRole("checkbox").check()
    await ann.page.locator(".group-agent").getByRole("checkbox").first().check()
    await ann.shot("6-new-group")
    await ann.page.getByRole("button", { name: "建群", exact: true }).click()
    await bo.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
    await bo.page.getByRole("button", { name: /周末爬山/ }).first().click({ timeout: 30_000 })
    await send(bo, "周末爬山", "我到了")
    await ann.page.locator(".group-msg", { hasText: "我到了" }).waitFor({ timeout: 30_000 })
    await bo.page.locator(".group-msg", { hasText: REPLY }).waitFor({ timeout: 60_000 })
    check(true, "Bo is in Ann's group at once, and her bot answers him there")
    await ann.shot("7-group-ann")
    await bo.shot("8-group-bo")

    // A team of the three, and one group for it. Cy joins with the copied text; every one brings a bot, each on another engine or account.
    const teams = async ({ page }: Person): Promise<void> => { await page.getByLabel("工作区").getByRole("button", { name: "联系人" }).click(); await page.getByRole("button", { name: "Team", exact: true }).click() }
    await teams(ann)
    await ann.page.getByRole("button", { name: "新建 team" }).first().click()
    await ann.page.getByLabel("名称", { exact: true }).fill("设计小组")
    await ann.page.getByRole("button", { name: "新建", exact: true }).click()
    await ann.page.getByRole("button", { name: "复制邀请" }).click()
    await ann.page.getByText("邀请已复制，直接发给想邀请的人。").waitFor()
    const invitation = await ann.app.evaluate(({ clipboard }) => clipboard.readText())
    for (const who of [bo, cy]) {
      await who.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), invitation)
      await teams(who)
      await who.page.getByRole("button", { name: "加入 team" }).click()
      await who.page.getByRole("button", { name: "从剪贴板读取" }).click()
    }
    await bo.page.getByRole("button", { name: "加入", exact: true }).click()
    await cy.page.getByLabel("用户名").fill("cyrus")
    await cy.page.getByRole("button", { name: "继续", exact: true }).click()
    await enterPassword(cy, "cyrus-password-1")
    for (const who of [bo, cy]) await who.page.getByRole("heading", { name: "设计小组" }).waitFor({ timeout: 40_000 })
    check(true, "the copied text is enough to join the team, for the one with an account there and for the one without")
    await friends(ann)
    // Her friend is now somebody the server knows by a name, and the list says it.
    await ann.page.getByRole("button", { name: "同步联系人和邀请" }).click()
    await ann.page.locator(".ct-directory .ct-entry", { hasText: "cyrus" }).waitFor({ timeout: 30_000 })
    await teams(ann)
    await ann.page.getByRole("button", { name: "成员 3" }).click({ timeout: 30_000 })
    await ann.page.getByRole("button", { name: "用这个 team 建群" }).click()
    await ann.page.locator(".group-agent input:not([disabled])").first().check()
    await ann.shot("15-team-group")
    await ann.page.getByRole("button", { name: "建群", exact: true }).click()
    for (const who of [bo, cy]) {
      await who.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
      await who.page.getByRole("button", { name: /设计小组/u }).first().click({ timeout: 40_000 })
      await who.page.getByRole("button", { name: "把我的 Agent 加进来" }).click({ timeout: 30_000 })
      await who.page.getByRole("button", { name: "加入 Assistant" }).first().click()
      await who.page.getByRole("button", { name: "把 Assistant 移出群聊" }).waitFor({ timeout: 30_000 })
      await who.page.getByRole("button", { name: "关闭群成员" }).click()
    }
    check(true, "both are in the team's group at once, and each brings a bot")
    await send(cy, "设计小组", "@all 都说一句")
    for (const who of [ann, bo, cy]) {
      await who.page.locator(".group-msg", { hasText: "都说一句" }).waitFor({ timeout: 30_000 })
      await who.page.locator(".group-msg", { hasText: REPLY }).nth(2).waitFor({ timeout: 60_000 })
    }
    check(true, "the three bots answer, and all three people see it")
    await ann.shot("16-team-ann")
    await cy.shot("17-team-cy")

    // As in the change from http to https later: another address, the same accounts. The engine is replaced as well.
    const second = "http://127.0.0.1:47825"
    install(second)
    await computers(ann)
    await ann.page.getByText("服务器换了地址时", { exact: false }).waitFor({ timeout: 90_000 })
    await ann.shot("9-moved")
    await signIn(ann, second, "ann")
    await signIn(bo, second, "bobby")
    check((await accountOf(ann))?.origin === second, "after the server got another address, one sign-in is enough")
    for (const who of [ann, bo]) {
      await who.page.getByLabel("工作区").getByRole("button", { name: "会话" }).click()
      await who.page.getByRole("button", { name: /周末爬山/ }).first().click({ timeout: 40_000 })
      await who.page.locator(".group-msg", { hasText: "我到了" }).waitFor({ timeout: 30_000 })
    }
    await send(ann, "周末爬山", "都还在")
    await bo.page.locator(".group-msg", { hasText: "都还在" }).waitFor({ timeout: 30_000 })
    await bo.shot("10-after")
    check(true, "the group and its messages are there, and it goes on")
  } catch (error) {
    console.error(readFileSync(join(folder, "log"), "utf8").slice(-6_000))
    throw error
  } finally {
    try { process.kill(Number(readFileSync(join(folder, "pid"), "utf8"))) } catch { /* it never started */ }
    await new Promise((done) => setTimeout(done, 4_000))
  }
})
