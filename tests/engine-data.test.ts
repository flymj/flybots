import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { EngineDataGuard } from "../src/main/engine-data.ts"
import { SidecarManager } from "../src/main/sidecar.ts"
import { cleanup, script, tempDir, waitForState } from "./helpers.ts"

afterAll(cleanup)

test("fresh directories are allowed and checking them creates no files", () => {
  const dir = join(tempDir(), "engine")
  expect(new EngineDataGuard().problem(dir)).toBeNull()
  expect(existsSync(dir)).toBe(false)
  mkdirSync(dir)
  expect(new EngineDataGuard().problem(dir)).toBeNull()
  expect(existsSync(join(dir, "registry.sqlite"))).toBe(false)
})

test("existing tenant or SQLite side files block creation of a missing platform registry", () => {
  for (const name of ["credentials.json", "registry.sqlite-wal", "registry.sqlite-shm", "registry.sqlite-journal", "users/owner"]) {
    const dir = tempDir()
    if (name === "users/owner") mkdirSync(join(dir, name), { recursive: true })
    else writeFileSync(join(dir, name), "fixture")
    expect(new EngineDataGuard().problem(dir)).toContain("registry.sqlite is missing")
    expect(existsSync(join(dir, "registry.sqlite"))).toBe(false)
  }
})

test("empty registries, broken links and wrong entry types fail closed", () => {
  const dir = tempDir()
  const registry = join(dir, "registry.sqlite")
  writeFileSync(registry, "")
  expect(new EngineDataGuard().problem(dir)).toContain("empty")
  rmSync(registry)
  mkdirSync(registry)
  expect(new EngineDataGuard().problem(dir)).toContain("regular file")
  rmSync(registry, { recursive: true })
  symlinkSync(join(dir, "missing"), registry)
  expect(new EngineDataGuard().problem(dir)).toContain("could not inspect")
})

test("seeded account skeletons are valid without a DB, account Agent homes and SQLite side files are signs of previous data", () => {
  const dir = tempDir()
  const guard = new EngineDataGuard()
  writeFileSync(join(dir, "registry.sqlite"), "fixture")
  const owner = join(dir, "users", "owner")
  for (const entry of ["home", "tmp", "projects"]) mkdirSync(join(owner, entry), { recursive: true })
  writeFileSync(join(owner, "settings.json"), "{}")
  expect(guard.problem(dir)).toBeNull()
  writeFileSync(join(owner, "registry.sqlite-wal"), "fixture")
  expect(guard.problem(dir)).toContain("account has saved Agent data or SQLite side files")
  rmSync(join(owner, "registry.sqlite-wal"))
  mkdirSync(join(owner, "agent-homes", "test-agent"), { recursive: true })
  expect(guard.problem(dir)).toContain("its registry.sqlite is missing")
  expect(existsSync(join(owner, "registry.sqlite"))).toBe(false)
  writeFileSync(join(owner, "registry.sqlite"), "")
  expect(guard.problem(dir)).toContain("account registry is empty")
  writeFileSync(join(owner, "registry.sqlite"), "fixture")
  expect(guard.problem(dir)).toBeNull()
  rmSync(dir, { recursive: true })
  expect(guard.problem(dir)).toContain("registry.sqlite is missing")
  expect(guard.problem(join(tempDir(), "fresh"))).toBeNull()
})

test("a ready bundled engine that loses its entire directory cannot initialize it again on automatic or manual retry", async () => {
  const dir = tempDir()
  const data = join(dir, "fresh-data")
  const binary = script(dir, "fake-engine", 'mkdir -p "$2"\necho fixture > "$2/registry.sqlite"\necho \'{"event":"ready","origin":"http://127.0.0.1:4321","executor":"connected","model":"ready","agent":null}\'\nexit 1')
  const m = new SidecarManager({ env: {}, bundled: () => ({ ok: true, path: binary, version: "test" }), ownDataDir: data, backoffMs: [1] })
  m.onChange(view => { if (view.state === "running") rmSync(data, { recursive: true }) })
  try {
    expect((await m.start()).state).toBe("running")
    await waitForState(m, "failed")
    expect(m.view.reason).toContain("registry.sqlite is missing")
    expect((await m.retry()).reason).toContain("registry.sqlite is missing")
    expect(existsSync(data)).toBe(false)
  } finally { await m.stop() }
})

test("a new process remembers the last ready directory, even if all its data disappeared", () => {
  const root = tempDir()
  const file = join(root, "profile", "last-engine-directory.json")
  const record = { file, reportWriteFailure: (message: string) => { throw new Error(message) } }
  const initial = new EngineDataGuard(record)
  const data = join(root, "mounted")
  mkdirSync(data)
  writeFileSync(join(data, "registry.sqlite"), "fixture")
  expect(initial.problem(data)).toBeNull()
  expect(existsSync(file)).toBe(false) // only a ready child may write it
  initial.markReady(data)
  expect(JSON.parse(readFileSync(file, "utf8"))).toBe(data)
  utimesSync(file, 1, 1)
  initial.markReady(data)
  expect(statSync(file).mtimeMs).toBe(1000)
  rmSync(data, { recursive: true })
  const updated = new EngineDataGuard(record)
  expect(updated.problem(data)).toContain("registry.sqlite is missing")
  expect(existsSync(data)).toBe(false)
  const different = join(root, "different")
  expect(updated.problem(different, true)).toContain("last ran in a different data directory")
  expect(updated.problem(different, false)).toBeNull()
  expect(statSync(file).mtimeMs).toBe(1000)
  updated.markReady(different)
  expect(JSON.parse(readFileSync(file, "utf8"))).toBe(different)
})

test("a damaged engine directory record is reported and preserved", () => {
  const root = tempDir()
  const file = join(root, "last-engine-directory.json")
  const messages: string[] = []
  const guard = new EngineDataGuard({ file, reportWriteFailure: message => messages.push(message) })
  writeFileSync(file, "broken")
  expect(guard.problem(join(root, "missing"))).toContain("could not read the saved engine data directory record")
  guard.markReady(root)
  expect(messages).toHaveLength(1)
  expect(readFileSync(file, "utf8")).toBe("broken")
})

test("the bundled engine checks its chosen directory again before restarting a child", async () => {
  const dir = tempDir()
  const binary = script(dir, "fake-engine", `echo launch >> "$2/calls"\ntouch "$2/credentials.json"\nexit 1`)
  const m = new SidecarManager({
    env: {}, bundled: () => ({ ok: true, path: binary, version: "test" }), dataDir: dir, backoffMs: [1],
  })
  try {
    const failed = await m.start()
    expect(failed.state).toBe("failed")
    expect(failed.reason).toContain("registry.sqlite is missing")
    expect(m.cliCommand(["endpoint"])).toBeNull()
    expect(readFileSync(join(dir, "calls"), "utf8")).toBe("launch\n")
    expect((await m.retry()).reason).toContain("registry.sqlite is missing")
    expect(readFileSync(join(dir, "calls"), "utf8")).toBe("launch\n")
    expect(existsSync(join(dir, "registry.sqlite"))).toBe(false)
    writeFileSync(join(dir, "registry.sqlite"), "fixture")
    expect(new EngineDataGuard().problem(dir)).toBeNull()
  } finally { await m.stop() }
})
