import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

test("inline SVG appears once and both entry points open a zoomable preview", async () => {
  const result = await Bun.build({ entrypoints: [import.meta.path], plugins: [{ name: "artifact-preview", setup(build) {
    build.onLoad({ filter: /artifact-preview\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
      import { createRoot } from "react-dom/client"
      import { useState } from "react"
      import { Markdown } from "../src/renderer/components/Markdown.tsx"
      import { TurnArtifacts } from "../src/renderer/components/Chat.tsx"
      import { Lightbox } from "../src/renderer/components/Attachments.tsx"
      const svg = { kind: "svg", handle: "abc", name: "flow.svg", revisionId: "rev", sizeBytes: 1234, typeWords: "SVG", mediaType: "image/svg+xml" }
      function App() {
        const [picture, view] = useState(null)
        return <>
          <Markdown text="![Flow](artifact:rev)" artifacts={[svg]} onViewArtifact={item => view({...item, size: item.sizeBytes})} />
          <TurnArtifacts artifacts={[svg]} fileActions={{busy: new Set(), view}} />
          {picture && <Lightbox picture={picture} onClose={() => view(null)} />}
        </>
      }
      createRoot(document.body).render(<App />)
    ` }))
  } }] })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    page.setDefaultTimeout(2000)
    await page.addStyleTag({ path: "src/renderer/styles.css" })
    await page.addScriptTag({ type: "module", content: await result.outputs[0]!.text() })
    const inline = page.locator(".markdown img")
    await inline.waitFor({ state: "attached" })
    // Chrome outside Electron has no blob protocol. Stand in for the decoded PNG.
    const load = async (img: HTMLImageElement) => {
      const canvas = document.createElement("canvas")
      canvas.width = 1600
      canvas.height = 1200
      img.src = canvas.toDataURL()
      await img.decode()
    }
    await inline.evaluate(load)
    await inline.click()
    await page.getByRole("dialog").waitFor()
    expect({ duplicateImages: await page.locator(".turn-artifacts img").count(), zoomButtons: await page.getByRole("button", { name: /Zoom (in|out)/ }).count() }).toEqual({ duplicateImages: 0, zoomButtons: 2 })
    const image = page.locator(".lightbox-picture")
    await image.evaluate(load)
    const width = () => image.evaluate(el => el.getBoundingClientRect().width)
    const fit = await width()
    expect(fit).toBeLessThanOrEqual(800)
    await page.getByRole("button", { name: "Zoom in" }).click()
    expect(await width()).toBeGreaterThan(fit)
    expect(await image.evaluate(el => el.parentElement!.scrollWidth > el.parentElement!.clientWidth)).toBe(true)
    await page.getByRole("button", { name: "Zoom out" }).click()
    expect(await width()).toBeCloseTo(fit, 0)
    await page.keyboard.press("Escape")
    await page.locator(".file-chip", { hasText: "flow.svg" }).getByRole("button", { name: /^Open flow\.svg/u }).click()
    await page.getByRole("dialog", { name: "flow.svg" }).waitFor()
  } finally {
    await browser.close()
  }
}, 15000)
