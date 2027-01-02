// The built-in fonts: every file fonts.css names exists in vendor/fonts with the pinned digest and TrueType flavor, every
// desktop page loads fonts.css and allows only its own fonts, and the mobile page loads only the ones formulas need.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { mathCss } from "../scripts/math-assets.ts"

const root = join(import.meta.dir, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

const PINNED: Record<string, string> = {
  "IBMPlexMono-Medium.woff2": "33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25",
  "IBMPlexMono-SemiBold.woff2": "6a825b4824c01cbb401e829e5a066a1818411bcb3538b5a5792c5ca9b82343c3",
  "IBMPlexMono-Text.woff2": "1c8bbf160e9ffae6981a8a472a5f1b187116a8dff21018dc24c02a48ef7f73f8",
  "IBMPlexSans-Medium.woff2": "0497fab52b9c10f9efbec00be509b16d449a1e277098f03af929ef1e7cbddb54",
  "IBMPlexSans-SemiBold.woff2": "0fe2655c3c88b0b4c578b0046333fde7fb60d18419b9d07b4a1e115ac893e7f6",
  "IBMPlexSans-Text.woff2": "420d69bd11db72304bcdbc2f58cc4e037270b08713bef0e794b804ebf7611512",
  "IBMPlexSansSC-SemiBold.woff2": "31c2e2375deec6d2ea3d371bec2d3cb2bfe43a51a9e8af986d5b25cd7cb279d3",
  "IBMPlexSansSC-Text.woff2": "1b27447b0022d243d0c0144c9e4fb40106aa10ec3deb21035de62aca6af01089",
}

describe("built-in fonts", () => {
  test("vendor/fonts holds exactly the pinned hinted TrueType files, and fonts.css names exactly those", () => {
    const files = readdirSync(join(root, "vendor/fonts")).filter((file) => file.endsWith(".woff2")).sort()
    expect(files).toEqual(Object.keys(PINNED).sort())
    for (const file of files) {
      const bytes = readFileSync(join(root, "vendor/fonts", file))
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(PINNED[file]!)
      // WOFF2 magic ("wOF2") + TrueType sfnt flavor (0x00010000) so FreeType/Skia receives hinted TrueType outlines.
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("wOF2")
      expect(bytes.readUInt32BE(4)).toBe(0x00010000)
    }
    const named = [...read("src/renderer/fonts.css").matchAll(/url\("fonts\/([^"]+)"\)/gu)].map((match) => match[1]!).sort()
    expect(named).toEqual(files)
    expect(read("src/renderer/fonts.css")).not.toMatch(/url\("(?!fonts\/)/u) // nothing from the network or another folder
  })

  test("each licence travels with its files", () => {
    const notice = read("vendor/fonts/NOTICE.md")
    for (const file of Object.keys(PINNED)) expect(notice).toContain(file)
    expect(read("vendor/fonts/LICENSE-IBMPlex.txt")).toContain("SIL Open Font License")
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

  test("1x / non-HiDPI screens avoid thin antialiased font smoothing so TrueType hinting stays sharp without GPU", () => {
    expect(read("src/renderer/styles.css")).toMatch(/@media \(max-resolution: 1\.5dppx\)\s*\{[^}]*-webkit-font-smoothing:\s*auto/u)
    expect(read("src/qca-ui/qca.css")).toMatch(/@media \(max-resolution: 1\.5dppx\)\s*\{[^}]*-webkit-font-smoothing:\s*auto/u)
  })
})
