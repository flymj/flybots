import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)
const scripts = join(import.meta.dir, "..", "scripts")
const deploy = (runtime: string, aerie: string): string => `REQUIRED_RUNTIME="\${R:-${runtime}}"\nPIN_AERIE="\${A:-${aerie}}"\n`
const PIN = "export const BUNDLED_RUNTIME_REVISION = "
const pins = (runtime: string, voxloom: string) => `${PIN}"${runtime}"\nexport const BUNDLED_VOXLOOM_REVISION = "${voxloom}"\n`

// scripts/build-app.sh against repositories of its own, with stand-ins for the build and for the tools that only macOS has.
let home: string, origin: string, work: string, tools: string, apps: string, revisions: Record<string, string>
const git = (cwd: string, ...words: string[]): string => {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...words], { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}
const commit = (repo: string, files: Record<string, string>): string => {
  const dir = join(origin, repo)
  if (!existsSync(dir)) { mkdirSync(dir, { recursive: true }); git(dir, "init", "-q") }
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text) }
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "c")
  return git(dir, "rev-parse", "HEAD")
}
const run = (words: string[] = [], env: Record<string, string> = {}) => {
  const result = spawnSync("bash", [join(work, "flybots", "scripts", "build-app.sh"), ...words], {
    encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: home, PATH: `${tools}:${process.env.PATH}`, FLYBOTS_APP: join(apps, "Flybots.app"), ...env },
  })
  return { code: result.status, out: result.stdout + result.stderr }
}
const app = (dir: string, text: string): void => { mkdirSync(join(dir, "Contents"), { recursive: true }); writeFileSync(join(dir, "Contents", "build"), text) }
const installed = (): string => readFileSync(join(apps, "Flybots.app", "Contents", "build"), "utf8")
const kept = (): string[] => existsSync(join(home, "Flybots-previous")) ? readdirSync(join(home, "Flybots-previous")) : []

