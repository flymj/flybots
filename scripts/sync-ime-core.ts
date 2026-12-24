// Re-vendors Aerie's built-in input method engine and its data files from the sibling checkout (../aerie):
//   packages/ime-core/{package.json,README.md,src/**}  -> vendor/ime-core/**
//   packaging/pinyin-ice/{pinyin.dict,...}             -> assets/ime/** (the large dictionary, GPL-3.0-only)
//   packaging/pinyin/{pinyin.index,...}                -> assets/ime/** (the small fallback index, Apache-2.0)
//   packaging/wubi/{wubi86.index,...}                  -> assets/ime/** (renamed, see IME_ASSETS)
//   scripts/ime/build-pinyin-dict.ts                   -> scripts/ime/** (its engine import pointed at vendor/)
// plus vendor/ime-core/PROVENANCE.md (source commit, date).
//
// The copied sources get one added first line, `// @ts-nocheck`: Aerie's engine is checked without
// `noUncheckedIndexedAccess`/`exactOptionalPropertyTypes`, which this repository enables for the renderer. Nothing else
// changes, which is what the freshness test compares.
//
// Usage: bun scripts/sync-ime-core.ts [--from DIR] [--working-tree] [--check]
//   --from DIR       sibling checkout (default: ../aerie next to this repository)
//   --working-tree   copy the sibling's files as they are on disk instead of its committed HEAD.
//   --check          change nothing; exit 1 and list the files that differ
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

export const ROOT = resolve(import.meta.dir, "..")
export const IME_SOURCE = "packages/ime-core"
export const IME_TARGET = "vendor/ime-core"
export const PROVENANCE = `${IME_TARGET}/PROVENANCE.md`
export const TS_NOCHECK = "// @ts-nocheck\n"

/** Data files that ship inside the app; the page never reads them, the main process does. */
export const IME_ASSETS: ReadonlyArray<readonly [string, string]> = [
  ["packaging/pinyin-ice/pinyin.dict", "assets/ime/pinyin.dict"],
  ["packaging/pinyin-ice/SOURCE.dict.json", "assets/ime/SOURCE.dict.json"],
  ["packaging/pinyin-ice/dict.manifest.json", "assets/ime/dict.manifest.json"],
  ["packaging/pinyin-ice/NOTICE.md", "assets/ime/NOTICE.dict.md"],
  ["packaging/pinyin-ice/LICENSE-GPL-3.0.txt", "assets/ime/LICENSE-GPL-3.0.txt"],
  ["packaging/pinyin/pinyin.index", "assets/ime/pinyin.index"],
  ["packaging/pinyin/SOURCE.json", "assets/ime/SOURCE.json"],
  ["packaging/pinyin/NOTICE.md", "assets/ime/NOTICE.md"],
  ["packaging/pinyin/LICENSE-Apache-2.0.txt", "assets/ime/LICENSE-Apache-2.0.txt"],
  ["packaging/wubi/wubi86.index", "assets/ime/wubi86.index"],
  ["packaging/wubi/SOURCE.json", "assets/ime/SOURCE.wubi.json"],
  ["packaging/wubi/NOTICE.md", "assets/ime/NOTICE.wubi.md"],
  ["packaging/wubi/LICENSE-LGPL-3.0.txt", "assets/ime/LICENSE-LGPL-3.0.txt"],
]

/** The program that builds pinyin.dict. The dictionary's licence asks for it with the binary, so it is published here too. */
const GENERATOR = "scripts/ime/build-pinyin-dict.ts"
const generatorHere = (source: string): string => TS_NOCHECK + source.replaceAll(`../../${IME_SOURCE}/src/`, `../../${IME_TARGET}/src/`)

const INCLUDED = (name: string): boolean => name === "package.json" || name === "README.md" || name.startsWith("src/")

function walk(root: string, base = root): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return []
    const full = join(root, entry.name)
    return entry.isDirectory() ? walk(full, base) : [relative(base, full).split("\\").join("/")]
  })
}

const gitOut = (sibling: string, ...args: string[]): Buffer =>
  execFileSync("git", ["-C", sibling, ...args], { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })

export function isGitCheckout(sibling: string): boolean {
  try { gitOut(sibling, "rev-parse", "--git-dir"); return true } catch { return false }
}

