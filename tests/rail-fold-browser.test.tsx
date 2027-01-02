// What pressing does, in a real browser (skipped without Chrome): folding a rail section and keeping it folded, the "?" of the free-conversation control,
// AgentActions positioning & drag/click handling (including legacy Chromium without Popover API), strict viewport height lock & sidebar budgeting, and sticky drawer headers.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withBundledPage(entrySource: string, scenario: (page: import("playwright-core").Page) => Promise<void>, options?: { legacyNoPopover?: boolean; viewport?: { width: number; height: number } }) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "rail-fold-test-app", setup(build) {
      build.onLoad({ filter: /rail-fold-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
    } }],
  })
  const output = result.outputs[0]
  if (output === undefined) throw new Error("Could not bundle the rail test page")
  const script = await output.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage(options?.viewport ? { viewport: options.viewport } : {})
    if (options?.legacyNoPopover) await page.addInitScript(() => {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { value: undefined })
      const supports = CSS.supports.bind(CSS)
      CSS.supports = ((...args: Parameters<typeof CSS.supports>) => args[0] === "position-area" ? false : supports(...args)) as typeof CSS.supports
    })
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><style>${["styles.css", "navigation.css"].map((file) => readFileSync(new URL(`../src/renderer/${file}`, import.meta.url), "utf8")).join("\n")}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>` }))
    await page.goto("http://localhost/")
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const basicRailSource = `
  import { createRoot } from "react-dom/client"
  import { BotRail } from "../src/renderer/components/BotRail.tsx"
  import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
  import { GroupFlowControl } from "../src/renderer/components/GroupFloor.tsx"
  const noop = () => undefined
  const agent = { ref: "o/a1", ownerAccountId: "o", agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" }
  const second = { ref: "o/a2", ownerAccountId: "o", agentId: "a2", name: "Reviewer", enabled: true, owned: true, callable: true, kind: "local" }
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true } }
  const place = { homeBotId: "voxloom", homeName: "这台电脑", viaHome: true, away: false, reason: null, since: null, legacy: false }
  const row = { groupId: "G0000000000000000000000001", botId: "voxloom", place, name: "Crew", routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 2 }
  const members = [
    { kind: "you", name: "You", handle: "You", role: "admin", via: [], own: false },
    { kind: "agent", agent: { ownerAccountId: "o", agentId: "a1" }, name: "Builder", handle: "Builder", role: "member" },
  ]
  const detail = { groupId: row.groupId, botId: "voxloom", place, name: "Crew", routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0,
    chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: true, floor: "quiet", waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], people: { multiPerson: false, myRole: "admin", closed: null } }
  window.routings = []
  createRoot(document.getElementById("root")).render(<>
    <BotRail bots={[bot]} selectedBotId="voxloom" groups={{ voxloom: { agents: [agent, second], error: null } }} selectedRef={null} status={null}
      onSelectBot={noop} onReadGroup={async () => { window.reads = (window.reads ?? 0) + 1 }} onSelect={noop} onExport={noop} onPublish={noop} sharing={null} onImport={noop} onNewAgent={noop} />
    <GroupRail bots={[bot]} list={{ status: "ok", rows: [row], error: null }} selectedGroupId={null} onSelect={noop} onNew={noop} />
    <GroupFlowControl detail={detail} onRouting={async (routing) => { window.routings.push(routing); return null }} />
  </>)
