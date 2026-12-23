// This computer as one the main computer's Agent can work on: the agent process, the confirmation, and what each run is told.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { computerName, ComputersService, currentComputer, type ComputersDeps } from "../src/main/computers.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { cleanup, script, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)
const SELF = "pc-aaaaaaaaaaaaaaaa", STUDIO = "pc-bbbbbbbbbbbbbbbb"
const servers = [{ id: "srv-1", name: "main", host: "main", resident: true }, { id: "srv-2", name: "other", host: "other", resident: true }]

function world(over: { supported?: boolean; isMain?: boolean; confirm?: boolean; engine?: string } = {}) {
  const dir = tempDir()
  const log = join(dir, "agent.log"), up = join(dir, "up"), gone = join(dir, "gone")
  // Stands in for `voxloom computer-agent`: says what it is, connects while `up` exists, ends with its stdin.
  const binary = script(dir, "voxloom", over.engine ?? [
    `trap 'echo ended > ${gone}; exit 0' TERM`,
    `echo "$*" >> ${log}`,
    `echo '{"event":"starting","id":"${SELF}","name":"x"}'`,
    `if [ -e ${up} ]; then echo '{"event":"connected"}'; else echo '{"event":"disconnected","reason":"unreachable","detail":"Host is down"}'; fi`,
    `cat >/dev/null; echo ended > ${gone}`,
  ].join("\n"))
  writeFileSync(up, "")
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ servers, homeBotId: "srv-1" })))
  const state = { home: "srv-1" as string | undefined, attached: true, told: [] as [string, string | null][], asked: [] as string[], known: [{ id: STUDIO, name: "Studio", platform: "darwin", connected: true }] as { id: string; name: string; platform: string; connected: boolean }[], fail: false }
  const backend = {
    meta: async () => ({ capabilities: over.supported === false ? {} : { computers: true } }),
    computers: async () => ({ main: { name: "main", platform: "linux" }, computers: [...state.known, ...(existsSync(log) && existsSync(up) ? [{ id: SELF, name: "Laptop", platform: "linux", connected: true }] : [])] }),
    setConversationComputer: async (conversation: string, computer: string | null) => { if (state.fail) throw new Error("refused"); state.told.push([conversation, computer]); return { computer, chosen: true } },
  }
  Object.assign(backend, { forgetComputer: async (id: string) => { state.known = state.known.filter((computer) => computer.id !== id); return await backend.computers() } })
  let changes = 0
  const service = new ComputersService({
    store, registry: { call: async (_id: string, fn: (value: never) => unknown) => await fn(backend as never) } as unknown as ComputersDeps["registry"],
    home: () => state.home === undefined ? undefined : { botId: state.home, name: "main", host: "main", sidecar: {
      view: { state: state.attached ? "attached" : "starting" }, isThisComputer: async () => over.isMain === true,
      cliCommand: (words: readonly string[]) => ({ file: "ssh", args: ["-T", "main", `exec .flybots/voxloom/x/voxloom --data-dir .flybots/data ${words.join(" ")}`] }),
    } },
    binary: () => binary, dataDir: join(dir, "computer"), env: { PATH: "/usr/bin:/bin" }, name: "Laptop",
    desktop: { confirmComputerAccess: async ({ host }) => { state.asked.push(host); return over.confirm !== false } },
    onChange: () => { changes += 1 }, pollMs: 30, retryMs: 30,
  })
  const starts = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
  return { service, store, state, starts, gone, setUp: (value: boolean) => { if (value) writeFileSync(up, ""); else Bun.spawnSync(["rm", "-f", up]) }, changes: () => changes }
}

