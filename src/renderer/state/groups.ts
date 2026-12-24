// Group chat state of the chat window (design 2026-11-25-group-chat.md, G1). Pure: effects (IPC calls, the event subscription) live in
// hooks/use-groups.ts.
//
// A group's timeline is a fold of its logged events by `seq`, plus live frames (who is thinking, the text of a reply being written) and the
// messages the owner has posted that the log has not confirmed yet:
//  - folding is idempotent: an event whose seq was folded is ignored, so a replay, a resume, the answer of `groups.post` and the same event
//    arriving on the stream all meet in one place without a duplicate (and without the order in which they arrive mattering);
//  - an older page (`history`) adds items only: it can never start or end a turn;
//  - a post is shown at once, keyed by the `eventId` the page chose; the logged event with that id replaces it, a refusal marks it failed
//    (and the same id is used again by a retry, which the engine treats as the same message).
import { agentKey, GROUP_LIMITS, sameAgent, type GroupWaitKind, type GroupWaitView, type GroupAuthorView, type GroupClosedReason, type GroupDetailView, type GroupEventView, type GroupGrantReason, type GroupLiveView, type GroupMemberRefView, type OtherPerson, type GroupRoutingView, type GroupStreamState, type GroupSummaryView, type GroupTurnOutcome } from "../../shared/groups.ts"
import type { PinConfirmerView } from "../../shared/group-memory.ts"
import type { AccountHint, AgentTarget } from "../../shared/ipc.ts"
import type { IpcError } from "../../shared/model.ts"
import type { GroupAttachmentView, StagedView } from "../../shared/attachments.ts"

/**
 * What a group is filed under: its id alone. Groups belong to the person, not to a bot: the same group read through the home and later through a copy
 * (the engine the main process reads through changes) is ONE timeline, and a `botId` the page holds is only a hint of where it was read.
 */
export const groupKey = (_botId: string, groupId: string): string => groupId

// ---------------------------------------------------------------- the timeline

export type Notice =
  | { type: "created"; name: string }
  | { type: "joined"; member: GroupMemberRefView; name: string }
  | { type: "left"; member: GroupMemberRefView; reason: "left" | "owner_follows_agent" }
  | { type: "removed"; member: GroupMemberRefView }
  | { type: "settings"; name?: string; routing?: GroupRoutingView; reason?: "agent_added" | "facilitator_removed" }
  /** A person pressed Stop (`floor.stopped`). */
  | { type: "stopped"; author: GroupAuthorView }

export type TimelineItem =
  | { kind: "message"; seq: number; at: number; eventId: string; /** Posted before you joined: the engine sent it without its content. */ redacted?: true; author: GroupAuthorView; text: string; mentions: AgentTarget[]; replyTo?: string; attachments?: GroupAttachmentView[] }
  | { kind: "outcome"; seq: number; at: number; agent: AgentTarget; /** The grant it ends: `silent` for a `routing.open` grant is not drawn (`outcomeShown`). */ grantSeq: number | null; outcome: Exclude<GroupTurnOutcome, "replied">; reason?: string; detail?: string }
  /** The logged `turn.waiting`: the turn is parked for its owner. Stays in the log as the line "<Agent> is waiting for you". */
  | { kind: "waiting"; seq: number; at: number; agent: AgentTarget; grantSeq: number; waitKind: GroupWaitKind }
  | { kind: "notice"; seq: number; at: number; notice: Notice }
  /** An Agent's proposal for the room's pinboard (`pin.proposed`). What became of it is `GroupTimeline.pinFates` / the group's own list (see `pinStatusOf`). */
  | { kind: "pin"; seq: number; at: number; pinId: string; text: string; proposer: AgentTarget; sources: number }

/** What a person did with a pin (the newest event of that pin the window has seen). */
export interface PinFate { state: "added" | "rejected" | "removed"; seq: number; at: number; by: PinConfirmerView }

