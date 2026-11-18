// The first-run welcome: what a person who just installed Flybots sees in place of an empty chat. VoxLoom comes with the app and
// creates the owner's first Agent itself, so the one thing left to do is add a model provider. Pure; the card is
// components/Welcome.tsx. Shown only while it is true, so it disappears on its own once a model is there.
import type { AppStatus, BotView } from "../../shared/model.ts"
import { modelFixCommand } from "./failure.ts"

export interface Welcome {
  title: string
  text: string
  /** The in-app Add a model provider button is offered (the server can take a model from Flybots). */
  addModel: boolean
  discoverModels: boolean
  /** The terminal way: the only way when the button is not offered, and named as the alternative when it is. */
  command: string
  /** The VoxLoom Console can be opened, for everything Flybots does not show. */
  console: boolean
}

export const WELCOME_TITLE = "Welcome to Flybots"

/** The welcome, or null: only for the local VoxLoom, once it runs and is signed in, while it has no model. */
export function welcome(status: AppStatus | null, bot: BotView | null, options: { canAddModel: boolean }): Welcome | null {
  // Until the app knows what this VoxLoom can do, it cannot say whether the model is added here or in a terminal: no welcome yet.
  if (status === null || bot === null || bot.kind !== "voxloom" || bot.capabilities === null) return null
  const sidecar = status.sidecar
  // A bot on a server is added after the first run; its status line says what is missing there.
  if (sidecar.remote !== undefined) return null
  if ((sidecar.state !== "running" && sidecar.state !== "attached") || status.login === "not_logged_in") return null
  if (sidecar.ready?.model !== "missing") return null
  const engine = sidecar.bundled !== undefined ? "VoxLoom, the engine your bots run on, came with Flybots and is running." : "VoxLoom, the engine your bots run on, is running."
  const discoverModels = sidecar.state === "running" && sidecar.bundled !== undefined && bot.capabilities.changes && bot.capabilities.changeFields
  const step = options.canAddModel
    ? discoverModels
      ? "Enter a T-One API key in the secure window, or choose a model found on this computer."
      : "Connect a model provider to start chatting. Enter its API key in the secure window when prompted."
    : "One step is left: add a model provider. This VoxLoom cannot take one from Flybots, so run the command below in a terminal, then restart Flybots."
  return { title: WELCOME_TITLE, text: `${engine} ${step}`, discoverModels, addModel: options.canAddModel, command: modelFixCommand(status.dataDir), console: status.consoleAvailable }
}
