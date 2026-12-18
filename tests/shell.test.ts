import { afterAll, describe, expect, test } from "bun:test"
import { agentThreadId } from "../src/shared/agent-thread.ts"
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { appPaths } from "../src/main/paths.ts"
import { clampQuickHeight, QUICK_MAX_HEIGHT, QUICK_MIN_HEIGHT, QUICK_WIDTH, quickBounds, quickMaxHeight } from "../src/main/quick-window.ts"
import { denyNavigation, secureWebPreferences } from "../src/main/secure-window.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { effectiveShortcut, fileSettingsIo, memorySettingsIo, parseSettings, readSettings, SettingsStore } from "../src/main/settings.ts"
import { ShortcutManager, TAKEN_REASON, type ShortcutApi } from "../src/main/shortcut.ts"
import { closeDecision, trayMenuModel, trayTooltip } from "../src/main/tray-model.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { DEFAULT_SHORTCUT } from "../src/shared/accelerator.ts"
import { CHANNEL_SURFACES, CHANNELS, IpcValidationError, parsers, surfaceOfUrl } from "../src/shared/ipc.ts"
import type { AppStatus } from "../src/shared/model.ts"
import { appReducer, conversationRows, initialState } from "../src/renderer/state/app-state.ts"
import { shortcutNote } from "../src/renderer/state/status-text.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../src/renderer/state/bot-form.ts"
import { ICONS, png } from "../scripts/make-tray-icons.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const status = (over: Partial<AppStatus> = {}): AppStatus => ({
  sidecar: { state: "running", ready: { executor: "connected", model: "ready", agent: "Assistant" } }, login: "ok", dataDir: null,
  shortcut: { accelerator: DEFAULT_SHORTCUT, state: "registered" }, versions: { app: "0", sdk: "1.3.1", apiMajor: 1, apiRevision: 3 }, ...over,
})

class FakeShortcuts implements ShortcutApi {
  registered = new Map<string, () => void>()
  taken = new Set<string>()
  throwFor = new Set<string>()
  register(accelerator: string, callback: () => void): boolean {
    if (this.throwFor.has(accelerator)) throw new TypeError("bad accelerator")
    if (this.taken.has(accelerator)) return false
    this.registered.set(accelerator, callback)
    return true
  }
  unregister(accelerator: string): void { this.registered.delete(accelerator) }
}

