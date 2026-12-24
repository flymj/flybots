import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"
import { currentFullscreenMode, exitWindowFullscreen, FullscreenGuard, isWindowFullscreen, revealWindow, type WindowStateTarget } from "../src/main/window-state.ts"

interface FakeWindow extends WindowStateTarget {
  calls: string[]
  destroyed: boolean
  visible: boolean
  minimized: boolean
  focused: boolean
  fullScreen: boolean
  simpleFullScreen: boolean
  dropFullscreenOnShow?: boolean
}

function makeFakeWindow(init: Partial<Pick<FakeWindow, "destroyed" | "visible" | "minimized" | "focused" | "fullScreen" | "simpleFullScreen" | "dropFullscreenOnShow">> = {}): FakeWindow {
  const win: FakeWindow = {
    calls: [],
    destroyed: init.destroyed ?? false,
    visible: init.visible ?? true,
    minimized: init.minimized ?? false,
    focused: init.focused ?? true,
    fullScreen: init.fullScreen ?? false,
    simpleFullScreen: init.simpleFullScreen ?? false,
    ...(init.dropFullscreenOnShow !== undefined ? { dropFullscreenOnShow: init.dropFullscreenOnShow } : {}),
    isDestroyed() { return win.destroyed },
    isVisible() { return win.visible },
    isMinimized() { return win.minimized },
    isFocused() { return win.focused },
    isFullScreen() { return win.fullScreen },
    isSimpleFullScreen() { return win.simpleFullScreen },
    restore() { win.calls.push("restore"); win.minimized = false },
    show() {
      win.calls.push("show")
      win.visible = true
      if (win.dropFullscreenOnShow) { win.fullScreen = false; win.simpleFullScreen = false }
    },
    focus() { win.calls.push("focus"); win.focused = true },
    setFullScreen(flag: boolean) { win.calls.push(`setFullScreen(${flag})`); win.fullScreen = flag },
    setSimpleFullScreen(flag: boolean) { win.calls.push(`setSimpleFullScreen(${flag})`); win.simpleFullScreen = flag },
  }
  return win
}

describe("window-state fullscreen preservation", () => {
  test("revealWindow does not call show() or restore() or focus() when already visible and focused in fullscreen", () => {
    const win = makeFakeWindow({ visible: true, minimized: false, focused: true, fullScreen: true, dropFullscreenOnShow: true })
    revealWindow(win, "linux")
    expect(win.calls).toEqual([])
    expect(win.fullScreen).toBe(true)
  })

  test("revealWindow shows hidden windows and restores fullscreen if show() dropped it", () => {
    const win = makeFakeWindow({ visible: false, focused: false, fullScreen: true, dropFullscreenOnShow: true })
    revealWindow(win, "linux")
    expect(win.calls).toEqual(["show", "focus", "setFullScreen(true)"])
    expect(win.visible).toBe(true)
    expect(win.focused).toBe(true)
    expect(win.fullScreen).toBe(true)
  })

  test("revealWindow restores minimized windows and only focuses when unfocused", () => {
    const win = makeFakeWindow({ visible: true, minimized: true, focused: false, fullScreen: false })
    revealWindow(win, "darwin")
    expect(win.calls).toEqual(["restore", "focus"])
  })

  test("macOS simpleFullScreen is detected, preserved, and exited cleanly", () => {
    const win = makeFakeWindow({ visible: false, focused: false, fullScreen: false, simpleFullScreen: true, dropFullscreenOnShow: true })
    expect(currentFullscreenMode(win, "darwin")).toBe("simple")
    expect(isWindowFullscreen(win, "darwin")).toBe(true)
    expect(isWindowFullscreen(win, "linux")).toBe(false)

    revealWindow(win, "darwin")
    expect(win.simpleFullScreen).toBe(true)
    expect(win.calls).toEqual(["show", "focus", "setSimpleFullScreen(true)"])

    expect(exitWindowFullscreen(win, "darwin")).toBe(true)
    expect(win.simpleFullScreen).toBe(false)
  })

  test("FullscreenGuard restores native fullscreen if navigation drops it", () => {
    const guard = new FullscreenGuard("linux")
    const win = makeFakeWindow({ fullScreen: true })
    expect(guard.beforePageSwitch(win)).toBe("native")
    expect(guard.guarding).toBe(true)
    // Simulate a WM dropping fullscreen during loadFile
    win.fullScreen = false
    expect(guard.afterPageSwitch(win)).toBe(true)
    expect(win.fullScreen).toBe(true)
    expect(win.calls).toEqual(["setFullScreen(true)"])
    expect(guard.guarding).toBe(false)
  })

  test("FullscreenGuard does not fight an explicit exitFullscreen during page switch", () => {
    const guard = new FullscreenGuard("darwin")
    const win = makeFakeWindow({ fullScreen: true })
    guard.beforePageSwitch(win)
    guard.clear()
    exitWindowFullscreen(win, "darwin")
    expect(guard.afterPageSwitch(win)).toBe(false)
    expect(win.fullScreen).toBe(false)
  })

  test("FullscreenGuard is a no-op when fullscreen stayed intact or was not active", () => {
    const guard = new FullscreenGuard("darwin")
    const fsWin = makeFakeWindow({ fullScreen: true })
    guard.beforePageSwitch(fsWin)
    expect(guard.afterPageSwitch(fsWin)).toBe(false)
    expect(fsWin.calls).toEqual([])

    const normalWin = makeFakeWindow({ fullScreen: false })
    expect(guard.beforePageSwitch(normalWin)).toBe("none")
    expect(guard.afterPageSwitch(normalWin)).toBe(false)
  })
})

