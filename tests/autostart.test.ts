import { describe, expect, test } from "bun:test"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { CHANNELS, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { Autostart, autostartPath, desktopEntry, execArgument, parseExecProgram, shouldStartHidden, type AutostartEnv } from "../src/main/autostart.ts"

function setup(over: Partial<AutostartEnv> = {}) {
  const files = new Map<string, string>()
  const loginItem = { openAtLogin: false, calls: [] as unknown[] }
  const env: AutostartEnv = {
    platform: "linux", packaged: true, env: {}, home: "/home/ada", launcher: "/home/ada/.local/share/flybots/0.1.0/flybots",
    fs: { read: (path) => files.get(path) ?? null, write: (path, text) => { files.set(path, text) }, remove: (path) => { files.delete(path) } },
    loginItem: { getLoginItemSettings: () => ({ openAtLogin: loginItem.openAtLogin }), setLoginItemSettings: (settings) => { loginItem.calls.push(settings); loginItem.openAtLogin = settings.openAtLogin } },
    ...over,
  }
  return { env, files, loginItem, autostart: new Autostart(env) }
}

describe("Linux autostart entry", () => {
  test("the path honours XDG_CONFIG_HOME, only when it is absolute", () => {
    expect(autostartPath({ env: {}, home: "/home/ada" })).toBe("/home/ada/.config/autostart/flybots.desktop")
    expect(autostartPath({ env: { XDG_CONFIG_HOME: "/x/cfg/" }, home: "/home/ada" })).toBe("/x/cfg/autostart/flybots.desktop")
    expect(autostartPath({ env: { XDG_CONFIG_HOME: "relative" }, home: "/home/ada/" })).toBe("/home/ada/.config/autostart/flybots.desktop")
  })

  test("the entry starts the installed launcher hidden, and nothing else", () => {
    const entry = desktopEntry("/home/ada/.local/share/flybots/0.1.0/flybots")
    expect(entry).toBe([
      "[Desktop Entry]", "Type=Application", "Version=1.0", "Name=Flybots", "Comment=Talk to your personal agents",
      'Exec="/home/ada/.local/share/flybots/0.1.0/flybots" --hidden', "Terminal=false", "X-GNOME-Autostart-enabled=true", "",
    ].join("\n"))
  })

  test("the Exec path is quoted and escaped per the desktop entry rules, and reads back unchanged", () => {
    expect(execArgument("/opt/my apps/flybots")).toBe('"/opt/my apps/flybots"')
    expect(execArgument('/a"b')).toBe('"/a\\\\"b"')
    expect(execArgument("/a$b`c")).toBe('"/a\\\\$b\\\\`c"')
    expect(execArgument("/100%/x")).toBe('"/100%%/x"')
    expect(execArgument("/a\\b")).toBe('"/a\\\\\\\\b"') // a literal backslash is four in the file
    for (const path of ["/opt/my apps/flybots", '/a"b', "/a$b`c", "/100%/x", "/a\\b", "/ünï/日本/flybots", "/a b\"$`\\%/z"]) {
      expect(parseExecProgram(`${execArgument(path)} --hidden`)).toBe(path)
    }
    expect(() => execArgument("/a\nb")).toThrow()
    expect(parseExecProgram("flybots --hidden")).toBeNull()
  })

  test("turning it on writes the entry; the state is read back from the file; turning it off removes it", () => {
    const { autostart, files } = setup()
    expect(autostart.state()).toEqual({ supported: true, enabled: false })
    expect(autostart.set(true)).toEqual({ supported: true, enabled: true })
    expect(files.get("/home/ada/.config/autostart/flybots.desktop")).toContain('Exec="/home/ada/.local/share/flybots/0.1.0/flybots" --hidden')
    expect(autostart.set(false)).toEqual({ supported: true, enabled: false })
    expect(files.size).toBe(0)
    expect(autostart.set(false)).toEqual({ supported: true, enabled: false }) // already off: no error
  })

  test("it reflects the system, not a wish: deleting or disabling the entry outside the app shows as off", () => {
    const { autostart, files } = setup()
    autostart.set(true)
    const path = "/home/ada/.config/autostart/flybots.desktop"
    files.set(path, files.get(path)!.replace("X-GNOME-Autostart-enabled=true", "X-GNOME-Autostart-enabled=false"))
    expect(autostart.state().enabled).toBe(false)
    files.set(path, files.get(path)!.replace("X-GNOME-Autostart-enabled=false", "Hidden=true"))
    expect(autostart.state().enabled).toBe(false)
    files.delete(path)
    expect(autostart.state().enabled).toBe(false)
    files.set(path, "garbage")
    expect(autostart.state().enabled).toBe(false)
  })

  test("an entry for another install is not 'on' for this one, says so, and is replaced when turned on", () => {
    const { autostart, files } = setup()
    const path = "/home/ada/.config/autostart/flybots.desktop"
    files.set(path, desktopEntry("/home/ada/.local/share/flybots/0.0.9/flybots"))
    const state = autostart.state()
    expect(state).toMatchObject({ supported: true, enabled: false })
    expect((state as { note?: string }).note).toContain("0.0.9")
    expect(autostart.set(true)).toEqual({ supported: true, enabled: true })
    expect(files.get(path)).toContain("0.1.0")
  })

  test("it uses XDG_CONFIG_HOME when set", () => {
    const { autostart, files } = setup({ env: { XDG_CONFIG_HOME: "/x/cfg" } })
    autostart.set(true)
    expect([...files.keys()]).toEqual(["/x/cfg/autostart/flybots.desktop"])
  })

  test("a write the system refuses is an error in words, not a silent 'off'", () => {
    const { env } = setup()
    const failing = new Autostart({ ...env, fs: { ...env.fs, write: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }) } } })
    expect(() => failing.set(true)).toThrow(/refused the change \(EACCES\)/u)
  })

  test("running from source: disabled with the reason, and set() refuses", () => {
    const { autostart } = setup({ packaged: false })
    expect(autostart.state()).toMatchObject({ supported: false, enabled: false, reason: expect.stringContaining("not when Flybots runs from source") })
    expect(() => autostart.set(true)).toThrow(/from source/u)
  })

  test("packaged but not started through the launcher: disabled with the reason", () => {
    expect(setup({ launcher: undefined }).autostart.state()).toMatchObject({ supported: false, reason: expect.stringContaining("launcher") })
    expect(setup({ launcher: "flybots" }).autostart.state()).toMatchObject({ supported: false })
  })
})