export interface WaitingTurn { agent: AgentTarget; grantSeq: number; kind: GroupWaitKind; sinceSeq: number }
export interface ActiveTurn { grantSeq: number; agent: AgentTarget; reason?: GroupGrantReason }
/** The text of a reply being written (it may be empty: "is typing", optionally carrying rolling monologue thoughts). One per Agent. */
export interface LiveText { agent: AgentTarget; grantSeq: number; text: string; monologue?: readonly string[] }
/** `queued`: the engine took the post into its outbox while the group's home is away; it is delivered when the home returns, and the logged event with the same id replaces this. */
export interface PendingPost { eventId: string; text: string; mentions: AgentTarget[]; at: number; status: "sending" | "failed" | "queued"; error?: IpcError; /** The staged files that go with it (their handles are sent again on a retry). */ files?: StagedView[] }

export interface GroupTimeline {
  items: TimelineItem[]
  /** Every seq folded (a plain record: the state stays serialisable). */
  seen: Record<number, true>
  applied: number
  lowest: number | null
  turns: ActiveTurn[]
  /** Turns parked for the owner, by grant (kept until the turn ends, or until that Agent's turn is seen working again). */
  waits: WaitingTurn[]
  /** What became of each pin the log showed, by pin id (the newest event wins whatever the order they arrived in). */
  pinFates: Record<string, PinFate>
  /** Attachments removed from the group, by the handle this window holds for them; and the messages (by seq) that lost a file this window holds no handle for. */
  removedFiles: Record<string, true>
  removedInMessage: Record<number, true>
  /** Grants whose turn ended: a late seed or live frame must not bring one back. */
  ended: Record<number, true>
  /** The grants of a free conversation (`routing.open`): an Agent that passes ends its turn `silent`, which is normal and is not drawn. */
  openGrants: Record<number, true>
  /** The seq of the newest `floor.stopped` seen: a turn granted before it is being cancelled ("stopping"); one granted after is a new conversation. */
  stopSeq: number | null
  live: LiveText[]
  pending: PendingPost[]
  stream: "idle" | GroupStreamState
  closed: GroupClosedReason | null
  streamMessage: string | null
  /** The newest events were read at least once (the empty state may be shown). */
  loaded: boolean
}

export const emptyTimeline: GroupTimeline = { items: [], seen: {}, applied: 0, lowest: null, turns: [], waits: [], pinFates: {}, removedFiles: {}, removedInMessage: {}, ended: {}, openGrants: {}, stopSeq: null, live: [], pending: [], stream: "idle", closed: null, streamMessage: null, loaded: false }

/** The limit of the text of one reply being streamed; the logged message replaces it. */
const LIVE_TEXT_MAX = 64_000

export type TimelineAction =
  /** Logged events going forward: the stream, a catch-up page, the answer of a post. */
  | { type: "events"; events: readonly GroupEventView[] }
  /** An older page: items only. `loaded` marks the first page of an opened group. */
  | { type: "history"; events: readonly GroupEventView[] }
  | { type: "seed_turns"; turns: ReadonlyArray<{ agent: AgentTarget; grantSeq: number }> }
  /** The group's own list of turns waiting for the owner (`GroupDetailView.waiting`): the truth when the log's `turn.waiting` is older than what was replayed. */
  | { type: "seed_waits"; waits: readonly GroupWaitView[]; /** The `headSeq` of the group view they come from: a wait the log showed after it is newer than this list and stays. */ headSeq: number }
  | { type: "live"; frame: GroupLiveView }
  | { type: "stream"; state: GroupStreamState; closed?: GroupClosedReason | undefined; message?: string | undefined }
  | { type: "post_start"; post: PendingPost }
  | { type: "post_failed"; eventId: string; error: IpcError }
  | { type: "post_retry"; eventId: string }
  | { type: "post_drop"; eventId: string }
  /** The engine accepted the post into its outbox (202): it waits for the home. */
  | { type: "post_queued"; eventId: string }
  /** The posts the engine holds for the home (`GroupDetailView.queued`): what is not there any more was delivered or withdrawn. */
  | { type: "seed_queued"; posts: ReadonlyArray<{ eventId: string; text: string; at: number }> }
  /** A note on a waiting post (the withdraw was refused). */
  | { type: "post_note"; eventId: string; error: IpcError }

const hasEarlier = (tl: GroupTimeline): boolean => tl.lowest !== null && tl.lowest > 1
export const timelineHasEarlier = hasEarlier

