// Signing in with a code: a computer that nobody could sign in to shows one, a second computer types it, and that one shows the next for a phone.
// Nobody enters an address, a username or a password. Run with NODE after `bun run build` (see scripts/e2e-smoke.mts):
//   node scripts/e2e-code.mts. FLYBOTS_E2E_SHOTS=<dir> keeps screenshots.
import { openPage } from "./e2e-local.mts"
import { check, person, play, type Person } from "./e2e-people.mts"

const LAN_CODE = /^(?:[0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/u
const showCode = async ({ page }: Person): Promise<string> => {
  await page.getByRole("button", { name: "显示登录码" }).click()
  const code = page.locator(".sign-in-code-text")
  await code.waitFor({ timeout: 40_000 })
  check(await page.getByRole("img", { name: "登录二维码" }).isVisible(), "the code is there to scan too")
  return (await code.textContent())!
}

await play(async () => {
  const study = await person("study"), laptop = await person("laptop")
  await openPage(study.page, "我的电脑")
  await study.shot("before")
  const first = await showCode(study)
  check(LAN_CODE.test(first), "the computer opened itself to others, and its code is sixteen characters")
  await study.shot("code")

  await openPage(laptop.page, "我的电脑")
  const field = laptop.page.getByLabel("登录码", { exact: true })
  await field.fill(first.replace(/.$/u, first.endsWith("0") ? "1" : "0"))
  await laptop.page.getByRole("button", { name: "登录", exact: true }).click()
  await laptop.page.getByText("登录码不完整或有错字").waitFor()
  await field.fill(first.toLowerCase())
  await laptop.shot("type-code")
  await laptop.page.getByRole("button", { name: "登录", exact: true }).click()
  await laptop.page.locator(".pill", { hasText: "已登录" }).waitFor({ timeout: 40_000 })
  check(true, "the second computer is signed in with the code alone")
  await study.page.getByText(/”已登录。/u).waitFor({ timeout: 15_000 })
  await study.shot("used")

  const second = await showCode(laptop)
  check(LAN_CODE.test(second) && second !== first, "the second computer shows a code of its own")
  await laptop.shot("next-code")
  const phone = process.env.FLYBOTS_E2E_PHONE
  if (phone !== undefined) {
    // Signs in with the phone's own code: a command that takes the code as its only argument.
    const { spawnSync } = await import("node:child_process")
    const done = spawnSync(phone, [second], { encoding: "utf8" })
    console.log(done.stdout, done.stderr)
    check(done.status === 0, "the phone signed in with the code")
    await laptop.page.getByText(/iPhone”已登录。/u).waitFor({ timeout: 15_000 })
    await laptop.shot("phone-signed-in")
  }
})
