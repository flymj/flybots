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

/**
 * Explicit opt-in (F5, while VoxLoom's V4 is not committed): `FLYBOTS_VOXLOOM_WORKING_TREE=1` makes a test that asks for it
 * run against the sibling's WORKING TREE (files as they are on disk, uncommitted edits included) instead of a commit. Only
 * the F5 integration test asks (`extractVoxloomForTest({ allowWorkingTree: true })`); every other test keeps the committed tree.
 */
export const workingTreeRequested = (): boolean => process.env.FLYBOTS_VOXLOOM_WORKING_TREE === "1"

/** What a test run says about the VoxLoom it ran against, for the log: the commit or the working tree. */
export function voxloomUnderTest(options: { allowWorkingTree?: boolean } = {}): string {
  return options.allowWorkingTree === true && workingTreeRequested() ? `the ../voxloom WORKING TREE (uncommitted; HEAD ${gitHead()})` : `commit ${vendoredCommit()}`
}

function gitHead(): string {
  try { return execFileSync("git", ["-C", sibling, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim() } catch { return "unknown" }
}

/** Why the VoxLoom a test asked for cannot be run here, or null. With the opt-in the working tree needs only node_modules. */
export function voxloomProblem(options: { allowWorkingTree?: boolean } = {}): string | null {
  if (options.allowWorkingTree === true && workingTreeRequested()) return existsSync(join(sibling, "node_modules")) ? null : "no ../voxloom/node_modules (dependencies are not installed)"
  const base = committedVoxloomProblem()
  if (base !== null || options.allowWorkingTree !== true) return base
  // The committed tree must be V4 for a test that needs it (the add_model_provider tool); a pre-V4 commit is skipped, never failed.
  try { execFileSync("git", ["-C", sibling, "cat-file", "-e", `${vendoredCommit()}:src/control/model-provider-tool.ts`], { stdio: "ignore" }) } catch { return "the vendored VoxLoom commit predates V4 (no add_model_provider); set FLYBOTS_VOXLOOM_WORKING_TREE=1 to run against ../voxloom's working tree" }
  return null
}

/** Copies the sibling's working tree (no .git, no node_modules) into a temp directory; node_modules is linked. */
function extractWorkingTree(): string {
  const parent = tempDir()
  const dir = join(parent, "voxloom")
  mkdirSync(dir, { recursive: true })
  execFileSync("sh", ["-c", `tar -c --exclude=./.git --exclude=./node_modules --exclude=./dist --exclude=./tests --exclude=./docs -C "$1" . | tar -x -C "$2"`, "sh", sibling, dir])
  symlinkSync(join(sibling, "node_modules"), join(dir, "node_modules"))
  const aerie = join(root, "..", "aerie")
  if (existsSync(aerie)) symlinkSync(aerie, join(parent, "aerie"))
  return join(dir, "src", "main.ts")
}

/** Like `extractCommittedVoxloom`, but a test that allows it gets the working tree when `FLYBOTS_VOXLOOM_WORKING_TREE=1`. */
export function extractVoxloomForTest(options: { allowWorkingTree?: boolean } = {}): string {
  return options.allowWorkingTree === true && workingTreeRequested() ? extractWorkingTree() : extractCommittedVoxloom()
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

/**
 * Whether the VoxLoom a test asked for has free conversation, `@all` and Stop (SDK 1.4.25, `groupOpenRouting`): the working tree when it is
 * requested, else the vendored commit (which must contain `EVERYONE_TOKENS` in src/chat/mentions.ts). A VoxLoom without it is skipped, never failed.
 */
export function hasOpenRouting(options: { allowWorkingTree?: boolean } = {}): boolean {
  try {
    if (options.allowWorkingTree === true && workingTreeRequested()) return readFileSync(join(sibling, "src", "chat", "mentions.ts"), "utf8").includes("EVERYONE_TOKENS")
    return execFileSync("git", ["-C", sibling, "show", `${vendoredCommit()}:src/chat/mentions.ts`], { encoding: "utf8" }).includes("EVERYONE_TOKENS")
  } catch { return false }
}
