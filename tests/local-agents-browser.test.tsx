import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const root = join(import.meta.dir, "..")
const browserTest = existsSync(executablePath) ? test : test.skip

// Exercise the real mobile entry, React navigation, voice hook and composer.
// Only the native side is simulated. No remote services or keys.
const mock = String.raw`
  export const Capacitor = { getPlatform: () => "ios" }
  const agents = [], turns = [], events = {}
  window.requests = []
  window.spoken = []
  let fail = true
  const listen = async (name, cb) => {
    events[name] = cb
    return { remove: () => { if (events[name] === cb) delete events[name] } }
  }
  const plugins = {
    FlybotsQca: {
      credentialState: async ({region}) => ({region, state:"missing"}),
      notificationState: async () => ({state:"unavailable"}),
      catalog: async ({region}) => ({region, bots: [], identities: [], environments: [], fetchedAt: 1}),
      a2aBots: async () => ({ bots: [] }), accountState: async () => ({ state: "signed_out" }),
      a2aHistoryRead: async () => ({ history: {} }), addListener: listen,
    },
    FlybotsLocalAgents: {
      addListener: listen,
      list: async () => ({ agents: [...agents] }),
      manage: async input => {
        if (input.mode === "create") {
          agents.push({ id: "test-agent", name: "翻译", provider: "Google Gemini", model: "model" })
          return { agentId: "test-agent" }
        }
      },
      history: async () => ({ turns: [...turns], hasMore: false }),
      send: async input => {
        window.requests.push(input)
        if (fail) { fail = false; throw new Error("断网") }
        events.partial({ ...input, text: "回复中" })
        const next = { id: input.submission, prompt: input.text, reply: "答复 " + input.text }
        turns.push(next)
        return next
      },
    },
    FlybotsVoice: {
      addListener: listen, status: async () => ({ configured: true, label: "Voice" }),
      start: async () => {
        events.voiceEvent({ type: "live", callId: "call" })
        for (const askId of ["1", "1", "2"]) {
          events.voiceEvent({ type: "ask", askId, text: "语音" + askId, callId: "call" })
        }
        return { callId: "call", label: "Voice" }
      },
      answer: async ({text}) => { window.spoken.push(text) },
      stop: async () => {},
    }
  }
  export const registerPlugin = name => plugins[name] || {}
`

browserTest("iPhone local agents work without a QCA account and voice turns land once in the same thread", async () => {
  const result = await Bun.build({
    entrypoints: [join(root, "src/mobile/main.tsx")], target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [{ name: "ios-test-bridge", setup(build) {
      build.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: "mock", namespace: "ios" }))
      build.onLoad({ filter: /.*/, namespace: "ios" }, () => ({ contents: mock, loader: "js" }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
    const errors: string[] = []
    page.on("pageerror", error => errors.push(error.message))
    page.setDefaultTimeout(5_000)
    await page.route("http://localhost/**", route => {
      const path = new URL(route.request().url()).pathname
      if (path === "/app.js") return route.fulfill({ contentType: "text/javascript", body: script })
      if (path === "/") return route.fulfill({ contentType: "text/html", body: readFileSync(join(root, "src/mobile/index.html")) })
      return route.fulfill({ contentType: "text/css", body: path === "/qca.css" ? readFileSync(join(root, "src/qca-ui/qca.css")) : "" })
    })
    await page.goto("http://localhost/")
    await page.waitForFunction(() => !!document.querySelector(".botlist"), undefined, { timeout: 3000 })
      .catch(() => { throw new Error("Mobile launch failed: " + errors.join(" / ")) })
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
    await click("本机助手与模型")
    await click("创建助手")
    const draft = page.getByRole("textbox", { name: "消息" })
    await draft.fill("一")
    await click("发送")
    await page.getByText("断网").waitFor()
    await click("重试")
    await page.getByText("答复 一").waitFor()
    await draft.fill("保留我的草稿")
    await click("语音通话")
    await page.waitForFunction(() => (window as any).spoken.length === 2)
    expect(await page.evaluate(() => (window as any).spoken)).toEqual(["答复 语音1", "答复 语音2"])
    await page.locator(".qca-voice-bar").getByText("挂断").click()
    expect(await draft.inputValue()).toBe("保留我的草稿")
    const requests = await page.evaluate(() => (window as any).requests as { submission: string; text: string }[])
    expect(requests.map(request => request.text)).toEqual(["一", "一", "语音1", "语音2"])
    expect(requests[0]).toEqual(requests[1])
    expect(Object.keys(requests[0]!).sort()).toEqual(["agentId", "submission", "text"])
    await click("返回本机助手")
    await click("返回 Bots")
    await click("本机助手与模型")
    await page.getByRole("button", { name: /翻译/ }).click()
    await page.getByText("答复 语音2").waitFor()
    expect(await draft.inputValue()).toBe("保留我的草稿")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30_000)