describe("ComputersService", () => {
  test("nothing runs here until the person allows it; then runs are told this computer, or the one picked", async () => {
    const w = world()
    w.service.start()
    await waitFor(() => w.service.view() !== undefined, 2_000, "the main computer's answer")
    expect(w.service.view()).toMatchObject({ supported: true, self: { state: "off" }, choice: "self", current: null, computers: [{ id: STUDIO }] })
    await w.service.beforeRun("srv-1", "c1")
    expect(w.starts()).toEqual([])
    await w.service.setAccess(true)
    expect(w.state.asked).toEqual(["main"])
    await waitFor(() => w.service.view()?.current === SELF, 2_000, "this computer to be connected")
    expect(w.service.view()!.self).toEqual({ state: "connected" })
    expect(w.starts()).toHaveLength(1)
    expect(w.starts()[0]).toMatch(/^--data-dir \S+\/computer computer-agent --name Laptop --exit-with-parent -- ssh -T main exec \.flybots\/\S+ --data-dir \.flybots\/data computer-link$/u)
    await w.service.beforeRun("srv-1", "c1")
    await w.service.choose(STUDIO)
    await w.service.beforeRun("srv-1", "c1")
    await w.service.choose("main")
    await w.service.beforeRun("srv-1", "c1")
    await w.service.beforeRun("voxloom", "c1") // another engine's chat
    expect(w.state.told).toEqual([["c1", null], ["c1", SELF], ["c1", STUDIO], ["c1", null]])
    await expect(w.service.choose("pc-cccccccccccccccc")).rejects.toMatchObject({ code: "not_found" })
    // Stopping ends the process at once, and is remembered.
    await w.service.setAccess(false)
    await waitFor(() => existsSync(w.gone), 2_000, "the agent to end")
    expect(w.service.view()!.self).toEqual({ state: "off" })
    expect(w.store.read().computerAccess).toBeUndefined()
    w.service.stop()
  }, 15_000)

  test("a refused confirmation changes nothing", async () => {
    const w = world({ confirm: false })
    w.service.start()
    await waitFor(() => w.service.view() !== undefined, 2_000, "the answer")
    await expect(w.service.setAccess(true)).rejects.toMatchObject({ code: "not_granted" })
    expect(w.service.view()!.self.state).toBe("off")
    expect(w.starts()).toEqual([])
    w.service.stop()
  })

  test("the main computer itself, and an engine that is too old, start no agent", async () => {
    for (const [options, expected] of [[{ isMain: true }, { supported: true, self: { state: "main" } }], [{ supported: false }, { supported: false }]] as const) {
      const w = world(options)
      w.store.update((raw) => { raw.computerAccess = "srv-1" })
      w.service.start()
      await waitFor(() => w.service.view() !== undefined, 2_000, "the answer")
      expect(w.service.view()).toMatchObject(expected)
      await expect(w.service.setAccess(true)).rejects.toMatchObject({ code: "unavailable" })
      await w.service.beforeRun("srv-1", "c1")
      expect(w.state.told).toEqual(options === undefined || "supported" in options ? [] : [["c1", null]])
      expect(w.starts()).toEqual([])
      w.service.stop()
    }
  })

  test("a lost connection says why, a dead agent is started again, and quitting ends it", async () => {
    const w = world()
    w.setUp(false)
    w.store.update((raw) => { raw.computerAccess = "srv-1" })
    w.service.start()
    await waitFor(() => w.service.view()?.self.detail === "Host is down", 2_000, "the reason")
    expect(w.service.view()).toMatchObject({ self: { state: "connecting" }, current: null })
    w.service.stop()
    await waitFor(() => existsSync(w.gone), 2_000, "the agent to end")
    const broken = world({ engine: `echo x >> "$(dirname "$0")/agent.log"; echo "unknown command: computer-agent" >&2; exit 1` })
    broken.store.update((raw) => { raw.computerAccess = "srv-1" })
    broken.service.start()
    await waitFor(() => broken.starts().length >= 2, 2_000, "a second start")
    expect(broken.service.view()!.self).toMatchObject({ state: "connecting" })
    broken.service.stop()
  }, 10_000)

  test("another main computer never inherits the permission, and a failure to say where the person is stops the run", async () => {
    const w = world()
    w.store.update((raw) => { raw.computerAccess = "srv-1" })
    w.service.start()
    await waitFor(() => w.service.view()?.self.state === "connected", 2_000, "the connection")
    w.state.fail = true
    await expect(w.service.beforeRun("srv-1", "c1")).rejects.toThrow("refused")
    w.state.home = "srv-2"
    w.service.sync()
    await waitFor(() => existsSync(w.gone) && w.service.view()?.self.state === "off", 2_000, "the agent to end")
    w.state.home = undefined
    w.service.sync()
    expect(w.service.view()).toBeUndefined()
    w.service.stop()
  }, 10_000)
})

test("the choice falls back to the main computer when a computer is unknown", () => {
  expect(currentComputer(undefined, SELF, [{ id: SELF }])).toBe(SELF)
  expect(currentComputer(undefined, SELF, [])).toBeNull()
  expect(currentComputer(undefined, null, [{ id: STUDIO }])).toBeNull()
  expect(currentComputer("main", SELF, [{ id: SELF }])).toBeNull()
  expect(currentComputer(STUDIO, SELF, [{ id: SELF }])).toBeNull()
  expect(computerName("Anns-MacBook.local")).toBe("Anns-MacBook")
  expect(computerName("")).toBe("computer")
})

test("a computer that is not used any more is taken off the list, and is no longer the chosen one", async () => {
  const w = world({ isMain: true })
  w.service.start()
  await waitFor(() => w.service.view()?.computers.length === 1, 3_000, "the list")
  await w.service.choose(STUDIO)
  await expect(w.service.forget("pc-cccccccccccccccc")).rejects.toMatchObject({ code: "not_found" })
  await w.service.forget(STUDIO)
  expect(w.service.view()).toMatchObject({ computers: [], choice: "self", current: null })
  expect(w.store.read().currentComputer).toBeUndefined()
  w.service.stop()
})

test("settings and payloads keep only what they know", () => {
  const read = (extra: object) => parseSettings(JSON.stringify({ servers, homeBotId: "srv-1", ...extra }))
  expect(read({ computerAccess: "srv-1", currentComputer: STUDIO })).toMatchObject({ computerAccess: "srv-1", currentComputer: STUDIO })
  expect(read({ computerAccess: "srv-2" }).computerAccess).toBeUndefined()
  expect(read({ currentComputer: "../x" }).currentComputer).toBeUndefined()
  expect(parsers[CHANNELS.computersAccess]({ allowed: true })).toEqual({ allowed: true })
  for (const bad of [{ allowed: "yes" }, {}, { allowed: true, host: "x" }]) expect(() => parsers[CHANNELS.computersAccess](bad)).toThrow()
  expect(parsers[CHANNELS.computersChoose]({ choice: "main" })).toEqual({ choice: "main" })
  expect(parsers[CHANNELS.computersForget]({ id: STUDIO })).toEqual({ id: STUDIO })
  expect(() => parsers[CHANNELS.computersForget]({})).toThrow()
})
