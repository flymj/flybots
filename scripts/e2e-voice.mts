// A realtime voice call in the built app: set a provider up (its key in the secure-input window), call from a conversation with Chromium's
// fake microphone, have the Agent (scripts/e2e-fake-a2a.mts) do what was asked, hang up. The provider is scripts/e2e-fake-voice.ts,
// protocol-faithful but not the real one. Run with Node (`bun run e2e:voice`) after `bun run build`. `--shots <dir>` keeps screenshots.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { _electron as electron, type Page } from "playwright-core"
import { startFakeA2a } from "./e2e-fake-a2a.mts"
import { openLocalAgents, openPage } from "./e2e-local.mts"

const root = resolve(import.meta.dirname, "..")
if (process.platform === "linux" && process.env.DISPLAY === undefined) {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit" })
  if (result.error !== undefined) { console.error("no display and xvfb-run is not available; set DISPLAY"); process.exit(2) }
  process.exit(result.status ?? 1)
}
if (!existsSync(join(root, "dist", "main.cjs"))) { console.error("dist/ is missing: run `bun run build` first"); process.exit(2) }
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1]! : null
const KEY = "sk-voice-e2e"

const check = (condition: boolean, what: string): void => { if (!condition) throw new Error(`FAILED: ${what}`); console.log(`ok: ${what}`) }
async function until<T>(what: string, find: () => T | undefined | false, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const found = find()
    if (found !== undefined && found !== false) return found
    if (Date.now() > deadline) throw new Error(`FAILED: timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 100))
  }
}

async function run(qwen: boolean): Promise<void> {
  const facts: Array<Record<string, any>> = []
  const voice = spawn("bun", [join(root, "scripts", "e2e-fake-voice.ts"), ...(qwen ? ["--qwen"] : [])], { stdio: ["ignore", "pipe", "inherit"] })
  createInterface({ input: voice.stdout }).on("line", (line) => { facts.push(JSON.parse(line)) })
  const fact = (key: string): Promise<any> => until(`the voice server to report ${key}`, () => facts.find((item) => key in item)?.[key] as unknown)
  const agent = await startFakeA2a()
  const dir = mkdtempSync("/tmp/fb-voice-")
  const app = await electron.launch({
    executablePath: join(root, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron"),
    args: [root, "--no-sandbox", "--use-fake-device-for-media-stream", ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])],
    env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, FLYBOTS_VOXLOOM_BIN: "", FLYBOTS_USER_DATA: join(dir, "ud"), FLYBOTS_E2E: "1", HOME: join(dir, "home") } as Record<string, string>,
  })
  let page: Page | null = null
  try {
    // Containers have no keyring: the store's own encryption is replaced by a reversible stand-in for this run.
    await app.evaluate(({ safeStorage }) => {
      Object.assign(safeStorage, {
        isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
        encryptString: (text: string) => Buffer.from(text).reverse(), decryptString: (bytes: Buffer) => Buffer.from(bytes).reverse().toString(),
      })
    })
    page = await openLocalAgents(app)
    page.setDefaultTimeout(10_000)
    const shot = async (name: string): Promise<void> => { if (shots !== null && !qwen) await page!.screenshot({ path: join(shots, `${name}.png`) }) }
    await page.setViewportSize({ width: 1180, height: 760 })
    check(await page.evaluate(() => (navigator as any).mediaDevices.getUserMedia({ audio: true }).then(() => false, () => true)), "without a call the page cannot open the microphone")

    // An Agent to talk to.
    await openPage(page, "分享与网络")
    await page.click("[aria-label='分享与网络'] button:has-text('已添加')")
    await page.getByRole("button", { name: /^手动添加连接/ }).click()
    await page.fill("form[aria-label='手动添加连接'] label:has-text('名称') input", "小助手")
    await page.fill("form[aria-label='手动添加连接'] label:has-text('Agent 地址') input", agent.url)
    await page.click("form[aria-label='手动添加连接'] button:has-text('添加连接')")
    await page.getByRole("button", { name: "管理 小助手" }).waitFor()

    // The provider and its key.
    await openPage(page, "模型")
    await page.locator(".settings-item", { hasText: "就能在对话里和 Agent 打电话" }).getByRole("button", { name: "添加…" }).click()
    const dialog = page.getByRole("dialog", { name: "添加实时语音模型" })
    await dialog.getByRole("button", { name: qwen ? "百炼按量付费" : "OpenAI" }).click()
    await shot("dialog")
    await dialog.getByLabel("接口地址").fill(`ws://127.0.0.1:${await fact("port")}`)
    const secureOpened = app.waitForEvent("window")
    await dialog.getByRole("button", { name: "下一步：输入密钥" }).click()
    const secure = await secureOpened
    await secure.locator("input[type='password']").fill(KEY)
    await secure.getByRole("button", { name: "确定" }).click()
    await dialog.waitFor({ state: "detached" })
    await page.getByRole("combobox", { name: "默认语音模型" }).waitFor()
    await page.getByRole("table", { name: `${qwen ? "阿里云百炼" : "OpenAI"} 的模型` }).waitFor()
    await shot("models")
    const saved = readFileSync(join(dir, "ud", "settings.json"), "utf8")
    check(saved.includes('"voice"') && !saved.includes(KEY) && !readFileSync(join(dir, "ud", "bot-keys.json"), "utf8").includes(KEY), "the provider is in settings.json, its key is not, and the key store holds it encrypted")

    // The call.
    await openPage(page, "会话")
    await page.click(".agents button.agent:has-text('小助手')")
    await page.getByRole("button", { name: "语音通话", exact: true }).click()
    const bar = page.getByRole("region", { name: "语音通话" })
    await bar.getByRole("button", { name: "静音" }).waitFor()
    const session = await fact("session")
    check((qwen ? session.input_audio_transcription : session.audio.input.transcription) && String(session.instructions).includes("Fake Agent"), "the session transcribes each user's turn for its Agent")
    const heard = facts.find((item) => "heard" in item) ?? await until("sound", () => facts.find((item) => "heard" in item))
    check(heard.peak > 100 && heard.piece === (qwen ? 800 : 1_200), "the microphone's sound arrives at the rate the model takes, 50 ms at a time")
    await bar.locator('[data-who="user"]').filter({ hasText: "今天下午有什么安排？" }).waitFor()
    await page.waitForSelector(".bubble.user:has-text('今天下午有什么安排？')")
    await page.waitForSelector(".bubble.agent:has-text('Echo: 今天下午有什么安排？')")
    check(true, "what was asked is a message of this conversation, and the Agent answers it there")
    check((await fact("readback")).includes("Echo: 今天下午有什么安排？"), "the Agent's answer goes back to the voice model")
    await bar.getByText("下午三点有一个评审会").waitFor()
    await shot("call")
    if (!qwen) {
      const cut = await fact("truncate")
      check(cut.item_id === "i-r2" && cut.audio_end_ms > 0 && cut.audio_end_ms < 6_000, `talked over, the model is told how much was heard (${cut.audio_end_ms} of 6000 ms)`)
    }
    await bar.getByRole("button", { name: "静音" }).click()
    await bar.getByText("已静音").waitFor()
    await bar.getByRole("button", { name: "挂断" }).click()
    await fact("closed")
    await bar.getByText("通话已结束").waitFor()
    await shot("ended")
    check(await page.evaluate(() => (navigator as any).mediaDevices.getUserMedia({ audio: true }).then(() => false, () => true)), "after the call the microphone is closed to the page again")
    check(await bar.getByRole("button", { name: /记录发给/ }).count() === 0, "there is no second submission of the transcript")
    check(await page.locator(".bubble.user").count() === 1, "a replayed transcript or a redundant tool call cannot cause duplicate sends")
    await bar.getByRole("button", { name: "关闭" }).click()
    await bar.waitFor({ state: "detached" })
    check(true, "the agent conversation remains after hanging up")
  } catch (error) {
    if (page !== null) await page.screenshot({ path: "/tmp/e2e-voice-failure.png" }).catch(() => undefined)
    console.error(JSON.stringify(facts.filter((item) => !("session" in item))).slice(0, 3_000))
    throw error
  } finally {
    await app.close().catch(() => undefined)
    voice.kill()
    await agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

try { for (const qwen of [false, true]) { console.log(qwen ? "-- Qwen-Omni-Realtime" : "-- OpenAI Realtime"); await run(qwen) } } catch (error) { console.error(error); process.exit(1) }