describe("global shortcut", () => {
  test("registers the accelerator; pressing it triggers the toggle", () => {
    const api = new FakeShortcuts()
    let toggles = 0
    const manager = new ShortcutManager(api, () => { toggles += 1 })
    expect(manager.apply(DEFAULT_SHORTCUT)).toEqual({ accelerator: DEFAULT_SHORTCUT, state: "registered" })
    api.registered.get(DEFAULT_SHORTCUT)!()
    expect(toggles).toBe(1)
  })

  test("a shortcut another app already holds is reported as failed with the reason, not swallowed", () => {
    const api = new FakeShortcuts()
    api.taken.add(DEFAULT_SHORTCUT)
    const changes: string[] = []
    const manager = new ShortcutManager(api, () => undefined, () => changes.push(manager.status.state))
    const result = manager.apply(DEFAULT_SHORTCUT)
    expect(result).toEqual({ accelerator: DEFAULT_SHORTCUT, state: "failed", reason: TAKEN_REASON })
    expect(changes).toEqual(["failed"])
  })

  test("the failure reaches the status line and the Settings view text", () => {
    const failed = status({ shortcut: { accelerator: DEFAULT_SHORTCUT, state: "failed", reason: TAKEN_REASON } })
    expect(shortcutNote(failed)).toContain(DEFAULT_SHORTCUT)
    expect(shortcutNote(failed)).toContain("Another application already uses")
    expect(shortcutNote(status())).toBeNull()
    expect(shortcutNote(null)).toBeNull()
  })

  test("changing it keeps the old shortcut when the new one is refused, and says so", () => {
    const api = new FakeShortcuts()
    const manager = new ShortcutManager(api, () => undefined)
    manager.apply("Alt+Space")
    api.taken.add("Alt+K")
    const refused = manager.apply("Alt+K")
    expect(refused.state).toBe("failed")
    expect(refused.reason).toContain("previous shortcut (Alt+Space) stays active")
    expect(api.registered.has("Alt+Space")).toBe(true)
    expect(manager.apply("Alt+J")).toEqual({ accelerator: "Alt+J", state: "registered" })
    expect(api.registered.has("Alt+Space")).toBe(false)
  })

  test("an invalid accelerator never reaches the system; one the system rejects is a failure too; empty turns it off", () => {
    const api = new FakeShortcuts()
    const manager = new ShortcutManager(api, () => undefined)
    expect(manager.apply("nonsense")).toMatchObject({ state: "failed" })
    expect(api.registered.size).toBe(0)
    api.throwFor.add("Alt+Z")
    expect(manager.apply("Alt+Z")).toMatchObject({ state: "failed", reason: expect.stringContaining("rejected") })
    manager.apply("Alt+Q")
    expect(manager.apply("")).toEqual({ accelerator: "", state: "off" })
    expect(api.registered.size).toBe(0)
    manager.apply(null)
    manager.apply("Alt+Q"); manager.dispose()
    expect(api.registered.size).toBe(0)
  })

  test("the configured shortcut: default when unset, off when empty", () => {
    expect(effectiveShortcut({})).toBe(DEFAULT_SHORTCUT)
    expect(effectiveShortcut({ quickAskShortcut: "" })).toBeNull()
    expect(effectiveShortcut({ quickAskShortcut: "Alt+K" })).toBe("Alt+K")
  })
})

describe("tray model", () => {
  test("show, quick ask, the sidecar state in words (disabled), about, quit", () => {
    const items = trayMenuModel(status())
    expect(items.map((item) => item.kind === "separator" ? "-" : item.kind === "info" ? `info:${item.label}` : `${item.action}:${item.label}`)).toEqual([
      "show:Show Flybots", `quick:Quick ask (${DEFAULT_SHORTCUT})`, "-", "info:VoxLoom is running", "-", "about:About Flybots", "quit:Quit Flybots",
    ])
  })

  test("the state line follows the sidecar; the shortcut hint disappears when it is not active", () => {
    const down = trayMenuModel(status({ sidecar: { state: "not_installed", searched: [] }, shortcut: { accelerator: "", state: "off" } }))
    expect(down.find((item) => item.kind === "info")).toMatchObject({ label: "VoxLoom is not installed." })
    expect(down.find((item) => item.kind === "action" && item.action === "quick")).toMatchObject({ label: "Quick ask" })
    expect(trayMenuModel(null).find((item) => item.kind === "info")).toMatchObject({ label: "Starting…" })
  })

  test("the tooltip tells the user the app keeps running after the window is closed", () => {
    expect(trayTooltip(status())).toContain("keeps running here after the window is closed")
  })
})

describe("closing the main window", () => {
  test("hides to the tray when there is one; quits when there is none; always closes while quitting", () => {
    expect(closeDecision({ trayAvailable: true, quitting: false })).toBe("hide")
    expect(closeDecision({ trayAvailable: false, quitting: false })).toBe("quit")
    expect(closeDecision({ trayAvailable: true, quitting: true })).toBe("allow")
    expect(closeDecision({ trayAvailable: false, quitting: true })).toBe("allow")
  })
})

