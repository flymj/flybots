// Copy, reply and the models page in a real browser (skipped without Chrome).
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium, type Page } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const styles = ["styles", "settings"].map((name) => readFileSync(new URL(`../src/renderer/${name}.css`, import.meta.url), "utf8")).join("\n")

async function withPage(entrySource: string, scenario: (page: Page) => Promise<void>): Promise<void> {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "settings-test-app", setup(build) {
      build.onLoad({ filter: /settings-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const context = await browser.newContext({ viewport: { width: 700, height: 600 }, permissions: ["clipboard-read", "clipboard-write"] })
    const page = await context.newPage()
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>` }))
    await page.goto("http://localhost/")
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const chat = `
  import { useReducer } from "react"
  import { createRoot } from "react-dom/client"
  import { Chat } from "../src/renderer/components/Chat.tsx"
  import { Composer } from "../src/renderer/components/Composer.tsx"
  import { ComposerDraft } from "../src/renderer/state/composer-drafts.ts"
  import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
  const draft = new ComposerDraft()
  window.sent = []
  const run = { runId: "r", status: "completed", revision: 1, title: "t", input: "What first?", question: null, resultText: "Check **the version**.", approvals: [], cancellationRequested: false, conversation: "c", createdAt: 1000, completedAt: 2000, changes: [] }
  function App() {
    const [chat, dispatch] = useReducer(chatReducer, emptyChat)
    window.dispatch = dispatch
    window.run = run
    return <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <Chat chat={chat} agentName="Helper" agentIcon="indigo-orbit" status={null} busyKeys={new Set()} actions={{}} onQuote={(quote) => draft.answer(quote)} />
      <Composer draft={draft} gate={{ enabled: true, reason: null, canCancel: false }} agentName="Helper" notice={null} onCancel={() => {}} onSend={async (text) => { window.sent.push(text); return true }} />
    </div>
  }
  createRoot(document.getElementById("root")).render(<App />)
`

browserTest("a message is copied as it was written; a reply takes the focus to the composer and is sent with its quote", async () => {
  await withPage(chat, async (page) => {
    await page.evaluate(() => (window as any).dispatch({ type: "history", turns: [{ input: "What first?", progress: [], run: (window as any).run }] }))
    const answer = page.locator(".agent-answer")
    await answer.getByRole("button", { name: "复制" }).click()
    await answer.getByRole("status").getByText("已复制").waitFor()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Check **the version**.")
    await answer.getByRole("button", { name: "回复" }).click()
    await page.getByRole("group", { name: "回复 Helper" }).waitFor()
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA")
    await page.getByRole("button", { name: "取消回复" }).click()
    expect(await page.getByRole("group", { name: "回复 Helper" }).count()).toBe(0)
    await page.locator(".user-message").getByRole("button", { name: "回复" }).click()
    await page.keyboard.type("And then?")
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => (window as any).sent.length === 1)
    expect(await page.evaluate(() => (window as any).sent[0])).toMatch(/^> .+：What first\?\n\nAnd then\?$/u)
    expect(await page.locator(".quote-chip").count()).toBe(0)
  })
})

const models = `
  import { createRoot } from "react-dom/client"
  import { ModelsPage } from "../src/renderer/components/ModelsPage.tsx"
  const ok = (value) => Promise.resolve({ ok: true, value })
  let providers = [
    { providerId: "one", label: "One", baseUrl: "https://one.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: Array.from({ length: 12 }, (_, i) => "a" + (i + 1)), sharedModels: [] },
    { providerId: "two", label: "Two", baseUrl: "https://two.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["b"], sharedModels: [] },
  ]
  window.updates = []
  window.flybots = {
    listModels: () => ok({ status: "listed", models: providers.flatMap((p) => p.models.map((id) => ({ id: p.providerId + "." + id, label: id, isDefault: id === "a1" }))) }),
    listProviders: () => ok({ status: "ok", revision: 7, providers }),
    listImagegenProviders: () => ok({ status: "unsupported", reason: "none" }),
    updateProvider: (update) => { window.updates.push(update); providers = providers.map((p) => p.providerId === update.providerId ? { ...p, ...update } : p); return ok({ status: "ok", revision: 8, providers }) },
  }
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: {} }
  const noop = () => {}
  createRoot(document.getElementById("root")).render(<div style={{ display: "flex", height: "100vh" }}><ModelsPage bot={bot} status={{ sidecar: { state: "running" } }} onAddModel={noop} onConnectTOne={noop} onAddImagegen={noop} onModelChanged={noop} /></div>)
`

browserTest("providers stand left of a paged model table, and changes wait while another provider is looked at", async () => {
  await withPage(models, async (page) => {
    await page.setViewportSize({ width: 1000, height: 700 })
    const sources = page.getByRole("navigation", { name: "服务商" })
    const one = sources.getByRole("button", { name: /^One/ })
    const table = page.getByRole("table", { name: "One 的模型" })
    await table.waitFor()
    expect(await one.getAttribute("aria-current")).toBe("true")
    const [left, right] = [await sources.boundingBox(), await table.boundingBox()]
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x)
    expect(await table.locator("tbody tr").count()).toBe(10)
    await page.getByRole("button", { name: "下一页" }).click()
    expect(await table.locator("tbody tr").count()).toBe(2)
    await page.getByRole("combobox", { name: "a12 的多模态" }).selectOption("image")
    await page.getByRole("textbox", { name: "模型 ID" }).fill("new-model")
    await page.keyboard.press("Enter")
    await page.getByRole("checkbox", { name: "new-model" }).waitFor()
    await sources.getByRole("button", { name: /^Two/ }).click()
    await page.getByRole("table", { name: "Two 的模型" }).waitFor()
    await sources.getByRole("button", { name: "One 未保存" }).click()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.waitForFunction(() => (window as any).updates.length === 1)
    const update = await page.evaluate(() => (window as any).updates[0])
    expect(update).toMatchObject({ providerId: "one", revision: 7, modelCapabilities: { a12: { imageInput: true, pdfInput: false } } })
    expect(update.models).toHaveLength(13)
    await sources.getByRole("button", { name: "One 13" }).waitFor()
    // A small window puts the providers above the table; nothing is cut off sideways.
    await page.setViewportSize({ width: 540, height: 700 })
    expect(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.locator(".model-pane").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
})

const voiceModels = models
  .replace('import { ModelsPage }', 'import { useState } from "react"\n  import { AddVoiceDialog } from "../src/renderer/components/AddVoiceDialog.tsx"\n  import { ModelsPage }')
  .replace("createRoot(document", `
  const voiceStart = { providers: [{ id: "v1", label: "阿里云百炼", protocol: "qwen", url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", models: ["qwen3.5-omni-flash-realtime"], voice: "Tina", hasKey: true }], current: { id: "v1", model: "qwen3.5-omni-flash-realtime" } }
  Object.assign(window.flybots, {
    saveVoiceProvider: (input) => { window.updates.push(input); return input.id === undefined ? ok({ status: "awaiting_key", changeId: "k1" }) : ok({ status: "saved", settings: { ...voiceStart, providers: [{ ...voiceStart.providers[0], ...input }] } }) },
    setDefaultVoice: (current) => { window.updates.push(current); return ok({ ...voiceStart, providers: [{ ...voiceStart.providers[0], models: ["qwen3.5-omni-flash-realtime", "qwen3.5-omni-plus-realtime"] }], current }) },
    onSecureEnded: (listener) => { window.secureEnded = listener; return () => {} },
  })
  function Page() {
    const [voice, setVoice] = useState(voiceStart)
    const [adding, setAdding] = useState(false)
    return <div style={{ display: "flex", height: "100vh" }}>
      <ModelsPage bot={bot} status={{ sidecar: { state: "running" } }} onAddModel={noop} onConnectTOne={noop} onAddImagegen={noop} onModelChanged={noop} voice={voice} onVoice={setVoice} onAddVoice={() => setAdding(true)} />
      {adding && <AddVoiceDialog onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />}
    </div>
  }
  const unused = () => createRoot(document`) + "\n  createRoot(document.getElementById(\"root\")).render(<Page />)"

browserTest("realtime voice stands beside the chat providers: models, the default, and adding one", async () => {
  await withPage(voiceModels, async (page) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: /^阿里云百炼/ }).click()
    const table = page.getByRole("table", { name: "阿里云百炼 的模型" })
    await table.getByRole("checkbox", { name: "qwen3.5-omni-plus-realtime" }).check()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.waitForFunction(() => (window as any).updates.length === 1)
    expect(await page.evaluate(() => (window as any).updates[0])).toMatchObject({ id: "v1", protocol: "qwen", models: ["qwen3.5-omni-flash-realtime", "qwen3.5-omni-plus-realtime"], voice: "Tina" })
    await page.getByRole("combobox", { name: "默认语音模型" }).selectOption({ label: "qwen3.5-omni-plus-realtime" })
    await page.waitForFunction(() => (window as any).updates.length === 2)
    await table.getByRole("row", { name: /plus-realtime.*默认/ }).waitFor()


    await page.locator(".settings-item", { hasText: "实时语音" }).getByRole("button", { name: "添加…" }).click()
    const dialog = page.getByRole("dialog", { name: "添加实时语音模型" })
    await dialog.getByRole("button", { name: "OpenAI" }).click()
    await dialog.getByRole("button", { name: "下一步：输入密钥" }).click()
    await dialog.getByText("请在弹出的安全窗口里输入 API 密钥。").waitFor()
    expect(await page.evaluate(() => (window as any).updates[2])).toMatchObject({ protocol: "openai", url: "wss://api.openai.com/v1/realtime" })
    await page.evaluate(() => (window as any).secureEnded({ changeId: "k1", status: "cancelled", message: "已取消，没有保存。" }))
    await dialog.getByRole("alert").getByText("已取消").waitFor()
    await dialog.getByRole("button", { name: "下一步：输入密钥" }).click()
    await dialog.getByText("请在弹出的安全窗口里输入 API 密钥。").waitFor()
    await page.evaluate(() => (window as any).secureEnded({ changeId: "k1", status: "applied", message: "" }))
    await dialog.waitFor({ state: "detached" })
  })
})
