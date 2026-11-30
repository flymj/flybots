// Colour themes: the pure mapping, the settings field (stored, parsed, validated, served), the typed event, the preload and
// window wiring, the palettes in the stylesheets (complete, and readable), and the Settings > Appearance section.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { secureWebPreferences } from "../src/main/secure-window.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { AppearanceSection } from "../src/renderer/components/AppearanceSection.tsx"
import { CHANNELS, CHANNEL_SURFACES, EVENT_SURFACES, EVENT_THEME_CHANGED, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { isTheme, nativeThemeSource, themeArgument, themeAttribute, themeBackground, themeFromArguments, THEME_LABELS, THEMES, type Theme } from "../src/shared/theme.ts"

const root = join(import.meta.dir, "..")
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8")

describe("the theme mapping (pure)", () => {
  test("the five choices, in the order Settings shows them", () => {
    expect([...THEMES]).toEqual(["system", "light", "dark", "dracula", "nord"])
    expect(THEMES.map((t) => THEME_LABELS[t])).toEqual(["Match system", "Light", "Dark", "Dracula", "Nord"])
  })
  test("nativeTheme source: system follows the system, light is light, everything else is dark", () => {
    expect(THEMES.map((t) => nativeThemeSource(t))).toEqual(["system", "light", "dark", "dark", "dark"])
  })
  test("only the named themes carry a data-theme value", () => {
    expect(THEMES.map((t) => themeAttribute(t))).toEqual([null, null, null, "dracula", "nord"])
  })
  test("the background a window starts on, per theme and surface; `system` asks the system", () => {
    expect(themeBackground("dracula", false)).toBe("#282a36")
    expect(themeBackground("nord", true, "qca")).toBe("#2e3440")
    expect(themeBackground("light", true)).toBe("#fafaf8")
    expect(themeBackground("dark", false, "qca")).toBe("#191713")
    expect(themeBackground("system", true)).toBe(themeBackground("dark", false))
    expect(themeBackground("system", false, "qca")).toBe(themeBackground("light", true, "qca"))
  })
  test("the window backgrounds repeat the stylesheets' --bg / --qbg", () => {
    const styles = read("src", "renderer", "styles.css")
    const qca = read("src", "qca-ui", "qca.css")
    const bg = (css: string, selector: string, name: string): string => new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*\\{[^}]*?${name}:\\s*(#[0-9a-f]{6})`, "iu").exec(css)![1]!.toLowerCase()
    expect(bg(styles, ':root[data-theme="dracula"]', "--bg")).toBe(themeBackground("dracula", false))
    expect(bg(styles, ':root[data-theme="nord"]', "--bg")).toBe(themeBackground("nord", false))
    expect(bg(qca, ':root[data-theme="dracula"] .qca', "--qbg")).toBe(themeBackground("dracula", false, "qca"))
    expect(bg(qca, ':root[data-theme="nord"] .qca', "--qbg")).toBe(themeBackground("nord", false, "qca"))
    expect(/--bg: (#[0-9a-f]{6})/iu.exec(styles)![1]!.toLowerCase()).toBe(themeBackground("light", false))
    expect(/:root \{ --bad-text: #[0-9a-f]{6}; --bg: (#[0-9a-f]{6})/iu.exec(styles)![1]!.toLowerCase()).toBe(themeBackground("dark", false))
  })
  test("the window argument round-trips; a missing or unknown one reads as system", () => {
    for (const t of THEMES) expect(themeFromArguments(["--x", themeArgument(t), "--y"])).toBe(t)
    expect(themeFromArguments([])).toBe("system")
    expect(themeFromArguments(["--flybots-theme=solarized"])).toBe("system")
    expect(themeFromArguments(["--flybots-theme="])).toBe("system")
    expect(isTheme("nord")).toBe(true)
    expect(isTheme("Nord")).toBe(false)
    expect(isTheme(undefined)).toBe(false)
  })
})

describe("the theme setting", () => {
  test("parser: absent reads as system; the five values are kept; anything else is ignored", () => {
    expect(parseSettings(null).theme).toBeUndefined()
    expect(parseSettings("{}").theme).toBeUndefined()
    for (const t of THEMES) expect(parseSettings(JSON.stringify({ theme: t })).theme).toBe(t)
    for (const bad of ["Dracula", "solarized", "", 3, null, ["dark"], { name: "dark" }]) expect(parseSettings(JSON.stringify({ theme: bad })).theme).toBeUndefined()
  })
  const service = (initial: object = {}) => {
    const io = memorySettingsIo(JSON.stringify(initial))
    const store = new SettingsStore(io)
    const seen: Theme[] = []
    const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    return { io, store, seen, settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop, onThemeChanged: (t) => { seen.push(t) } }) }
  }
  test("the view serves system by default and the stored theme otherwise", () => {
    expect(service().settings.view().theme).toBe("system")
    expect(service({ theme: "nord" }).settings.view().theme).toBe("nord")
    expect(service({ theme: "bogus" }).settings.view().theme).toBe("system")
  })
  test("an update stores the theme, serves it back and tells the windows; system removes the key; other updates do not announce", async () => {
    const { io, settings, seen } = service({ somethingElse: 1 })
    expect((await settings.update({ theme: "dracula" })).theme).toBe("dracula")
    expect(JSON.parse(io.read()!)).toMatchObject({ theme: "dracula", somethingElse: 1 })
    expect((await settings.update({ stripImageMetadata: false })).theme).toBe("dracula")
    expect((await settings.update({ theme: "system" })).theme).toBe("system")
    expect("theme" in JSON.parse(io.read()!)).toBe(false)
    expect(seen).toEqual(["dracula", "system"])
  })
  test("the IPC validator takes the five values and refuses everything else", () => {
    const parse = parsers[CHANNELS.settingsUpdate]
    for (const t of THEMES) expect(parse({ theme: t })).toEqual({ theme: t })
    expect(parse({})).toEqual({})
    for (const bad of ["Dracula", "solarized", "", 3, null, true, ["dark"]]) expect(() => parse({ theme: bad })).toThrow(IpcValidationError)
    expect(() => parse({ theme: "dark", colour: "red" })).toThrow(IpcValidationError)
    expect(parse({ theme: "nord", appearOffline: true })).toEqual({ theme: "nord", appearOffline: true })
    expect(CHANNEL_SURFACES[CHANNELS.settingsUpdate]).toEqual(["main"])
  })
})

describe("the theme event, the preload and the windows", () => {
  test("the event is on the surface table, for every window, under the flybots: prefix", () => {
    expect(EVENT_THEME_CHANGED.startsWith("flybots:")).toBe(true)
    expect([...EVENT_SURFACES[EVENT_THEME_CHANGED]!].sort()).toEqual(["main", "qca", "quick", "secure"])
  })
  test("the secure window gains no invoke channel: nothing in CHANNEL_SURFACES mentions a theme", () => {
    for (const [channel, surfaces] of Object.entries(CHANNEL_SURFACES)) if (/theme/iu.test(channel)) throw new Error(`unexpected channel ${channel} for ${surfaces.join(",")}`)
    expect(Object.keys(CHANNELS).filter((k) => /theme/iu.test(k))).toEqual([])
  })
  const preload = read("src", "preload", "preload.ts")
  test("the preload reads the theme from its arguments, listens for the event, validates it and exposes nothing about it", () => {
    expect(preload).toContain("themeFromArguments(process.argv)")
    expect(preload).toContain("ipcRenderer.on(EVENT_THEME_CHANGED")
    expect(preload).toContain("isTheme(theme)")
    expect(preload).toContain('setAttribute("data-theme"')
    expect(preload.slice(preload.indexOf("const api: FlybotsApi"))).not.toMatch(/theme/iu)
  })
  test("every window is made with the theme argument and the theme's background; every window is told the theme when its page is ready", () => {
    const main = read("src", "main", "main.ts")
    expect(main).toContain("backgroundColor: backgroundFor(surface)")
    expect(main).toContain("secureWebPreferences(paths.preload, [themeArgument(currentTheme)])")
    expect(main).toContain('contents.on("dom-ready"')
    expect(main).toContain("nativeTheme.themeSource = nativeThemeSource(")
    expect(main).toContain("onThemeChanged: themeChanged")
    // the quick-ask and secure windows go through the same createWindow as the chat window
    expect(main.match(/createWindow\(/gu)!.length).toBe(4) // the definition and the three windows
    const secure = read("src", "main", "secure-window.ts")
    expect(secure).toContain("additionalArguments")
    expect(secure).toContain("sandbox: true")
  })
  test("the window preferences keep the hardened set and add only the theme argument", () => {
    const prefs = secureWebPreferences("/p/preload.cjs", [themeArgument("nord")])
    expect(prefs).toEqual({ preload: "/p/preload.cjs", contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false, allowRunningInsecureContent: false, additionalArguments: ["--flybots-theme=nord"] })
  })
  test("the mobile build gets no theme setting, no data-theme and no preload", () => {
    for (const file of ["main.tsx", "gateway.ts", "plugin.ts", "index.html"]) expect(read("src", "mobile", file)).not.toMatch(/data-theme|themeSource|EVENT_THEME/u)
  })
})

// ---- the palettes
const block = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  if (at < 0) throw new Error(`no block ${selector}`)
  return css.slice(at, css.indexOf("}", at))
}
const vars = (text: string): Record<string, string> => Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*([^;}]+)/gu)].map((m) => [m[1]!, m[2]!.trim()]))
const lum = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05) }

