// What a page needs to draw formulas: math.css (KaTeX's stylesheet, then ours) and KaTeX's fonts beside it.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const katex = join(root, "node_modules/katex")

/** KaTeX's stylesheet with the woff2 fonts only: every engine the app runs in reads those. */
export const mathCss = (): string =>
  `${readFileSync(join(katex, "dist/katex.min.css"), "utf8").replace(/,url\([^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/gu, "")}\n${readFileSync(join(root, "src/renderer/math.css"), "utf8")}`

export function copyMathAssets(page: string): void {
  mkdirSync(join(page, "fonts"), { recursive: true })
  writeFileSync(join(page, "math.css"), mathCss())
  for (const file of readdirSync(join(katex, "dist/fonts"))) if (file.endsWith(".woff2")) copyFileSync(join(katex, "dist/fonts", file), join(page, "fonts", file))
  copyFileSync(join(katex, "LICENSE"), join(page, "fonts", "LICENSE-KaTeX.txt"))
}