describe("quick-ask window geometry", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 }
  test("fixed width, centred horizontally, near the top of the display with the cursor", () => {
    const bounds = quickBounds(area, 200)
    expect(bounds.width).toBe(QUICK_WIDTH)
    expect(bounds.x).toBe((1920 - QUICK_WIDTH) / 2)
    expect(bounds.y).toBe(108)
    expect(quickBounds({ x: 1920, y: 40, width: 1280, height: 720 }, 200)).toMatchObject({ x: 1920 + (1280 - QUICK_WIDTH) / 2, y: 40 + 72 })
  })
  test("height grows with content between a minimum and a cap, and never above 70% of a small display", () => {
    expect(clampQuickHeight(10, area)).toBe(QUICK_MIN_HEIGHT)
    expect(clampQuickHeight(300.4, area)).toBe(300)
    expect(clampQuickHeight(5000, area)).toBe(QUICK_MAX_HEIGHT)
    const small = { x: 0, y: 0, width: 800, height: 500 }
    expect(quickMaxHeight(small)).toBe(350)
    expect(quickBounds(small, 5000).height).toBe(350)
    expect(quickBounds({ x: 0, y: 0, width: 400, height: 500 }, 100).width).toBe(400)
  })
})

describe("window security is shared", () => {
  test("the preferences are the F1 set: context isolation, no Node, sandbox, web security", () => {
    expect(secureWebPreferences("/p/preload.cjs")).toEqual({ preload: "/p/preload.cjs", contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false, allowRunningInsecureContent: false })
  })

  test("navigation, redirects, webviews and new windows are denied; only http(s) goes to the browser", () => {
    const handlers = new Map<string, (event: { preventDefault(): void }) => void>()
    let open: ((details: { url: string }) => { action: string }) | null = null
    const contents = { on: (name: string, handler: never) => { handlers.set(name, handler) }, setWindowOpenHandler: (handler: never) => { open = handler } }
    const opened: string[] = []
    denyNavigation(contents as never, (url) => opened.push(url))
    for (const name of ["will-navigate", "will-redirect", "will-attach-webview"]) {
      let prevented = false
      handlers.get(name)!({ preventDefault: () => { prevented = true } })
      expect(prevented).toBe(true)
    }
    expect(open!({ url: "https://example.com/x" })).toEqual({ action: "deny" })
    expect(open!({ url: "file:///etc/passwd" })).toEqual({ action: "deny" })
    expect(open!({ url: "javascript:alert(1)" })).toEqual({ action: "deny" })
    expect(opened).toEqual(["https://example.com/x"])
  })

  test("the app's pages are known by exact URL; anything else is no surface; every channel has a surface list", () => {
    const paths = appPaths("/app")
    const pages = { main: paths.rendererUrl, quick: paths.quickUrl, secure: paths.secureUrl, qca: paths.qcaUrl }
    expect(surfaceOfUrl(paths.rendererUrl, pages)).toBe("main")
    expect(surfaceOfUrl(paths.quickUrl, pages)).toBe("quick")
    expect(surfaceOfUrl(paths.secureUrl, pages)).toBe("secure")
    expect(surfaceOfUrl(paths.qcaUrl, pages)).toBe("qca")
    expect(surfaceOfUrl(`${paths.secureUrl}?x=1`, pages)).toBeNull()
    expect(surfaceOfUrl("file:///app/dist/renderer/quick.html?x=1", pages)).toBeNull()
    expect(surfaceOfUrl("https://example.com/", pages)).toBeNull()
    expect(surfaceOfUrl(undefined, pages)).toBeNull()
    for (const channel of Object.values(CHANNELS)) expect(CHANNEL_SURFACES[channel].length).toBeGreaterThan(0)
    // approvals, bot management and settings are the chat window's alone
    for (const channel of [CHANNELS.runsApprove, CHANNELS.botsAdd, CHANNELS.botsRemove, CHANNELS.botsTest, CHANNELS.settingsUpdate]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  })

  test("the CSPs differ in exactly one word: only the chat window may draw pictures, and only from the flybots-blob scheme", () => {
    const html = (file: string): string => readFileSync(join(import.meta.dir, "..", "src", "renderer", file), "utf8")
    const csp = (text: string): string => /Content-Security-Policy" content="([^"]+)"/u.exec(text)![1]!
    const chat = csp(html("index.html"))
    expect(chat).toContain("img-src flybots-blob:;")
    // The quick-ask window's policy is the chat window's with pictures off; the secure window draws nothing either.
    expect(csp(html("quick/index.html"))).toBe(chat.replace("img-src flybots-blob:", "img-src 'none'"))
    expect(csp(html("secure/index.html"))).toContain("img-src 'none'")
    for (const text of [chat, csp(html("quick/index.html")), csp(html("secure/index.html"))]) {
      expect(text).not.toContain("unsafe-")
      expect(text).toContain("default-src 'none'")
      expect(text).toContain("connect-src 'none'")
      expect(text).not.toMatch(/(?<![-\w])(?:data|blob|https?|file):|\*/u)
    }
    // The scheme appears in no other directive of any page.
    expect(chat.split("flybots-blob").length - 1).toBe(1)
  })

  test("quick-ask IPC payloads are validated", () => {
    expect(parsers[CHANNELS.quickSave]({ selection: { botId: "voxloom", agentRef: "o/a" }, conversations: { "voxloom|o/a": "qa-1" } })).toMatchObject({ selection: { botId: "voxloom" } })
    expect(parsers[CHANNELS.quickSave]({ selection: null, conversations: {} })).toEqual({ selection: null, conversations: {} })
    expect(() => parsers[CHANNELS.quickSave]({ selection: null, conversations: { k: "bad id with spaces" } })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.quickSave]({ selection: null })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.quickSave]({ selection: null, conversations: {}, clipboard: "text" })).toThrow(IpcValidationError)
    expect(parsers[CHANNELS.quickResize]({ height: 200.6 })).toEqual({ height: 201 })
    expect(() => parsers[CHANNELS.quickResize]({ height: -1 })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.quickResize]({ height: "200" })).toThrow(IpcValidationError)
    expect(parsers[CHANNELS.runsStart]({ botId: "b", agent: { ownerAccountId: "o", agentId: "a" }, input: "x", conversation: "c", attachClipboard: true })).toMatchObject({ attachClipboard: true })
    expect(() => parsers[CHANNELS.runsStart]({ botId: "b", agent: { ownerAccountId: "o", agentId: "a" }, input: "x", conversation: "c", attachClipboard: "yes" })).toThrow(IpcValidationError)
    // the page has no field to supply clipboard text with
    expect(() => parsers[CHANNELS.runsStart]({ botId: "b", agent: { ownerAccountId: "o", agentId: "a" }, input: "x", conversation: "c", clipboardText: "t" })).toThrow(IpcValidationError)
  })
})