function itemOf(event: GroupEventView): TimelineItem | null {
  const base = { seq: event.seq, at: event.at }
  switch (event.type) {
    case "message.posted": return { kind: "message", ...base, eventId: event.eventId, ...(event.redacted === true ? { redacted: true as const } : {}), author: event.author, text: event.text, mentions: event.mentions, ...(event.replyTo === undefined ? {} : { replyTo: event.replyTo }), ...(event.attachments === undefined ? {} : { attachments: event.attachments }) }
    case "turn.waiting": return { kind: "waiting", ...base, agent: event.agent, grantSeq: event.grantSeq, waitKind: event.kind }
    case "turn.ended": return event.outcome === "replied" ? null : { kind: "outcome", ...base, agent: event.agent, grantSeq: event.grantSeq, outcome: event.outcome, ...(event.reason === undefined ? {} : { reason: event.reason }), ...(event.detail === undefined ? {} : { detail: event.detail }) }
    case "group.created": return { kind: "notice", ...base, notice: { type: "created", name: event.name } }
    case "member.joined": return { kind: "notice", ...base, notice: { type: "joined", member: event.member, name: event.name } }
    case "member.left": return { kind: "notice", ...base, notice: { type: "left", member: event.member, reason: event.reason } }
    case "member.removed": return { kind: "notice", ...base, notice: { type: "removed", member: event.member } }
    case "settings.changed": return event.name === undefined && event.routing === undefined && event.reason === undefined ? null : { kind: "notice", ...base, notice: { type: "settings", ...(event.name === undefined ? {} : { name: event.name }), ...(event.routing === undefined ? {} : { routing: event.routing }), ...(event.reason === undefined ? {} : { reason: event.reason }) } }
    case "floor.stopped": return { kind: "notice", ...base, notice: { type: "stopped", author: event.author } }
    case "pin.proposed": return { kind: "pin", ...base, pinId: event.pinId, text: event.text, proposer: event.proposer, sources: event.sources }
    case "pin.added": case "pin.rejected": case "pin.removed": case "turn.granted": case "group.deleted": case "file.removed": case "people.changed": case "other": return null
  }
}

function insert(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  const last = items.at(-1)
  if (last === undefined || last.seq < item.seq) return [...items, item]
  const at = items.findIndex((existing) => existing.seq > item.seq)
  return [...items.slice(0, at), item, ...items.slice(at)]
}

const withoutLive = (live: LiveText[], agent: AgentTarget, grantSeq?: number | null): LiveText[] =>
  live.filter((entry) => !(sameAgent(entry.agent, agent) && (grantSeq === undefined || grantSeq === null || entry.grantSeq === grantSeq)))

