// Installs the repository-tracked git hooks (.githooks/) by configuring `core.hooksPath`
// (which applies across the main checkout and all linked git worktrees).
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const hooksDir = join(root, ".githooks")

export function installHooks(repoRoot = root): boolean {
  const dir = join(repoRoot, ".githooks")
  if (!existsSync(dir)) return false
  const inside = spawnSync("git", ["-C", repoRoot, "rev-parse", "--git-dir"], { stdio: "ignore" })
  if (inside.status !== 0) return false
  for (const name of ["pre-commit", "pre-push"]) {
    const hook = join(dir, name)
    if (existsSync(hook)) chmodSync(hook, 0o755)
  }
  const set = spawnSync("git", ["-C", repoRoot, "config", "core.hooksPath", ".githooks"], { encoding: "utf8" })
  if (set.status !== 0) throw new Error(`Failed to set core.hooksPath: ${set.stderr.trim()}`)
  return true
}

if (import.meta.main) {
  if (installHooks(root)) {
    console.log(`Configured git core.hooksPath = .githooks (${hooksDir})`)
  } else {
    console.warn("Skipped git hook install: not inside a git checkout or .githooks/ is missing.")
  }
}
