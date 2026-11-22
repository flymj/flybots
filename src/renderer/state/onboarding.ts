// Setup mode (design D8) as the page sees it: which words the hint and the start card show, when "Ask again" is offered, and
// when the rail must be asked for its Agents again. Pure. The page only mirrors which conversations the main process holds as in
// setup mode; the interview note itself is attached there, never here.
import type { BotView, ChangeView } from "../../shared/model.ts"
import type { ChatState } from "./chat.ts"
import { cardKind, settledState, type ChangeEntry } from "./changes.ts"

export interface SetupHint { text: string; /** Why the Agent cannot propose its instructions right now (management is off or unavailable), or null. */ warning: string | null }

/** The hint of a conversation in setup mode, or null. Visible while the mode lasts; "End setup" is its dismissal. */
export function setupHint(bot: BotView | null, onboarding: readonly string[], managementOff: readonly string[], conversationId: string | null, agentName: string | null): SetupHint | null {
  if (bot === null || bot.kind !== "voxloom" || conversationId === null || !onboarding.includes(conversationId)) return null
  const name = agentName ?? "The Agent"
  const text = `Setup: ${name} is getting to know you. It will propose its own instructions for you to approve.`
  if (bot.capabilities?.management !== true) return { text, warning: "This VoxLoom cannot let an Agent manage itself from a conversation (it needs a newer version: voxloom update), so the Agent cannot propose its instructions. You can end setup." }
  if (managementOff.includes(conversationId)) return { text, warning: "“Can manage VoxLoom” is off for this conversation, so the Agent cannot propose its instructions. Turn it on, or end setup." }
  return { text, warning: null }
}

/** The one-click start is offered for a setup conversation that has no message yet. */
export const canStartSetup = (onboarding: readonly string[], conversationId: string | null, chat: ChatState): boolean =>
  conversationId !== null && onboarding.includes(conversationId) && chat.turns.length === 0

/** "Ask again" is for an instructions Change that was rejected, expired, went out of date or failed: nothing was written. */
export function canAskAgain(change: ChangeView, now: number): boolean {
  if (change.affects !== "instructions" || change.origin !== "model" || cardKind(change, now) !== "settled") return false
  const state = settledState(change, now)
  return state === "rejected" || state === "expired" || state === "stale" || state === "failed"
}

/** Applied configuration changes invalidate the displayed Agent, as does undoing an earlier change. */
export function newAgentListChanges(entries: Readonly<Record<string, ChangeEntry>>, seen: ReadonlySet<string>): string[] {
  return Object.values(entries)
    .map(entry => entry.change)
    .filter(change => change.affects !== null && change.state === "applied")
    .map(change => change.undoneAt === null ? change.changeId : `${change.changeId}:undo:${change.undoneAt}`)
    .filter(key => !seen.has(key))
}