function fold(tl: GroupTimeline, event: GroupEventView, history: boolean): GroupTimeline {
  if (tl.seen[event.seq] === true) return tl
  let next: GroupTimeline = { ...tl, seen: { ...tl.seen, [event.seq]: true }, applied: Math.max(tl.applied, event.seq), lowest: tl.lowest === null ? event.seq : Math.min(tl.lowest, event.seq) }
  const item = itemOf(event)
  if (item !== null) next = { ...next, items: insert(next.items, item) }
  if (event.type === "pin.added" || event.type === "pin.rejected" || event.type === "pin.removed") {
    const known = next.pinFates[event.pinId]
    if (known === undefined || known.seq < event.seq) next = { ...next, pinFates: { ...next.pinFates, [event.pinId]: { state: event.type === "pin.added" ? "added" : event.type === "pin.rejected" ? "rejected" : "removed", seq: event.seq, at: event.at, by: event.by } } }
  }
  if (event.type === "file.removed") next = event.handle !== undefined ? { ...next, removedFiles: { ...next.removedFiles, [event.handle]: true } } : { ...next, removedInMessage: { ...next.removedInMessage, [event.messageSeq]: true } }
  // What the grants and the stop say is needed to read the log in any order (an older page, a replay): it is kept whatever path an event came by.
  if (event.type === "turn.granted" && event.reason === "routing.open") next = { ...next, openGrants: { ...next.openGrants, [event.seq]: true } }
  if (event.type === "floor.stopped" && (next.stopSeq === null || event.seq > next.stopSeq)) next = { ...next, stopSeq: event.seq }
  if (history) return next
  switch (event.type) {
    case "message.posted":
      if (event.author.kind === "you") next = { ...next, pending: next.pending.filter((post) => post.eventId !== event.eventId) }
      else if (event.author.kind === "agent") next = { ...next, live: withoutLive(next.live, event.author.agent) }
      break
    case "turn.granted":
      if (next.ended[event.seq] !== true && !next.turns.some((turn) => turn.grantSeq === event.seq)) next = { ...next, turns: [...next.turns, { grantSeq: event.seq, agent: event.agent, reason: event.reason }].sort((a, b) => a.grantSeq - b.grantSeq) }
      break
    case "turn.waiting":
      if (next.ended[event.grantSeq] !== true && !next.waits.some((wait) => wait.grantSeq === event.grantSeq)) next = { ...next, waits: [...next.waits, { agent: event.agent, grantSeq: event.grantSeq, kind: event.kind, sinceSeq: event.seq }].sort((a, b) => a.grantSeq - b.grantSeq) }
      break
    case "turn.ended":
      next = {
        ...next,
        waits: next.waits.filter((wait) => (event.grantSeq === null ? !sameAgent(wait.agent, event.agent) : wait.grantSeq !== event.grantSeq)),
        ended: event.grantSeq === null ? next.ended : { ...next.ended, [event.grantSeq]: true },
        turns: next.turns.filter((turn) => (event.grantSeq === null ? !sameAgent(turn.agent, event.agent) : turn.grantSeq !== event.grantSeq)),
        live: withoutLive(next.live, event.agent, event.grantSeq),
      }
      break
    default: break
  }
  return next
}

export function timelineReducer(tl: GroupTimeline, action: TimelineAction): GroupTimeline {
  switch (action.type) {
    case "events": {
      let next = tl
      for (const event of [...action.events].sort((a, b) => a.seq - b.seq)) next = fold(next, event, false)
      return next.loaded ? next : { ...next, loaded: true }
    }
    case "history": {
      let next = tl
      for (const event of [...action.events].sort((a, b) => a.seq - b.seq)) next = fold(next, event, true)
      return next.loaded ? next : { ...next, loaded: true }
    }
    case "seed_turns": {
      const fresh = action.turns.filter((turn) => tl.ended[turn.grantSeq] !== true && !tl.turns.some((known) => known.grantSeq === turn.grantSeq))
      return fresh.length === 0 ? tl : { ...tl, turns: [...tl.turns, ...fresh].sort((a, b) => a.grantSeq - b.grantSeq) }
    }
    case "seed_waits": {
      const fresh = action.waits.filter((wait) => tl.ended[wait.grantSeq] !== true && !tl.waits.some((known) => known.grantSeq === wait.grantSeq))
      // A wait the group no longer lists (decided, or ended while this window was away) is dropped, unless the log showed it after the list was read.
      const kept = tl.waits.filter((known) => known.sinceSeq > action.headSeq || action.waits.some((wait) => wait.grantSeq === known.grantSeq))
      if (fresh.length === 0 && kept.length === tl.waits.length) return tl
      return { ...tl, waits: [...kept, ...fresh.map((wait) => ({ agent: wait.agent, grantSeq: wait.grantSeq, kind: wait.kind, sinceSeq: wait.sinceSeq }))].sort((a, b) => a.grantSeq - b.grantSeq) }
    }
    case "live": {
      const { frame } = action
      if (tl.ended[frame.grantSeq] === true) return tl
      const known = tl.live.find((entry) => sameAgent(entry.agent, frame.agent))
      const base = known !== undefined && known.grantSeq === frame.grantSeq ? known : { agent: frame.agent, grantSeq: frame.grantSeq, text: "" }
      const entry: LiveText = frame.type === "message.delta"
        ? { agent: base.agent, grantSeq: base.grantSeq, text: (base.text + frame.delta).slice(0, LIVE_TEXT_MAX) }
        : frame.monologue !== undefined && frame.monologue.length > 0
          ? { ...base, monologue: frame.monologue }
          : base
      // The engine says nothing in the log when a decided turn goes on; its live frame (typing, a delta) is the sign that the wait is over.
      const waits = tl.waits.filter((wait) => wait.grantSeq !== frame.grantSeq)
      return { ...tl, waits, live: [...tl.live.filter((existing) => !sameAgent(existing.agent, frame.agent)), entry] }
    }
    case "stream": return { ...tl, stream: action.state, closed: action.state === "closed" ? action.closed ?? "stopped" : null, streamMessage: action.message ?? null }
    case "post_start": return { ...tl, pending: [...tl.pending.filter((post) => post.eventId !== action.post.eventId), action.post] }
    case "post_failed": return { ...tl, pending: tl.pending.map((post) => (post.eventId === action.eventId ? { ...post, status: "failed" as const, error: action.error } : post)) }
    case "post_retry": return { ...tl, pending: tl.pending.map((post) => { if (post.eventId !== action.eventId) return post; const { error: _error, ...rest } = post; return { ...rest, status: "sending" as const } }) }
    case "post_drop": return { ...tl, pending: tl.pending.filter((post) => post.eventId !== action.eventId) }
    case "post_queued": return { ...tl, pending: tl.pending.map((post) => { if (post.eventId !== action.eventId || tl.items.some((item) => item.kind === "message" && item.eventId === action.eventId)) return post; const { error: _error, ...rest } = post; return { ...rest, status: "queued" as const } }) }
    case "post_note": return { ...tl, pending: tl.pending.map((post) => (post.eventId === action.eventId ? { ...post, error: action.error } : post)) }
    case "seed_queued": {
      const held = new Set(action.posts.map((post) => post.eventId))
      const logged = new Set(tl.items.flatMap((item) => (item.kind === "message" ? [item.eventId] : [])))
      // What the engine no longer holds was delivered (the log shows it) or withdrawn; a post still being sent is the page's own.
      const kept = tl.pending.filter((post) => post.status !== "queued" || held.has(post.eventId))
        .map((post) => (held.has(post.eventId) && post.status !== "queued" ? (() => { const { error: _error, ...rest } = post; return { ...rest, status: "queued" as const } })() : post))
      const fresh = action.posts.filter((post) => !logged.has(post.eventId) && !kept.some((known) => known.eventId === post.eventId))
        .map((post): PendingPost => ({ eventId: post.eventId, text: post.text, mentions: [], at: post.at, status: "queued" }))
      return fresh.length === 0 && kept.length === tl.pending.length && kept.every((post, index) => post === tl.pending[index]) ? tl : { ...tl, pending: [...kept, ...fresh] }
    }
  }
}