describe("settings", () => {
  test("a settings file round-trips, keeps unknown keys, never holds a key, and is written 0600", () => {
    const dir = tempDir()
    const file = join(dir, "settings.json")
    writeFileSync(file, JSON.stringify({ voxloomBin: "/usr/bin/voxloom", futureThing: { a: 1 } }))
    const store = new SettingsStore(fileSettingsIo(file))
    store.update((raw) => { raw.bots = [{ id: "a2a-1", name: "P", agentUrl: "https://p.example/a" }]; raw.quickAskShortcut = "Alt+K" })
    const raw = JSON.parse(readFileSync(file, "utf8"))
    expect(raw.futureThing).toEqual({ a: 1 })
    expect(raw.voxloomBin).toBe("/usr/bin/voxloom")
    expect(store.read()).toMatchObject({ voxloomBin: "/usr/bin/voxloom", quickAskShortcut: "Alt+K", bots: [{ id: "a2a-1" }] })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  test("existing malformed settings block startup and subsequent writes preserve the original bytes", () => {
    const file = join(tempDir(), "settings.json")
    for (const text of ['{"servers":[', "", "null", "[]"]) {
      writeFileSync(file, text)
      const store = new SettingsStore(fileSettingsIo(file))
      expect(() => readSettings(file)).toThrow("Restore a valid copy")
      expect(() => store.update(raw => { raw.theme = "nord" })).toThrow("Restore a valid copy")
      expect(readFileSync(file, "utf8")).toBe(text)
    }
  })

  test("a missing settings file can be created, but a read error cannot start a fresh profile", () => {
    const dir = tempDir()
    const file = join(dir, "settings.json")
    const store = new SettingsStore(fileSettingsIo(file))
    expect(readSettings(file).bots).toEqual([])
    expect(existsSync(file)).toBe(false)
    store.update(raw => { raw.theme = "nord" })
    expect(readSettings(file).theme).toBe("nord")
    const inaccessible = join(dir, "directory")
    mkdirSync(inaccessible)
    const dangling = join(dir, "broken-link")
    symlinkSync(join(dir, "missing-target"), dangling)
    for (const path of [inaccessible, dangling]) {
      expect(() => readSettings(path)).toThrow("could not read")
      expect(() => new SettingsStore(fileSettingsIo(path)).update(() => {})).toThrow("could not read")
    }
  })

  test("malformed individual preference fields are ignored", () => {
    expect(parseSettings(JSON.stringify({ bots: "x", quickAsk: 5, quickAskShortcut: 7 }))).toMatchObject({ bots: [] })
    expect(parseSettings(JSON.stringify({ quickAsk: { selection: { botId: "b", agentRef: "o/a" }, conversations: { "b|o/a": "ok-1", x: "bad id" } } })).quickAsk).toEqual({ selection: { botId: "b", agentRef: "o/a" }, conversations: { "b|o/a": "ok-1" } })
  })

  test("an invalid saved database location cannot fall back to a fresh engine", () => {
    const file = join(tempDir(), "settings.json")
    const text = JSON.stringify({ dataDir: "relative" })
    writeFileSync(file, text)
    expect(() => readSettings(file)).toThrow("absolute path")
    expect(() => new SettingsStore(fileSettingsIo(file)).update(raw => { raw.theme = "dark" })).toThrow("absolute path")
    expect(readFileSync(file, "utf8")).toBe(text)
  })

  function service(overrides: Partial<DesktopHooks> = {}) {
    const dir = tempDir()
    const store = new SettingsStore(fileSettingsIo(join(dir, "settings.json")))
    const keys = new BotKeyStore(join(dir, "k.json"), fakeSafeStorage(false))
    const calls: string[] = []
    const desktop: DesktopHooks = { ...noDesktop, applyShortcut: (acc) => { calls.push(`apply:${acc}`); return acc === "Alt+Taken" ? { accelerator: acc, state: "failed", reason: "taken" } : { accelerator: acc ?? "", state: acc === null ? "off" : "registered" } }, confirmBinaryChange: async (path, kind) => { calls.push(kind === "dws" ? `confirm:dws:${path}` : `confirm:${path}`); return true }, ...overrides }
    const dwsChanges: Array<string | undefined> = []
    return { svc: new SettingsService({ store, keys, desktop, onDwsBinChanged: (next) => { dwsChanges.push(next) } }), store, calls, dwsChanges, dir }
  }

  test("a shortcut is applied at once and stored only when the system accepted it", async () => {
    const { svc, store, calls } = service()
    await svc.update({ shortcut: "Alt+K" })
    expect(store.read().quickAskShortcut).toBe("Alt+K")
    await expect(svc.update({ shortcut: "Alt+Taken" })).rejects.toMatchObject({ code: "shortcut_unavailable", message: "taken" })
    expect(store.read().quickAskShortcut).toBe("Alt+K")
    await svc.update({ shortcut: "" })
    expect(store.read().quickAskShortcut).toBe("")
    expect(calls).toEqual(["apply:Alt+K", "apply:Alt+Taken", "apply:null"])
  })

  test("a new binary needs a native confirmation and an existing file; the data directory must be usable; both are stored for the next start", async () => {
    const { svc, store, calls, dir } = service()
    const bin = join(dir, "voxloom")
    await expect(svc.update({ voxloomBin: bin })).rejects.toMatchObject({ code: "invalid_request" })
    writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 })
    await svc.update({ voxloomBin: bin, dataDir: join(dir, "data") })
    expect(calls).toContain(`confirm:${bin}`)
    expect(store.read()).toMatchObject({ voxloomBin: bin, dataDir: join(dir, "data") })
    await expect(svc.update({ dataDir: "/definitely/not/there/at/all" })).rejects.toMatchObject({ code: "invalid_request" })
    // unchanged binary: no second confirmation
    calls.length = 0
    await svc.update({ voxloomBin: bin })
    expect(calls).toEqual([])
    const view = svc.view()
    expect(view).toMatchObject({ voxloomBin: bin, keyStorage: "unavailable", defaultShortcut: DEFAULT_SHORTCUT })
  })

  test("a declined confirmation changes nothing, and a bare command name is accepted without a file check", async () => {
    const { svc, store } = service({ confirmBinaryChange: async () => false })
    await expect(svc.update({ voxloomBin: "voxloom-nightly" })).rejects.toMatchObject({ code: "not_granted" })
    expect(store.read().voxloomBin).toBeUndefined()
    const accepting = service()
    await accepting.svc.update({ voxloomBin: "voxloom-nightly" })
    expect(accepting.store.read().voxloomBin).toBe("voxloom-nightly")
  })

  test("clearing a path removes the setting", async () => {
    const { svc, store } = service()
    await svc.update({ voxloomBin: "voxloom-x", dataDir: "/tmp" })
    await svc.update({ voxloomBin: null, dataDir: null })
    expect(store.read()).toMatchObject({ bots: [] })
    expect(store.read().voxloomBin).toBeUndefined()
    expect(store.read().dataDir).toBeUndefined()
  })

  test("dwsBin accepts an executable script, rejects missing or non-executable files, requires native confirmation, and clears cleanly", async () => {
    const { svc, store, calls, dwsChanges, dir } = service()
    const missing = join(dir, "missing-dws.sh")
    await expect(svc.update({ dwsBin: missing })).rejects.toMatchObject({ code: "invalid_request" })

    const nonExec = join(dir, "noexec-dws.sh")
    writeFileSync(nonExec, "#!/bin/sh\necho hi\n", { mode: 0o644 })
    await expect(svc.update({ dwsBin: nonExec })).rejects.toMatchObject({ code: "invalid_request", message: expect.stringContaining("not executable") })

    const dwsScript = join(dir, "my-dws.sh")
    writeFileSync(dwsScript, "#!/bin/sh\necho dws\n", { mode: 0o755 })

    const declining = service({ confirmBinaryChange: async () => false })
    await expect(declining.svc.update({ dwsBin: dwsScript })).rejects.toMatchObject({ code: "not_granted" })
    expect(declining.store.read().dwsBin).toBeUndefined()

    const savedView = await svc.update({ dwsBin: dwsScript })
    expect(calls).toContain(`confirm:dws:${dwsScript}`)
    expect(savedView.dwsBin).toBe(dwsScript)
    expect(store.read().dwsBin).toBe(dwsScript)
    expect(dwsChanges).toEqual([dwsScript])

    // Unchanged path skips confirmation
    calls.length = 0
    await svc.update({ dwsBin: dwsScript })
    expect(calls).toEqual([])

    const clearedView = await svc.update({ dwsBin: null })
    expect(clearedView.dwsBin).toBeNull()
    expect(store.read().dwsBin).toBeUndefined()
    expect(dwsChanges).toEqual([dwsScript, undefined])
  })
})