// Seed the four real Git repositories once. Restore a fresh copy at the same
// path for each test so absolute origin URLs and tool paths stay valid.
let root: string, seed: string
beforeAll(() => {
  const sandbox = tempDir()
  root = join(sandbox, "case")
  seed = join(sandbox, "seed")
  home = join(root, "home"); origin = join(root, "origin"); work = join(root, "work folder"); tools = join(root, "tools"); apps = join(root, "Applications")
  for (const dir of [home, work, tools, apps]) mkdirSync(dir, { recursive: true })
  const runtime = commit("flyclaw-runtime", { a: "1", "agent-core/a": "" }), aerie = commit("aerie", { a: "1" })
  commit("voxloom", { "scripts/deploy-remote.sh": deploy(runtime, aerie), "package.json": '{"packageManager": "bun@1.0.0"}\n', "node_modules/@aerie/a": "" })
  commit("flybots", { "scripts/build-app.sh": readFileSync(join(scripts, "build-app.sh"), "utf8"), ".gitignore": "release/\n", ".bun-version": "1.0.0\n", "scripts/lib/package-lib.ts": `${PIN}"${runtime}"\n` })
  for (const repo of ["flybots", "voxloom", "flyclaw-runtime", "aerie"]) git(work, "clone", "-q", join(origin, repo), repo)
  // A newer main line of each, with new pins.
  const newRuntime = commit("flyclaw-runtime", { a: "2" }), newAerie = commit("aerie", { a: "2" })
  commit("flyclaw-runtime", { a: "3" })
  const voxloom = commit("voxloom", { "scripts/deploy-remote.sh": deploy(newRuntime, newAerie) })
  const flybots = commit("flybots", { "scripts/lib/package-lib.ts": pins(newRuntime, voxloom) })
  commit("voxloom", { newer: "not pinned" })
  revisions = { flybots, voxloom, "flyclaw-runtime": newRuntime, aerie: newAerie }

  script(tools, "uname", '[ "$1" = -m ] && echo arm64 || echo Darwin\n')
  script(tools, "xcode-select", "true")
  // The build: an app that says which commits it was made of.
  script(join(work, ".tools/bun-1.0.0/node_modules/.bin"), "bun", 'case "$1" in\n--version) echo 1.0.0 ;;\nrun) echo "compiled ${VOXLOOM_BUILD_TARGET:-here}" ;;\nscripts/package.ts) [ "$*" = "scripts/package.ts macos --zip-only" ] || exit 1\nrm -rf release/mac-arm64; mkdir -p release/mac-arm64/Flybots.app/Contents\nfor r in flybots voxloom flyclaw-runtime aerie; do git -C ../$r rev-parse HEAD; done > release/mac-arm64/Flybots.app/Contents/build ;;\nesac\n')
  script(tools, "codesign", "exit ${CODESIGN:-0}\n")
  script(tools, "defaults", "echo 0.1.15\n")
  script(tools, "open", `echo "opened $1"\n`)
  // Runs for as many questions as the file has lines.
  script(tools, "pgrep", `[ -s "${root}/running" ] || exit 1\nsed -i.bak 1d "${root}/running"\n`)
  script(tools, "sleep", "exit 0\n")
  // ditto copies a folder, packs one (-c -k … SOURCE ZIP) and unpacks (-x -k ZIP FOLDER).
  script(tools, "ditto", 'case "$1" in\n-c) tar cf "$6" -C "$(dirname "$5")" "$(basename "$5")" ;;\n-x) tar xf "$3" -C "$4" ;;\n*) cp -R "$1" "$2" ;;\nesac\n')
  renameSync(root, seed)
})
beforeEach(() => { cpSync(seed, root, { recursive: true }) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const newest = (): string => `${Object.values(revisions).join("\n")}\n`

describe("scripts/build-app.sh", () => {
  test("brings every checkout to the newest main line and its pins, and replaces nothing unless asked", () => {
    app(join(apps, "Flybots.app"), "old")
    expect(run()).toMatchObject({ code: 0 })
    expect(readFileSync(join(work, "flybots/release/mac-arm64/Flybots.app/Contents/build"), "utf8")).toBe(newest())
    expect(installed()).toBe("old")
  })
  test("--install waits for Flybots to be quit, keeps the old app, and --back swaps them again", () => {
    app(join(apps, "Flybots.app"), "old")
    writeFileSync(join(home, "..", "running"), "1\n2\n")
    const result = run(["--install"])
    expect(result.code).toBe(0)
    expect(result.out).toContain("Quit Flybots now")
    expect(result.out).toContain(`opened ${join(apps, "Flybots.app")}`)
    expect(installed()).toBe(newest())
    expect(kept()).toHaveLength(1)
    expect(kept()[0]).toMatch(/^Flybots-0\.1\.15-\d{8}-\d{6}\.zip$/u)
    expect(run(["--back"]).code).toBe(0)
    expect(installed()).toBe("old")
    expect(readdirSync(apps)).toEqual(["Flybots.app"])
  })
  test("a first install needs no old app, and --back without one says so", () => {
    expect(run(["--back"])).toMatchObject({ code: 1, out: expect.stringContaining("there is no replaced app") })
    expect(run(["--install"]).code).toBe(0)
    expect(installed()).toBe(newest())
    expect(kept()).toEqual([])
  })
  test("an app that fails its check does not replace the installed one", () => {
    app(join(apps, "Flybots.app"), "old")
    expect(run(["--install"], { CODESIGN: "1" })).toMatchObject({ code: 1, out: expect.stringContaining("nothing was replaced") })
    expect(installed()).toBe("old")
    expect(readdirSync(apps)).toEqual(["Flybots.app"])
  })
  test("a run that was cut off between the two moves is put right", () => {
    app(join(apps, "Flybots.outgoing.app"), "old")
    expect(run(["--install"]).code).toBe(0)
    expect(installed()).toBe(newest())
    expect(kept()).toHaveLength(1)
    expect(readdirSync(apps)).toEqual(["Flybots.app"])
  })
  test("a VoxLoom that needs a newer Runtime is not built, one that needs an older one is", () => {
    app(join(apps, "Flybots.app"), "old")
    const newer = commit("voxloom", { "scripts/deploy-remote.sh": deploy(git(join(origin, "flyclaw-runtime"), "rev-parse", "HEAD"), revisions.aerie!) })
    commit("flybots", { "scripts/lib/package-lib.ts": pins(revisions["flyclaw-runtime"]!, newer) })
    expect(run(["--install"])).toMatchObject({ code: 1, out: expect.stringContaining("cannot be built together yet") })
    expect(installed()).toBe("old")
    const older = commit("voxloom", { "scripts/deploy-remote.sh": deploy(git(join(origin, "flyclaw-runtime"), "rev-parse", "HEAD~2"), revisions.aerie!) })
    commit("flybots", { "scripts/lib/package-lib.ts": pins(revisions["flyclaw-runtime"]!, older) })
    expect(run().code).toBe(0)
  })
  test("in an empty folder it clones the repositories beside this one", () => {
    for (const repo of ["voxloom", "flyclaw-runtime", "aerie"]) rmSync(join(work, repo), { recursive: true })
    expect(run()).toMatchObject({ code: 0 })
    expect(readFileSync(join(work, "flybots/release/mac-arm64/Flybots.app/Contents/build"), "utf8")).toBe(newest())
  })
  test("a Mac's app gets the engines for Linux servers too, and a server its own engine only", () => {
    const built = (words: string[] = []) => run(words).out.split("\n").filter((line) => line.startsWith("compiled "))
    expect(built()).toEqual(["compiled here", "compiled bun-linux-x64-baseline", "compiled bun-linux-arm64"])
    rmSync(join(work, "flybots/release"), { recursive: true })
    expect(built(["--server-engine", "arm64"])).toEqual(["compiled bun-linux-arm64"])
    expect(existsSync(join(work, "flybots/release"))).toBe(false)
  })
  test("changes and other branches are left alone", () => {
    writeFileSync(join(work, "voxloom/scripts/deploy-remote.sh"), "mine")
    expect(run()).toMatchObject({ code: 1, out: expect.stringContaining("has changes") })
    expect(readFileSync(join(work, "voxloom/scripts/deploy-remote.sh"), "utf8")).toBe("mine")
    git(join(work, "voxloom"), "checkout", "-q", "."); git(join(work, "voxloom"), "checkout", "-qb", "mine")
    expect(run()).toMatchObject({ code: 1, out: expect.stringContaining("not on its main branch") })
  })
  test("a Flybots Preview of an earlier build in the same folder is kept", () => {
    app(join(work, "flybots/release/mac-arm64/Flybots Preview.app"), "preview")
    expect(run().code).toBe(0)
    expect(readFileSync(join(work, "flybots/release/Flybots Preview.app/Contents/build"), "utf8")).toBe("preview")
  })
})
