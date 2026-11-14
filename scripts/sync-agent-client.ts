// Re-vendors VoxLoom's Agent API SDK and contract from the sibling checkout (../voxloom):
//   sdk/agent-client/{package.json,README.md,src/**}      -> vendor/voxloom-agent-client/**
//   docs/contracts/voxloom-agent-api.v1.json              -> vendor/voxloom-agent-api.v1.json
// plus vendor/voxloom-agent-client/PROVENANCE.md (source commit, SDK version, date).
//
// Usage: bun scripts/sync-agent-client.ts [--from DIR] [--working-tree] [--check]
//   --from DIR       sibling checkout (default: ../voxloom next to this repository)
//   --working-tree   copy the sibling's files as they are on disk instead of its committed HEAD.
//                    Default is the commit, so half-finished sibling edits are never pinned.
//   --check          change nothing; exit 1 and list the files that differ
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

export const ROOT = resolve(import.meta.dir, "..")
export const SDK_SOURCE = "sdk/agent-client"
export const SDK_TARGET = "vendor/voxloom-agent-client"
export const CONTRACT_SOURCE = "docs/contracts/voxloom-agent-api.v1.json"
export const CONTRACT_TARGET = "vendor/voxloom-agent-api.v1.json"
export const PROVENANCE = `${SDK_TARGET}/PROVENANCE.md`
/** Top-level SDK entries that are vendored (tests, node_modules and build output are not). */
const SDK_INCLUDE = (name: string): boolean => name === "package.json" || name === "README.md" || name.startsWith("src/")

function walk(root: string, base = root): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return []
    const full = join(root, entry.name)
    return entry.isDirectory() ? walk(full, base) : [relative(base, full).split("\\").join("/")]
  })
}

const gitOut = (sibling: string, ...args: string[]): Buffer => execFileSync("git", ["-C", sibling, ...args], { maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })

export function isGitCheckout(sibling: string): boolean {
  try { gitOut(sibling, "rev-parse", "--git-dir"); return true } catch { return false }
}

/** Map of vendored path (relative to this repository) to the bytes the sibling has, excluding PROVENANCE.md. */
export function siblingFiles(sibling: string, options: { workingTree?: boolean } = {}): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  if (options.workingTree !== true && isGitCheckout(sibling)) {
    const names = gitOut(sibling, "ls-tree", "-r", "--name-only", "HEAD", SDK_SOURCE).toString("utf8").split("\n").filter(Boolean).map((name) => name.slice(SDK_SOURCE.length + 1))
    for (const name of names.filter(SDK_INCLUDE)) files.set(`${SDK_TARGET}/${name}`, gitOut(sibling, "show", `HEAD:${SDK_SOURCE}/${name}`))
    files.set(CONTRACT_TARGET, gitOut(sibling, "show", `HEAD:${CONTRACT_SOURCE}`))
  } else {
    for (const name of walk(join(sibling, SDK_SOURCE)).filter(SDK_INCLUDE)) files.set(`${SDK_TARGET}/${name}`, readFileSync(join(sibling, SDK_SOURCE, name)))
    files.set(CONTRACT_TARGET, readFileSync(join(sibling, CONTRACT_SOURCE)))
  }
  return files
}

/** Vendored paths that differ from `wanted`, including vendored files the sibling no longer has. */
export function vendoredDifferences(wanted: Map<string, Buffer>, root = ROOT): string[] {
  const differing: string[] = []
  for (const [path, bytes] of wanted) {
    const target = join(root, path)
    if (!existsSync(target) || Buffer.compare(readFileSync(target), bytes) !== 0) differing.push(path)
  }
  const vendoredRoot = join(root, SDK_TARGET)
  if (existsSync(vendoredRoot)) {
    for (const name of walk(vendoredRoot)) {
      const path = `${SDK_TARGET}/${name}`
      if (path !== PROVENANCE && !wanted.has(path)) differing.push(path)
    }
  }
  return differing
}

function provenance(sibling: string, wanted: Map<string, Buffer>, workingTree: boolean): string {
  const pkg = JSON.parse(wanted.get(`${SDK_TARGET}/package.json`)!.toString("utf8")) as { version: string }
  let commit = "unknown (sibling is not a git checkout)"
  if (isGitCheckout(sibling)) commit = gitOut(sibling, "rev-parse", "HEAD").toString("utf8").trim()
  return [
    "# Provenance",
    "",
    "Verbatim copy of VoxLoom's `sdk/agent-client` and its Agent API contract. Do not edit; re-run the sync.",
    "",
    "- source repository: voxloom (`../voxloom`)",
    `- source commit: ${commit}${workingTree ? " (working tree copied, may include uncommitted changes)" : ""}`,
    `- SDK version: ${pkg.version}`,
    `- date: ${new Date().toISOString().slice(0, 10)}`,
    "- sync: `bun scripts/sync-agent-client.ts`",
    "",
  ].join("\n")
}

export function sync(sibling: string, options: { workingTree?: boolean; check?: boolean; root?: string } = {}): string[] {
  const root = options.root ?? ROOT
  const wanted = siblingFiles(sibling, options.workingTree === true ? { workingTree: true } : {})
  const differing = vendoredDifferences(wanted, root)
  if (options.check === true) return differing
  for (const path of differing) {
    if (wanted.has(path)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), wanted.get(path)!)
    } else rmSync(join(root, path))
  }
  // PROVENANCE is rewritten only when something changed, so a no-op sync leaves the tree untouched.
  if (differing.length > 0 || !existsSync(join(root, PROVENANCE))) {
    writeFileSync(join(root, PROVENANCE), provenance(sibling, wanted, options.workingTree === true))
  }
  return differing
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const option = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const sibling = resolve(option("--from") ?? join(ROOT, "..", "voxloom"))
  if (!existsSync(join(sibling, SDK_SOURCE))) {
    console.error(`no ${SDK_SOURCE} under ${sibling}; pass --from <voxloom checkout>`)
    process.exit(2)
  }
  const check = args.includes("--check")
  const changed = sync(sibling, { check, workingTree: args.includes("--working-tree") })
  if (check) {
    if (changed.length > 0) console.error(`vendored VoxLoom files differ from ${sibling}:\n${changed.map((path) => `  ${path}`).join("\n")}`)
    process.exit(changed.length > 0 ? 1 : 0)
  }
  console.log(changed.length === 0 ? "voxloom-agent-client: already up to date" : `voxloom-agent-client: updated\n${changed.map((path) => `  ${path}`).join("\n")}`)
}
