// How a turn folds in a real browser (skipped without Chrome): it folds under a reader at the end, stays open and in
// place under one who scrolled up or opened a step, keeps what was opened across updates, and reads an earlier turn's
// steps only when asked. Desktop chat and the Qoder / A2A view.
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
    plugins: [{ name: "conversation-shape-test-app", setup(build) {
      build.onLoad({ filter: /conversation-shape-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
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

const desktop = `
  import { useReducer } from "react"
  import { createRoot } from "react-dom/client"
  import { Chat } from "../src/renderer/components/Chat.tsx"
  import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
  const run = (extra) => ({ runId: "r", status: "running", revision: 1, title: "t", input: "Fix the build", question: null, resultText: null, approvals: [], cancellationRequested: false, conversation: "c", createdAt: 1000, changes: [], ...extra })
  const event = (readSeq, body) => ({ type: "event", runId: "r", event: { readSeq, at: readSeq * 1000 + 1000, event: body } })
  const long = Array.from({ length: 30 }, (_, i) => "Paragraph " + i + " of what was found.").join("\\n\\n")
  window.fx = { run, event, long, wanted: 0 }
  function App() {
    const [chat, dispatch] = useReducer(chatReducer, emptyChat)
    window.dispatch = dispatch
    return <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}><Chat chat={chat} agentName="Helper" agentIcon="indigo-orbit" status={null} busyKeys={new Set()} actions={{}}
      steps={{ onWant: (turn) => { window.fx.wanted += 1; dispatch({ type: "activity_want", key: turn.key }) } }} /></div>
  }
  createRoot(document.getElementById("root")).render(<App />)
`
const styles = () => css("../src/renderer/styles.css")
const start = (page: Page, prose: string) => page.evaluate((text) => {
  const { run, event } = (window as any).fx, dispatch = (window as any).dispatch
  dispatch({ type: "sending", key: "k", input: "Fix the build" })
  dispatch({ type: "started", key: "k", run: run() })
  dispatch(event(1, { kind: "body.commit", outputId: "p1", purpose: "progress", text }))
}, prose)
const finish = (page: Page) => page.evaluate(() => {
  const { run, event } = (window as any).fx, dispatch = (window as any).dispatch
  dispatch(event(5, { kind: "body.commit", outputId: "a", text: "The build passes." }))
  dispatch(event(6, { kind: "terminal", code: "completed" }))
  dispatch({ type: "end", runId: "r", run: run({ status: "completed", completedAt: 61000 }), error: null })
})
const readSteps = (page: Page) => page.evaluate(() => {
  const dispatch = (window as any).dispatch
  dispatch({ type: "activity_page", runId: "r", target: "r", page: { agentCalls: [], nextAfter: 3, hasMore: false, items: [
    { seq: 1, at: 2500, kind: "tool", phase: "called", name: "run_command", callId: "c", input: '{"command":"bun run build"}' },
    { seq: 2, at: 2600, kind: "tool", phase: "completed", name: "run_command", callId: "c", output: "BUILD-OUTPUT" },
  ] } })
  dispatch({ type: "activity_done", runId: "r" })
})

browserTest("a reader at the end sees the process fold to one line, which opens and closes from the keyboard", async () => {
  await withPage(desktop, styles(), async (page) => {
    await start(page, "The lockfile is stale.")
    await page.getByText("The lockfile is stale.").waitFor()
    expect(await page.getByRole("status").count()).toBe(1)
    await finish(page)
    const head = page.getByRole("button", { name: /Worked for 1m · 1 update/ })
    await head.waitFor()
    expect(await head.getAttribute("aria-expanded")).toBe("false")
    expect(await page.getByText("The lockfile is stale.").count()).toBe(0)
    expect(await page.getByRole("status").count()).toBe(0)
    await head.focus()
    await page.keyboard.press("Enter")
    await page.getByText("The lockfile is stale.").waitFor()
    // Opening is what asks for the steps of a turn.
    expect(await page.evaluate(() => (window as any).fx.wanted)).toBe(1)
    await readSteps(page)
    await page.getByRole("button", { name: /Worked for 1m · 2 steps|Worked for 1m · 1 step/ }).waitFor()
    await page.keyboard.press("Space")
    expect(await page.getByText("The lockfile is stale.").count()).toBe(0)
  })
})

browserTest("a reader who scrolled up keeps the process open and what they were reading where it was", async () => {
  await withPage(desktop, styles(), async (page) => {
    await start(page, "The lockfile is stale.")
    await page.evaluate(() => { const { event, long } = (window as any).fx; (window as any).dispatch(event(2, { kind: "body.commit", outputId: "p2", purpose: "progress", text: long })) })
    await page.getByText("Paragraph 29 of").waitFor()
    await page.evaluate(() => { document.querySelector(".chat")!.scrollTop = 120 })
    await page.getByRole("button", { name: "Jump to latest message" }).waitFor()
    const top = () => page.getByText("Paragraph 3 of").evaluate((element) => element.getBoundingClientRect().top)
    const before = await top()
    await finish(page)
    const head = page.getByRole("button", { name: /Worked for 1m/ })
    await head.waitFor()
    expect(await head.getAttribute("aria-expanded")).toBe("true")
    expect(await page.getByText("The lockfile is stale.").count()).toBe(1)
    expect(Math.abs((await top()) - before)).toBeLessThan(2)
    // The line sits under the prose it covers, above the answer; using it folds as usual.
    expect(await page.evaluate(() => document.querySelector(".steps-list")!.nextElementSibling?.className)).toBe("steps-head")
    await head.click()
    expect(await page.getByText("The lockfile is stale.").count()).toBe(0)
  })
})

browserTest("steps opened while it works stay open, with the step that was opened, through updates and completion", async () => {
  await withPage(desktop, styles(), async (page) => {
    await start(page, "The lockfile is stale.")
    await page.getByRole("button", { name: "Steps" }).click()
    await readSteps(page)
    await page.getByText("Ran a command").click()
    await page.getByText("BUILD-OUTPUT").waitFor({ state: "visible" })
    await page.evaluate(() => { const { event } = (window as any).fx; (window as any).dispatch(event(3, { kind: "body.commit", outputId: "p3", purpose: "progress", text: "Building now." })) })
    expect(await page.getByText("BUILD-OUTPUT").isVisible()).toBe(true)
    await finish(page)
    await page.getByRole("button", { name: /Worked for 1m/ }).waitFor()
    expect(await page.getByRole("button", { name: /Worked for 1m/ }).getAttribute("aria-expanded")).toBe("true")
    expect(await page.getByText("BUILD-OUTPUT").isVisible()).toBe(true)
  })
})

browserTest("an earlier turn loaded from history shows its updates and reads its steps only when asked", async () => {
  await withPage(desktop, styles(), async (page) => {
    await page.evaluate(() => {
      const { run } = (window as any).fx
      ;(window as any).dispatch({ type: "history", turns: [{ input: "Fix the build", progress: [{ id: "p", text: "The lockfile is stale.", at: 2000 }], run: run({ status: "completed", completedAt: 61000, resultText: "The build passes." }) }] })
    })
    const head = page.getByRole("button", { name: "Worked for 1m · 1 update" })
    await head.waitFor()
    expect(await page.evaluate(() => (window as any).fx.wanted)).toBe(0)
    await head.click()
    await page.getByText("Reading the steps…").waitFor()
    expect(await page.evaluate(() => (window as any).fx.wanted)).toBe(1)
    await page.evaluate(() => (window as any).dispatch({ type: "history", turns: [] }))
  })
})

const workspace = `
  import { useReducer } from "react"
  import { createRoot } from "react-dom/client"
  import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
  import { initialWorkspace, workspaceReducer } from "../src/qca-ui/useQcaWorkspace.ts"
  const session = { id: "s", botId: "b", title: "", status: "running", updatedAt: 1, preview: "", outcome: "running" }
  const bot = { id: "b", name: "Holmes", region: "global", templateId: "t", identityId: "i", description: "", accent: "#3b82f6" }
  const noop = () => undefined
  function App() {
    const [state, dispatch] = useReducer(workspaceReducer, { ...initialWorkspace, selectedSessionId: "s" })
    window.events = (events) => dispatch({ type: "history", sessionId: "s", session, events: events.map((e) => ({ sessionId: "s", ...e })) })
    const api = { state, dispatch, send: noop, confirm: noop, cancel: noop, createSession: noop, reloadSessions: noop }
    return <div className="qca" data-layout="wide" style={{ height: "100vh", display: "flex" }}><ConversationView api={api} bot={bot} layout="wide" onBack={noop} onToggleInspector={noop} /></div>
  }
  createRoot(document.getElementById("root")).render(<App />)
`
const turn = [
  { id: "u", type: "user.message", at: 1000, text: "Check it" },
  { id: "c", type: "agent.message", at: 2000, text: "Reading the log first." },
  { id: "t", type: "agent.tool_use", at: 3000, tool: { toolUseId: "t", name: "Read", kind: "builtin", status: "done", input: {}, result: "LOG-LINE" } },
]
const end = [{ id: "a", type: "agent.message", at: 4000, text: "It was the disk." }, { id: "e", type: "session.status_idle", at: 9000, stopReason: "end_turn" }]

browserTest("Qoder / A2A view: prose and one line while it works, one line above the answer once done", async () => {
  await withPage(workspace, css("../src/qca-ui/qca.css"), async (page) => {
    await page.evaluate((events) => (window as any).events(events), turn)
    await page.getByText("Reading the log first.").waitFor()
    expect(await page.locator(".live-line").count()).toBe(1)
    expect(await page.getByText("LOG-LINE").isVisible()).toBe(false)
    await page.evaluate((events) => (window as any).events(events), [...turn, ...end])
    const head = page.getByRole("button", { name: "Worked for 8s · 1 step" })
    await head.waitFor()
    expect(await head.getAttribute("aria-expanded")).toBe("false")
    expect(await page.getByText("Reading the log first.").isVisible()).toBe(false)
    expect(await page.getByText("It was the disk.").isVisible()).toBe(true)
    expect(await page.locator(".live-line").count()).toBe(0)
    await head.click()
    await page.getByText("Reading the log first.").waitFor({ state: "visible" })
    await page.locator("summary", { hasText: "Read" }).click()
    await page.getByText("LOG-LINE").waitFor({ state: "visible" })
  })
})

browserTest("Qoder / A2A view: tools opened while it works stay open when it completes", async () => {
  await withPage(workspace, css("../src/qca-ui/qca.css"), async (page) => {
    await page.evaluate((events) => (window as any).events(events), turn)
    await page.getByRole("button", { name: "Steps" }).click()
    await page.locator("summary", { hasText: "Read" }).click()
    await page.evaluate((events) => (window as any).events(events), [...turn, ...end])
    const head = page.getByRole("button", { name: "Worked for 8s · 1 step" })
    await head.waitFor()
    expect(await head.getAttribute("aria-expanded")).toBe("true")
    expect(await page.getByText("LOG-LINE").isVisible()).toBe(true)
  })
})
