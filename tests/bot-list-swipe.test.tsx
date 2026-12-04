import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium, type Page } from "playwright-core"
import { renderToStaticMarkup } from "react-dom/server"
import { BotList, SWIPE_REACH, SWIPE_THRESHOLD, swipeRestOffset } from "../src/qca-ui/BotList.tsx"
import { workspaceInitial, type WorkspaceBotRow } from "../src/qca-ui/useQcaWorkspace.ts"
import type { QcaBot } from "../src/qca-ui/model.ts"
import type { A2aBot } from "../src/qca-ui/a2a-model.ts"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip

const qcaBot: QcaBot = { id: "bot-cloud", region: "cn", templateId: "tmpl_a", identityId: "idn_a", name: "Cloud bot", description: "", accent: "#3b6fb6" }
const peerBot: QcaBot = { id: "a2a-peer", region: "cn", templateId: "", identityId: "", name: "Peer", description: "", accent: "#2e7d4f" }
const peer: A2aBot = { id: "a2a-peer", kind: "a2a", name: "Peer", host: "peer.example", agentUrl: "https://peer.example/a2a", description: "", streaming: false, state: "ready" }
const rows: WorkspaceBotRow[] = [{ bot: qcaBot }, { bot: peerBot, a2a: peer }]
const noop = () => {}
const listProps = { state: workspaceInitial(390), rows, onSelect: noop, onSearch: noop, onNewBot: noop, onAccount: noop, onRetry: noop }

test("a released swipe rests open past the threshold in either direction, and shut otherwise", () => {
  expect(swipeRestOffset(0)).toBe(0)
  expect(swipeRestOffset(SWIPE_THRESHOLD - 1)).toBe(0)
  expect(swipeRestOffset(-(SWIPE_THRESHOLD - 1))).toBe(0)
  expect(swipeRestOffset(SWIPE_THRESHOLD)).toBe(SWIPE_REACH)
  expect(swipeRestOffset(-SWIPE_THRESHOLD)).toBe(-SWIPE_REACH)
  expect(swipeRestOffset(SWIPE_REACH)).toBe(SWIPE_REACH)
  expect(swipeRestOffset(-SWIPE_REACH)).toBe(-SWIPE_REACH)
})

test("only imported A2A rows carry the swipe-delete wrapper, and only when the platform can remove them", () => {
  const withDelete = renderToStaticMarkup(<BotList {...listProps} onDeleteA2a={noop} />)
  expect(withDelete).toContain('data-swipe-row="a2a-peer"')
  expect(withDelete).not.toContain('data-swipe-row="bot-cloud"')
  const withoutDelete = renderToStaticMarkup(<BotList {...listProps} />)
  expect(withoutDelete).not.toContain("bot-row-swipe")
  // Closed rows show no Delete action until swiped.
  expect(withDelete).not.toContain("bot-row-delete")
})

async function inBrowser(scenario: (page: Page) => Promise<void>) {
  const css = readFileSync(new URL("../src/qca-ui/qca.css", import.meta.url), "utf8")
  const bundle = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "bot-list-swipe-test-app", setup(build) {
      build.onLoad({ filter: /bot-list-swipe\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { BotList } from "../src/qca-ui/BotList.tsx"
        import { workspaceInitial } from "../src/qca-ui/useQcaWorkspace.ts"
        const qcaBot = { id: "bot-cloud", region: "cn", templateId: "tmpl_a", identityId: "idn_a", name: "Cloud bot", description: "", accent: "#3b6fb6" }
        const peerBot = { id: "a2a-peer", region: "cn", templateId: "", identityId: "", name: "Peer", description: "", accent: "#2e7d4f" }
        const peer = { id: "a2a-peer", kind: "a2a", name: "Peer", host: "peer.example", agentUrl: "https://peer.example/a2a", description: "", streaming: false, state: "ready" }
        window.calls = []
        const noop = () => {}
        createRoot(document.getElementById("root")).render(
          <BotList state={workspaceInitial(390)} rows={[{ bot: qcaBot }, { bot: peerBot, a2a: peer }]}
            onSelect={id => window.calls.push(["select", id])}
            onSearch={noop} onNewBot={noop} onAccount={noop} onRetry={noop}
            onDeleteA2a={id => window.calls.push(["delete", id])} />
        )
      ` }))
    } }],
  })
  const script = await bundle.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } })
    await page.route("http://localhost/**", route => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div><script type="module" src="/app.js"></script>` }))
    await page.goto("http://localhost/")
    await page.waitForSelector('[data-swipe-row="a2a-peer"]')
    await scenario(page)
  } finally { await browser.close() }
}

async function dragRow(page: Page, selector: string, dx: number) {
  const box = await page.locator(selector).boundingBox()
  if (box === null) throw new Error(`no box for ${selector}`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 8 })
  await page.mouse.up()
}

browserTest("swiping an A2A row reveals Delete; two taps remove it; a QCA row cannot be swiped", () => inBrowser(async page => {
  // Swipe right: the row slides right, Delete appears on the left.
  await dragRow(page, '[data-swipe-row="a2a-peer"] .bot-row', 80)
  const action = page.locator(".bot-row-delete")
  expect(await action.textContent()).toBe("Delete")
  expect(await action.getAttribute("data-side")).toBe("left")
  // The drag must not select the bot.
  expect(await page.evaluate(() => window.calls)).toEqual([])
  // First tap arms, second tap deletes through the same path as the inspector.
  await action.click()
  expect(await action.textContent()).toBe("Confirm?")
  expect(await page.evaluate(() => window.calls)).toEqual([])
  await action.click()
  expect(await page.evaluate(() => window.calls)).toEqual([["delete", "a2a-peer"]])

  // Swipe left works too, revealing Delete on the right.
  await dragRow(page, '[data-swipe-row="a2a-peer"] .bot-row', -80)
  expect(await action.getAttribute("data-side")).toBe("right")
  // A touch outside the open row closes it and selects normally.
  await page.locator(".bot-row").first().click()
  expect(await page.locator(".bot-row-delete").count()).toBe(0)
  expect(await page.evaluate(() => window.calls)).toEqual([["delete", "a2a-peer"], ["select", "bot-cloud"]])

  // A short drag below the threshold snaps shut without revealing Delete.
  await dragRow(page, '[data-swipe-row="a2a-peer"] .bot-row', 30)
  expect(await page.locator(".bot-row-delete").count()).toBe(0)

  // The QCA row has no swipe wrapper at all.
  expect(await page.locator('[data-swipe-row="bot-cloud"]').count()).toBe(0)
}), 30_000)