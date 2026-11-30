// What every window of the app shares: the renderer's security settings and the rule that a page never leaves the app.
// The chat window and the quick-ask window are built from exactly these, so the quick-ask window cannot be less strict.
import type { WebContents, WebPreferences } from "electron"

export function secureWebPreferences(preload: string, additionalArguments: string[] = []): WebPreferences {
  return {
    preload,
    ...(additionalArguments.length === 0 ? {} : { additionalArguments }), // read by the preload only (the colour theme); the page never sees them
    contextIsolation: true, // the page cannot reach the preload's or Electron's objects
    nodeIntegration: false, // the page has no `require`
    sandbox: true, // the renderer process runs in the Chromium sandbox
    webSecurity: true,
    spellcheck: false,
    allowRunningInsecureContent: false,
  }
}

/** The page must not leave the app: no navigation, no new windows, no webviews. http(s) links go to the system browser. */
export function denyNavigation(contents: WebContents, openExternal: (url: string) => void): void {
  contents.on("will-navigate", (event) => event.preventDefault())
  contents.on("will-redirect", (event) => event.preventDefault())
  contents.on("will-attach-webview", (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") openExternal(parsed.href)
    } catch { /* not a URL: ignored */ }
    return { action: "deny" }
  })
}
