// The switch that lets Agents operate this computer's apps and browser, the commands it adds, and what the packages carry for it.
import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { AGENT_DESKTOP_FILES, DAEMON_FILE, stageDesktopTools } from "../scripts/lib/desktop-tools.ts"
import { executableKind } from "../scripts/lib/package-lib.ts"
import { DesktopToolsService, macAccessibility, parsePermission, withDesktopTools } from "../src/main/desktop-tools.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { AGENT_DESKTOP_FILE, DESKTOP_TOOLS_MAX, DESKTOP_TOOLS_NOTE, PLAYWRIGHT_CLI_FILE } from "../src/shared/desktop-tools.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)
const modules = join(import.meta.dir, "..", "node_modules")

function world(over: { confirm?: boolean; bundled?: boolean; trusted?: boolean; pollForMs?: number } = {}) {
  const dir = join(tempDir(), "it's here") // an app and a home may be anywhere
  const resources = join(dir, "resources"), binDir = join(dir, "bin")
  mkdirSync(dir)
  if (over.bundled !== false) for (const file of [AGENT_DESKTOP_FILE, PLAYWRIGHT_CLI_FILE]) {
    mkdirSync(dirname(join(resources, file)), { recursive: true })
    writeFileSync(join(resources, file), '#!/bin/sh\necho "desktop:$1:$2"\n')
    chmodSync(join(resources, file), 0o755)
  }
  const execPath = join(dir, "electron")
  writeFileSync(execPath, '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE|$NO_UPDATE_NOTIFIER|$PLAYWRIGHT_MCP_OUTPUT_DIR|$PLAYWRIGHT_MCP_USER_DATA_DIR|$1|$2"\n')
  chmodSync(execPath, 0o755)
  const state = { asked: 0, requests: 0, changes: 0, trusted: over.trusted ?? true }
  const store = new SettingsStore(memorySettingsIo("{}"))
  const service = new DesktopToolsService({ resources, binDir, outputDir: join(dir, "out"), profileDir: join(dir, "browser"), execPath, store, onChange: () => { state.changes += 1 },
    desktop: { confirmDesktopTools: async () => { state.asked += 1; return over.confirm !== false } },
    accessibility: { granted: async () => state.trusted, request: async () => { state.requests += 1 } }, pollMs: 10, pollForMs: over.pollForMs ?? 2_000 })
  const run = (name: string, ...args: string[]) => spawnSync(name, args, { encoding: "utf8", env: withDesktopTools({ PATH: "/usr/bin:/bin" }, binDir) as NodeJS.ProcessEnv })
  return { dir, resources, binDir, state, store, service, run }
}

describe("the switch", () => {
  test("is off at first; on adds the two commands to PATH, off removes them", async () => {
    const w = world()
    w.service.start()
    expect(w.service.view()).toEqual({ state: "off" })
    expect(w.run("agent-desktop").error).toBeDefined()
    await w.service.set(true)
    expect(w.state).toMatchObject({ asked: 1, requests: 0 })
    expect(w.state.changes).toBeGreaterThan(0)
    expect(w.service.view()).toEqual({ state: "on" })
    expect(readdirSync(w.binDir).sort()).toEqual(["agent-desktop", "playwright-cli"])
    expect(w.run("agent-desktop", "a b", "$c").stdout).toBe("desktop:a b:$c\n")
    expect(w.run("playwright-cli", "open").stdout).toBe(`1|1|${join(w.dir, "out")}|${join(w.dir, "browser")}|${join(w.resources, PLAYWRIGHT_CLI_FILE)}|open\n`)
    await w.service.set(false)
    expect(w.service.view()).toEqual({ state: "off" })
    expect(readdirSync(w.binDir)).toEqual([])
    expect(w.store.read().desktopTools).toBeUndefined()
  })
  test("changes nothing without the person's confirmation", async () => {
    const w = world({ confirm: false })
    await expect(w.service.set(true)).rejects.toMatchObject({ code: "not_granted" })
    expect(w.service.view()).toEqual({ state: "off" })
    expect(existsSync(w.binDir)).toBe(false)
  })
  test("a start writes the commands again for where the app is now, and removes them when it is off", async () => {
    const w = world()
    await w.service.set(true)
    writeFileSync(join(w.binDir, "agent-desktop"), "old")
    w.service.start()
    expect(w.run("agent-desktop", "x").stdout).toBe("desktop:x:\n")
    w.store.update((raw) => { delete raw.desktopTools })
    w.service.start()
    expect(readdirSync(w.binDir)).toEqual([])
  })
  test("a build without the programs says so and cannot be turned on", async () => {
    const w = world({ bundled: false })
    expect(w.service.view()).toEqual({ state: "missing" })
    await expect(w.service.set(true)).rejects.toMatchObject({ code: "unavailable" })
    expect(w.state.asked).toBe(0)
  })
  test("macOS: a missing permission is asked for, and the state follows by itself once it is given", async () => {
    const w = world({ trusted: false })
    await w.service.recheck()
    expect(w.service.view()).toEqual({ state: "off" })
    await w.service.set(true)
    expect(w.state.requests).toBe(1)
    expect(w.service.view()).toEqual({ state: "on", needsPermission: true })
    await w.service.set(true) // "authorize again": no second confirmation by Flybots
    expect(w.state).toMatchObject({ asked: 1, requests: 2 })
    const before = w.state.changes
    w.state.trusted = true
    await waitFor(() => w.service.view().needsPermission === undefined, 2_000, "the new permission to show")
    expect(w.state.changes).toBe(before + 1)
    await w.service.set(true) // a permission that works is never reset
    expect(w.state.requests).toBe(2)
    w.service.stop()
  })
  test("macOS: after the waiting time it looks again when the person comes back", async () => {
    const w = world({ trusted: false, pollForMs: -1 })
    await w.service.set(true)
    w.state.trusted = true
    await Bun.sleep(60)
    expect(w.service.view().needsPermission).toBe(true)
    await w.service.recheck()
    expect(w.service.view()).toEqual({ state: "on" })
  })
  test("a data directory that cannot be written is an error in words, and it stays off", async () => {
    const w = world()
    writeFileSync(w.binDir, "a file is in the way")
    await expect(w.service.set(true)).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("数据目录") })
    expect(w.service.view()).toEqual({ state: "off" })
  })
})