`

const browserTest = existsSync(executablePath) ? test : test.skip

for (const legacyNoPopover of [false, true]) browserTest(`an Agent's actions open anchored near the button, toggle closed, close with Escape or outside, and a drag does not open them${legacyNoPopover ? " without native popovers (CentOS 7 / legacy Chromium)" : ""}`, async () => {
  await withBundledPage(basicRailSource, async (page) => {
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor()
    const more = page.getByRole("button", { name: "Builder 的操作" })
    const menu = page.locator(".agent-actions")
    await more.click()
    await menu.waitFor({ state: "visible" })
    expect(await more.getAttribute("aria-expanded")).toBe("true")
    expect(await menu.getByRole("button", { name: "分享给别人…" }).isVisible()).toBe(true)

    // Verify the menu is actually anchored near the trigger button, never detached at (0, 4).
    const btnBox = await more.boundingBox()
    const menuBox = await menu.boundingBox()
    expect(btnBox).not.toBeNull()
    expect(menuBox).not.toBeNull()
    expect(Math.abs(menuBox!.y - (btnBox!.y + btnBox!.height + 4))).toBeLessThanOrEqual(4)
    expect(Math.abs((menuBox!.x + menuBox!.width) - (btnBox!.x + btnBox!.width))).toBeLessThanOrEqual(4)

    // Clicking the trigger button a second time toggles it closed cleanly.
    await more.click()
    await menu.waitFor({ state: "hidden" })
    expect(await more.getAttribute("aria-expanded")).toBe("false")

    // Re-open and close via Escape.
    await more.click()
    await menu.waitFor({ state: "visible" })
    await page.keyboard.press("Escape")
    await menu.waitFor({ state: "hidden" })

    // Re-open and close by clicking outside.
    await more.click()
    await menu.waitFor({ state: "visible" })
    await page.mouse.click(700, 650)
    await menu.waitFor({ state: "hidden" })

    // Dragging the handle reorders without opening the menu, and a subsequent click still opens it.
    const bounds = await more.boundingBox()
    if (!bounds) throw new Error("the Agent actions trigger has no bounds")
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 45, { steps: 4 })
    await page.mouse.up()
    expect(await more.getAttribute("aria-expanded")).toBe("false")
    expect(await menu.count()).toBe(0)
    await more.click()
    await menu.waitFor({ state: "visible" })
  }, { legacyNoPopover })
}, 20000)

browserTest("a rail section folds, shows its count and unread, keeps + working and stays folded after a reload", async () => {
  await withBundledPage(basicRailSource, async (page) => {
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor()
    const groups = page.getByRole("button", { name: /^群聊/u })
    await page.getByRole("button", { name: "Builder" }).first().waitFor()
    await groups.click()
    expect(await page.getByRole("button", { name: "Crew" }).count()).toBe(0)
    expect(await groups.getAttribute("aria-expanded")).toBe("false")
    await page.getByLabel("2 unread").waitFor()
    await page.getByRole("button", { name: "新建群聊" }).waitFor()
    expect(JSON.parse(await page.evaluate("localStorage.getItem('flybots.rail-collapsed')") as string)).toEqual({ groups: true })
    await page.getByRole("button", { name: "Agents", exact: true }).click()
    expect(JSON.parse(await page.evaluate("localStorage.getItem('flybots.rail-collapsed')") as string)).toEqual({ groups: true, agents: true })
    expect(await page.getByRole("button", { name: "Builder" }).count()).toBe(0)
    await page.getByRole("button", { name: "导入…" }).waitFor()
    await page.reload()
    await page.getByRole("button", { name: /^群聊/u }).waitFor()
    expect(await page.getByRole("button", { name: "Crew" }).count()).toBe(0)
    expect(await page.getByRole("button", { name: "Builder" }).count()).toBe(0)
    await page.getByRole("button", { name: "群聊", exact: false }).first().click()
    await page.getByRole("button", { name: "Crew" }).waitFor()
  })
}, 20000)

browserTest("the free-conversation help is hidden, opens with '?', closes with Escape or a second press, and opens once by itself on the first enabling", async () => {
  await withBundledPage(basicRailSource, async (page) => {
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor()
    const more = page.getByRole("button", { name: "自由聊天是什么" })
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    await more.click()
    await page.locator(".group-flow-help").waitFor()
    expect(await more.getAttribute("aria-expanded")).toBe("true")
    await page.keyboard.press("Escape")
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    await more.click()
    await more.click()
    expect(await page.locator(".group-flow-help").count()).toBe(0)
    // The first time "自由聊天" is turned on the help opens by itself; closed, it stays closed the next time.
    await page.getByRole("checkbox", { name: "自由聊天" }).click()
    await page.locator(".group-flow-help").waitFor()
    expect(await page.evaluate("window.routings.length")).toBe(1)
    await more.click()
    await page.getByRole("checkbox", { name: "自由聊天" }).click()
    await page.getByRole("checkbox", { name: "自由聊天" }).click()
    expect(await page.locator(".group-flow-help").count()).toBe(0)
  })
}, 20000)