/** Map of vendored path (relative to this repository) to the bytes the sibling has, excluding PROVENANCE.md. */
export function siblingFiles(sibling: string, options: { workingTree?: boolean } = {}): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  const fromCommit = options.workingTree !== true && isGitCheckout(sibling)
  const read = (path: string): Buffer =>
    fromCommit ? gitOut(sibling, "show", `HEAD:${path}`) : readFileSync(join(sibling, path))
  const names = fromCommit
    ? gitOut(sibling, "ls-tree", "-r", "--name-only", "HEAD", IME_SOURCE).toString("utf8").split("\n").filter(Boolean)
      .map((name) => name.slice(IME_SOURCE.length + 1))
    : walk(join(sibling, IME_SOURCE))
  for (const name of names.filter(INCLUDED)) {
    const bytes = read(`${IME_SOURCE}/${name}`)
    files.set(`${IME_TARGET}/${name}`, name.startsWith("src/") && name.endsWith(".ts")
      ? Buffer.concat([Buffer.from(TS_NOCHECK), bytes])
      : bytes)
  }
  for (const [source, target] of IME_ASSETS) files.set(target, read(source))
  files.set(GENERATOR, Buffer.from(generatorHere(read(GENERATOR).toString("utf8"))))
  return files
}

/** Vendored paths that differ from `wanted`, including vendored files the sibling no longer has. */
export function vendoredDifferences(wanted: Map<string, Buffer>, root = ROOT): string[] {
  const differing: string[] = []
  for (const [path, bytes] of wanted) {
    const target = join(root, path)
    if (!existsSync(target) || Buffer.compare(readFileSync(target), bytes) !== 0) differing.push(path)
  }
  for (const target of [IME_TARGET, "assets/ime"]) {
    const local = join(root, target)
    if (!existsSync(local)) continue
    for (const name of walk(local)) {
      const path = `${target}/${name}`
      if (path === PROVENANCE || wanted.has(path)) continue
      differing.push(path)
    }
  }
  return differing.sort()
}

export function provenance(sibling: string, options: { workingTree?: boolean } = {}): string {
  const commit = isGitCheckout(sibling) ? gitOut(sibling, "rev-parse", "HEAD").toString("utf8").trim() : "unknown"
  const dirty = options.workingTree === true ? "\nCopied from the working tree, not from a commit." : ""
  return `# Vendored: @fly-family/ime-core

Source: Aerie (\`${relative(ROOT, resolve(sibling)).split("\\").join("/") || "."}\`), \`${IME_SOURCE}\` and \`packaging/{pinyin-ice,pinyin,wubi}\`.

Source commit: ${commit}

Vendored on: ${new Date().toISOString().slice(0, 10)}${dirty}

The engine in \`src/\` is byte-identical to the source except for one added first line, \`// @ts-nocheck\`, because
Flybots' renderer enables \`noUncheckedIndexedAccess\` and \`exactOptionalPropertyTypes\`, which Aerie's package does not.
\`scripts/sync-ime-core.ts\` adds that line on every sync and the freshness test compares the rest byte for byte; never
edit these files by hand.

The data files in \`assets/ime/\` are Aerie's pinned builds: \`pinyin.dict\` (rime-ice, GPL-3.0-only), \`pinyin.index\`
(rime-pinyin-simp, Apache-2.0: the v1 text index used only when the dictionary cannot be decoded), and \`wubi86.index\` (wubi, LGPL-3.0). Their
\`SOURCE*.json\`, \`NOTICE*\` and license files sit next to them.

Refresh with \`bun scripts/sync-ime-core.ts\`; the copy is checked by \`bun test tests/ime.test.ts\`.
`
}

const argv = process.argv.slice(2)
const flag = (name: string): boolean => argv.includes(name)
const option = (name: string, fallback: string): string => {
  const index = argv.indexOf(name)
  const value = index >= 0 ? argv[index + 1] : undefined
  return value === undefined || value === "" ? fallback : value
}

if (import.meta.main) {
  const sibling = resolve(option("--from", join(ROOT, "..", "aerie")))
  const workingTree = flag("--working-tree")
  const wanted = siblingFiles(sibling, { workingTree })
  const differing = vendoredDifferences(wanted)
  if (flag("--check")) {
    if (differing.length > 0) {
      console.error(`Aerie's input method changed; run: bun scripts/sync-ime-core.ts\n  differing: ${differing.join(", ")}`)
      process.exit(1)
    }
    console.log("vendor/ime-core and assets/ime match the sibling Aerie checkout.")
    process.exit(0)
  }
  for (const [path, bytes] of wanted) {
    if (path === PROVENANCE) continue
    const target = join(ROOT, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  for (const path of differing) {
    if (path === PROVENANCE || wanted.has(path)) continue
    rmSync(join(ROOT, path), { force: true })
  }
  mkdirSync(dirname(join(ROOT, PROVENANCE)), { recursive: true })
  writeFileSync(join(ROOT, PROVENANCE), provenance(sibling, { workingTree }))
  console.log(`Synced ${wanted.size} files from ${sibling}${workingTree ? " (working tree)" : ""}.`)
}