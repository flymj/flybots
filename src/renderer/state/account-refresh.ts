// What the page does with the main process's account hints (`AccountHint`: which list to read again) and how often it still polls.
import type { AccountHint } from "../../shared/ipc.ts"
import type { BotCapabilities } from "../../shared/model.ts"

/** The Agent list is read this often where the server cannot say when it changed. */
export const AGENT_POLL_MS = 15_000
/** With the account event stream the poll is only a safety net (a hint lost while the window slept, a stream that is down). */
export const AGENT_POLL_SAFETY_NET_MS = 120_000

/** The person may be writing on another of their computers, which no hint tells: the open conversation should follow. */
export const SHARED_POLL_MS = 10_000

export const agentPollMs = (capabilities: Pick<BotCapabilities, "accountEvents"> | null | undefined, shared = false): number =>
  shared ? SHARED_POLL_MS : capabilities?.accountEvents === true ? AGENT_POLL_SAFETY_NET_MS : AGENT_POLL_MS

export interface HintReads {
  /** Read this bot's Agent list (rail or selected bot). */
  agents: boolean
  /** Read the model lists once (the selected bot's header and settings; the Agent list too, as a model name is part of it). */
  models: boolean
  /** Read the Change inbox (the selected bot only). */
  changes: boolean
  /** Read active background Watches (the selected bot only). */
  watches: boolean
}

/** Which reads a hint asks for. `models` also re-reads Agents (an Agent's model is part of its row); `reset` is all of it. */
export function readsForHint(hint: AccountHint, selectedBotId: string | null): HintReads {
  const selected = hint.botId === selectedBotId
  switch (hint.kind) {
    case "agents": return { agents: true, models: false, changes: false, watches: false }
    case "models": return { agents: true, models: selected, changes: false, watches: false }
    case "changes": return { agents: false, models: false, changes: selected, watches: false }
    case "watches": return { agents: false, models: false, changes: false, watches: selected }
    case "reset": return { agents: true, models: selected, changes: selected, watches: selected }
    // Group hints are read by the groups hook (state/groups.ts `groupReadsForHint`), `dream` by hooks/use-dream.ts, `twin_drafts` by hooks/use-twin-drafts.ts, `contacts` by ContactsPanel, `teams` by TeamsPanel, `a2a_inbound` by hooks/use-a2a-inbox.ts, and `a2a_approval` is a notice the app shows (nothing to re-read here).
    case "groups": case "pins": case "dream": case "wake": case "twin_drafts": case "contacts": case "teams": case "friends": case "a2a_approval": case "a2a_inbound": return { agents: false, models: false, changes: false, watches: false }
  }
}