/** What is happening right now, one entry per Agent: a streamed reply (text), or a turn that was granted and has not written yet. */
export interface TurnActivity { agent: AgentTarget; grantSeq: number; text: string; monologue?: readonly string[] }
export function activityOf(tl: GroupTimeline): TurnActivity[] {
  const out: TurnActivity[] = tl.live.map((entry) => ({
    agent: entry.agent,
    grantSeq: entry.grantSeq,
    text: entry.text,
    ...(entry.monologue !== undefined && entry.monologue.length > 0 ? { monologue: entry.monologue } : {}),
  }))
  for (const turn of tl.turns) if (!out.some((entry) => sameAgent(entry.agent, turn.agent))) out.push({ agent: turn.agent, grantSeq: turn.grantSeq, text: "" })
  // A turn parked for the owner is not "thinking": the timeline says it is waiting for you, and the dock offers the decision.
  return out.filter((entry) => !tl.waits.some((wait) => wait.grantSeq === entry.grantSeq))
}

/**
 * Whether a turn's end is drawn. An Agent that passes in a free conversation ends its turn `silent`, which is normal: nothing is said for it
 * (a mention's silent turn still says "had nothing to add"). Decided when drawn, so an older page that brings the grant later is honoured too.
 */
export const outcomeShown = (tl: GroupTimeline, item: Extract<TimelineItem, { kind: "outcome" }>): boolean =>
  !(item.outcome === "silent" && item.grantSeq !== null && tl.openGrants[item.grantSeq] === true)

