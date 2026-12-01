// Free conversation, "No limits", `@all` and Stop as pure state (SDK 1.4.25, capability `groupOpenRouting`): the mention picker with `@all`, the words,
// the switch's payloads, running or quiet folded from the event stream, the quiet turns of a free conversation, the stop notice, and the projection.
import { describe, expect, test } from "bun:test"
import { GROUP_EVERYONE_TOKENS, GROUP_LIMITS, ROUTING_LABELS, noOpenRoutingText, parseGroupStreamView, turnOutcomeText, type GroupDetailView, type GroupEventView, type GroupMemberView } from "../src/shared/groups.ts"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { toGroupDetailView, toGroupEventView } from "../src/main/project.ts"
import { canStop, floorOf, floorWords, flowSwitch, stopWords, toggleFree, toggleNoLimits } from "../src/renderer/state/group-flow.ts"
import { activityOf, emptyTimeline, noticeText, outcomeShown, routingWords, timelineReducer, type GroupTimeline, type TimelineAction, type TimelineItem } from "../src/renderer/state/groups.ts"
import { agentMembers, applyEveryone, everyoneWords, mentionOptions, mentionsIn } from "../src/renderer/state/mentions.ts"
import { createPayload, newGroupDialog, newGroupReducer, type AgentChoice } from "../src/renderer/state/new-group.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const A3 = { ownerAccountId: O, agentId: "a3" }
const G = "G0000000000000000000000001"
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const agentMember = (agent: typeof A1, name: string, handle = name): GroupMemberView => ({ kind: "agent", agent, name, handle, role: "member" })
const you: GroupMemberView = { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false }
const detail = (partial: Partial<GroupDetailView> = {}, members: GroupMemberView[] = [you, agentMember(A1, "Builder"), agentMember(A2, "Reviewer")]): GroupDetailView => ({
  groupId: G, botId: "voxloom", place: here, name: "Crew", routing: { policy: "mention_only" }, memberCount: members.length, agentCount: members.filter((m) => m.kind === "agent").length, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 0, unread: 0,
  chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: true, a2aMembers: false, floor: "quiet", waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW,
  people: { multiPerson: false, myRole: "admin", closed: null }, ...partial,
})
let n = 0
const at = (seq: number) => ({ seq, at: 1_700_000_000_000 + seq * 1000, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const apply = (...actions: TimelineAction[]): GroupTimeline => actions.reduce(timelineReducer, emptyTimeline)
const events = (list: GroupEventView[]): TimelineAction => ({ type: "events", events: list })
const grant = (seq: number, agent = A1, reason: "routing.open" | "mention" = "routing.open"): GroupEventView => ({ ...at(seq), type: "turn.granted", agent, reason, triggerSeq: 1 })
const ended = (seq: number, grantSeq: number, outcome: "replied" | "silent" | "cancelled", agent = A1, reason?: string): GroupEventView => ({ ...at(seq), type: "turn.ended", agent, outcome, grantSeq, triggerSeq: 1, ...(reason === undefined ? {} : { reason }) })
const message = (seq: number, text = "hi"): GroupEventView => ({ ...at(seq), type: "message.posted", author: { kind: "you" }, text, mentions: [] })
const stopped = (seq: number): GroupEventView => ({ ...at(seq), type: "floor.stopped", author: { kind: "you" } })
const nameOf = (agent: { agentId: string }): string => ({ a1: "Builder", a2: "Reviewer", a3: "Tester" } as Record<string, string>)[agent.agentId] ?? "An Agent"
const items = (tl: GroupTimeline): TimelineItem[] => tl.items

describe("@all in the mention picker", () => {
  const members = agentMembers(detail())
  const tokens = [...GROUP_EVERYONE_TOKENS] as string[]

  test("the SDK's token list is what the renderer offers: all, everyone, 所有人, 全体成员", () => {
    expect(tokens).toEqual(["all", "everyone", "所有人", "全体成员"])
    expect(everyoneWords(detail())).toEqual(tokens)
  })

  test("'all' is the first row when the query is a prefix of a token (an empty query too), then the Agents that match", () => {
    expect(mentionOptions(members, "", tokens).map((o) => (o.kind === "all" ? `all:${o.word}` : o.member.name))).toEqual(["all:all", "Builder", "Reviewer"])
    expect(mentionOptions(members, "a", tokens)[0]).toEqual({ kind: "all", word: "all" })
    expect(mentionOptions(members, "AL", tokens)[0]).toEqual({ kind: "all", word: "all" })
    expect(mentionOptions(members, "ever", tokens)[0]).toEqual({ kind: "all", word: "everyone" })
    expect(mentionOptions(members, "所", tokens)[0]).toEqual({ kind: "all", word: "所有人" })
    // Not a prefix of any word: only Agents.
    expect(mentionOptions(members, "bui", tokens).map((o) => o.kind)).toEqual(["agent"])
    expect(mentionOptions(members, "allx", tokens).some((o) => o.kind === "all")).toBe(false)
  })

  test("accepting inserts '@all ' and the caret goes after the space", () => {
    expect(applyEveryone("hey @al", 7, 4)).toEqual({ text: "hey @all ", caret: 9 })
    expect(applyEveryone("@", 1, 0, "所有人")).toEqual({ text: "@所有人 ", caret: 5 })
  })

  test("a member whose handle is one of the words wins: that word is not offered, and the next free word is", () => {
    const withAll = detail({}, [you, agentMember(A1, "All-round", "all"), agentMember(A2, "Reviewer")])
    expect(everyoneWords(withAll)).toEqual(["everyone", "所有人", "全体成员"])
    const options = mentionOptions(agentMembers(withAll), "a", everyoneWords(withAll))
    expect(options[0]).toMatchObject({ kind: "agent" }) // the member "all" starts with "a"; no "all" row
    expect(options.some((o) => o.kind === "all")).toBe(false)
    // Case-insensitive, as the engine compares.
    expect(everyoneWords(detail({}, [you, agentMember(A1, "Everyone", "Everyone")]))).toEqual(["all", "所有人", "全体成员"])
    // A person's handle counts too (every member's handle, not only an Agent's).
    expect(everyoneWords(detail({}, [you, { kind: "person", name: "Ann", handle: "all", role: "member" }, agentMember(A1, "Builder")]))).not.toContain("all")
  })

  test("without the capability nothing is offered and the composer does not pretend", () => {
    expect(everyoneWords(detail({ openRouting: false }))).toEqual([])
    expect(everyoneWords(undefined)).toEqual([])
    expect(mentionOptions(members, "a", []).some((o) => o.kind === "all")).toBe(false)
  })

  test("mentionsIn never expands @all into the mentions array; a real handle still counts; the limit is the engine's own", () => {
    expect(mentionsIn("@all please look", members)).toEqual([])
    expect(mentionsIn("@everyone and @Builder", members)).toEqual([A1])
    expect(mentionsIn("@所有人", members)).toEqual([])
    // A member handled "all" is mentioned as a member (and only that member).
    const named = agentMembers(detail({}, [you, agentMember(A1, "Allie", "all"), agentMember(A2, "Reviewer")]))
    expect(mentionsIn("@all hi", named)).toEqual([A1])
    expect(GROUP_LIMITS.mentions).toBe(16)
  })
})

describe("routing in words", () => {
  test("open and no limits have words; the settings notice says what changed", () => {
    expect(routingWords({ policy: "open" }, nameOf)).toBe("free conversation: every Agent may answer by itself")
    expect(routingWords({ policy: "open", unbounded: true }, nameOf)).toBe("free conversation with no limits: every Agent may answer by itself")
    expect(routingWords({ policy: "mention_only" }, nameOf)).toBe("only @mentioned Agents answer")
    const tl = apply(events([{ ...at(2), type: "settings.changed", routing: { policy: "open" } }, { ...at(3), type: "settings.changed", routing: { policy: "open", unbounded: true } }, { ...at(4), type: "settings.changed", routing: { policy: "mention_only" } }]))
    const texts = items(tl).flatMap((item) => (item.kind === "notice" ? [noticeText(item.notice, nameOf)] : []))
    expect(texts[0]).toBe("Free conversation is on: every Agent hears each message with no @mention and decides by itself whether to speak.")
    expect(texts[1]).toContain("with no limits")
    expect(texts[2]).toBe("Unaddressed messages: only @mentioned Agents answer.")
    expect(ROUTING_LABELS.open.label).toBe("Free conversation")
  })
})

describe("the switch", () => {
  test("checking saves open (keeping No limits when it is set); unchecking saves mention_only, or single for exactly one Agent", () => {
    expect(toggleFree(detail(), true)).toEqual({ policy: "open" })
    expect(toggleFree(detail({ routing: { policy: "open", unbounded: true } }), true)).toEqual({ policy: "open", unbounded: true })
    expect(toggleFree(detail({ routing: { policy: "open" } }), false)).toEqual({ policy: "mention_only" })
    expect(toggleFree(detail({ routing: { policy: "open", unbounded: true } }), false)).toEqual({ policy: "mention_only" })
    expect(toggleFree(detail({ routing: { policy: "open" } }, [you, agentMember(A1, "Builder")]), false)).toEqual({ policy: "single" })
    expect(toggleFree(detail({}, [you, agentMember(A1, "Builder")]), true)).toEqual({ policy: "open" })
    expect(toggleNoLimits(true)).toEqual({ policy: "open", unbounded: true })
    expect(toggleNoLimits(false)).toEqual({ policy: "open" })
  })

  test("an admin may change it; the second box is enabled only while the first is checked", () => {
    const off = detail()
    expect(flowSwitch(off, off.routing, false)).toEqual({ on: false, noLimits: false, freeEnabled: true, limitsEnabled: false, reason: null })
    const on = detail({ routing: { policy: "open", unbounded: true } })
    expect(flowSwitch(on, on.routing, false)).toEqual({ on: true, noLimits: true, freeEnabled: true, limitsEnabled: true, reason: null })
  })

  test("busy while a save is in flight: both boxes are off, and the routing being saved is what shows", () => {
    const d = detail()
    expect(flowSwitch(d, { policy: "open" }, true)).toMatchObject({ on: true, freeEnabled: false, limitsEnabled: false, reason: null })
  })

  test("a member who is not an admin sees it read-only, with the reason", () => {
    const member = detail({ people: { multiPerson: true, myRole: "member", closed: null } }, [{ ...you, role: "member" }, agentMember(A1, "Builder"), agentMember(A2, "Reviewer")])
    expect(flowSwitch(member, member.routing, false)).toMatchObject({ freeEnabled: false, limitsEnabled: false, reason: "Only an admin of this group can change this." })
  })

  test("an engine without the capability disables it and says which machine needs an update", () => {
    const old = detail({ openRouting: false })
    const view = flowSwitch(old, old.routing, false)
    expect(view.freeEnabled).toBe(false)
    expect(view.reason).toBe(noOpenRoutingText("This computer"))
    expect(view.reason).toContain("VoxLoom on This computer")
    const remote = detail({ openRouting: false, place: { ...here, homeName: "devbox" } })
    expect(flowSwitch(remote, remote.routing, false).reason).toContain("VoxLoom on devbox")
  })

  test("a home that is away, a link that ended, and a group with no Agent each say why", () => {
    const away = detail({ place: { ...here, viaHome: false, away: true } })
    expect(flowSwitch(away, away.routing, false).reason).toContain("This computer")
    expect(flowSwitch(away, away.routing, false).freeEnabled).toBe(false)
    const closed = detail({ people: { multiPerson: true, myRole: null, closed: "removed" } })
    expect(flowSwitch(closed, closed.routing, false).freeEnabled).toBe(false)
    const empty = detail({}, [you])
    expect(flowSwitch(empty, empty.routing, false).reason).toContain("Add an Agent")
  })
})

describe("running or quiet, kept in step by the event stream", () => {
  test("a grant makes the room running and names who has the floor; its end makes it quiet; the next grant in the same batch never shows quiet", () => {
    let tl = apply(events([message(1), grant(2, A1)]))
    expect(floorOf(tl)).toEqual({ state: "running", stopping: false, holders: [A1] })
    expect(floorWords(floorOf(tl), nameOf)).toBe("Conversation running: Builder has the floor.")
    // The end of one turn and the next grant arrive together (one batch): the fold never passes through quiet.
    tl = timelineReducer(tl, events([ended(3, 2, "replied"), grant(4, A2)]))
    expect(floorOf(tl)).toMatchObject({ state: "running", holders: [A2] })
    tl = timelineReducer(tl, events([ended(5, 4, "silent", A2)]))
    expect(floorOf(tl)).toEqual({ state: "quiet" })
    expect(floorWords(floorOf(tl), nameOf)).toBeNull()
  })

  test("the grants of the group's own list seed it (a window opened in the middle of a conversation)", () => {
    const tl = apply({ type: "seed_turns", turns: [{ agent: A2, grantSeq: 7 }] })
    expect(floorOf(tl)).toMatchObject({ state: "running", holders: [A2] })
    expect(floorOf(undefined)).toEqual({ state: "quiet" })
  })

  test("a turn waiting for its owner still holds the floor", () => {
    const tl = apply(events([grant(2, A1), { ...at(3), type: "turn.waiting", agent: A1, grantSeq: 2, kind: "approval" }]))
    expect(floorOf(tl).state).toBe("running")
  })

  test("Stop: stopping from floor.stopped until the cancelled turns end; a turn granted after it is a new conversation", () => {
    let tl = apply(events([grant(2, A1), grant(3, A2, "mention")]))
    tl = timelineReducer(tl, events([stopped(4)]))
    expect(floorOf(tl)).toEqual({ state: "running", stopping: true, holders: [A1, A2] })
    expect(floorWords(floorOf(tl), nameOf)).toBe("Stopping… waiting for Builder and Reviewer to finish.")
    tl = timelineReducer(tl, events([ended(5, 2, "cancelled", A1, "stopped")]))
    expect(floorOf(tl)).toMatchObject({ state: "running", stopping: true, holders: [A2] })
    tl = timelineReducer(tl, events([ended(6, 3, "cancelled", A2, "stopped")]))
    expect(floorOf(tl)).toEqual({ state: "quiet" })
    // The person writes again: a new grant after the stop is running, not stopping.
    tl = timelineReducer(tl, events([message(7), grant(8, A1)]))
    expect(floorOf(tl)).toEqual({ state: "running", stopping: false, holders: [A1] })
  })

  test("the order events arrive in does not matter: a replay and the same event again change nothing", () => {
    const list = [message(1), grant(2), stopped(3), ended(4, 2, "cancelled", A1, "stopped")]
    const a = apply(events(list))
    const b = apply(events([...list].reverse()), events(list))
    expect(floorOf(a)).toEqual({ state: "quiet" })
    expect(floorOf(b)).toEqual({ state: "quiet" })
    expect(b.items).toEqual(a.items)
  })

  test("Stop is offered while running, to a member on an engine that has it, and not out of the group", () => {
    const running = apply(events([grant(2)]))
    expect(canStop(detail(), running)).toBe(true)
    expect(canStop(detail(), emptyTimeline)).toBe(false)
    expect(canStop(detail({ openRouting: false }), running)).toBe(false)
    expect(canStop(detail({ people: { multiPerson: true, myRole: null, closed: "removed" } }), running)).toBe(false)
    expect(canStop(undefined, running)).toBe(false)
  })

  test("the live typing of the Agent that holds the floor is the 'is thinking' line already shown", () => {
    const tl = apply(events([grant(2, A1)]), { type: "live", frame: { type: "turn.typing", agent: A1, grantSeq: 2 } })
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "" }])
  })

  test("a stop handed to the home through a copy, or to a home that is away, is said in words; a stop on the home needs none", () => {
    expect(stopWords({ stopped: true, pending: false }, { name: "This computer", away: false })).toBeNull()
    expect(stopWords({ stopped: true, pending: true }, { name: "devbox", away: false })).toBe("Stop was passed on to devbox. It takes effect there as soon as it receives it.")
    expect(stopWords({ stopped: true, pending: true }, { name: "devbox", away: true })).toContain("devbox, which is away")
    expect(stopWords({ stopped: true, pending: true }, { name: null, away: true })).toContain("the machine this group lives on")
  })
})