const root = resolve(import.meta.dir, "..")
const qcaHtml = join(root, "dist/renderer/qca.html")
const localHtml = join(root, "dist/renderer/index.html")
const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) && existsSync(qcaHtml) && existsSync(localHtml) ? test : test.skip

browserTest("Exit full screen button has identical coordinates on QCA and Local across desktop viewports and exits cleanly on Local", async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.addInitScript(() => {
      const ok = <T,>(value: T) => ({ ok: true as const, value })
      let fullscreen = true
      const listeners = new Set<(v: boolean) => void>()
      const log: string[] = []
      const w = globalThis as unknown as { __fsLog: string[]; flybots: unknown }
      w.__fsLog = log
      w.flybots = new Proxy({
        fullscreenStatus: async () => ok(fullscreen),
        exitFullscreen: async () => {
          log.push("exitFullscreen")
          fullscreen = false
          for (const listener of listeners) listener(false)
          return ok(undefined)
        },
        onFullscreenChanged: (listener: (v: boolean) => void) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        status: async () => ok({
          sidecar: { state: "running", dataDir: "/tmp", apiMajor: 1, apiRevision: 1, version: "0.1.8", bundled: true, ownDataDir: "/tmp", own: true },
          shortcut: { accelerator: "", state: "off" },
          launchAtLogin: { supported: false, enabled: false, reason: "" },
          ime: { mode: "off", available: false },
          versions: { app: "0.1.8", sdk: "1.5.4", voxloom: "0.1.8", apiMajor: 1, apiRevision: 1 },
          keyStorage: true,
        }),
        bots: async () => ok([{ id: "voxloom", kind: "voxloom", name: "This machine", removable: false, hasKey: false, capabilities: { groups: true } }]),
        agents: async () => ok([{ ownerAccountId: "a", agentId: "main", ref: "a:main", name: "Main", owned: true, callable: true, enabled: true, kind: "local" }]),
        conversations: async () => ok([]),
        groupsList: async () => ok([]),
        changes: async () => ok([]),
        onboarding: async () => ok({ conversations: [] }),
        getUpdateStatus: async () => ok({ state: "idle", currentVersion: "0.1.8", latestVersion: null, message: null, notes: null, downloadUrl: null, pageUrl: "http://example", canInstallInPlace: false, progress: null }),
        reportUnread: async () => ok(undefined),
        getSettings: async () => ok({ theme: "dracula" }),
        qcaShell: {
          credentialState: async () => ok({ state: "connected", region: "cn" }),
          catalog: async () => ok({ region: "cn", bots: [{ id: "b1", name: "TestBot", description: "Hello", accent: "#295ec6", region: "cn" }] }),
          sessions: async () => ok([]),
          notificationState: async () => ok({ state: "unavailable", detail: "" }),
          attach: async () => ok(undefined),
          detach: async () => ok(undefined),
        },
        a2aShell: { bots: async () => ok([]) },
        listContacts: async () => ok({ supported: true, reason: null, homeBotId: "voxloom", yourFingerprint: null, contacts: [] }),
        friends: async () => ok({ places: [], reason: null, requests: [] }),
        contactGroupInvites: async () => ok({ invites: [], supported: true, reason: null }),
      }, {
        get(target, prop) {
          if (prop in target) return (target as Record<PropertyKey, unknown>)[prop]
          if (String(prop).startsWith("on")) return () => () => {}
          return async () => ok([])
        },
      })
    })

    for (const vp of [{ width: 760, height: 600 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(vp)

      await page.goto(pathToFileURL(qcaHtml).href)
      const qcaBtn = page.locator(".botlist-head").getByRole("button", { name: "Exit full screen" })
      await qcaBtn.waitFor({ state: "visible" })
      const qcaBox = await qcaBtn.boundingBox()

      await page.goto(pathToFileURL(localHtml).href)
      const localBtn = page.locator(".sidebar-navigation").getByRole("button", { name: "Exit full screen" })
      await localBtn.waitFor({ state: "visible" })
      const localBox = await localBtn.boundingBox()

      expect(qcaBox).not.toBeNull()
      expect(localBox).not.toBeNull()
      expect(Math.abs(localBox!.x - qcaBox!.x)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(localBox!.y - qcaBox!.y)).toBeLessThanOrEqual(0.5)
      expect(localBox!.width).toBe(qcaBox!.width)
      expect(localBox!.height).toBe(qcaBox!.height)
    }

    // Clicking Exit full screen on Local calls exitFullscreen() and hides the button cleanly.
    const localExit = page.locator(".sidebar-navigation").getByRole("button", { name: "Exit full screen" })
    await localExit.click()
    await localExit.waitFor({ state: "detached" })
    const log = await page.evaluate(() => (globalThis as unknown as { __fsLog: string[] }).__fsLog)
    expect(log).toEqual(["exitFullscreen"])
  } finally {
    await browser.close()
  }
}, 25000)
