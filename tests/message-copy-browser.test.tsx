// A message's Copy button copies the whole message with no text selection, on desktop chat and in the shared
// QCA workspace (skipped without Chrome). The platform clipboard write is used when provided; the browser
// Clipboard API is the fallback. A failed write says so instead of pretending.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium, type Page } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const css = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8")

async function withPage(entrySource: string, styles: string, scenario: (page: Page) => Promise<void>): Promise<void> {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "message-copy-test-app", setup(build) {
      build.onLoad({ filter: /message-copy-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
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

function stubClipboard() {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.clipboardWrites.push(text) } } })
}

const desktop = `
  import { createRoot } from "react-dom/client"
  import { MessageActions } from "../src/renderer/components/MessageActions.tsx"
  window.clipboardWrites = []
  ${stubClipboard.toString()}
  stubClipboard()
  const text = "The whole reply.\\n\\n\`\`\`ts\\nconst x = 1\\n\`\`\`"
  createRoot(document.getElementById("root")).render(
    <div data-message=""><div className="bubble agent">{text}</div>
      <MessageActions name="Helper" text={text} /></div>)
`

browserTest("desktop chat: clicking Copy with no selection writes the whole message, Markdown source included", async () => {
  await withPage(desktop, css("../src/renderer/styles.css"), async (page) => {
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed ?? true)).toBe(true)
    await page.getByRole("button", { name: "复制" }).click()
    await page.getByText("已复制").waitFor()
    expect(await page.evaluate(() => (window as any).clipboardWrites)).toEqual(["The whole reply.\n\n```ts\nconst x = 1\n```"])
  })
})

browserTest("desktop chat: a reader's own selection stays untouched and the full message is still what Copy writes", async () => {
  await withPage(desktop, css("../src/renderer/styles.css"), async (page) => {
    await page.evaluate(() => {
      const bubble = document.querySelector(".bubble")!
      const range = document.createRange()
      range.setStart(bubble.firstChild!, 0)
      range.setEnd(bubble.firstChild!, "The whole reply.".length)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
    })
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("The whole reply.")
    await page.getByRole("button", { name: "复制" }).click()
    await page.getByText("已复制").waitFor()
    expect(await page.evaluate(() => (window as any).clipboardWrites)).toEqual(["The whole reply.\n\n```ts\nconst x = 1\n```"])
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("The whole reply.")
  })
})

const desktopFailure = desktop.replace("window.clipboardWrites.push(text)", "throw new Error('denied')")

browserTest("desktop chat: a refused clipboard write reports the failure instead of a checkmark", async () => {
  await withPage(desktopFailure, css("../src/renderer/styles.css"), async (page) => {
    await page.getByRole("button", { name: "复制" }).click()
    await page.getByText("没有复制成功", { exact: false }).waitFor()
    expect(await page.getByText("已复制").count()).toBe(0)
  })
})

const qca = `
  import { createRoot } from "react-dom/client"
  import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
  import { MessageCopy } from "../src/qca-ui/MessageCopy.tsx"
  import { workspaceInitial, workspaceReducer } from "../src/qca-ui/useQcaWorkspace.ts"
  window.clipboardWrites = []
  window.platformWrites = []
  ${stubClipboard.toString()}
  stubClipboard()
  const bot = { id: "qca-alpha", region: "global", templateId: "t", identityId: "i", name: "Alpha", description: "", accent: "#1971c2" }
  const session = { id: "sess_1", botId: bot.id, title: "", status: "idle", updatedAt: 3, preview: "", outcome: "complete" }
  const state = workspaceReducer({ ...workspaceInitial(390), selectedBotId: bot.id, selectedSessionId: session.id, phoneScreen: "chat" }, {
    type: "history", sessionId: session.id, session,
    events: [
      { id: "u1", sessionId: session.id, type: "user.message", at: 1, text: "我的问题原文" },
      { id: "a1", sessionId: session.id, type: "agent.message", at: 2, text: "整条回复\\n\\n\`\`\`sh\\necho ok\\n\`\`\`" },
    ],
  })
  const noop = () => {}
  const api = { state, dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop, cancel: noop,
    createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
    registerNotifications: noop, unregisterNotifications: noop }
  const view = <ConversationView api={api} bot={bot} layout="phone" onBack={noop} onToggleInspector={noop} />
  createRoot(document.getElementById("root")).render(
    window.usePlatform
      ? <MessageCopy.Provider value={async (text) => { window.platformWrites.push(text) }}>{view}</MessageCopy.Provider>
      : view)
`

browserTest("QCA workspace: user and agent bubbles each copy their whole message through the browser clipboard, no selection needed", async () => {
  await withPage(qca, css("../src/qca-ui/qca.css"), async (page) => {
    const copies = page.getByRole("button", { name: "Copy message" })
    await copies.first().waitFor()
    expect(await copies.count()).toBe(2)
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed ?? true)).toBe(true)
    await copies.nth(0).click()
    await copies.nth(1).click()
    await page.getByText("Copied").first().waitFor()
    expect(await page.evaluate(() => (window as any).clipboardWrites)).toEqual(["我的问题原文", "整条回复\n\n```sh\necho ok\n```"])
    expect(await page.evaluate(() => (window as any).platformWrites)).toEqual([])
  })
})

browserTest("QCA workspace: a platform clipboard write (the iOS pasteboard bridge) is preferred over the browser API", async () => {
  await withPage("window.usePlatform = true\n" + qca, css("../src/qca-ui/qca.css"), async (page) => {
    const copies = page.getByRole("button", { name: "Copy message" })
    await copies.first().waitFor()
    await copies.nth(1).click()
    await page.getByText("Copied").waitFor()
    expect(await page.evaluate(() => (window as any).platformWrites)).toEqual(["整条回复\n\n```sh\necho ok\n```"])
    expect(await page.evaluate(() => (window as any).clipboardWrites)).toEqual([])
  })
})

browserTest("QCA workspace: a failed platform write shows Copy failed, never a fake checkmark", async () => {
  const source = "window.usePlatform = true\n" + qca.replace(
    "value={async (text) => { window.platformWrites.push(text) }}",
    "value={async () => { throw new Error(\"pasteboard refused\") }}",
  )
  await withPage(source, css("../src/qca-ui/qca.css"), async (page) => {
    const copies = page.getByRole("button", { name: "Copy message" })
    await copies.first().waitFor()
    await copies.nth(1).click()
    await page.getByText("Copy failed").waitFor()
    expect(await page.getByText("Copied").count()).toBe(0)
  })
})