/** A Notice in words. `nameOf` resolves an Agent (the member list; a former member is "An Agent"). */
export function noticeText(notice: Notice, nameOf: (agent: AgentTarget) => string, personOf: (person: OtherPerson) => string = () => "有人"): string {
  const who = (member: GroupMemberRefView): string => (member.kind === "agent" ? nameOf(member.agent) : member.kind === "you" ? "你" : personOf(member))
  switch (notice.type) {
    case "created": return `群聊「${notice.name}」已创建。`
    case "joined": return notice.member.kind === "you" ? "你已在群里。" : `${notice.member.kind === "agent" ? nameOf(notice.member.agent) : notice.name} 加入了群聊。`
    case "left": return notice.reason === "owner_follows_agent" ? "你的 Agent 都不在群里了，所以你也离开了成员列表。" : `${who(notice.member)} 离开了群聊。`
    case "removed": return `${who(notice.member)} 被移出了群聊。`
    case "stopped": return `${notice.author.kind === "system" ? "有人" : who(notice.author)} 停止了这轮对话。`
    case "settings": {
      if (notice.name !== undefined) return `群名改为「${notice.name}」。`
      if (notice.reason === "facilitator_removed") return "负责回答的 Agent 已离开，现在只有被 @ 的 Agent 会回答。"
      if (notice.routing?.policy === "open") return `已开启自由聊天${notice.routing.unbounded === true ? "（不限次数）" : ""}：没有 @ 的消息，每个 Agent 都会看到并自己决定要不要回答。`
      if (notice.reason === "agent_added") return "群里有多个 Agent 了，现在要 @ 它才会回答。"
      return notice.routing === undefined ? "群设置已更改。" : `没有 @ 的消息：${routingWords(notice.routing, nameOf)}。`
    }
  }
}

export function routingWords(routing: GroupRoutingView, nameOf: (agent: AgentTarget) => string): string {
  switch (routing.policy) {
    case "single": return "唯一的 Agent 回答每条消息"
    case "mention_only": return "只有被 @ 的 Agent 回答"
    case "open": return routing.unbounded === true ? "自由聊天（不限次数）：Agent 自己决定要不要回答" : "自由聊天：Agent 自己决定要不要回答"
    case "facilitator": return routing.facilitator === undefined ? "由一个 Agent 回答" : `由 ${nameOf(routing.facilitator)} 回答`
  }
}

// ---------------------------------------------------------------- the slice

export interface GroupListState { status: "idle" | "loading" | "ok" | "unsupported" | "failed"; rows: GroupSummaryView[]; error: IpcError | null }
export const emptyList: GroupListState = { status: "idle", rows: [], error: null }

export interface GroupsState {
  /** The groups of the person: one row each across every engine (the main process merges them). */
  list: GroupListState
  details: Record<string, GroupDetailView>
  detailErrors: Record<string, IpcError>
  timelines: Record<string, GroupTimeline>
  /** The selected group's id. At most one thing is selected in the rail: this and the selected Agent exclude each other. */
  selected: string | null
}
export const initialGroups: GroupsState = { list: emptyList, details: {}, detailErrors: {}, timelines: {}, selected: null }

export type GroupsAction =
  | { type: "list_loading" }
  | { type: "list"; rows: GroupSummaryView[] }
  | { type: "list_failed"; error: IpcError }
  | { type: "list_unsupported" }
  | { type: "detail"; botId: string; detail: GroupDetailView }
  | { type: "detail_failed"; botId: string; groupId: string; error: IpcError }
  | { type: "timeline"; botId: string; groupId: string; action: TimelineAction }
  | { type: "read"; botId: string; groupId: string; readSeq: number; unread: number }
  /** The timeline is older than what a new subscription replays: start it again (what the owner is posting stays). */
  | { type: "reset_timeline"; botId: string; groupId: string }
  | { type: "forget"; botId: string; groupId: string }

const upsertRow = (rows: GroupSummaryView[], row: GroupSummaryView): GroupSummaryView[] => [row, ...rows.filter((existing) => existing.groupId !== row.groupId)].sort((a, b) => b.lastActivityAt - a.lastActivityAt)