describe("chat window state with several bots", () => {
  const agentA = { ref: "p/x", ownerAccountId: "p", agentId: "x", name: "X", enabled: true, owned: false, callable: true }
  const bots = [
    { id: "voxloom", kind: "voxloom" as const, name: "VoxLoom", capabilities: null, removable: false, hasKey: false },
    { id: "a2a-1", kind: "a2a" as const, name: "Peer", capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true, bundles: false, management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, models: false }, removable: true, hasKey: false, host: "p" },
  ]

  test("the first VoxLoom is selected by default; selecting another bot resets its Agents and list but keeps chats", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    expect(s.selectedBotId).toBe("voxloom")
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [{ ...agentA, ref: "o/a", ownerAccountId: "o", agentId: "a" }] } })
    expect(s.selectedConversation).toBe("agent.a")
    s = appReducer(s, { type: "select_bot", id: "a2a-1" })
    expect(s).toMatchObject({ selectedBotId: "a2a-1", agents: [], selectedAgentRef: null, selectedConversation: null, view: "chat" })
    expect(s.drafts).toHaveLength(1)
    expect(s.botOf).toEqual({ "agent.a": "voxloom" })
  })

  test("an A2A bot's Agent is one session conversation too, kept per bot; nothing is listed as earlier", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    s = appReducer(s, { type: "select_bot", id: "a2a-1" })
    s = appReducer(s, { type: "agents_read", botId: "a2a-1", result: { ok: true, value: [agentA] } })
    const peerThread = agentThreadId(agentA, "a2a-1")
    expect(s.selectedConversation).toBe(peerThread)
    expect(peerThread).not.toBe("agent.x")
    s = appReducer(s, { type: "chat", conversationId: peerThread, action: { type: "sending", key: "k", input: "first question" } })
    expect(conversationRows(s, 10)).toEqual([])
    // The same Agent id under another bot is another conversation, with its own chat.
    const other = appReducer(appReducer(s, { type: "select_bot", id: "voxloom" }), { type: "agents_read", botId: "voxloom", result: { ok: true, value: [{ ...agentA, ref: "p/x" }] } })
    expect(other.selectedConversation).toBe("agent.x")
    expect(other.botOf).toMatchObject({ [peerThread]: "a2a-1", "agent.x": "voxloom" })
    expect(other.chats["agent.x"]).toBeUndefined()
  })

  test("flat agent rows retain their source and select the right conversation", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agentA] } })
    s = appReducer(s, { type: "select_bot", id: "a2a-1" })
    s = appReducer(s, { type: "agents_read", botId: "a2a-1", result: { ok: true, value: [agentA] } })
    expect(s.railGroups.voxloom).toMatchObject({ agents: [agentA] })
    expect(s.railGroups["a2a-1"]).toMatchObject({ agents: [agentA] })
    s = appReducer(s, { type: "select_bot", id: "voxloom" })
    s = appReducer(s, { type: "select_agent", ref: agentA.ref })
    expect(s.selectedConversation).toBe(agentThreadId(agentA, "voxloom"))
    expect(s.selectedBotId).toBe("voxloom")
  })

  test("a conversation from quick ask opens: the bot and Agent are selected and the conversation shown (as a remote draft when not listed)", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    const target = { botId: "a2a-1", agent: { ownerAccountId: "p", agentId: "x" }, conversationId: "qa-9" }
    s = appReducer(s, { type: "open_target", target, now: 5 })
    expect(s).toMatchObject({ selectedBotId: "a2a-1", pendingOpen: target, view: "chat" })
    s = appReducer(s, { type: "agents_read", botId: "a2a-1", result: { ok: true, value: [agentA] } })
    expect(s).toMatchObject({ selectedAgentRef: "p/x", selectedConversation: "qa-9", pendingOpen: null, botOf: { "qa-9": "a2a-1" } })
    expect(s.drafts[0]).toMatchObject({ id: "qa-9", remote: true })
    // asking again for the same conversation does not duplicate the draft
    const again = appReducer(s, { type: "open_target", target, now: 6 })
    expect(again.drafts).toHaveLength(1)
    expect(again.selectedConversation).toBe("qa-9")
  })

  test("an unknown Agent in an open request is dropped, not left pending forever", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    s = appReducer(s, { type: "open_target", target: { botId: "voxloom", agent: { ownerAccountId: "zz", agentId: "zz" }, conversationId: "qa-1" }, now: 1 })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [{ ...agentA, ref: "o/a", ownerAccountId: "o", agentId: "a" }] } })
    expect(s.pendingOpen).toBeNull()
  })

  test("a listed conversation is selected without a draft", () => {
    let s = appReducer(initialState, { type: "bots", bots })
    s = appReducer(s, { type: "conversations", conversations: [{ id: "qa-1", agent: { ownerAccountId: "o", agentId: "a" }, title: "t", runCount: 1, createdAt: 1, lastActivityAt: 1, busy: false }] })
    s = appReducer(s, { type: "open_target", target: { botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, conversationId: "qa-1" }, now: 1 })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [{ ...agentA, ref: "o/a", ownerAccountId: "o", agentId: "a" }] } })
    expect(s.drafts).toEqual([])
    expect(s.selectedConversation).toBe("qa-1")
  })
})

