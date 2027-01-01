// Verifies Hub PM mobile chat never double-sends from touch+click races and never
// keeps duplicate user bubbles when a refresh returns a server-generated message ID.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium, type Page } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const css = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8")

async function withPage(entrySource: string, scenario: (page: Page) => Promise<void>): Promise<void> {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{
      name: "pm-hub-browser-test-app",
      setup(build) {
        build.onLoad({ filter: /pm-hub-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
      },
    }],
  })
  const script = await result.outputs[0]!.text()
  const styles = css("../src/qca-ui/qca.css")
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 844 } })
    page.setDefaultTimeout(3000)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>` }))
    await page.goto("http://localhost/")
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const entry = `
  import { createRoot } from "react-dom/client"
  import { PmConversation } from "../src/qca-ui/pm-chat.tsx"

  const contact = { id: "hub:pm_mac::agent_1", name: "Mac Agent", hostname: "office-m5-pro", fingerprint: "pm_mac::agent_1", state: "active", status: "office-m5-pro · P2P", online: true }
  const calls = []
  let pushListener = null
  let resolvePendingSend = null

  window.fx = {
    calls,
    pushSnapshot(messages, state = "WORKING") {
      pushListener?.({
        contacts: [contact],
        conversation: {
          contactId: contact.id,
          threads: [{ id: contact.id, state, messages, cancelling: false }],
        },
      })
    },
    finishPendingSend() {
      const done = resolvePendingSend
      resolvePendingSend = null
      done?.()
    },
  }

  const gateway = {
    async pmChat(input) {
      calls.push(input)
      if (input.op === "send") {
        await new Promise(resolve => { resolvePendingSend = resolve })
        // Simulate server history already rewriting the message to a server-generated ID.
        return {
          contacts: [contact],
          conversation: {
            contactId: contact.id,
            threads: [{
              id: contact.id,
              state: "WORKING",
              cancelling: false,
              messages: [{ id: "run_server_1:u", role: "ROLE_USER", text: input.text }],
            }],
          },
        }
      }
      return {
        contacts: [contact],
        conversation: {
          contactId: contact.id,
          threads: [{ id: contact.id, state: "COMPLETED", cancelling: false, messages: [] }],
        },
      }
    },
    onPmChatUpdate(_contactId, listener) {
      pushListener = listener
      return () => { pushListener = null }
    },
  }

  createRoot(document.getElementById("root")).render(
    <div className="qca" data-layout="phone" style={{ height: "100vh" }}>
      <PmConversation gateway={gateway} contactId={contact.id} name="Mac Agent" onBack={() => {}} />
    </div>
  )
`

browserTest("touch pointerdown followed by synthetic detail=0 click sends once and clears optimistic bubble on server-ID snapshot", async () => {
  await withPage(entry, async (page) => {
    const input = page.getByLabel("Message")
    await input.waitFor()
    await input.fill("你好电脑")

    const sendBtn = page.getByRole("button", { name: "Send" })
    await page.locator("button.send-btn:not([disabled])").waitFor()

    // Dispatch touch pointerdown immediately followed by synthetic click (detail: 0)
    // in the same turn, before React re-renders the disabled state.
    await sendBtn.evaluate((el) => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerType: "touch" }))
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }))
    })

    // Only ONE send call should ever leave the UI.
    const sends = await page.evaluate(() => (window as any).fx.calls.filter((c: { op: string }) => c.op === "send"))
    expect(sends).toHaveLength(1)

    // Native send resolves with a server-rewritten message ID (`run_server_1:u`).
    await page.evaluate(() => (window as any).fx.finishPendingSend())
    await page.waitForTimeout(50)

    // Still only ONE send call even after sendChain drains.
    const sendsAfter = await page.evaluate(() => (window as any).fx.calls.filter((c: { op: string }) => c.op === "send"))
    expect(sendsAfter).toHaveLength(1)

    // Exactly ONE user bubble must be visible — no stuck optimistic duplicate.
    expect(await page.locator(".bubble-user").count()).toBe(1)
    expect(await page.locator(".bubble-user").first().textContent()).toBe("你好电脑")
    // Header badge identifies the source computer.
    expect(await page.locator(".chat-head .bot-kind").first().textContent()).toBe("office-m5-pro")
  })
})

const desktopRailEntry = `
  import { createRoot } from "react-dom/client"
  import { BotRail } from "../src/renderer/components/BotRail.tsx"
  import { pmBot } from "../src/qca-ui/pm-chat-model.ts"
  import { peerKind } from "../src/qca-ui/a2a-model.ts"

  window.mobileKinds = [
    peerKind(pmBot({ id: "hub:pm_a::flyclaw", name: "flyclaw", hostname: "office-m5-pro", fingerprint: "pm_a::flyclaw", state: "active", status: "office-m5-pro · P2P", online: true })),
    peerKind(pmBot({ id: "pm_legacy", name: "legacy", fingerprint: "fp", state: "active", status: "Ready" })),
  ]

  createRoot(document.getElementById("root")).render(
    <aside className="sidebar">
      <BotRail
        bots={[]}
        selectedBotId={null}
        groups={{}}
        selectedRef={null}
        status={null}
        linked={{
          contacts: [
            { id: "hub:pm_a::flyclaw", direction: "out", state: "active", name: "flyclaw", fingerprint: "pm_a::flyclaw", hostname: "office-m5-pro" },
            { id: "hub:pm_b::flyclaw", direction: "out", state: "active", name: "flyclaw", fingerprint: "pm_b::flyclaw", hostname: "home-studio" },
          ],
          selected: null,
          open: () => {},
          hasDraft: () => false,
        }}
        onSelectBot={() => {}}
        onReadGroup={async () => {}}
        onSelect={() => {}}
        onExport={() => {}}
        onPublish={() => {}}
        sharing={null}
        onImport={() => {}}
        onNewAgent={() => {}}
      />
    </aside>
  )
`

browserTest("desktop BotRail and mobile peerKind display the source computer label on shared hub agents", async () => {
  await withPage(desktopRailEntry, async (page) => {
    await page.locator(".agent-server").first().waitFor()
    const labels = await page.locator(".agent-server").allTextContents()
    expect(labels).toEqual(["office-m5-pro", "home-studio"])
    const mobileKinds = await page.evaluate(() => (window as any).mobileKinds)
    expect(mobileKinds).toEqual(["office-m5-pro", "A2A"])
  })
})
