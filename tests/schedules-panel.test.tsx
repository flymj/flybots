import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withRoutines(scenario: (page: import("playwright-core").Page) => Promise<void>) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "schedule-test-app", setup(build) {
      build.onLoad({ filter: /schedules-panel\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { ConversationHeader, ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
        const row = { scheduleId: "s1", agentId: "a1", revision: 3, summary: "Morning report", enabled: true,
          nextRunAt: "2026-12-01T18:30:00Z", destinationKind: "agent_thread", lastDeliveryOutcome: "" }
        let detail = { ...row, revision: 4, message: "Summarize my inbox", schedule: { kind: "daily", time: "10:30", timezone: "America/Los_Angeles" } }
        window.calls = []
        window.refreshes = 0
        window.flybots = { schedule: async (request) => {
          window.calls.push(request)
          if (window.respond) return window.respond(request)
          if (request.operation !== "get" && request.revision !== detail.revision) {
            return { ok: false, error: { code: "revision_conflict", message: "Routine revision changed" } }
          }
          if (request.operation === "delete") return { ok: true, value: null }
          if (request.operation === "update") detail = { ...detail, revision: detail.revision + 1, message: request.message, schedule: request.schedule }
          if (request.operation === "set_enabled") detail = { ...detail, revision: detail.revision + 1, enabled: request.enabled }
          return { ok: true, value: detail }
        } }
        const root = createRoot(document.getElementById("root"))
        const render = (agentId) => root.render(<>
          <ConversationHeader agentName={agentId === "a1" ? "Alice" : "Bob"} agentRef={agentId} />
          <ConversationSidebar schedules={[row, { ...row, scheduleId: "s2", agentId: "a2", summary: "Other agent's routine" }]}
            schedulesSupported schedulesError={null} scheduleTarget={{ botId: "b1", agentId, onChanged() { window.refreshes++ } }} />
        </>)
        window.switchAgent = () => render("a2")
        render("a1")
      ` }))
    } }],
  })
  const output = result.outputs[0]
  if (output === undefined) throw new Error("Could not bundle the routines test page")
  const script = await output.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ timezoneId: "America/Los_Angeles" })
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.getByRole("complementary", { name: "Agent capabilities and routines" }).waitFor()
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const browserTest = existsSync(executablePath) ? test : test.skip

browserTest("routines appear in the sidebar without a click and update on switching Agents", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("complementary").getByRole("button", { name: "Morning report", exact: true }).waitFor()
    await page.evaluate("window.switchAgent()")
    await page.getByText("Bob", { exact: true }).waitFor()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.getByRole("button", { name: "Other agent's routine", exact: true }).waitFor()
    expect(await page.getByRole("button", { name: "Morning report", exact: true }).count()).toBe(0)
  })
}, 15000)

browserTest("the agent's routines sidebar opens a detail with its message and time zone", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Morning report", exact: true }).click({ timeout: 2000 })
    expect(await page.getByText("Other agent's routine").count()).toBe(0)
    await page.getByText("Summarize my inbox", { exact: true }).waitFor({ timeout: 2000 })
    await page.getByText(/America\/Los_Angeles/).waitFor({ timeout: 2000 })
    expect(await page.evaluate("window.calls")).toEqual([{ botId: "b1", agentId: "a1", operation: "get", scheduleId: "s1" }])
  })
}, 15000)

browserTest("routine creation enforces fifteen minutes and retries with the same idempotency key", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Create routine" }).click({ timeout: 2000 })
    await page.getByLabel("Message", { exact: true }).fill("Check the queue")
    await page.getByLabel("Frequency").selectOption("interval")
    await page.getByLabel("Repeat every (minutes)").fill("14")
    await page.getByRole("button", { name: "Save routine" }).click()
    await page.getByRole("alert").filter({ hasText: "at least 15 minutes" }).waitFor()
    expect(await page.evaluate("window.calls")).toEqual([])

    await page.getByLabel("Repeat every (minutes)").fill("15")
    await page.evaluate(`window.respond = (request) => window.calls.length === 1
      ? { ok: false, error: { code: "unavailable", message: "Connection interrupted" } }
      : { ok: true, value: { scheduleId: "new", agentId: "a1", revision: 1, summary: "Queue check", enabled: true,
          nextRunAt: null, lastDeliveryOutcome: "", message: request.message, schedule: request.schedule } }`)
    const save = page.getByRole("button", { name: "Save routine" })
    await save.click()
    await page.getByRole("alert").filter({ hasText: "Connection interrupted" }).waitFor()
    await save.click()
    await page.getByText("Check the queue", { exact: true }).waitFor()
    const calls = await page.evaluate("window.calls") as unknown[]
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ botId: "b1", agentId: "a1", operation: "create", message: "Check the queue",
      schedule: { kind: "interval", everySeconds: 900, timezone: "America/Los_Angeles" }, idempotencyKey: expect.any(String) })
    expect(calls[1]).toEqual(calls[0])
    expect(await page.evaluate("window.refreshes")).toBe(1)
  })
}, 15000)

browserTest("editing, pausing and confirmed deletion use the reviewed revision and require a reload after conflicts", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Pause Morning report" }).click({ timeout: 2000 })
    await page.getByRole("alert").filter({ hasText: "Routine revision changed" }).waitFor()
    expect(await page.getByRole("button", { name: "Pause Morning report" }).isDisabled()).toBe(true)
    await page.getByRole("button", { name: "Morning report", exact: true }).click()
    await page.getByRole("button", { name: "Edit routine" }).click()
    expect(await page.getByLabel("Message", { exact: true }).inputValue()).toBe("Summarize my inbox")
    await page.getByLabel("Message", { exact: true }).fill("Summarize priority messages")
    await page.getByRole("button", { name: "Save routine" }).click()
    await page.getByText("Summarize priority messages", { exact: true }).waitFor()
    await page.getByRole("button", { name: "Pause Morning report" }).click()
    await page.getByRole("button", { name: "Resume Morning report" }).waitFor()
    await page.getByRole("button", { name: "Delete routine", exact: true }).click()
    expect(await page.evaluate("window.calls.length")).toBe(4)
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    expect(await page.evaluate("window.calls.length")).toBe(4)
    await page.getByRole("button", { name: "Delete routine", exact: true }).click()
    await page.getByRole("button", { name: "Confirm delete" }).click()
    await page.getByText("No routines yet.").waitFor()
    expect(await page.evaluate("window.calls")).toEqual([
      { botId: "b1", agentId: "a1", operation: "set_enabled", scheduleId: "s1", revision: 3, enabled: false },
      { botId: "b1", agentId: "a1", operation: "get", scheduleId: "s1" },
      { botId: "b1", agentId: "a1", operation: "update", scheduleId: "s1", revision: 4, message: "Summarize priority messages",
        schedule: { kind: "daily", time: "10:30", timezone: "America/Los_Angeles" } },
      { botId: "b1", agentId: "a1", operation: "set_enabled", scheduleId: "s1", revision: 5, enabled: false },
      { botId: "b1", agentId: "a1", operation: "delete", scheduleId: "s1", revision: 6 },
    ])
    expect(await page.evaluate("window.refreshes")).toBe(3)
  })
}, 15000)

browserTest("a one-time routine converts the local wall-clock time to UTC", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Create routine" }).click()
    await page.getByLabel("Message", { exact: true }).fill("Review the report")
    await page.getByLabel("Frequency").selectOption("once")
    await page.getByLabel("Run at").fill("2030-07-15T10:30")
    await page.evaluate("window.respond = () => ({ ok: true, value: null })")
    await page.getByRole("button", { name: "Save routine" }).click()
    expect((await page.evaluate("window.calls") as unknown[])[0]).toMatchObject({ operation: "create", schedule: {
      kind: "once", at: "2030-07-15T17:30:00Z", timezone: "America/Los_Angeles",
    } })
  })
}, 15000)

browserTest("the routine's time zone can be chosen, and the choice is what is saved", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Create routine" }).click()
    await page.getByLabel("Message", { exact: true }).fill("Check the queue")
    await page.getByLabel("Frequency").selectOption("daily")
    await page.getByLabel("Time zone").selectOption("Asia/Shanghai")
    await page.getByLabel("Run time").fill("09:00")
    await page.evaluate("window.respond = () => ({ ok: true, value: null })")
    await page.getByRole("button", { name: "Save routine" }).click()
    expect((await page.evaluate("window.calls") as unknown[])[0]).toMatchObject({ operation: "create",
      schedule: { kind: "daily", time: "09:00", timezone: "Asia/Shanghai" } })
  })
}, 15000)

browserTest("a wall-clock time the clocks make ambiguous says so, instead of blaming the time zone", async () => {
  await withRoutines(async (page) => {
    await page.getByRole("button", { name: "Create routine" }).click()
    await page.getByLabel("Message", { exact: true }).fill("Review the report")
    await page.getByLabel("Frequency").selectOption("once")
    // The clocks go back in America/Los_Angeles on 2026-11-01, so 01:30 happens twice.
    await page.getByLabel("Run at").fill("2026-11-01T01:30")
    await page.getByRole("button", { name: "Save routine" }).click()
    await page.getByRole("alert").filter({ hasText: "The clocks change in America/Los_Angeles" }).waitFor()
    expect(await page.evaluate("window.calls")).toEqual([])
  })
}, 15000)

browserTest("a routine whose time zone this machine cannot read says that, and cannot be saved until another is chosen", async () => {
  await withRoutines(async (page) => {
    await page.evaluate(`window.respond = (request) => request.operation === "get"
      ? { ok: true, value: { scheduleId: "s1", agentId: "a1", revision: 4, summary: "Morning report", enabled: true, nextRunAt: null,
          lastDeliveryOutcome: "", message: "Summarize my inbox", schedule: { kind: "daily", time: "10:30", timezone: "Not/AZone" } } }
      : { ok: true, value: null }`)
    await page.getByRole("button", { name: "Morning report", exact: true }).click({ timeout: 2000 })
    await page.getByRole("button", { name: "Edit routine" }).click()
    await page.getByRole("alert").filter({ hasText: "cannot be shown or converted" }).waitFor()
    await page.getByRole("button", { name: "Save routine" }).click()
    expect(await page.evaluate("window.calls.filter(c => c.operation === 'update').length")).toBe(0)
    // Choosing a zone this machine does know makes it saveable again.
    await page.getByLabel("Time zone").selectOption("Asia/Shanghai")
    await page.getByRole("button", { name: "Save routine" }).click()
    expect(await page.evaluate("window.calls.filter(c => c.operation === 'update')")).toMatchObject([
      { operation: "update", scheduleId: "s1", schedule: { kind: "daily", time: "10:30", timezone: "Asia/Shanghai" } },
    ])
  })
}, 15000)

browserTest("sidebar shows routine titles with paused/active subtitles, Library tab, and close action", async () => {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "sidebar-layout-app", setup(build) {
      build.onLoad({ filter: /schedules-panel\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
        window.closeCount = 0
        window.flybots = { schedule: async () => ({ ok: true, value: null }) }
        createRoot(document.getElementById("root")).render(
          <ConversationSidebar
            agentName="Alice"
            agentRef="o/a1"
            onClose={() => { window.closeCount++ }}
            skills={["code-review"]}
            mcpServers={["github"]}
            workspaceCount={2}
            schedules={[
              { scheduleId: "s1", agentId: "a1", revision: 1, title: "Watch CI status", summary: "Every 30 minutes", enabled: true, nextRunAt: null, destinationKind: "agent_thread", lastDeliveryOutcome: "" },
              { scheduleId: "s2", agentId: "a1", revision: 1, title: "Watch nightly builds", summary: "Daily at 09:00", enabled: false, nextRunAt: null, destinationKind: "agent_thread", lastDeliveryOutcome: "" },
            ]}
            schedulesSupported
            schedulesError={null}
            scheduleTarget={{ botId: "b1", agentId: "a1", onChanged() {} }}
            onQuickFill={() => {}}
          />
        )
      ` }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.getByRole("heading", { name: "Alice" }).waitFor()
    await page.getByRole("button", { name: "Watch CI status", exact: true }).waitFor()
    await page.getByText("Every 30 minutes", { exact: true }).waitFor()
    await page.getByRole("button", { name: "Watch nightly builds", exact: true }).waitFor()
    await page.getByText("Paused", { exact: true }).waitFor()
    expect(await page.getByRole("button", { name: "Pause Watch CI status" }).getAttribute("aria-pressed")).toBe("true")
    expect(await page.getByRole("button", { name: "Resume Watch nightly builds" }).getAttribute("aria-pressed")).toBe("false")

    await page.getByRole("tab", { name: "Library" }).click()
    await page.getByText("code-review", { exact: true }).waitFor()
    await page.getByText("github", { exact: true }).waitFor()
    await page.getByText("2 folders", { exact: true }).waitFor()

    await page.getByRole("button", { name: "Close panel" }).click()
    expect(await page.evaluate("window.closeCount")).toBe(1)
  } finally {
    await browser.close()
  }
}, 15000)