describe("what a free conversation leaves in the timeline", () => {
  test("a silent end of a routing.open grant shows nothing; a silent end of a mention still says so", () => {
    const tl = apply(events([message(1), grant(2, A1, "routing.open"), ended(3, 2, "silent"), grant(4, A2, "mention"), ended(5, 4, "silent", A2)]))
    const outcomes = items(tl).filter((item): item is Extract<TimelineItem, { kind: "outcome" }> => item.kind === "outcome")
    expect(outcomes.map((item) => outcomeShown(tl, item))).toEqual([false, true])
    expect(turnOutcomeText("Reviewer", "silent")).toBe("Reviewer had nothing to add.")
  })

  test("an older page that brings the grant later is honoured (the decision is made when drawn)", () => {
    const tl = apply(events([ended(10, 9, "silent")]), { type: "history", events: [grant(9, A1, "routing.open")] })
    const outcome = items(tl).find((item) => item.kind === "outcome") as Extract<TimelineItem, { kind: "outcome" }>
    expect(outcomeShown(tl, outcome)).toBe(false)
  })

  test("a cancelled turn with reason stopped says nothing; other cancellations keep their words", () => {
    expect(turnOutcomeText("Builder", "cancelled", "stopped")).toBeNull()
    expect(turnOutcomeText("Builder", "cancelled", "draft_rejected")).toContain("did not send the drafted reply")
    expect(turnOutcomeText("Builder", "cancelled")).toBe("Builder's turn was cancelled.")
  })

  test("floor.stopped is one notice: 'You stopped the conversation.'", () => {
    const tl = apply(events([grant(2), stopped(3), ended(4, 2, "cancelled", A1, "stopped")]))
    const texts = items(tl).flatMap((item) => (item.kind === "notice" ? [noticeText(item.notice, nameOf)] : []))
    expect(texts).toEqual(["You stopped the conversation."])
    const other = apply(events([{ ...at(2), type: "floor.stopped", author: { kind: "person" } }]))
    expect(items(other).map((item) => item.kind === "notice" ? noticeText(item.notice, nameOf) : "")).toEqual(["Someone stopped the conversation."])
  })
})

