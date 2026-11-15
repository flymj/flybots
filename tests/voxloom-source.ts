// A VoxLoom to run integration tests against, taken from the sibling checkout's COMMITTED tree at the commit the vendored
// SDK was synced from (vendor/voxloom-agent-client/PROVENANCE.md). The sibling's working tree is never read: another
// agent or person may be editing it, and a run from half-written source would test nothing we vendored. The commit is
// extracted with `git archive` into a temp directory (no worktree is created in the sibling, nothing in it is changed).
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import { tempDir } from "./helpers.ts"

const root = resolve(import.meta.dir, "..")
const sibling = join(root, "..", "voxloom")

/** The commit the vendored SDK came from. */
export function vendoredCommit(): string | null {
  try { return /source commit: ([0-9a-f]{40})/u.exec(readFileSync(join(root, "vendor", "voxloom-agent-client", "PROVENANCE.md"), "utf8"))?.[1] ?? null } catch { return null }
}

/** Why a committed VoxLoom cannot be run here, or null when it can. */
export function committedVoxloomProblem(): string | null {
  const commit = vendoredCommit()
  if (commit === null) return "no source commit in vendor/voxloom-agent-client/PROVENANCE.md"
  if (!existsSync(join(sibling, "node_modules"))) return "no ../voxloom/node_modules (dependencies are not installed)"
  try { execFileSync("git", ["-C", sibling, "cat-file", "-e", `${commit}^{commit}`], { stdio: "ignore" }) } catch { return `../voxloom does not have commit ${commit}` }
  return null
}

/** Extracts the vendored commit and returns the path of its `src/main.ts`. Call once per test file. */
export function extractCommittedVoxloom(): string {
  const commit = vendoredCommit()
  if (commit === null) throw new Error("no vendored commit")
  const parent = tempDir()
  const dir = join(parent, "voxloom")
  mkdirSync(dir, { recursive: true })
  const archive = execFileSync("git", ["-C", sibling, "archive", commit], { maxBuffer: 512 * 1024 * 1024 })
  execFileSync("tar", ["-x", "-C", dir], { input: archive })
  symlinkSync(join(sibling, "node_modules"), join(dir, "node_modules"))
  // VoxLoom's source reaches into a sibling `aerie` checkout (`../../../aerie` from src/runtime).
  const aerie = join(root, "..", "aerie")
  if (existsSync(aerie)) symlinkSync(aerie, join(parent, "aerie"))
  return join(dir, "src", "main.ts")
}