describe("the palettes in the stylesheets", () => {
  const styles = read("src", "renderer", "styles.css")
  const qca = read("src", "qca-ui", "qca.css")
  const darkMedia = /@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/u.exec(styles)![1]!
  const qcaDark = /@media \(prefers-color-scheme: dark\) \{\s*\.qca \{([^}]*)\}/u.exec(qca)![1]!

  for (const name of ["dracula", "nord"] as const) {
    test(`${name}: defines every variable the dark palette defines, in both stylesheets`, () => {
      const app = vars(block(styles, `:root[data-theme="${name}"]`))
      for (const key of Object.keys(vars(darkMedia))) expect(app[key]).toBeDefined()
      const q = vars(block(qca, `:root[data-theme="${name}"] .qca`))
      for (const key of Object.keys(vars(qcaDark))) expect(q[key]).toBeDefined()
      expect(q["color-scheme"] ?? block(qca, `:root[data-theme="${name}"] .qca`)).toContain("color-scheme: dark")
    })
    test(`${name}: text, muted text, status colours and the accent are readable (4.5:1)`, () => {
      const a = vars(block(styles, `:root[data-theme="${name}"]`))
      for (const surface of ["--bg", "--panel", "--user", "--agent"]) {
        for (const ink of ["--text", "--muted"]) expect(contrast(a[ink]!, a[surface]!)).toBeGreaterThanOrEqual(4.5)
      }
      for (const status of ["--warn", "--bad", "--ok", "--busy", "--accent"]) for (const surface of ["--bg", "--panel"]) expect(contrast(a[status]!, a[surface]!)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(a["--accent-text"]!, a["--accent"]!)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(a["--bad-text"]!, a["--bad"]!)).toBeGreaterThanOrEqual(4.5)
      const q = vars(block(qca, `:root[data-theme="${name}"] .qca`))
      for (const surface of ["--qbg", "--qsurface", "--qpanel"]) {
        for (const ink of ["--qink", "--qmuted"]) expect(contrast(q[ink]!, q[surface]!)).toBeGreaterThanOrEqual(4.5)
        for (const status of ["--qok", "--qwarn", "--qbad", "--qbusy"]) expect(contrast(q[status]!, q[surface]!)).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrast(q["--quser-text"]!, q["--quser"]!)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(q["--bot-accent-ink"]!, q["--bot-accent"]!)).toBeGreaterThanOrEqual(4.5)
    })
  }
  test("the official anchors are used: Dracula's purple accent on its background, Nord's frost accent on nord0", () => {
    const d = vars(block(styles, ':root[data-theme="dracula"]'))
    expect([d["--bg"], d["--text"], d["--accent"], d["--line"], d["--ok"]]).toEqual(["#282a36", "#f8f8f2", "#bd93f9", "#44475a", "#50fa7b"])
    const n = vars(block(styles, ':root[data-theme="nord"]'))
    expect([n["--bg"], n["--text"], n["--accent"], n["--line"], n["--ok"]]).toEqual(["#2e3440", "#eceff4", "#88c0d0", "#4c566a", "#a3be8c"])
  })
  test("the named blocks sit after the dark media block and out-rank it", () => {
    expect(styles.indexOf(':root[data-theme="dracula"]')).toBeGreaterThan(styles.indexOf("@media (prefers-color-scheme: dark)"))
    expect(qca.indexOf(':root[data-theme="nord"] .qca')).toBeGreaterThan(qca.indexOf("@media (prefers-color-scheme: dark)"))
  })
  test("a danger button's text follows the theme instead of a fixed white", () => {
    expect(styles).toContain("button.danger { background: var(--bad); color: var(--bad-text);")
  })
  test("no stylesheet or page applies an inline style (the CSP forbids it), and the pages keep no inline script", () => {
    for (const file of ["index.html", "qca.html", "quick/index.html", "secure/index.html"]) {
      const html = read("src", "renderer", file)
      expect(html).not.toMatch(/<style|\sstyle=/u)
      expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/u)
    }
  })
})

