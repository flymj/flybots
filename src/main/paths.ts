// Where the built app lives, relative to its root (`app.getAppPath()`): one place, so the window, the preload script
// and the sender check agree on the same file.
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export interface AppPaths {
  preload: string
  rendererIndex: string
  /** The `file:` URL of the renderer page: the only frame whose IPC calls are served. */
  rendererUrl: string
  settingsFile: (userData: string) => string
}

export function appPaths(appRoot: string): AppPaths {
  const rendererIndex = join(appRoot, "dist", "renderer", "index.html")
  return {
    preload: join(appRoot, "dist", "preload.cjs"),
    rendererIndex,
    rendererUrl: pathToFileURL(rendererIndex).href,
    settingsFile: (userData) => join(userData, "settings.json"),
  }
}