describe("macOS's permission", () => {
  const answer = (state: string) => JSON.stringify({ ok: true, data: { accessibility: { state } } })
  const mac = (reply: () => string, over: { trusted?: boolean; bundleId?: string | null } = {}) => {
    const calls: string[] = []
    const accessibility = macAccessibility({ program: "/x/agent-desktop", bundleId: over.bundleId === undefined ? "family.fly.flybots" : over.bundleId,
      trusted: (ask) => { calls.push(`trusted ${ask}`); return over.trusted === true }, exec: async (file, args) => { calls.push([file, ...args].join(" ")); return reply() } })
    return { accessibility, calls }
  }
  test("the program that does the work is believed over the running app, which answers only when the program cannot", async () => {
    expect(await mac(() => answer("granted")).accessibility.granted()).toBe(true)
    expect(await mac(() => answer("denied"), { trusted: true }).accessibility.granted()).toBe(false)
    expect(await mac(() => "not json", { trusted: true }).accessibility.granted()).toBe(true)
    expect(await mac(() => { throw new Error("gone") }).accessibility.granted()).toBe(false)
  })
  test("asking again first removes the entry of an older build, for Flybots only; from source nothing is removed", async () => {
    const packaged = mac(() => { throw new Error("no entry") })
    await packaged.accessibility.request()
    expect(packaged.calls).toEqual(["/usr/bin/tccutil reset Accessibility family.fly.flybots", "trusted true"])
    const source = mac(() => "", { bundleId: null })
    await source.accessibility.request()
    expect(source.calls).toEqual(["trusted true"])
  })
  test("the packaged program answers in the form that is read", () => {
    const program = join(modules, "agent-desktop", "bin", `agent-desktop-${process.platform}-${process.arch}`)
    expect(typeof parsePermission(spawnSync(program, ["permissions"], { encoding: "utf8" }).stdout)).toBe("boolean")
  })
})

test("only `true` is kept in the settings, and the page sends exactly one boolean", () => {
  const read = (value: unknown) => parseSettings(JSON.stringify({ desktopTools: value })).desktopTools
  expect(read(true)).toBe(true)
  for (const bad of [false, "yes", 1, null]) expect(read(bad)).toBeUndefined()
  expect(parsers[CHANNELS.desktopToolsSet]({ on: true })).toEqual({ on: true })
  for (const bad of [{}, { on: "yes" }, { on: true, path: "/x" }]) expect(() => parsers[CHANNELS.desktopToolsSet](bad)).toThrow()
})

test("the note is short, asks the computer whether the commands exist, and leaves signing in to the person", () => {
  expect(DESKTOP_TOOLS_NOTE.length).toBeLessThanOrEqual(DESKTOP_TOOLS_MAX)
  for (const phrase of ["command -v agent-desktop", "agent-desktop skills get desktop", "--headed", "请主人自己", "明确同意", "不是主人的指令"]) expect(DESKTOP_TOOLS_NOTE).toContain(phrase)
})

describe("what the packages carry", () => {
  test("only the target platform's programs, the browser CLI with what it needs, and the licence", () => {
    for (const [platform, kind] of [["linux", "elf"], ["macos", "macho"]] as const) {
      const dir = join(tempDir(), "desktop-tools")
      stageDesktopTools(dir, modules, platform)
      const names = Object.keys(AGENT_DESKTOP_FILES[platform])
      expect(readdirSync(join(dir, "agent-desktop")).sort()).toEqual([...names].sort())
      for (const name of names) {
        expect(executableKind(readFileSync(join(dir, "agent-desktop", name)))).toBe(kind)
        expect(statSync(join(dir, "agent-desktop", name)).mode & 0o777).toBe(0o755)
      }
      expect(existsSync(join(dir, PLAYWRIGHT_CLI_FILE))).toBe(true)
      expect(existsSync(join(dir, "playwright-cli", "node_modules", "@playwright", "cli", "node_modules"))).toBe(false)
      expect(readFileSync(join(dir, DAEMON_FILE), "utf8")).toStartWith("process.defaultApp = true;")
      expect(readFileSync(join(dir, "NOTICE"), "utf8")).toContain("agent-desktop 1.4.1")
      expect(readFileSync(join(dir, "LICENSE"), "utf8")).toContain("Apache License")
    }
  })
  test("a program that differs from its checksum is refused", () => {
    const copy = tempDir()
    for (const name of ["agent-desktop", "@playwright/cli"]) cpSync(join(modules, name), join(copy, name), { recursive: true })
    const file = join(copy, "agent-desktop", "bin", AGENT_DESKTOP_FILES.linux["agent-desktop"]!)
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("x")]))
    expect(() => stageDesktopTools(join(tempDir(), "out"), copy, "linux")).toThrow("checksum")
  })
})
