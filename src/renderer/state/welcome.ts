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
  if ((sidecar.state !== "running" && sidecar.state !== "attached") || status.login === "not_logged_in") return null
  if (sidecar.ready?.model !== "missing") return null
  const engine = sidecar.bundled !== undefined ? "VoxLoom, the engine your bots run on, came with Flybots and is running." : "VoxLoom, the engine your bots run on, is running."
  const step = options.canAddModel
    ? "One step is left: add a model provider (its address, the models you want, and an API key). The key is typed in a separate secure window and goes straight to VoxLoom; Flybots never keeps it."
    : "One step is left: add a model provider. This VoxLoom cannot take one from Flybots, so run the command below in a terminal, then restart Flybots."
  return { title: WELCOME_TITLE, text: `${engine} ${step}`, addModel: options.canAddModel, command: modelFixCommand(status.dataDir), console: status.consoleAvailable }
}
