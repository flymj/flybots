// The unread hint on the app icon: the page's total, the model main applies, the dot painter and the one IPC channel.
import { describe, expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { badgeLabel, trayMenuModel, trayTooltip, unreadHint } from "../src/main/tray-model.ts"
import { UNREAD_RED, withUnreadDot } from "../src/main/unread-dot.ts"
import { unreadTotal } from "../src/renderer/state/unread-total.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers, UNREAD_MAX } from "../src/shared/ipc.ts"
import type { GroupSummaryView } from "../src/shared/groups.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"

const row = (groupId: string, unread: number): GroupSummaryView => ({ groupId, unread } as unknown as GroupSummaryView)

describe("unreadTotal", () => {
  test("adds Agent dots, unread of groups that are not open, and groups with a held draft", () => {
    const facts = { unreadByBot: { a: ["x", "y", "x"], b: ["z"] }, groups: [row("g1", 4), row("g2", 2), row("g3", 0)], selectedGroupId: "g2", held: { g1: 2, g2: 1, g3: 3 } }
    // 3 Agents (x deduped) + (4 + 0 + 0) unread + draft badges on g1 and g3 (not the open g2)
    expect(unreadTotal(facts)).toBe(3 + 4 + 2)
  })
  test("is zero when nothing is new", () => {
    expect(unreadTotal({ unreadByBot: {}, groups: [row("g", 0)], selectedGroupId: null, held: {} })).toBe(0)
  })
})

describe("unread model", () => {
  test("labels", () => {
    expect([0, 1, 99, 100, 5000].map(badgeLabel)).toEqual(["", "1", "99", "99+", "99+"])
    expect(unreadHint(3, "linux").text).toBe("3 unread")
    expect(unreadHint(0, "linux").text).toBe("")
  })
  test("attention only when the count grew and the window is not in front", () => {
    const away = { focused: false, visible: true }
    expect(unreadHint(3, "linux", 2, away).attention).toBe(true)
    expect(unreadHint(3, "linux", 3, away).attention).toBe(false)
    expect(unreadHint(1, "linux", 3, away).attention).toBe(false)
    expect(unreadHint(3, "linux", 2, { focused: true, visible: true }).attention).toBe(false)
    expect(unreadHint(3, "linux", 2, { focused: true, visible: false }).attention).toBe(true)
  })
  test("per platform", () => {
    expect(unreadHint(5, "darwin")).toMatchObject({ dockBadge: "5", trayDot: false, trayTitle: "5", overlay: false })
    expect(unreadHint(5, "win32")).toMatchObject({ dockBadge: "", trayDot: true, trayTitle: "", overlay: true })
    expect(unreadHint(5, "linux")).toMatchObject({ badgeCount: 5, trayDot: true, overlay: false })
    expect(unreadHint(0, "win32")).toMatchObject({ trayDot: false, overlay: false })
  })
  test("tooltip and menu carry the count", () => {
    expect(trayTooltip(null, 3)).toContain("3 unread")
    expect(trayTooltip(null)).not.toContain("unread")
    expect(trayMenuModel(null, 3)[0]).toMatchObject({ label: "Show Flybots (3 unread)" })
    expect(trayMenuModel(null)[0]).toMatchObject({ label: "Show Flybots" })
  })
})

describe("withUnreadDot", () => {
  const w = 8
  const blank = new Uint8Array(w * w * 4)
  const at = (b: Uint8Array, x: number, y: number) => Array.from(b.slice((y * w + x) * 4, (y * w + x) * 4 + 4))
  test("paints an opaque red dot in the top-right corner in BGRA order and leaves the rest", () => {
    const out = withUnreadDot(blank, w, w, { radius: 2 })
    const [r, g, b] = UNREAD_RED
    expect(at(out, 5, 2)).toEqual([b, g, r, 255])
    expect(at(out, 0, 0)).toEqual([0, 0, 0, 0])
    expect(at(out, 0, 7)).toEqual([0, 0, 0, 0])
    expect(at(out, 7, 7)).toEqual([0, 0, 0, 0])
    expect(Array.from(out).filter((_, i) => i % 4 === 3 && out[i] === 255).length).toBeGreaterThan(5)
  })
  test("rgba order, input untouched, bad sizes refused", () => {
    const out = withUnreadDot(blank, w, w, { radius: 2, order: "rgba", color: [1, 2, 3] })
    expect(at(out, 5, 2)).toEqual([1, 2, 3, 255])
    expect(blank.every((v) => v === 0)).toBe(true)
    expect(() => withUnreadDot(new Uint8Array(10), w, w)).toThrow()
    expect(() => withUnreadDot(blank, 0, w)).toThrow()
  })
})

class MemoryKeys extends BotKeyStore {
  constructor() { super("", { isEncryptionAvailable: () => true, encryptString: () => Buffer.alloc(0), decryptString: () => "" }) }
  override available() { return true }
}

function setup(desktop: DesktopHooks) {
  const backend = new FakeBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const secure = secureDeps(registry)
  const keyStore = new MemoryKeys()
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const handlers = createHandlers({ ...secure, sidecar, keys, registry, runs, bots, bundles, settings, store, botKeys: keyStore, desktop, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined } as never)
  const sink = { send: () => true }
  return (payload: unknown, surface: "main" | "quick" | "qca" | "secure") => handlers[CHANNELS.unreadReport](payload, { sink, surface } as never)
}

describe("unread.report", () => {
  test("clamps to 0..9999 and refuses anything but a whole number or a stray field", () => {
    const parse = parsers[CHANNELS.unreadReport]
    expect(parse({ count: 3 })).toEqual({ count: 3 })
    expect(parse({ count: -4 })).toEqual({ count: 0 })
    expect(parse({ count: 1e9 })).toEqual({ count: UNREAD_MAX })
    for (const bad of [{ count: 1.5 }, { count: "3" }, { count: Number.NaN }, { count: Infinity }, { count: 2 ** 60 }, {}, null, { count: 1, path: "/x" }]) {
      expect(() => parse(bad)).toThrow(IpcValidationError)
    }
  })
  test("is served to the chat window only", async () => {
    expect(CHANNEL_SURFACES[CHANNELS.unreadReport]).toEqual(["main"])
    const seen: number[] = []
    const call = setup({ ...noDesktop, setUnreadCount: (n) => { seen.push(n) } })
    expect(await call({ count: 7 }, "main")).toEqual({ ok: true, value: undefined })
    for (const surface of ["quick", "secure", "qca"] as const) {
      expect(await call({ count: 7 }, surface)).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
    }
    expect(await call({ count: 5 }, "main")).toMatchObject({ ok: true })
    expect(seen).toEqual([7, 5])
  })
})