describe("the New group dialog's third option", () => {
  const choice = (key: string, target: typeof A1, name: string): AgentChoice => ({ key, name, target, disabled: null })
  const choices = [choice("k1", A1, "Builder"), choice("k2", A2, "Reviewer"), choice("k3", A3, "Tester")]
  const dialog = (...actions: Parameters<typeof newGroupReducer>[1][]) => actions.reduce(newGroupReducer, newGroupDialog("voxloom"))

  test("free conversation and No limits are sent as the routing, with two Agents and with one", () => {
    const base = [{ type: "name", value: "Crew" } as const, { type: "toggle", key: "k1", on: true } as const]
    const two = dialog(...base, { type: "toggle", key: "k2", on: true }, { type: "routing", value: "open" })
    expect(createPayload(two, choices)).toEqual({ name: "Crew", agents: [A1, A2], routing: { policy: "open" } })
    expect(createPayload(newGroupReducer(two, { type: "no_limits", on: true }), choices)).toEqual({ name: "Crew", agents: [A1, A2], routing: { policy: "open", unbounded: true } })
    const one = dialog(...base, { type: "routing", value: "open" })
    expect(createPayload(one, choices)).toEqual({ name: "Crew", agents: [A1], routing: { policy: "open" } })
    // Without the choice, one Agent still needs no routing and two send mention_only.
    expect(createPayload(dialog(...base), choices)).toEqual({ name: "Crew", agents: [A1] })
    expect(createPayload(dialog(...base, { type: "toggle", key: "k2", on: true }), choices)).toEqual({ name: "Crew", agents: [A1, A2], routing: { policy: "mention_only" } })
  })
})