const fullAppLayoutSource = `
  import { useState } from "react"
  import { createRoot } from "react-dom/client"
  import { BotRail } from "../src/renderer/components/BotRail.tsx"
  import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
  import { A2aInboxDrawer } from "../src/renderer/components/A2aInboxDrawer.tsx"
  import { PersonalMemoryDrawer } from "../src/renderer/components/PersonalMemoryDrawer.tsx"
  const noop = () => undefined
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true, bundles: true } }
  const place = { homeBotId: "voxloom", homeName: "这台电脑", viaHome: true, away: false, reason: null, since: null, legacy: false }
  const agents = Array.from({ length: 30 }, (_, i) => ({
    ref: "o/a" + (i + 1), ownerAccountId: "o", agentId: "a" + (i + 1), name: "Agent " + (i + 1),
    enabled: true, owned: true, callable: true, kind: "local",
  }))
  const groups = Array.from({ length: 10 }, (_, i) => ({
    groupId: "G" + String(i + 1).padStart(25, "0"), botId: "voxloom", place, name: "Group " + (i + 1),
    routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 3, lastActivityAt: 1, lastMessage: null, readSeq: 3, unread: 0,
  }))
  const inboxItems = Array.from({ length: 15 }, (_, i) => ({
    taskId: "task-" + String(i + 1).padStart(8, "0"),
    state: "completed",
    createdAt: 1700000000000 + i * 1000,
    updatedAt: 1700000000000 + i * 1000,
    callerLabel: "Caller " + (i + 1),
    requestChars: 120,
    answerChars: 240,
    requestExcerpt: "External request message #" + (i + 1) + " with enough content to make the drawer body scroll cleanly.",
    answerExcerpt: "Agent reply summary #" + (i + 1) + " with extra details so the drawer exceeds its max height.",
  }))
  const memoryItems = Array.from({ length: 15 }, (_, i) => ({
    candidateId: "mem-" + (i + 1),
    shortCode: "M" + (i + 1),
    tier: "confirmed",
    kind: "fact",
    use: "profile",
    content: "Long-term memory item #" + (i + 1) + " to verify the memory drawer header stays locked while scrolling.",
    revision: 1,
  }))
  function Harness() {
    const [drawer, setDrawer] = useState("inbox")
    return (
      <div className="app">
        <aside className="sidebar">
          <nav className="sidebar-menu" aria-label="工作区">
            <button type="button" className="row" aria-current="page">会话</button>
            <button type="button" className="row">联系人</button>
            <button type="button" className="row">待确认</button>
          </nav>
          <BotRail bots={[bot]} selectedBotId="voxloom" groups={{ voxloom: { agents, error: null } }} selectedRef="o/a1" status={null}
            onSelectBot={noop} onReadGroup={async () => {}} onSelect={noop} onExport={noop} onPublish={noop} onDelete={noop} sharing={null} onImport={noop} onNewAgent={noop} />
          <GroupRail bots={[bot]} list={{ status: "ok", rows: groups, error: null }} selectedGroupId={null} onSelect={noop} onNew={noop} />
          <div className="sidebar-menu sidebar-foot"><button type="button" className="row">设置</button></div>
        </aside>
        <main className="main">
          <div className="conversation-layout">
            <div className="conversation-chat">
              <header className="conversation-header">
                <span className="title">SLA大屎</span>
                <button type="button" className="header-cap-toggle" onClick={() => setDrawer(d => d === "inbox" ? "none" : "inbox")}>外部动态</button>
                <button type="button" className="header-cap-toggle" onClick={() => setDrawer(d => d === "memory" ? "none" : "memory")}>记忆</button>
                {drawer === "inbox" && <A2aInboxDrawer agentName="SLA大屎" onClose={() => setDrawer("none")} api={{
                  items: inboxItems, supported: true, unsupportedReason: null, loading: false, loadingMore: false, error: null,
                  nextCursor: null, fullByTaskId: {}, loadingTaskId: null, detailErrorByTaskId: {},
                  refresh: async () => {}, loadMore: async () => {}, loadFull: async () => {},
                }} />}
                {drawer === "memory" && <PersonalMemoryDrawer agentName="SLA大屎" onClose={() => setDrawer("none")} api={{
                  data: { supported: true, agent: memoryItems, person: [], outcomes: [] }, loading: false, error: null, adding: false, addError: null, busyId: null,
                  refresh: async () => {}, remember: async () => true, edit: async () => true, confirm: async () => true, forget: async () => true,
                }} />}
              </header>
              <div className="chat">
                {Array.from({ length: 30 }, (_, i) => <article className="turn" key={i}><div className="bubble user">Turn {i + 1}</div><div className="bubble agent">Reply {i + 1}</div></article>)}
              </div>
              <div className="composer"><div className="composer-row"><textarea rows={2} aria-label="Message" /><button type="button" className="primary">Send</button></div></div>
            </div>
          </div>
        </main>
        <footer className="status"><span className="dot" /><div className="status-body">Running</div></footer>
      </div>
    )
  }
  createRoot(document.getElementById("root")).render(<Harness />)
`

