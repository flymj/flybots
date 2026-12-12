// The app's colour themes, as a pure mapping shared by the main process (settings, nativeTheme, window background), the
// preload (the `data-theme` attribute before first paint) and the Settings page. The palettes themselves live in the
// stylesheets (`:root[data-theme="..."]` in src/renderer/styles.css and `.qca` in src/qca-ui/qca.css); the background
// colours below are only what a window shows before its stylesheet has loaded, so they repeat each palette's `--bg`.
// To add a theme: see "Implementation notes (themes)" in docs/design/2026-11-14-flybots-design.md.

export const THEMES = ["system", "light", "dark", "dracula", "nord"] as const
export type Theme = typeof THEMES[number]
export const DEFAULT_THEME: Theme = "system"

export const isTheme = (value: unknown): value is Theme => typeof value === "string" && (THEMES as readonly string[]).includes(value)

/** Labels shown in Settings. */
export const THEME_LABELS: { readonly [theme in Theme]: string } = { system: "Match system", light: "Light", dark: "Dark", dracula: "Dracula", nord: "Nord" }

/** The Electron `nativeTheme.themeSource` that makes every `prefers-color-scheme` rule, scrollbar and form control follow the choice. */
export type NativeThemeSource = "system" | "light" | "dark"
export const nativeThemeSource = (theme: Theme): NativeThemeSource => (theme === "system" ? "system" : theme === "light" ? "light" : "dark")

/** The value of the `data-theme` attribute on `<html>`: only the named themes have one (light, dark and system use the media-query palettes). */
export const THEME_ATTRIBUTE_VALUES = ["dracula", "nord"] as const
export type ThemeAttribute = typeof THEME_ATTRIBUTE_VALUES[number]
export const themeAttribute = (theme: Theme): ThemeAttribute | null => ((THEME_ATTRIBUTE_VALUES as readonly string[]).includes(theme) ? (theme as ThemeAttribute) : null)

/** Which stylesheet's background a window starts on: the chat, quick-ask and secure pages (`--bg`) or the QCA workspace (`--qbg`). */
export type ThemeSurface = "app" | "qca"
const BACKGROUNDS = {
  light: { app: "#ffffff", qca: "#f3f5f9" },
  dark: { app: "#161a21", qca: "#1e242d" },
  dracula: { app: "#282a36", qca: "#282a36" },
  nord: { app: "#2e3440", qca: "#2e3440" },
} as const

/** The `BrowserWindow` background colour for a theme; `systemDark` is `nativeTheme.shouldUseDarkColors` and only matters for `system`. */
export function themeBackground(theme: Theme, systemDark: boolean, surface: ThemeSurface = "app"): string {
  const key = theme === "system" ? (systemDark ? "dark" : "light") : theme
  return BACKGROUNDS[key][surface]
}

/** What the main process hands the preload (`webPreferences.additionalArguments`): one argument, the theme name. */
export const THEME_ARGUMENT_PREFIX = "--flybots-theme="
export const themeArgument = (theme: Theme): string => `${THEME_ARGUMENT_PREFIX}${theme}`
/** Reads the theme out of a process argument list; anything unknown reads as the default. */
export function themeFromArguments(argv: readonly string[]): Theme {
  for (const arg of argv) {
    if (arg.startsWith(THEME_ARGUMENT_PREFIX)) { const value = arg.slice(THEME_ARGUMENT_PREFIX.length); return isTheme(value) ? value : DEFAULT_THEME }
  }
  return DEFAULT_THEME
}
