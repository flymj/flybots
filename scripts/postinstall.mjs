// Electron 45's npm package no longer downloads its binary in a postinstall script; this does it after `bun install`.
// A failed download (offline, a proxy) is reported, not fatal: everything except launching the app (tests, typecheck,
// build) works without the binary, and `node node_modules/electron/install.js` can be re-run later.
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dirname, "..")
const installer = join(root, "node_modules", "electron", "install.js")
if (existsSync(installer)) {
  const result = spawnSync(process.execPath, [installer], { stdio: "inherit" })
  if (result.status !== 0) console.warn("flybots: the Electron binary could not be downloaded; `bun run start` will not work until `node node_modules/electron/install.js` succeeds.")
}

const hooksDir = join(root, ".githooks")
if (existsSync(hooksDir) && spawnSync("git", ["-C", root, "rev-parse", "--git-dir"], { stdio: "ignore" }).status === 0) {
  for (const name of ["pre-commit", "pre-push"]) {
    const file = join(hooksDir, name)
    if (existsSync(file)) try { chmodSync(file, 0o755) } catch { /* ignore */ }
  }
  spawnSync("git", ["-C", root, "config", "core.hooksPath", ".githooks"], { stdio: "ignore" })
}