describe("macOS login item", () => {
  test("goes through Electron's login item and reads the state back from it", () => {
    const { autostart, loginItem } = setup({ platform: "darwin", launcher: undefined })
    expect(autostart.state()).toEqual({ supported: true, enabled: false })
    expect(autostart.set(true)).toEqual({ supported: true, enabled: true })
    expect(loginItem.calls).toEqual([{ openAtLogin: true, args: ["--hidden"] }])
    loginItem.openAtLogin = false // the user switched it off in System Settings
    expect(autostart.state().enabled).toBe(false)
    loginItem.openAtLogin = true
    expect(autostart.set(false)).toEqual({ supported: true, enabled: false })
  })
  test("a login item the system did not keep is reported", () => {
    const { env } = setup({ platform: "darwin", launcher: undefined })
    const refusing = new Autostart({ ...env, loginItem: { getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: () => undefined } })
    expect(() => refusing.set(true)).toThrow(/did not keep/u)
  })
  test("unpackaged: disabled", () => { expect(setup({ platform: "darwin", packaged: false }).autostart.state()).toMatchObject({ supported: false }) })
})

describe("starting hidden", () => {
  test("--hidden (or a macOS login start) keeps the app in the tray, but only where a tray exists", () => {
    expect(shouldStartHidden({ argv: ["flybots", "--hidden"], wasOpenedAtLogin: false, trayAvailable: true })).toBe(true)
    expect(shouldStartHidden({ argv: ["flybots"], wasOpenedAtLogin: true, trayAvailable: true })).toBe(true)
    expect(shouldStartHidden({ argv: ["flybots"], wasOpenedAtLogin: false, trayAvailable: true })).toBe(false)
    expect(shouldStartHidden({ argv: ["flybots", "--hidden"], wasOpenedAtLogin: false, trayAvailable: false })).toBe(false)
    expect(shouldStartHidden({ argv: ["flybots"], wasOpenedAtLogin: true, trayAvailable: false })).toBe(false)
  })
})

describe("the Settings view and launch at login", () => {
  function service(auto: Autostart) {
    const store = new SettingsStore(memorySettingsIo())
    const keys = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    const desktop: DesktopHooks = { ...noDesktop, launchAtLogin: () => auto.state(), setLaunchAtLogin: (enabled) => auto.set(enabled) }
    return { settings: new SettingsService({ store, keys, desktop }), store }
  }

  test("the view carries the system's state; updating applies it and stores nothing of its own", async () => {
    const { autostart, files } = setup()
    const { settings, store } = service(autostart)
    expect(settings.view().launchAtLogin).toEqual({ supported: true, enabled: false })
    expect((await settings.update({ launchAtLogin: true })).launchAtLogin).toEqual({ supported: true, enabled: true })
    expect(files.size).toBe(1)
    expect(Object.keys(store.read())).not.toContain("launchAtLogin")
    files.clear() // removed outside the app: the next read says off, there is no cached wish
    expect(settings.view().launchAtLogin.enabled).toBe(false)
  })

  test("unsupported (running from source) is refused with the reason", async () => {
    const { settings } = service(setup({ packaged: false }).autostart)
    expect(settings.view().launchAtLogin).toMatchObject({ supported: false })
    await expect(settings.update({ launchAtLogin: true })).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("from source") })
  })

  test("the page may only send a boolean", () => {
    expect(parsers[CHANNELS.settingsUpdate]({ launchAtLogin: true })).toEqual({ launchAtLogin: true })
    expect(() => parsers[CHANNELS.settingsUpdate]({ launchAtLogin: "yes" })).toThrow(IpcValidationError)
  })
})