describe("projection from the engine", () => {
  test("routing open keeps unbounded only with open; an unknown policy stays mention_only; the grant reason routing.open is kept", () => {
    const raw = (routing: unknown, extra: Record<string, unknown> = {}) => toGroupDetailView({ groupId: G, name: "x", routing, members: [], activeTurns: [], ...extra } as never, "me", { botId: "voxloom", place: here })!
    expect(raw({ policy: "open" }).routing).toEqual({ policy: "open" })
    expect(raw({ policy: "open", unbounded: true }).routing).toEqual({ policy: "open", unbounded: true })
    expect(raw({ policy: "mention_only", unbounded: true }).routing).toEqual({ policy: "mention_only" })
    expect(raw({ policy: "open", unbounded: "yes" }).routing).toEqual({ policy: "open" })
    expect(raw({ policy: "brand_new" }).routing).toEqual({ policy: "mention_only" })
    expect(toGroupEventView({ groupId: G, seq: 4, eventId: "g-4", at: 1, author: { kind: "system" }, type: "turn.granted", body: { agent: A1, reason: "routing.open", triggerSeq: 3 } } as never, "me")).toMatchObject({ type: "turn.granted", reason: "routing.open" })
  })

  test("floor: the engine's word, else derived from the open turns; openRouting is false until the service says otherwise", () => {
    const view = (extra: Record<string, unknown>) => toGroupDetailView({ groupId: G, name: "x", routing: { policy: "open" }, members: [], activeTurns: [{ agent: A1, grantSeq: 3 }], ...extra } as never, "me", { botId: "voxloom", place: here })!
    expect(view({ floor: "quiet" }).floor).toBe("quiet")
    expect(view({ floor: "running" }).floor).toBe("running")
    expect(view({}).floor).toBe("running")
    expect(view({ floor: "weird", activeTurns: [] }).floor).toBe("quiet")
    expect(view({}).openRouting).toBe(false)
  })

  test("floor.stopped is a logged event with its author; an event type of a newer engine is still tolerated as 'other'", () => {
    expect(toGroupEventView({ groupId: G, seq: 6, eventId: "g-6", at: 1, author: { kind: "human", accountId: "me" }, type: "floor.stopped", body: { upToSeq: 5 } } as never, "me")).toMatchObject({ type: "floor.stopped", author: { kind: "you" } })
    expect(toGroupEventView({ groupId: G, seq: 7, eventId: "g-7", at: 1, author: { kind: "system" }, type: "something.new", body: {} } as never, "me")).toMatchObject({ type: "other" })
    const frame = (event: Record<string, unknown>) => parseGroupStreamView({ type: "event", botId: "voxloom", groupId: G, event })
    expect(frame({ seq: 6, at: 1, eventId: "g-6", type: "floor.stopped", author: { kind: "you" } })).toMatchObject({ type: "event", event: { type: "floor.stopped" } })
    // An unknown type from a newer engine is dropped by the page-side guard (as before), not folded and not a crash.
    expect(frame({ seq: 8, at: 1, eventId: "g-8", type: "something.new" })).toBeNull()
    // A new event keeps its place in the order: it does not break the fold.
    expect(apply(events([message(1), { ...at(2), type: "other" }, message(3)])).applied).toBe(3)
  })
})
