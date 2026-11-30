// Free conversation, "No limits" and Stop as pure functions (SDK 1.4.25, capability `groupOpenRouting`): what the group view's switch shows and
// may do, which routing each click saves, and whether the group is running or quiet, kept in step by the event stream (never by polling).
import { NOT_ADMIN_FLOW, noOpenRoutingText, isFreeConversation, isUnbounded, sameAgent, type GroupDetailView, type GroupRoutingView } from "../../shared/groups.ts"
import { LINK_CLOSED_WORDS } from "../../shared/group-people.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { managementProblem } from "./group-members.ts"
import type { GroupTimeline } from "./groups.ts"

// ---------------------------------------------------------------- running or quiet

/** `running` while any turn of the group is open (a grant with no end, one waiting for its owner included); `quiet` otherwise. `stopping`: Stop was pressed and a turn granted before it is still ending. */
export type Floor = { state: "quiet" } | { state: "running"; stopping: boolean; holders: AgentTarget[] }

/**
 * The floor, from the timeline's open grants alone: the engine writes the next grant of a free conversation in the same batch as the end of the
 * previous turn (and a post's first grants with the post), so there is never a moment of a live conversation without an open grant and a
 * `turn.ended` that leaves none means the room is quiet. No delay and no guess.
 */
export function floorOf(tl: GroupTimeline | undefined): Floor {
  if (tl === undefined || tl.turns.length === 0) return { state: "quiet" }
  const holders: AgentTarget[] = []
  for (const turn of tl.turns) if (!holders.some((agent) => sameAgent(agent, turn.agent))) holders.push(turn.agent)
  // A turn granted before the newest `floor.stopped` is being cancelled; one granted after it is a conversation somebody started again.
  const stopping = tl.stopSeq !== null && tl.turns.some((turn) => turn.grantSeq < tl.stopSeq!)
  return { state: "running", stopping, holders }
}

/** The quiet line beside Stop: who has the floor. */
export function floorWords(floor: Floor, nameOf: (agent: AgentTarget) => string): string | null {
  if (floor.state === "quiet") return null
  const names = floor.holders.map(nameOf)
  const who = names.length === 0 ? "" : names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`
  if (floor.stopping) return who === "" ? "Stopping…" : `Stopping… waiting for ${who} to finish.`
  return who === "" ? "Conversation running." : `Conversation running: ${who} ${names.length === 1 ? "has" : "have"} the floor.`
}

/** What Stop answered, in words, when there is something to say beyond the stop notice the log will show. */
export function stopWords(result: { stopped: boolean; pending: boolean }, home: { name: string | null; away: boolean }): string | null {
  if (!result.pending) return null
  const where = home.name ?? "the machine this group lives on"
  return home.away
    ? `Stop is waiting for ${where}, which is away. It takes effect as soon as that machine is back; until then nothing here can end a turn that is running there.`
    : `Stop was passed on to ${where}. It takes effect there as soon as it receives it.`
}

/** Stop is offered to any person who is in the group, while something runs, on an engine that has it. */
export function canStop(detail: GroupDetailView | undefined, tl: GroupTimeline | undefined): boolean {
  return detail !== undefined && detail.openRouting && (detail.people?.closed ?? null) === null && floorOf(tl).state === "running"
}

// ---------------------------------------------------------------- the switch

export interface FlowSwitch {
  on: boolean
  noLimits: boolean
  /** The "Free conversation" box may be clicked. */
  freeEnabled: boolean
  /** The "No limits" box may be clicked: only while free conversation is on. */
  limitsEnabled: boolean
  /** Why the control cannot be changed, in words (the engine's update hint is put in the engine's words by the view); null when it can. */
  reason: string | null
}

const isAdmin = (detail: GroupDetailView): boolean => detail.members.some((member) => member.kind === "you" && member.role === "admin")

/** What the switch shows for a group, given the routing as displayed (`shown`: the saved one, or the one being saved) and whether a save is in flight. */
export function flowSwitch(detail: GroupDetailView, shown: GroupRoutingView, busy: boolean): FlowSwitch {
  const on = isFreeConversation(shown)
  const noLimits = isUnbounded(shown)
  const agents = detail.members.filter((member) => member.kind === "agent").length
  let reason: string | null = null
  const closed = detail.people?.closed ?? null
  if (closed !== null) reason = LINK_CLOSED_WORDS[closed]
  else if (!detail.openRouting) reason = noOpenRoutingText(detail.place?.homeName ?? null)
  else if (!isAdmin(detail)) reason = NOT_ADMIN_FLOW
  else {
    const away = managementProblem(detail)
    if (away !== null) reason = `${away}. Changes to the group's settings wait for that machine.`
    else if (!on && agents === 0) reason = "Add an Agent to the group first: free conversation needs at least one."
  }
  return { on, noLimits, freeEnabled: reason === null && !busy, limitsEnabled: reason === null && !busy && on, reason }
}

/** The routing saved when "Free conversation" is checked or unchecked: on keeps "No limits" when it is set; off goes back to answering only when addressed (`single` for a group of one Agent, as the engine's own default). */
export function toggleFree(detail: GroupDetailView, checked: boolean): GroupRoutingView {
  if (checked) return isUnbounded(detail.routing) ? { policy: "open", unbounded: true } : { policy: "open" }
  return detail.members.filter((member) => member.kind === "agent").length === 1 ? { policy: "single" } : { policy: "mention_only" }
}

/** The routing saved when "No limits" is checked or unchecked (only while free conversation is on). */
export const toggleNoLimits = (checked: boolean): GroupRoutingView => (checked ? { policy: "open", unbounded: true } : { policy: "open" })

/** The "Who answers" choices of the Members panel and the New group dialog, as one value. */
export type RoutingChoice = "mention_only" | "facilitator" | "open"