export function groupsReducer(state: GroupsState, action: GroupsAction): GroupsState {
  switch (action.type) {
    case "list_loading": return state.list.status === "idle" ? { ...state, list: { ...state.list, status: "loading" } } : state
    case "list": return { ...state, list: { status: "ok", rows: action.rows.slice(0, GROUP_LIMITS.groups), error: null } }
    case "list_failed": return { ...state, list: { status: "failed", rows: state.list.rows, error: action.error } }
    case "list_unsupported": return { ...state, list: { status: "unsupported", rows: [], error: null } }
    case "detail": {
      const key = groupKey(action.botId, action.detail.groupId)
      const { [key]: _gone, ...detailErrors } = state.detailErrors
      const { members: _members, activeTurns: _turns, openRouting: _open, a2aMembers: _a2a, floor: _floor, chain: _chain, waiting: _waiting, waitSeconds: _wait, queued: _queued, memory: _memory, ...summary } = action.detail
      // The group's own list of turns waiting for the owner is the truth: a window that missed `turn.waiting` (or the end of a wait) learns it here.
      // So is the list of posts the engine holds for the home.
      const known = state.timelines[key]
      const timelines = known === undefined ? state.timelines : { ...state.timelines, [key]: timelineReducer(timelineReducer(known, { type: "seed_waits", waits: action.detail.waiting, headSeq: action.detail.headSeq }), { type: "seed_queued", posts: action.detail.queued }) }
      return { ...state, timelines, details: { ...state.details, [key]: action.detail }, detailErrors, list: { ...state.list, rows: upsertRow(state.list.rows, summary) } }
    }
    case "detail_failed": return { ...state, detailErrors: { ...state.detailErrors, [groupKey(action.botId, action.groupId)]: action.error } }
    case "timeline": {
      const key = groupKey(action.botId, action.groupId)
      return { ...state, timelines: { ...state.timelines, [key]: timelineReducer(state.timelines[key] ?? emptyTimeline, action.action) } }
    }
    case "read": return { ...state, list: { ...state.list, rows: state.list.rows.map((row) => (row.groupId === action.groupId ? { ...row, readSeq: action.readSeq, unread: action.unread } : row)) } }
    case "reset_timeline": {
      const key = groupKey(action.botId, action.groupId)
      const old = state.timelines[key]
      return old === undefined ? state : { ...state, timelines: { ...state.timelines, [key]: { ...emptyTimeline, pending: old.pending } } }
    }
    case "forget": {
      const key = groupKey(action.botId, action.groupId)
      const { [key]: _detail, ...details } = state.details
      const { [key]: _timeline, ...timelines } = state.timelines
      const { [key]: _error, ...detailErrors } = state.detailErrors
      return {
        ...state, details, timelines, detailErrors,
        selected: state.selected === action.groupId ? null : state.selected,
        list: { ...state.list, rows: state.list.rows.filter((row) => row.groupId !== action.groupId) },
      }
    }
  }
}

// ---------------------------------------------------------------- reads and selectors

/** Which reads a hint asks of the groups: the list (always, for a groups hint or a reset), and the group itself when the hint names it. */
export function groupReadsForHint(hint: AccountHint): { list: boolean; groupId?: string } {
  if (hint.kind === "reset") return { list: true }
  // A pin or a pin proposal changed: that group is read again (the list's rows say nothing of pins).
  if (hint.kind === "pins") return { list: false, groupId: hint.groupId }
  if (hint.kind !== "groups") return { list: false }
  return { list: true, ...(hint.groupId === undefined ? {} : { groupId: hint.groupId }) }
}

/** The unread count the rail shows for a row: none for the group being read, and a count only above zero. */
export const unreadShown = (row: GroupSummaryView, selectedGroupId: string | null): number => (row.groupId === selectedGroupId ? 0 : row.unread)

/**
 * An Agent's display name in a group: the member list's name; a former member (or one the list does not know yet) is "某个 Agent".
 * Another person's Agent carries its owner's name, and so does yours where another here has the same name: most are called "Assistant".
 */
export function agentNamer(detail: GroupDetailView | undefined): (agent: AgentTarget) => string {
  const agents = (detail?.members ?? []).flatMap((member) => (member.kind === "agent" ? [member] : []))
  const names = new Map(agents.map((member) => [agentKey(member.agent),
    member.mine === false ? `${member.ownerName} 的 ${member.name}`
      : member.mine === true && agents.some((other) => other !== member && other.name === member.name) ? `我的 ${member.name}` : member.name] as const))
  return (agent) => names.get(agentKey(agent)) ?? "某个 Agent"
}

