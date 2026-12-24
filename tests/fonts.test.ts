// The built-in fonts: every file fonts.css names exists in vendor/fonts with the pinned digest, every desktop page loads fonts.css and
// allows only its own fonts, and the mobile page loads only the ones formulas need.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { mathCss } from "../scripts/math-assets.ts"

const root = join(import.meta.dir, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

const PINNED: Record<string, string> = {
  "AlibabaPuHuiTi-3-55-Regular.woff2": "1cb8418d80b01ec08cb6f2d64b6244aaaf1bb80dc35491b66ddba16c5e24f444",
  "AlibabaPuHuiTi-3-75-SemiBold.woff2": "75e2ba042e1c8ad8cf3dd5bf26f25984ffeca6c4ebb86977c8f8e1abeeb2652f",
  "inter-latin-ext-wght-normal.woff2": "34b9c504cab7a73e37b746343a449132e56cf7b5481af2cb81dc74dcff25c956",
  "inter-latin-wght-normal.woff2": "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62",
  "jetbrains-mono-latin-ext-wght-normal.woff2": "79bfdab9ba467e26eea4122e6f2567e188dd8a09a8c730d501fc487c4ab99c6e",
  "jetbrains-mono-latin-wght-normal.woff2": "18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e",
}

describe("built-in fonts", () => {
  test("vendor/fonts holds exactly the pinned files, and fonts.css names exactly those", () => {
    const files = readdirSync(join(root, "vendor/fonts")).filter((file) => file.endsWith(".woff2")).sort()
    expect(files).toEqual(Object.keys(PINNED).sort())
    for (const file of files) expect(createHash("sha256").update(readFileSync(join(root, "vendor/fonts", file))).digest("hex")).toBe(PINNED[file]!)
    const named = [...read("src/renderer/fonts.css").matchAll(/url\("fonts\/([^"]+)"\)/gu)].map((match) => match[1]!).sort()
    expect(named).toEqual(files)
    expect(read("src/renderer/fonts.css")).not.toMatch(/url\("(?!fonts\/)/u) // nothing from the network or another folder
  })

  test("each licence travels with its files", () => {
    const notice = read("vendor/fonts/NOTICE.md")
    for (const file of Object.keys(PINNED)) expect(notice).toContain(file)
    expect(read("vendor/fonts/LICENSE-Inter.txt")).toContain("SIL Open Font License")
    expect(read("vendor/fonts/LICENSE-JetBrainsMono.txt")).toContain("SIL Open Font License")
  })

  test("every desktop page loads fonts.css under font-src 'self'; the mobile page keeps the system fonts", () => {
    for (const page of ["src/renderer/index.html", "src/renderer/quick/index.html", "src/renderer/secure/index.html", "src/renderer/qca.html"]) {
      const html = read(page)
      expect(html).toContain('<link rel="stylesheet" href="fonts.css">')
      expect(html).toContain("font-src 'self'")
    }
    const mobile = read("src/mobile/index.html")
    expect(mobile).toContain("font-src 'self'") // for the formulas alone
    expect(mobile).not.toContain("fonts.css")
  })

  test("every page that draws replies loads math.css, whose fonts are KaTeX's own files", () => {
    for (const page of ["src/renderer/index.html", "src/renderer/qca.html", "src/mobile/index.html"]) expect(read(page)).toContain('<link rel="stylesheet" href="math.css">')
    const urls = [...mathCss().matchAll(/url\(([^)]*)\)/gu)].map((match) => match[1]!)
    expect(urls.length).toBeGreaterThan(10)
    for (const url of urls) {
      expect(url).toMatch(/^fonts\/KaTeX_[\w-]+\.woff2$/u)
      expect(existsSync(join(root, "node_modules/katex/dist", url))).toBe(true)
    }
  })

  test("the font variables put the built-in families first and keep the system fallbacks", () => {
    for (const [file, sans, mono] of [["src/renderer/styles.css", "--font", "--mono"], ["src/qca-ui/qca.css", "--qfont", "--qmono"]] as const) {
      const css = read(file)
      expect(css).toMatch(new RegExp(`${sans}: "Flybots Sans", "Flybots Sans SC", -apple-system`, "u"))
      expect(css).toMatch(new RegExp(`${mono}: "Flybots Mono", "Flybots Sans SC", ui-monospace`, "u"))
    }
  })
})