browserTest("dragging at the rail edge scrolls continuously and drops beyond the original viewport", async () => {
  await withBundledPage(fullAppLayoutSource, async page => {
    const list = page.locator(".rail-agents > .agents")
    const first = list.locator(".agent-line").first()
    const key = await first.getAttribute("data-agent-key")
    const handle = (await first.locator(".agent-more").boundingBox())!
    const box = (await list.boundingBox())!
    await page.mouse.move(handle.x + 10, handle.y + 10)
    await page.mouse.down()
    await page.mouse.move(handle.x + 10, box.y + box.height - 2)
    await page.waitForFunction(() => document.querySelector('.rail-agents > .agents')!.scrollTop > 100)
    await page.mouse.up()
    expect(await first.getAttribute("data-agent-key")).not.toBe(key)
    const moved = list.locator(`[data-agent-key=${JSON.stringify(key)}] .agent-more`)
    await moved.hover()
    await page.mouse.down()
    await page.mouse.move(handle.x + 10, box.y + 2)
    await page.waitForFunction(() => document.querySelector('.rail-agents > .agents')!.scrollTop === 0)
    await page.mouse.up()
    expect(await first.getAttribute("data-agent-key")).toBe(key)
    expect(await list.locator("[data-dragging]").count()).toBe(0)
  }, { viewport: { width: 800, height: 480 } })
})

browserTest("create and invite with filtered Agent selections across searches", async () => {
  await withBundledPage(`
    import { createRoot } from 'react-dom/client'
    import { useReducer } from 'react'
    import { NewGroupDialogView } from '../src/renderer/components/NewGroupDialog.tsx'
    import { newGroupDialog, newGroupReducer } from '../src/renderer/state/new-group.ts'
    function Form() {
      const [dialog, dispatch] = useReducer(newGroupReducer, newGroupDialog('voxloom'))
      const choices = ['Dev A','Dev B','Dev C','Ops'].map(name => ({key:name, name, target:{}, disabled:name==='Dev C'?'Unavailable':null}))
      return <NewGroupDialogView dialog={dialog} dispatch={dispatch} choices={choices} hosts={[]} agentsError={null}
        canInvite onCreate={invite => document.title = JSON.stringify([invite, dialog.picked])} />
    }
    createRoot(document.getElementById('root')).render(<Form />)
  `, async page => {
    await page.getByLabel('群名', { exact: true }).fill('Team')
    const search = page.getByPlaceholder('搜索 Agent')
    await search.fill('dev')
    await page.getByText('全选', { exact: true }).click()
    await search.fill('ops')
    await page.locator('.group-agent input').check()
    await page.getByText('建群并用邀请码邀请', { exact: true }).click()
    expect(JSON.parse(await page.title())).toEqual([true, ['Dev A','Dev B','Ops']])
    await page.getByText('清除', { exact: true }).click()
    await page.getByText('建群', { exact: true }).click()
    expect(JSON.parse(await page.title())).toEqual([null, ['Dev A','Dev B']])
  })
})