/** Another person's name in a group: the member list's, else (they have left) the one they joined with. */
export function personNamer(detail: GroupDetailView | undefined, timeline: GroupTimeline | undefined): (person: OtherPerson) => string {
  const names = new Map<string, string>()
  for (const item of timeline?.items ?? []) if (item.kind === "notice" && item.notice.type === "joined" && item.notice.member.kind === "person" && item.notice.member.who !== undefined) names.set(item.notice.member.who, item.notice.name)
  for (const member of detail?.members ?? []) if (member.kind === "person" && member.who !== undefined) names.set(member.who, member.name)
  return ({ who }) => (who === undefined ? undefined : names.get(who)) ?? "已离开的成员"
}

/** The newest seq the window has folded for a group: what the read marker is advanced to while it is looked at. */
export const newestSeq = (tl: GroupTimeline | undefined): number => tl?.applied ?? 0

/** The line above a group's timeline when its live connection is not simply live: said in words, with what to do. */
export function streamNote(tl: GroupTimeline | undefined): { tone: "info" | "warn"; text: string } | null {
  if (tl === undefined) return null
  if (tl.stream === "reconnecting") return { tone: "warn", text: `${tl.streamMessage ?? "群聊的连接断了。"}正在重新连接…发不出去的消息会留在这里，可以重试。` }
  if (tl.stream !== "closed") return null
  switch (tl.closed) {
    case "deleted": return { tone: "warn", text: "这个群已被删除。" }
    case "gone": return { tone: "warn", text: "这个群已不存在。" }
    case "failed": return { tone: "warn", text: `${tl.streamMessage ?? "群聊的连接断了。"} 重新点一下这个群就会再连。` }
    default: return { tone: "info", text: "群聊的连接断了，重新点一下这个群就会再连。" }
  }
}

/** Whether the composer may send: not into a group that is gone. */
export function composerGate(tl: GroupTimeline | undefined): { enabled: boolean; reason: string | null } {
  if (tl?.stream === "closed" && (tl.closed === "deleted" || tl.closed === "gone")) return { enabled: false, reason: "这个群已不存在，不能再发消息。" }
  return { enabled: true, reason: null }
}

// ---------------------------------------------------------------- pins

/** Where a proposal stands. `decided`: it is no longer waiting and the window has not seen how it ended (it left the tail it holds). */
export type PinStatus = { state: "pending" } | { state: "added" | "rejected" | "removed"; by: PinConfirmerView | null } | { state: "decided" }

/**
 * What became of a pin proposal: the group's own list of waiting proposals is the truth when the window has the group (a proposal in it
 * waits; one that is not was decided, and the log or the pin list says how); without it, the log the window folded.
 */
export function pinStatusOf(tl: GroupTimeline, detail: GroupDetailView | undefined, pinId: string): PinStatus {
  const fate = tl.pinFates[pinId]
  if (detail !== undefined && detail.memory.supported) {
    if (detail.memory.proposals.some((proposal) => proposal.pinId === pinId)) return { state: "pending" }
    if (fate !== undefined) return { state: fate.state, by: fate.by }
    return detail.memory.pins.some((pin) => pin.pinId === pinId) ? { state: "added", by: null } : { state: "decided" }
  }
  return fate === undefined ? { state: "pending" } : { state: fate.state, by: fate.by }
}

/** The line a pin proposal leaves in the timeline, in words. */
export function pinTraceText(proposer: string, text: string, status: Exclude<PinStatus, { state: "pending" }>): string {
  const by = (status.state === "decided" || status.by === null) ? "" : status.by.kind === "you" ? " by you" : ` by ${status.by.name.toLowerCase() === "a member" ? "a member" : status.by.name}`
  switch (status.state) {
    case "added": return `${proposer} proposed to pin: “${text}”. Pinned${by}.`
    case "rejected": return `${proposer} proposed to pin: “${text}”. Not pinned: rejected${by}.`
    case "removed": return `${proposer} proposed to pin: “${text}”. Pinned, then removed${by}.`
    case "decided": return `${proposer} proposed to pin: “${text}”. Decided.`
  }
}
