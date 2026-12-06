// The composer's draft belongs to its conversation: switching to another Agent and back must show what was typed there again,
// and no conversation may ever see another's draft.
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withComposer(scenario: (page: import("playwright-core").Page) => Promise<void>) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "composer-test-app", setup(build) {
      // The same wiring App uses: the composer is keyed per conversation and its draft is kept per key.
      build.onLoad({ filter: /composer-draft\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { useCallback, useRef, useState } from "react"
        import { Composer } from "../src/renderer/components/Composer.tsx"
        const drafts = new Map()
        let setConversation
        function Harness() {
          const [conversation, setState] = useState("a1")
          setConversation = setState
          const key = JSON.stringify(["b1", conversation, "agent." + conversation])
          const onDraft = useCallback((value) => { drafts.set(key, value) }, [key])
          return <Composer key={key} draft={drafts.get(key) ?? ""} onDraft={onDraft} gate={{ enabled: true, reason: null, canCancel: false }}
            agentName={conversation} onSend={async () => true} onCancel={() => {}} notice={null} />
        }
        createRoot(document.getElementById("root")).render(<Harness />)
        window.switchTo = (conversation) => setConversation(conversation)
      ` }))
    } }],
  })
  const output = result.outputs[0]
  if (output === undefined) throw new Error("Could not bundle the composer test page")
  const script = await output.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.getByRole("textbox", { name: "Message" }).waitFor()
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const browserTest = existsSync(executablePath) ? test : test.skip

browserTest("a draft survives switching to another Agent and back, and never leaks into the other one", async () => {
  await withComposer(async (page) => {
    await page.getByRole("textbox", { name: "Message" }).fill("draft for Alice")
    await page.evaluate("window.switchTo('a2')")
    await page.getByPlaceholder("Message a2").waitFor()
    expect(await page.getByRole("textbox", { name: "Message" }).inputValue()).toBe("")

    await page.getByRole("textbox", { name: "Message" }).fill("draft for Bob")
    await page.evaluate("window.switchTo('a1')")
    await page.getByPlaceholder("Message a1").waitFor()
    expect(await page.getByRole("textbox", { name: "Message" }).inputValue()).toBe("draft for Alice")

    await page.evaluate("window.switchTo('a2')")
    await page.getByPlaceholder("Message a2").waitFor()
    expect(await page.getByRole("textbox", { name: "Message" }).inputValue()).toBe("draft for Bob")
  })
}, 15000)

browserTest("sending a message clears only that conversation's draft", async () => {
  await withComposer(async (page) => {
    await page.getByRole("textbox", { name: "Message" }).fill("ask Alice")
    await page.evaluate("window.switchTo('a2')")
    await page.getByPlaceholder("Message a2").waitFor()
    await page.getByRole("textbox", { name: "Message" }).fill("ask Bob")
    await page.getByRole("button", { name: "Send" }).click()
    await page.evaluate("window.switchTo('a1')")
    await page.getByPlaceholder("Message a1").waitFor()
    expect(await page.getByRole("textbox", { name: "Message" }).inputValue()).toBe("ask Alice")
  })
}, 15000)
