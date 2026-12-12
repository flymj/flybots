// The first-run welcome: what a person who just installed Flybots sees in place of an empty chat. VoxLoom comes with the app and
// creates the owner's first Agent itself, so the one thing left to do is add a model provider. Pure; the card is
// components/Welcome.tsx. Shown only while it is true, so it disappears on its own once a model is there.
import type { AgentView, AppStatus, BotView } from "../../shared/model.ts"
import { modelFixCommand } from "./failure.ts"

export interface Welcome {
  title: string
  text: string
  /** The in-app Add a model provider button is offered (the server can take a model from Flybots). */
  addModel: boolean
  discoverModels: boolean
  /** A shell command can only address a system installation. Bundled engines stay in-app. */
  command: string | null
}

export const WELCOME_TITLE = "Welcome to Flybots"

/** The welcome, or null: only for the local VoxLoom, once it runs and is signed in, while it has no model at all. */
export function welcome(
  status: AppStatus | null,
  bot: BotView | null,
  options: { canAddModel: boolean; hasConfiguredModels?: boolean },
): Welcome | null {
  // Until the app knows what this VoxLoom can do, it cannot say whether the model is added here or in a terminal: no welcome yet.
  if (status === null || bot === null || bot.kind !== "voxloom" || bot.capabilities === null) return null
  if (options.hasConfiguredModels === true) return null
  const sidecar = status.sidecar
  // A bot on a server is added after the first run; its status line says what is missing there.
  if (sidecar.remote !== undefined) return null
  if ((sidecar.state !== "running" && sidecar.state !== "attached") || status.login === "not_logged_in") return null
  if (sidecar.ready?.model !== "missing") return null
  const bundled = sidecar.bundled !== undefined
  const engine = bundled ? "VoxLoom came with Flybots and is running." : "VoxLoom is running."
  const discoverModels = sidecar.state === "running" && bundled && bot.capabilities.changes && bot.capabilities.changeFields
  const step = options.canAddModel
    ? discoverModels
      ? "Choose a model on this computer or connect a provider. Enter API keys only in the secure window."
      : "Connect a model provider to start chatting. Enter its API key in the secure window when prompted."
    : bundled
      ? "This version can’t connect a model provider here. Update Flybots, then open Models."
      : "Run the command below in a terminal to add a model provider, then restart Flybots."
  return { title: WELCOME_TITLE, text: `${engine} ${step}`, discoverModels, addModel: options.canAddModel, command: bundled ? null : modelFixCommand(status.dataDir) }
}

/**
 * Whether the Chat view should show the first-run WelcomeCard instead of the selected Agent's conversation.
 * Never replaces an Agent that already has a pinned model or runs on a remote A2A provider, and waits while the model
 * catalog is still loading so existing configured providers are never hidden behind local-model discovery.
 */
export function showWelcome(
  card: Welcome | null,
  ctx: { conversationId: string | null; earlier: boolean; turnsCount: number; agent?: AgentView | null; modelsLoading?: boolean },
): boolean {
  if (card === null) return false
  if (ctx.modelsLoading === true) return false
  if (ctx.conversationId === null) return true
  if (ctx.agent?.kind === "a2a" || ctx.agent?.model?.kind === "pinned") return false
  return !ctx.earlier && card.discoverModels && ctx.turnsCount === 0
}
