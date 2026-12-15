import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { BotKeyStore } from "../src/main/key-store.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, parseSettings, resolveDataDir, SettingsStore } from "../src/main/settings.ts"
import { SidecarManager } from "../src/main/sidecar.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

const READY = `{"event":"ready","origin":"http://127.0.0.1:4321","pid":1,"owner":{"accountId":"a","username":"u"},"executor":"connected","model":"ready","agent":"Assistant"}`
const fast = { readyTimeoutMs: 2_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5], maxImmediateFailures: 1 } as const

function deepDataDir(base: string, minBytes = 256): string {
  let dir = join(base, "data")
  while (Buffer.byteLength(dir, "utf8") < minBytes) dir = join(dir, "nested-directory-segment")
  mkdirSync(dir, { recursive: true })
  return dir
}

describe("data directory length", () => {
  test("settings, IPC and env resolution accept a data directory of at least 256 bytes", () => {
    const base = tempDir()
    const deep = deepDataDir(base)
    expect(Buffer.byteLength(deep, "utf8")).toBeGreaterThanOrEqual(256)
    expect(parseSettings(JSON.stringify({ dataDir: deep })).dataDir).toBe(deep)
    expect(parsers[CHANNELS.settingsUpdate]({ dataDir: deep })).toEqual({ dataDir: deep })
    expect(resolveDataDir({}, { FLYBOTS_VOXLOOM_DATA_DIR: deep })).toBe(deep)
    expect(resolveDataDir({ dataDir: deep }, {})).toBe(deep)
    expect(() => parseSettings(JSON.stringify({ dataDir: "relative/path" }))).toThrow()
    expect(() => parseSettings(JSON.stringify({ dataDir: "/a".repeat(2_100) }))).toThrow()
  })

  test("SettingsService stores a deep data directory and the view returns it unchanged", async () => {
    const base = tempDir()
    const deep = deepDataDir(base)
    const store = new SettingsStore(memorySettingsIo())
    const keys = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    const service = new SettingsService({ store, keys, desktop: noDesktop })
    const view = await service.update({ dataDir: deep })
    expect(view.dataDir).toBe(deep)
    expect(service.view().dataDir).toBe(deep)
    expect(store.read().dataDir).toBe(deep)
  })

  test("the sidecar passes a 256+ byte data directory to the engine verbatim", async () => {
    const dir = tempDir()
    const deep = deepDataDir(dir)
    const args = join(dir, "args")
    const bin = script(dir, "voxloom", `echo "$@" > ${args}\necho '${READY}'\ncat >/dev/null`)
    const m = new SidecarManager({ binSetting: bin, env: { PATH: "/usr/bin:/bin" }, dataDir: deep, ...fast }, { readEndpoint: () => null })
    const view = await m.start()
    expect(view.state).toBe("running")
    expect(m.dataDir).toBe(deep)
    expect(readFileSync(args, "utf8").trim()).toBe(`--data-dir ${deep} up --exit-with-parent --json --port 0`)
    expect(m.cliCommand(["endpoint"])).toEqual({ file: bin, args: ["--data-dir", deep, "endpoint"] })
    await m.stop()
  })
})