describe("Settings > Appearance", () => {
  const render = (theme: Theme, busy = false): string => renderToStaticMarkup(createElement(AppearanceSection, { theme, busy, onChoose: () => undefined }))
  test("five radios with the labels, the current one checked, each with a swatch drawn by class", () => {
    const html = render("dracula")
    expect(html).toContain('aria-label="Appearance"')
    expect(html).toContain('role="radiogroup"')
    expect(html.match(/type="radio"/gu)!.length).toBe(5)
    for (const label of ["Match system", "Light", "Dark", "Dracula", "Nord"]) expect(html).toContain(`<span>${label}</span>`)
    expect(html.match(/checked=""/gu)!.length).toBe(1)
    expect(html).toMatch(/value="dracula"[^>]*checked=""|checked=""[^>]*value="dracula"/u)
    for (const t of THEMES) expect(html).toContain(`theme-swatch-${t}`)
    expect(html).not.toContain("style=")
  })
  test("every swatch has a rule in the stylesheet; a save in flight disables the choices", () => {
    const styles = read("src", "renderer", "styles.css")
    for (const t of THEMES) expect(styles).toContain(`.theme-swatch-${t}`)
    expect(render("system", true).match(/disabled=""/gu)!.length).toBe(5)
    expect(render("system").match(/disabled=""/gu)).toBeNull()
  })
  test("the page offers the section and saves through the typed settings update", () => {
    const page = read("src", "renderer", "components", "SettingsPage.tsx")
    expect(page).toContain("<AppearanceSection")
    expect(page).toContain("save({ theme }")
  })
})
