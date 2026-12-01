// What pressing does, in a real browser (skipped without Chrome): folding a rail section and keeping it folded, the "?" of the free-conversation control.
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withPage(scenario: (page: import("playwright-core").Page) => Promise<void>) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "rail-fold-test-app", setup(build) {
      build.onLoad({ filter: /rail-fold-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { BotRail } from "../src/renderer/components/BotRail.tsx"
        import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
        import { GroupFlowControl } from "../src/renderer/components/GroupFloor.tsx"
        const noop = () => undefined
        const agent = { ref: "o/a1", ownerAccountId: "o", agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" }
        const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true } }
        const place = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
        const row = { groupId: "G0000000000000000000000001", botId: "voxloom", place, name: "Crew", routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 2 }
        const members = [
          { kind: "you", name: "You", handle: "You", role: "admin", via: [], own: false },
          { kind: "agent", agent: { ownerAccountId: "o", agentId: "a1" }, name: "Builder", handle: "Builder", role: "member" },
        ]
        const detail = { groupId: row.groupId, botId: "voxloom", place, name: "Crew", routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0,
          chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: true, floor: "quiet", waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], people: { multiPerson: false, myRole: "admin", closed: null } }
        window.routings = []
        createRoot(document.getElementById("root")).render(<>
          <BotRail bots={[bot]} selectedBotId="voxloom" groups={{ voxloom: { agents: [agent], error: null } }} selectedRef={null} status={null}
            onSelectBot={noop} onReadGroup={async () => { window.reads = (window.reads ?? 0) + 1 }} onSelect={noop} onExport={noop} onPublish={noop} sharing={null} onImport={noop} onNewAgent={noop} />
          <GroupRail bots={[bot]} list={{ status: "ok", rows: [row], error: null }} selectedGroupId={null} onSelect={noop} onNew={noop} />
          <GroupFlowControl detail={detail} onRouting={async (routing) => { window.routings.push(routing); return null }} />
        </>)
      ` }))
    } }],
  })
  const output = result.outputs[0]
  if (output === undefined) throw new Error("Could not bundle the rail test page")
  const script = await output.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor()
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const browserTest = existsSync(executablePath) ? test : test.skip

browserTest("a rail section folds, shows its count and unread, keeps + working and stays folded after a reload", async () => {
  await withPage(async (page) => {
    const groups = page.getByRole("button", { name: /^Groups/u })
    await page.getByRole("button", { name: "Builder" }).first().waitFor()
    await groups.click()
    expect(await page.getByRole("button", { name: "Crew" }).count()).toBe(0)
    expect(await groups.getAttribute("aria-expanded")).toBe("false")
    await page.getByLabel("2 unread").waitFor()
    await page.getByRole("button", { name: "New group" }).waitFor()
    expect(JSON.parse(await page.evaluate("localStorage.getItem('flybots.rail-collapsed')") as string)).toEqual({ groups: true })
    await page.getByRole("button", { name: "Agents", exact: true }).click()
    expect(JSON.parse(await page.evaluate("localStorage.getItem('flybots.rail-collapsed')") as string)).toEqual({ groups: true, agents: true })
    expect(await page.getByRole("button", { name: "Builder" }).count()).toBe(0)
    await page.getByRole("button", { name: "Import Agent…" }).waitFor()
    await page.reload()
    await page.getByRole("button", { name: /^Groups/u }).waitFor()
    expect(await page.getByRole("button", { name: "Crew" }).count()).toBe(0)
    expect(await page.getByRole("button", { name: "Builder" }).count()).toBe(0)
    await page.getByRole("button", { name: "Groups", exact: false }).first().click()
    await page.getByRole("button", { name: "Crew" }).waitFor()
  })
}, 20000)

browserTest("the free-conversation help is hidden, opens with '?', closes with Escape or a second press, and opens once by itself on the first enabling", async () => {
  await withPage(async (page) => {
    const more = page.getByRole("button", { name: "About free conversation" })
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    await more.click()
    await page.locator(".group-flow-help").waitFor()
    expect(await more.getAttribute("aria-expanded")).toBe("true")
    await page.keyboard.press("Escape")
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    await more.click()
    await more.click()
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    // The first time "Free conversation" is turned on the help opens by itself; closed, it stays closed the next time.
    await page.getByRole("checkbox", { name: "Free conversation" }).click()
    await page.locator(".group-flow-help").waitFor()
    expect(await page.evaluate("window.routings.length")).toBe(1)
    await more.click()
    await page.getByRole("checkbox", { name: "Free conversation" }).click()
    await page.getByRole("checkbox", { name: "Free conversation" }).click()
    expect(await page.locator(".group-flow-help").count()).toBe(0)
  })
}, 20000)