browserTest("fullscreen & compact layouts strictly lock viewport height, bound Agent list without crowding Groups or bottom menu, keep AgentActions unclipped, and lock drawer headers", async () => {
  await withBundledPage(fullAppLayoutSource, async (page) => {
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor()

    for (const vp of [{ width: 1440, height: 900 }, { width: 1512, height: 982 }, { width: 800, height: 480 }]) {
      await page.setViewportSize(vp)
      const metrics = await page.evaluate(() => {
        const rect = (sel: string) => {
          const el = document.querySelector(sel)
          if (!el) return null
          const b = el.getBoundingClientRect()
          return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height, sh: el.scrollHeight, ch: el.clientHeight }
        }
        return {
          innerH: window.innerHeight,
          docSH: document.documentElement.scrollHeight,
          sidebar: rect(".sidebar"),
          agentsRail: rect(".rail-agents"),
          agentsList: rect(".rail-agents > .agents"),
          groupsRail: rect(".rail-groups"),
          groupsList: rect(".rail-groups > .group-list"),
          foot: rect(".sidebar-foot"),
          status: rect(".status"),
        }
      })

      // 1. Strict viewport lock: zero vertical page overflow.
      expect(metrics.docSH).toBeLessThanOrEqual(metrics.innerH)
      // 2. Agents list has its own bounded height & internal scrollbar, and does not crowd out Groups.
      expect(metrics.agentsList!.sh).toBeGreaterThan(metrics.agentsList!.ch)
      expect(metrics.agentsRail!.h).toBeLessThanOrEqual(metrics.sidebar!.h * 0.51)
      expect(metrics.groupsRail!.h).toBeGreaterThan(80)
      expect(metrics.groupsList!.sh).toBeGreaterThan(metrics.groupsList!.ch)
      expect(metrics.groupsRail!.top).toBeGreaterThanOrEqual(metrics.agentsRail!.bottom - 1)
      // 3. Bottom navigation menu and status bar remain strictly inside the viewport and non-overlapping.
      expect(metrics.foot!.bottom).toBeLessThanOrEqual(metrics.sidebar!.bottom)
      expect(metrics.foot!.top).toBeGreaterThanOrEqual(metrics.groupsRail!.bottom - 1)
      expect(metrics.status!.bottom).toBeLessThanOrEqual(metrics.innerH + 1)
    }

    await page.setViewportSize({ width: 1440, height: 900 })

    // 4. "外部动态" drawer header stays strictly locked while the body scrolls, and Close works without scrolling back up.
    const inboxHead = page.locator(".a2a-inbox-drawer .memory-drawer-head")
    const inboxBody = page.locator(".a2a-inbox-drawer .memory-drawer-body")
    await inboxHead.waitFor({ state: "visible" })
    const headBefore = await inboxHead.boundingBox()
    const bodyScroll = await inboxBody.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return { top: el.scrollTop, sh: el.scrollHeight, ch: el.clientHeight }
    })
    expect(bodyScroll.sh).toBeGreaterThan(bodyScroll.ch)
    expect(bodyScroll.top).toBeGreaterThan(100)
    const headAfter = await inboxHead.boundingBox()
    expect(headAfter!.y).toBe(headBefore!.y)
    await inboxHead.getByRole("button", { name: "关闭" }).click()
    await expect(inboxHead.count()).resolves.toBe(0)

    // 5. Same locked header behavior for "长期记忆" drawer.
    await page.getByRole("button", { name: "记忆" }).click()
    const memHead = page.locator(".memory-drawer .memory-drawer-head")
    const memBody = page.locator(".memory-drawer .memory-drawer-body")
    await memHead.waitFor({ state: "visible" })
    const memHeadBefore = await memHead.boundingBox()
    await memBody.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const memHeadAfter = await memHead.boundingBox()
    expect(memHeadAfter!.y).toBe(memHeadBefore!.y)
    await memHead.getByRole("button", { name: "关闭" }).click()
    await expect(memHead.count()).resolves.toBe(0)

    // 6. AgentActions menu inside scrollable Agents list opens unclipped, ignores unrelated chat scrolling, and closes when Agents list scrolls.
    const agentMore = page.getByRole("button", { name: "Agent 1 的操作", exact: true })
    const actionMenu = page.locator(".agent-actions")
    await agentMore.click()
    await actionMenu.waitFor({ state: "visible" })
    await page.locator(".chat").evaluate((el) => { el.scrollTop = 300 })
    expect(await actionMenu.isVisible()).toBe(true)
    await page.locator(".rail-agents > .agents").evaluate((el) => { el.scrollTop = 120 })
    await actionMenu.waitFor({ state: "hidden" })

    // 7. The settings entry stays at the bottom of the locked sidebar.
    const foot = (await page.locator(".sidebar-foot").boundingBox())!
    const sidebar = (await page.locator(".sidebar").boundingBox())!
    expect(Math.abs(foot.y + foot.height - sidebar.y - sidebar.height)).toBeLessThanOrEqual(1)
  }, { viewport: { width: 1440, height: 900 } })
}, 25000)