describe("bots view helpers", () => {
  test("the form applies the same address rule as the main process", () => {
    expect(checkBotForm({ name: "Ops", agentUrl: "https://x.example/a/" })).toEqual({ ok: true, name: "Ops", agentUrl: "https://x.example/a" })
    expect(checkBotForm({ name: "", agentUrl: "https://x.example/a" })).toMatchObject({ ok: false })
    expect(checkBotForm({ name: "Ops", agentUrl: "http://x.example/a" })).toMatchObject({ ok: false, message: expect.stringContaining("https") })
  })

  test("capabilities are described from the flags, never promised from the kind", () => {
    const a2a = { id: "a", kind: "a2a" as const, name: "P", capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true, bundles: false, management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, models: false }, removable: true, hasKey: false }
    expect(describeCapabilities(a2a)).toBe("Answers arrive as whole messages · no approvals in Flybots · does not keep conversation history.")
    expect(describeCapabilities({ ...a2a, capabilities: null })).toContain("unknown")
    expect(describeCapabilities({ ...a2a, kind: "voxloom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: false } })).toBe("Answers stream as they are written · approvals can be decided here · keeps conversations.")
  })

  test("test results read as plain sentences", () => {
    expect(describeTest({ ok: true, name: "Peer", description: "Helps", streaming: true, keyVerified: true }).text).toContain("Reached \"Peer\"")
    expect(describeTest({ ok: false, code: "unauthorized", message: "The bot refused this key." })).toEqual({ tone: "bad", text: "The bot refused this key. (unauthorized)" })
    expect(describeTest({ ok: false, code: "timeout", message: "did not answer" }).text).toBe("did not answer")
  })
})

describe("tray icons", () => {
  test("the committed PNGs are valid, the right sizes, and exactly what the generator produces", () => {
    for (const icon of ICONS) {
      const file = join(import.meta.dir, "..", "assets", icon.name)
      expect(existsSync(file)).toBe(true)
      const bytes = readFileSync(file)
      expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      expect(bytes.readUInt32BE(16)).toBe(icon.size)
      expect(bytes.readUInt32BE(20)).toBe(icon.size)
      expect(Buffer.compare(bytes, Buffer.from(png(icon.size, icon.white)))).toBe(0)
      // monochrome: every pixel is the one colour, only alpha varies; and something is drawn
      let offset = 33; let idat = Buffer.alloc(0)
      while (offset < bytes.length) { const length = bytes.readUInt32BE(offset); if (bytes.toString("latin1", offset + 4, offset + 8) === "IDAT") idat = Buffer.concat([idat, bytes.subarray(offset + 8, offset + 8 + length)]); offset += 12 + length }
      const raw = inflateSync(idat)
      let opaque = 0
      for (let y = 0; y < icon.size; y += 1) for (let x = 0; x < icon.size; x += 1) {
        const at = y * (icon.size * 4 + 1) + 1 + x * 4
        expect(raw[at]).toBe(icon.white ? 255 : 0)
        if (raw[at + 3]! > 128) opaque += 1
      }
      expect(opaque).toBeGreaterThan(icon.size)
    }
  })

  test("the platform picks the template glyph on macOS and the light one elsewhere", () => {
    const paths = appPaths("/app")
    expect(paths.trayIcons("darwin")).toEqual({ small: "/app/assets/tray-16.png", large: "/app/assets/tray-32.png", template: true })
    expect(paths.trayIcons("linux")).toMatchObject({ small: "/app/assets/tray-light-16.png", template: false })
  })
})
