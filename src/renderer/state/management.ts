// What the conversation header and a turn say about management (design D5, D11), in words that carry the reason and what the user can do.
import type { BotView, ManagementDecision, ManagementPause } from "../../shared/model.ts"

/** The header's state for a conversation: no affordance at all for an A2A bot, a stated reason where the server cannot do it, otherwise the switch. */
export type ManagementHeader =
  | { kind: "none" }
  | { kind: "unavailable"; reason: string }
  | { kind: "switch"; on: boolean }

export const NEEDS_NEWER_VOXLOOM = "Managing VoxLoom from a conversation needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"

export function managementHeader(bot: BotView | null, off: readonly string[], conversationId: string | null): ManagementHeader {
  if (bot === null || bot.kind !== "voxloom" || conversationId === null) return { kind: "none" }
  // The capabilities are unknown until the server could be asked; say nothing rather than a wrong thing.
  if (bot.capabilities === null) return { kind: "none" }
  if (!bot.capabilities.management) return { kind: "unavailable", reason: NEEDS_NEWER_VOXLOOM }
  return { kind: "switch", on: !off.includes(conversationId) }
}

/** The pauses worth saying on a message. A switch the user turned off is already shown in the header. */
export function pausedNote(decision: ManagementDecision | null | undefined): string | null {
  if (decision === null || decision === undefined || decision.asked) return null
  return pauseText(decision.reason)
}

export function pauseText(reason: ManagementPause): string | null {
  switch (reason) {
    case "context": return "Management paused for this message: it carries a selection or file from outside the conversation, which could steer configuration changes. Send it without the attachment to manage VoxLoom again."
    case "upload": return "Management paused for this message: it carries an uploaded file. Send it without the file to manage VoxLoom again."
    case "old_server": return `Management paused for this message. ${NEEDS_NEWER_VOXLOOM}`
    case "switch_off": case "quick_ask": case "not_voxloom": return null
  }
}