browserTest("compact left sidebar reclaims Agents height when Groups is empty, and right sidebar shows compact header + TelemetryCard cleanly", async () => {
  const source = `
    import { createRoot } from "react-dom/client"
    import { BotRail } from "../src/renderer/components/BotRail.tsx"
    import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
    import { ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
    import { deriveTelemetryView } from "../src/renderer/state/run-metrics.ts"
    const noop = () => undefined
    const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true } }
    const agents = Array.from({ length: 18 }, (_, i) => ({
      ref: "o/a" + (i + 1), ownerAccountId: "o", agentId: "a" + (i + 1), name: "Agent " + (i + 1),
      enabled: true, owned: true, callable: true, kind: "local",
    }))
    const telemetry = deriveTelemetryView({
      supported: true,
      metrics: {
        status: "observed",
        calls: 12,
        latest: {
          inputTokens: 105600, outputTokens: 1230, contextTokens: 106830,
          cacheHitRatio: 0.984, cacheReadTokens: 103910, cacheDenominatorTokens: 105600, cacheMissTokens: 1690,
          modelMs: 14200, inputTokPerSec: 7436.6, outputTokPerSec: 86.6, at: 1700000000000,
        },
        totals: {
          inputTokens: 1120000, outputTokens: 9800, cacheReadTokens: 1055040, cacheDenominatorTokens: 1120000,
          cacheHitRatio: 0.942, modelMs: 120000, inputTokPerSec: 9333.3, outputTokPerSec: 81.7,
        },
      },
      modelLabel: "Qwen 4 Max",
      contextWindow: 256000,
      streaming: false,
      liveOutputTokPerSec: null,
    })
    createRoot(document.getElementById("root")).render(
      <div className="app">
        <aside className="sidebar">
          <div className="sidebar-browse">
            <div className="sidebar-top">
              <button type="button" className="quick-switch">搜索 <kbd>Ctrl K</kbd></button>
              <button type="button" className="sidebar-card-btn" aria-label="粘贴名片">+</button>
            </div>
            <nav className="sidebar-menu" aria-label="工作区">
              <button type="button" className="row" aria-current="page"><span className="sidebar-nav-label">会话</span></button>
              <button type="button" className="row"><span className="sidebar-nav-label">联系人</span></button>
              <button type="button" className="row"><span className="sidebar-nav-label">待确认</span></button>
            </nav>
            <BotRail bots={[bot]} selectedBotId="voxloom" groups={{ voxloom: { agents, error: null } }} selectedRef="o/a1" status={null}
              onSelectBot={noop} onReadGroup={async () => {}} onSelect={noop} onExport={noop} onPublish={noop} onDelete={noop} sharing={null} onImport={noop} onNewAgent={noop} />
            <GroupRail bots={[bot]} list={{ status: "ok", rows: [], error: null }} selectedGroupId={null} onSelect={noop} onNew={noop} />
            <div className="sidebar-menu sidebar-foot">
              <button type="button" className="row"><span className="sidebar-foot-label">账号登录</span></button>
              <button type="button" className="row qca-back"><span className="sidebar-foot-label">Qoder 云端</span></button>
              <button type="button" className="row"><span className="sidebar-foot-label">设置</span></button>
            </div>
          </div>
        </aside>
        <main className="main">
          <div className="conversation-layout">
            <div className="conversation-chat"><div className="chat" /></div>
            <ConversationSidebar
              agentName="flyclaw-ops"
              agentRef="o/a1"
              onClose={noop}
              newGroup={{ agentName: "flyclaw-ops", disabled: null, onOpen: noop }}
              onOpenSettings={noop}
              telemetry={telemetry}
              schedules={[]}
              schedulesSupported
              schedulesError={null}
              onQuickFill={noop}
            />
          </div>
        </main>
        <footer className="status"><span className="dot" /><div className="status-body">Running</div></footer>
      </div>
    )
  `
  await withBundledPage(source, async (page) => {
    await page.locator(".telemetry-card").waitFor({ state: "visible" })
    const metrics = await page.evaluate(() => {
      const rect = (sel: string) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const b = el.getBoundingClientRect()
        return { h: b.height, w: b.width, sw: el.scrollWidth, cw: el.clientWidth, top: b.top, bottom: b.bottom }
      }
      return {
        sidebar: rect(".sidebar"),
        agentsRail: rect(".rail-agents"),
        groupsRail: rect(".rail-groups"),
        rightPanel: rect(".conversation-sidebar"),
        rightHead: rect(".sidebar-head"),
        telemetry: rect(".telemetry-card"),
        inlineStyleCount: document.querySelectorAll("[style]").length,
      }
    })
    // Empty Groups must NOT cap Agents at 50%: Agents claims >62% of sidebar height.
    expect(metrics.agentsRail!.h / metrics.sidebar!.h).toBeGreaterThan(0.62)
    expect(metrics.groupsRail!.h).toBeLessThan(90)
    // Right panel header + TelemetryCard stay compact with zero horizontal overflow and zero inline styles.
    expect(metrics.rightHead!.h).toBeLessThanOrEqual(36)
    expect(metrics.telemetry!.h).toBeLessThanOrEqual(170)
    expect(metrics.rightPanel!.sw).toBeLessThanOrEqual(metrics.rightPanel!.cw + 1)
    expect(metrics.inlineStyleCount).toBe(0)
  }, { viewport: { width: 1440, height: 900 } })
}, 25000)
