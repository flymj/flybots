// Formulas in replies, typeset in a real browser (skipped without Chrome) under each page's own CSP: the desktop chat
// and the iOS page. No style may be refused and no font missing.
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { chromium, type Page } from "playwright-core"
import { mathCss } from "../scripts/math-assets.ts"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const root = join(import.meta.dir, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

const surfaces = [
  { name: "desktop chat", page: "src/renderer/index.html", module: "../src/renderer/components/Markdown.tsx", component: "Markdown" },
  { name: "iOS", page: "src/mobile/index.html", module: "../src/qca-ui/MobileAgentMarkdown.tsx", component: "MobileAgentMarkdown" },
]

async function withPage(surface: typeof surfaces[number], scenario: (page: Page, show: (text: string) => Promise<void>) => Promise<void>): Promise<void> {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "math-test-app", setup(build) {
      build.onLoad({ filter: /math-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import "katex/contrib/copy-tex"
        import { flushSync } from "react-dom"
        import { createRoot } from "react-dom/client"
        import { ${surface.component} as Reply } from "${surface.module}"
        window.refused = []
        document.addEventListener("securitypolicyviolation", (event) => window.refused.push(event.violatedDirective + " " + event.blockedURI))
        const root = createRoot(document.getElementById("root"))
        window.show = (text) => flushSync(() => root.render(<Reply text={text} />))
      ` }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 500, height: 700 } })
    await page.route("http://localhost/**", (route) => {
      const path = new URL(route.request().url()).pathname.slice(1)
      if (path === "app.js") return route.fulfill({ contentType: "text/javascript", body: script })
      if (path === "math.css") return route.fulfill({ contentType: "text/css", body: mathCss() })
      if (path.startsWith("fonts/KaTeX")) return route.fulfill({ contentType: "font/woff2", body: readFileSync(join(root, "node_modules/katex/dist", path)) })
      if (path === "") return route.fulfill({ contentType: "text/html", body: read(surface.page) })
      return route.fulfill({ contentType: "text/css", body: "" })
    })
    await page.goto("http://localhost/")
    await page.waitForFunction(() => "show" in window)
    await scenario(page, (text) => page.evaluate((value) => (window as any).show(value), text))
  } finally {
    await browser.close()
  }
}

for (const surface of surfaces) {
  browserTest(`${surface.name}: formulas are typeset under the page's own CSP, with KaTeX's fonts`, async () => {
    await withPage(surface, async (page, show) => {
      await show("质能方程 \\(E = mc^2\\)，其中 $c$ 是光速：\n\n$$\n\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$")
      expect(await page.locator(".math .katex").count()).toBe(3)
      expect(await page.locator(".math-unread").count()).toBe(0)
      // KaTeX places everything with inline styles; a page that refused them would draw the fraction in one line.
      expect(await page.locator(".katex-html [style]").count()).toBeGreaterThan(5)
      const [top, bottom] = await page.evaluate(() => {
        const parts = [...document.querySelectorAll(".mfrac .mord")].map((part) => part.getBoundingClientRect())
        return [Math.min(...parts.map((part) => part.top)), Math.max(...parts.map((part) => part.bottom))]
      })
      expect(bottom! - top!).toBeGreaterThan(25)
      const fonts = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].map((font) => `${font.family} ${font.status}`) })
      expect(fonts).toContain("KaTeX_Main loaded")
      expect(fonts.filter((font) => font.endsWith("error"))).toEqual([])
      expect(await page.evaluate(() => (window as any).refused)).toEqual([])
    })
  }, 30_000)
}

browserTest("formulas KaTeX refuses as written are repaired; one it cannot read keeps its source", async () => {
  await withPage(surfaces[0]!, async (page, show) => {
    for (const tex of [
      "a &= b \\\\ c &= d", "\\begin{align}a&=b\\\\c&=d\\end{align}", "\\begin{eqnarray}a&=&b\\\\c&=&d\\end{eqnarray}", "\\begin{multline}a\\\\b\\end{multline}",
      "x = 1 \\tag{1}", "x \\label{eq:1}", "\\text{准确率 50%} = \\text{top_k}", "增长率 = 50%", "\\mathbbm{1}[x>0]", "由 \\eqref{eq:1}", "a, \\hdots, b",
      "\\E[\\norm{x}]", "\\dv{x}{y} + \\pdv{f}{x}", "\\ce{2H2 + O2 -> 2H2O}", "\u200bx^2",
    ]) {
      await show(`行内 \\(${tex}\\)\n\n\\[\n${tex}\n\\]\n`)
      expect({ tex, typeset: await page.locator(".math .katex").count(), unread: await page.locator(".math-unread").count() }).toEqual({ tex, typeset: tex.includes("=") || /[\\^_]/u.test(tex) ? 2 : 1, unread: 0 })
    }
    await show("$\\frac{1}{$ 与 $x^2$")
    expect(await page.locator(".math-unread").innerText()).toBe("$\\frac{1}{$")
    expect(await page.locator(".katex").count()).toBe(1)
    expect(await page.evaluate(() => (window as any).refused)).toEqual([])
  })
}, 30_000)

browserTest("a streaming reply keeps the formulas it has built, and a copied formula is its LaTeX", async () => {
  await withPage(surfaces[0]!, async (page, show) => {
    await show("$x^2$ 和")
    await page.evaluate(() => { (window as any).first = document.querySelector(".katex") })
    await show("$x^2$ 和 $x^2$，以及 $$y")
    expect(await page.evaluate(() => (window as any).first === document.querySelector(".katex"))).toBe(true)
    expect(await page.locator(".katex").count()).toBe(2)
    const copied = await page.evaluate(() => {
      getSelection()!.selectAllChildren(document.querySelector(".markdown")!)
      const data = new DataTransfer()
      document.querySelector(".markdown")!.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }))
      return data.getData("text/plain")
    })
    expect(copied.trim()).toBe("$x^2$ 和 $x^2$，以及 $$y")
  })
}, 30_000)
