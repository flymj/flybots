// Bundles the three parts with Bun: main and preload for Electron (CommonJS, `electron` left external), the renderer
// for the browser (one classic script, so a `file:` page can load it under the strict CSP). Output: dist/.
import { copyFileSync, mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const dist = join(root, "dist")

async function bundle(label: string, config: Parameters<typeof Bun.build>[0]): Promise<void> {
  const result = await Bun.build(config)
  if (!result.success) {
    for (const log of result.logs) console.error(String(log))
    throw new Error(`build of ${label} failed`)
  }
}

export async function build(): Promise<void> {
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(join(dist, "renderer"), { recursive: true })
  await bundle("main", { entrypoints: [join(root, "src/main/main.ts")], outdir: dist, naming: "main.cjs", target: "node", format: "cjs", external: ["electron"] })
  await bundle("preload", { entrypoints: [join(root, "src/preload/preload.ts")], outdir: dist, naming: "preload.cjs", target: "node", format: "cjs", external: ["electron"] })
  await bundle("renderer", {
    entrypoints: [join(root, "src/renderer/main.tsx")], outdir: join(dist, "renderer"), naming: "app.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  await bundle("quick-ask", {
    entrypoints: [join(root, "src/renderer/quick/main.tsx")], outdir: join(dist, "renderer"), naming: "quick.js", target: "browser", format: "iife",
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, minify: true,
  })
  for (const file of ["index.html", "styles.css"]) copyFileSync(join(root, "src/renderer", file), join(dist, "renderer", file))
  copyFileSync(join(root, "src/renderer/quick/index.html"), join(dist, "renderer", "quick.html"))
}

if (import.meta.main) {
  await build()
  console.log("built dist/main.cjs, dist/preload.cjs, dist/renderer/ (chat + quick ask)")
}
