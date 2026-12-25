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
    { providerId: "one", label: "One", baseUrl: "https://one.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["a"], sharedModels: [] },
    { providerId: "two", label: "Two", baseUrl: "https://two.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["b"], sharedModels: [] },
  ]
  window.updates = []
  window.flybots = {
    listModels: () => ok({ status: "listed", models: providers.flatMap((p) => p.models.map((id) => ({ id: p.providerId + "." + id, label: id, isDefault: id === "a" }))) }),
    listProviders: () => ok({ status: "ok", revision: 7, providers }),
    listImagegenProviders: () => ok({ status: "unsupported", reason: "none" }),
    updateProvider: (update) => { window.updates.push(update); providers = providers.map((p) => p.providerId === update.providerId ? { ...p, ...update } : p); return ok({ status: "ok", revision: 8, providers }) },
  }
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: {} }
  const noop = () => {}
  createRoot(document.getElementById("root")).render(<div style={{ display: "flex", height: "100vh" }}><ModelsPage bot={bot} status={{ sidecar: { state: "running" } }} onAddModel={noop} onConnectTOne={noop} onAddImagegen={noop} onModelChanged={noop} /></div>)
`

browserTest("a provider opens in place, and its models are changed and saved there", async () => {
  await withPage(models, async (page) => {
    const row = page.getByRole("button", { name: /^One/ })
    await row.click()
    expect(await row.getAttribute("aria-expanded")).toBe("true")
    const id = page.getByRole("textbox", { name: "模型 ID" })
    await id.fill("new-model")
    const add = page.getByRole("button", { name: "添加", exact: true })
    // The button beside the box is inside the card, not pushed out of it.
    const [button, card] = [await add.boundingBox(), await page.locator(".settings-fold.is-open").boundingBox()]
    expect(button!.x + button!.width).toBeLessThanOrEqual(card!.x + card!.width)
    await add.click()
    await page.getByRole("checkbox", { name: "new-model" }).waitFor()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.waitForFunction(() => (window as any).updates.length === 1)
    expect(await page.evaluate(() => (window as any).updates[0])).toMatchObject({ providerId: "one", models: ["a", "new-model"], revision: 7 })
    await page.getByRole("button", { name: /^One.*2 个模型/ }).waitFor()
    expect(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
})
