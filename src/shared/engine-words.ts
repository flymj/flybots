// The words for "update the engine" and "sign in again" depend on whose engine it is. Messages (this app's and VoxLoom's own)
// were written for a VoxLoom the user installed: "voxloom update", "voxloom login". For the VoxLoom packaged with Flybots those
// commands would run whatever other VoxLoom is on the system's PATH, on that one's data: the wrong engine. So the hint is put in
// the words of the engine in use before it is shown. Pure.
import type { SidecarView } from "./model.ts"

/** `bundled`: the VoxLoom packaged with this app. `server`: an engine this app runs on another machine. `system`: a VoxLoom the user installed. */
export type EngineKind = "bundled" | "server" | "system"

export function engineKind(view: SidecarView | null | undefined): EngineKind {
  if (view === null || view === undefined) return "system"
  if (view.remote !== undefined) return "server"
  return view.bundled !== undefined ? "bundled" : "system"
}

const UPDATE = /`?voxloom update`?/gu
const LOGIN = /`?voxloom login`?/gu
const WORDS: Record<Exclude<EngineKind, "system">, { update: string; login: string }> = {
  bundled: { update: "install the latest Flybots: its VoxLoom comes with it", login: "restart Flybots" },
  server: { update: "install the latest Flybots: it updates the engine on the server", login: "remove the server and add it again" },
}

/** The engine of the window's selected bot, for the texts built without a status at hand (set by the page whenever its status changes). */
let current: EngineKind = "system"
export function setEngineKind(kind: EngineKind): void { current = kind }
export function currentEngineKind(): EngineKind { return current }

/** `text` with its update and login hints in the words of the engine in use. A system VoxLoom's text is returned as it is. */
export function engineWords(text: string, kind: EngineKind = current): string {
  if (kind === "system") return text
  const words = WORDS[kind]
  return text.replace(UPDATE, words.update).replace(LOGIN, words.login)
}
