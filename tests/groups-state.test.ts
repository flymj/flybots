// Group chat state of the chat window: the timeline fold, the optimistic post, the slice, the one-selection model, the mention picker and
// the New group dialog. All pure.
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { describe, expect, test } from "bun:test"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import type { GroupDetailView, GroupEventView, GroupMemberView, GroupSummaryView, QcaGroupTargetView } from "../src/shared/groups.ts"
import { A2A_BOT_HINT, turnOutcomeText } from "../src/shared/groups.ts"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { appReducer, initialState, selectedGroup, selectedGroupDetail, showsGroup, type AppAction, type AppState } from "../src/renderer/state/app-state.ts"
import { activityOf, agentNamer, emptyTimeline, groupKey, groupReadsForHint, groupsReducer, initialGroups, noticeText, personNamer, timelineHasEarlier, timelineReducer, unreadShown, type GroupTimeline, type TimelineAction } from "../src/renderer/state/groups.ts"
import { addableRows, youExplanation } from "../src/renderer/state/group-members.ts"
import { agentMembers, applyMention, mentionCandidates, mentionQuery, mentionsIn, pickerStep } from "../src/renderer/state/mentions.ts"
import { agentChoices, canCreate, createPayload, groupsAvailability, newGroupDialog, newGroupReducer } from "../src/renderer/state/new-group.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const G = "G0000000000000000000000001"

let n = 0
const at = (seq: number) => ({ seq, at: 1_000 + seq, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const posted = (seq: number, text: string, author: GroupEventView extends infer E ? (E extends { type: "message.posted"; author: infer A } ? A : never) : never = { kind: "you" }, eventId?: string): GroupEventView => ({ ...at(seq), ...(eventId === undefined ? {} : { eventId }), type: "message.posted", author, text, mentions: [] })
const granted = (seq: number, agent = A1): GroupEventView => ({ ...at(seq), type: "turn.granted", agent, reason: "mention", triggerSeq: seq - 1 })
const ended = (seq: number, grantSeq: number | null, outcome: "replied" | "silent" | "failed" | "unavailable" | "cancelled", agent = A1, reason?: string): GroupEventView => ({ ...at(seq), type: "turn.ended", agent, outcome, grantSeq, triggerSeq: 1, ...(reason === undefined ? {} : { reason }) })
const apply = (tl: GroupTimeline, ...actions: TimelineAction[]): GroupTimeline => actions.reduce(timelineReducer, tl)
const seqs = (tl: GroupTimeline): number[] => tl.items.map((item) => item.seq)

describe("timeline fold", () => {
  test("events fold by seq, in order whatever the arrival order, and a replay changes nothing", () => {
    const events = [posted(1, "one"), posted(2, "two"), posted(3, "three")]
    const once = apply(emptyTimeline, { type: "events", events })
    expect(seqs(once)).toEqual([1, 2, 3])
    expect(timelineReducer(once, { type: "events", events })).toBe(once)
    const shuffled = apply(emptyTimeline, { type: "events", events: [events[2]!] }, { type: "events", events: [events[0]!] }, { type: "events", events: [events[1]!] })
    expect(seqs(shuffled)).toEqual([1, 2, 3])
    expect(shuffled.items.map((item) => (item.kind === "message" ? item.text : ""))).toEqual(["one", "two", "three"])
    expect(once.applied).toBe(3)
    expect(once.loaded).toBe(true)
  })

  test("a resume that repeats events does not repeat a turn: a grant that was ended stays ended", () => {
    const log = [posted(1, "go"), granted(2), posted(3, "done", { kind: "agent", agent: A1 }), ended(4, 2, "replied")]
    let tl = apply(emptyTimeline, { type: "events", events: log })
    expect(tl.turns).toEqual([])
    tl = apply(tl, { type: "events", events: log.slice(0, 3) })
    expect(tl.turns).toEqual([])
    expect(seqs(tl)).toEqual([1, 3])
  })

  test("turn.granted shows the Agent thinking; typing and deltas stream its text; its message ends the stream; turn.ended ends the turn", () => {
    let tl = apply(emptyTimeline, { type: "events", events: [posted(1, "hi @Builder"), granted(2)] })
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "" }])
    tl = apply(tl, { type: "live", frame: { type: "turn.typing", agent: A1, grantSeq: 2 } }, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "Hel" } }, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "lo" } })
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "Hello" }])
    tl = apply(tl, { type: "events", events: [posted(3, "Hello there", { kind: "agent", agent: A1 })] })
    expect(tl.live).toEqual([])
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "" }]) // still granted until it ends
    tl = apply(tl, { type: "events", events: [ended(4, 2, "replied")] })
    expect(activityOf(tl)).toEqual([])
    // A late frame of a turn that ended is ignored.
    expect(timelineReducer(tl, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "late" } })).toBe(tl)
  })

  test("two Agents at once are two activities; one ending leaves the other", () => {
    const tl = apply(emptyTimeline, { type: "events", events: [posted(1, "@A @B"), granted(2, A1), granted(3, A2), ended(4, 2, "silent", A1)] })
    expect(activityOf(tl).map((entry) => entry.agent.agentId)).toEqual(["a2"])
  })

  test("a turn that ends without a message is one quiet outcome line with its reason; a reply is not an extra line", () => {
    const tl = apply(emptyTimeline, { type: "events", events: [posted(1, "x"), granted(2), ended(3, 2, "failed", A1, "waiting_for_approval"), granted(4, A2), ended(5, 4, "silent", A2), granted(6), ended(7, 6, "replied")] })
    const outcomes = tl.items.filter((item) => item.kind === "outcome")
    expect(outcomes.map((item) => (item.kind === "outcome" ? [item.outcome, item.reason ?? null] : null))).toEqual([["failed", "waiting_for_approval"], ["silent", null]])
  })

  test("an older page adds items and nothing else: it can neither start nor end a turn, and it says whether there is more", () => {
    let tl = apply(emptyTimeline, { type: "events", events: [posted(10, "now")] })
    expect(timelineHasEarlier(tl)).toBe(true)
    tl = apply(tl, { type: "history", events: [posted(8, "before"), granted(9)] })
    expect(seqs(tl)).toEqual([8, 10])
    expect(tl.turns).toEqual([])
    expect(tl.lowest).toBe(8)
    tl = apply(tl, { type: "history", events: Array.from({ length: 7 }, (_, i) => posted(i + 1, `m${i + 1}`)) })
    expect(timelineHasEarlier(tl)).toBe(false)
  })

  test("seeding the turns the engine reports is idempotent and never brings back an ended turn", () => {
    let tl = apply(emptyTimeline, { type: "seed_turns", turns: [{ agent: A1, grantSeq: 5 }] })
    tl = apply(tl, { type: "seed_turns", turns: [{ agent: A1, grantSeq: 5 }] })
    expect(tl.turns).toHaveLength(1)
    tl = apply(tl, { type: "events", events: [ended(9, 5, "replied")] })
    tl = apply(tl, { type: "seed_turns", turns: [{ agent: A1, grantSeq: 5 }] })
    expect(tl.turns).toEqual([])
  })

  test("the live text of one reply is bounded", () => {
    const tl = timelineReducer(emptyTimeline, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "x".repeat(70_000) } })
    expect(tl.live[0]!.text.length).toBe(64_000)
  })

  test("the stream state is kept, with why a closed one closed", () => {
    expect(timelineReducer(emptyTimeline, { type: "stream", state: "closed", closed: "deleted" })).toMatchObject({ stream: "closed", closed: "deleted" })
    expect(timelineReducer(emptyTimeline, { type: "stream", state: "reconnecting", message: "The engine is not running." })).toMatchObject({ stream: "reconnecting", closed: null, streamMessage: "The engine is not running." })
  })
})

describe("optimistic posts", () => {
  const post = { eventId: "evt-aaaaaaaa", text: "hello", mentions: [], at: 1, status: "sending" as const }
  test("a post shows at once and is replaced by the logged event with the same id, wherever that arrives from", () => {
    let tl = timelineReducer(emptyTimeline, { type: "post_start", post })
    expect(tl.pending).toHaveLength(1)
    tl = timelineReducer(tl, { type: "events", events: [posted(4, "hello", { kind: "you" }, "evt-aaaaaaaa")] })
    expect(tl.pending).toEqual([])
    expect(tl.items).toHaveLength(1)
    // The same event once more (the stream after the post's own answer) is nothing new.
    expect(timelineReducer(tl, { type: "events", events: [posted(4, "hello", { kind: "you" }, "evt-aaaaaaaa")] })).toBe(tl)
  })

  test("a refusal marks it failed with the reason; retry sends it again under the same id; dismissing drops it", () => {
    let tl = apply(emptyTimeline, { type: "post_start", post }, { type: "post_failed", eventId: "evt-aaaaaaaa", error: { code: "unavailable", message: "VoxLoom is not running." } })
    expect(tl.pending[0]).toMatchObject({ status: "failed", error: { message: "VoxLoom is not running." } })
    tl = timelineReducer(tl, { type: "post_retry", eventId: "evt-aaaaaaaa" })
    expect(tl.pending[0]).toMatchObject({ status: "sending", eventId: "evt-aaaaaaaa" })
    expect(tl.pending[0]!.error).toBeUndefined()
    expect(timelineReducer(tl, { type: "post_drop", eventId: "evt-aaaaaaaa" }).pending).toEqual([])
  })

  test("another person's message with another id leaves the pending post alone", () => {
    const tl = apply(emptyTimeline, { type: "post_start", post }, { type: "events", events: [posted(2, "other", { kind: "agent", agent: A1 }, "evt-bbbbbbbb")] })
    expect(tl.pending).toHaveLength(1)
  })
})

describe("words", () => {
  const nameOf = (agent: { agentId: string }): string => (agent.agentId === "a1" ? "Builder" : "Reviewer")
  test("outcomes name the Agent and the reason; an old engine's approval and question endings point at updating, not at a limit of groups", () => {
    expect(turnOutcomeText("Builder", "failed", "waiting_for_approval")).toBe("Builder needed your approval, and this VoxLoom cannot ask for it inside a group. Update VoxLoom (voxloom update), or ask it in its own conversation.")
    expect(turnOutcomeText("Builder", "failed", "waiting_for_input")).toContain("had a question for you, and this VoxLoom cannot ask it inside a group")
    expect(turnOutcomeText("Builder", "failed", "waiting_for_approval")).not.toContain("do not support")
    expect(turnOutcomeText("Builder", "silent")).toBe("Builder 没有要补充的。")
    expect(turnOutcomeText("Builder", "cancelled")).toBe("Builder 的这次回答已取消。")
    expect(turnOutcomeText("Builder", "unavailable", "executor_unavailable")).toContain("模型还没准备好")
    expect(turnOutcomeText("Builder", "unavailable", "chain_runs")).toContain("limit of runs")
    expect(turnOutcomeText("Builder", "failed")).toBe("Builder 没能回答。")
    expect(turnOutcomeText("Builder", "failed", "executor_run_failed")).toContain("引擎中断了这次运行")
    expect(turnOutcomeText("Builder", "failed", "something_new")).toBe("Builder 没能回答。")
    expect(turnOutcomeText("Builder", "replied")).toBeNull()
    for (const reason of ["chain_agent_runs", "conversation_busy", "agent_unavailable", "not_member", "removed", "account_not_connected", "timeout", "poll_failed", "start_failed", "run_failed"]) expect(turnOutcomeText("Builder", "failed", reason)).toMatch(/^Builder /u)
  })
  test("notices", () => {
    expect(noticeText({ type: "joined", member: { kind: "agent", agent: A2 }, name: "Reviewer" }, nameOf)).toBe("Reviewer 加入了群聊。")
    expect(noticeText({ type: "removed", member: { kind: "agent", agent: A1 } }, nameOf)).toBe("Builder 被移出了群聊。")
    expect(noticeText({ type: "settings", name: "Crew" }, nameOf)).toBe("群名改为「Crew」。")
    expect(noticeText({ type: "settings", routing: { policy: "facilitator", facilitator: A1 } }, nameOf)).toBe("没有 @ 的消息：由 Builder 回答。")
    expect(noticeText({ type: "settings", reason: "facilitator_removed" }, nameOf)).toContain("只有被 @ 的 Agent 会回答")
  })
})

// ---------------------------------------------------------------- the slice and the selection model

const summary = (groupId: string, partial: Partial<GroupSummaryView> = {}): GroupSummaryView => ({ groupId, botId: "voxloom", place: { homeBotId: "voxloom", homeName: "这台电脑", viaHome: true, away: false, reason: null, since: null, legacy: false }, name: "Crew", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 4, unread: 3, ...partial })
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: A2, name: "Code Reviewer", handle: "Code Reviewer", role: "member" },
]
const detail = (groupId = G): GroupDetailView => ({ ...summary(groupId), chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: false, a2aMembers: false, floor: "quiet", waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW, people: { multiPerson: false, myRole: "admin", closed: null } })
const bot = (id: string, groups: boolean): BotView => ({ id, kind: "voxloom", name: id, removable: false, hasKey: false, capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true, ...(groups ? { groups: true } : {}) } })
const run = (state: AppState, ...actions: AppAction[]): AppState => actions.reduce(appReducer, state)
const base = run(initialState, { type: "bots", bots: [bot("voxloom", true), bot("srv", true)] }, { type: "groups", action: { type: "list", rows: [summary(G), summary("G0000000000000000000000002", { unread: 0 })] } })

describe("the groups slice and the one selection", () => {
  test("list, detail and read update the rows; a detail brings its row up to date", () => {
    expect(base.groups.list.rows).toHaveLength(2)
    let groups = groupsReducer(base.groups, { type: "detail", botId: "voxloom", detail: { ...detail(), name: "Renamed", headSeq: 12 } })
    expect(groups.list.rows.find((row) => row.groupId === G)).toMatchObject({ name: "Renamed", headSeq: 12 })
    groups = groupsReducer(groups, { type: "read", botId: "voxloom", groupId: G, readSeq: 12, unread: 0 })
    expect(groups.list.rows.find((row) => row.groupId === G)).toMatchObject({ readSeq: 12, unread: 0 })
    expect(unreadShown(summary(G), G)).toBe(0)
    expect(unreadShown(summary(G), "other")).toBe(3)
  })

  test("selecting a group selects exactly it: the Agent selection is left, the unread is cleared, and the view is chat", () => {
    const withAgent = run(base, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [{ ref: `${O}/a1`, ownerAccountId: O, agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" } as AgentView] } })
    expect(withAgent.selectedAgentRef).toBe(`${O}/a1`)
    const grouped = run({ ...withAgent, settingsOpen: true }, { type: "select_group", botId: "voxloom", groupId: G })
    expect(grouped.groups.selected).toBe(G)
    expect(grouped.view).toBe("chat")
    expect(showsGroup(grouped)).toBe(true)
    expect(selectedGroup(grouped)).toMatchObject({ groupId: G, unread: 0 })
    // Choosing an Agent (or an earlier conversation, or a quick-ask target) leaves the group.
    expect(run(grouped, { type: "select_agent", ref: `${O}/a1` }).groups.selected).toBeNull()
    expect(run(grouped, { type: "select_conversation", id: null }).groups.selected).toBeNull()
    expect(run(grouped, { type: "open_thread", now: 1 }).groups.selected).toBeNull()
    expect(run(grouped, { type: "open_target", target: { botId: "voxloom", conversationId: "c1", agent: A1 }, now: 1 }).groups.selected).toBeNull()
    // Agent list refreshes and other background work do not leave it.
    expect(run(grouped, { type: "agents_read", botId: "voxloom", result: { ok: true, value: withAgent.agents } }).groups.selected).toBe(G)
  })

  test("selecting a group does not change the selected bot (groups belong to the person); selecting another bot leaves the group", () => {
    const other = run(base, { type: "groups", action: { type: "list", rows: [summary("G0000000000000000000000009")] } }, { type: "select_group", botId: "srv", groupId: "G0000000000000000000000009" })
    expect(other.selectedBotId).toBe("voxloom")
    expect(other.groups.selected).toBe("G0000000000000000000000009")
    expect(run(other, { type: "select_bot", id: "srv" }).groups.selected).toBeNull()
    const removed = run(other, { type: "bots", bots: [bot("voxloom", true)] })
    expect(removed.selectedBotId).toBe("voxloom")
    // Groups are the person's: a removed bot does not take them away (the merged list is read again and drops what no engine holds).
    expect(removed.groups.selected).toBe("G0000000000000000000000009")
  })

  test("timelines and details are per bot and group; forgetting a deleted group drops all of it and the selection", () => {
    let state = run(base, { type: "select_group", botId: "voxloom", groupId: G }, { type: "groups", action: { type: "detail", botId: "voxloom", detail: detail() } }, { type: "groups", action: { type: "timeline", botId: "voxloom", groupId: G, action: { type: "events", events: [posted(1, "hi")] } } })
    expect(selectedGroupDetail(state)?.groupId).toBe(G)
    expect(state.groups.timelines[groupKey("voxloom", G)]!.items).toHaveLength(1)
    state = run(state, { type: "groups", action: { type: "forget", botId: "voxloom", groupId: G } })
    expect(state.groups.selected).toBeNull()
    expect(state.groups.timelines[groupKey("voxloom", G)]).toBeUndefined()
    expect(state.groups.list.rows.map((row) => row.groupId)).toEqual(["G0000000000000000000000002"])
  })

  test("forgetting a deleted group preserves the room now selected", () => {
    const other = "G0000000000000000000000002"
    const state = run(base,
      { type: "select_group", botId: "voxloom", groupId: G },
      { type: "select_group", botId: "voxloom", groupId: other },
      { type: "groups", action: { type: "forget", botId: "voxloom", groupId: G } })
    expect(state.groups.selected).toBe(other)
    expect(state.groups.list.rows.map((row) => row.groupId)).toEqual([other])
  })

  test("which reads a hint asks for", () => {
    expect(groupReadsForHint({ botId: "voxloom", kind: "groups", groupId: G })).toEqual({ list: true, groupId: G })
    expect(groupReadsForHint({ botId: "voxloom", kind: "groups" })).toEqual({ list: true })
    expect(groupReadsForHint({ botId: "voxloom", kind: "reset" })).toEqual({ list: true })
    expect(groupReadsForHint({ botId: "voxloom", kind: "agents" })).toEqual({ list: false })
  })

  test("other people are called by their names, and an Agent by its owner's too", () => {
    const theirs = { ownerAccountId: "acct-bo", agentId: "a1" }
    const shared: GroupDetailView = { ...detail(), members: [
      { kind: "you", name: "Ann", handle: "ann", role: "admin", via: [], own: true },
      { kind: "person", who: "p1", name: "bobby", handle: "bobby", role: "member" },
      { kind: "agent", agent: A1, name: "Assistant", handle: "Assistant", role: "member", mine: true },
      { kind: "agent", agent: theirs, name: "Assistant", handle: "Assistant-2", role: "member", mine: false, ownerName: "bobby" },
    ] }
    const nameOf = agentNamer(shared)
    expect([nameOf(A1), nameOf(theirs)]).toEqual(["我的 Assistant", "bobby 的 Assistant"])
    const tl = apply(emptyTimeline, { type: "events", events: [{ ...at(2), type: "member.joined", member: { kind: "person", who: "p2" }, name: "cyrus", handle: "cyrus", role: "member" }] })
    const personOf = personNamer(shared, tl)
    // p2 has left the list since; their messages keep the name they joined with.
    expect(["p1", "p2", "p3"].map((who) => personOf({ kind: "person", who }))).toEqual(["bobby", "cyrus", "已离开的成员"])
    expect(noticeText({ type: "removed", member: { kind: "person", who: "p1" } }, nameOf, personOf)).toBe("bobby 被移出了群聊。")
  })
  test("agentNamer resolves members and calls a former member by no name", () => {
    const nameOf = agentNamer(detail())
    expect(nameOf(A2)).toBe("Code Reviewer")
    expect(nameOf({ ownerAccountId: O, agentId: "gone" })).toBe("某个 Agent")
    expect(initialGroups.selected).toBeNull()
  })
})

describe("members panel words", () => {
  test("the owner row says why you are there", () => {
    expect(youExplanation(detail())).toBe("我（带着 Builder、Code Reviewer）")
    expect(youExplanation({ ...detail(), members: [{ ...(members[0] as Extract<GroupMemberView, { kind: "you" }>), via: [A1], own: true }, members[1]!] })).toBe("我（群主，带着 Builder）")
    expect(youExplanation({ ...detail(), members: [{ ...(members[0] as Extract<GroupMemberView, { kind: "you" }>), via: [], own: true }] })).toBe("我（群主）")
  })
  test("addable rows list your other Agents first and the ones that cannot be added last, with the engine's reason", () => {
    const agent = (id: string, extra: Partial<AgentView> = {}): AgentView => ({ ref: `${O}/${id}`, ownerAccountId: O, agentId: id, name: id, enabled: true, owned: true, callable: true, kind: "local", ...extra })
    const rows = addableRows([agent("a1"), agent("a3"), agent("imp", { kind: "a2a", owned: false }), agent("a4", { enabled: false })], detail())
    expect(rows.map((row) => [row.agent.agentId, row.disabled])).toEqual([["a3", null], ["imp", "Only its owner can add this Agent"], ["a4", "Disabled"]])
  })
})

// ---------------------------------------------------------------- mentions

describe("mention picker", () => {
  const list = agentMembers(detail())
  test("a mention is being typed after an @ that starts a word, and only then", () => {
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" })
    expect(mentionQuery("hi @Bu", 6)).toEqual({ start: 3, query: "Bu" })
    expect(mentionQuery("hi @Code Re", 11)).toEqual({ start: 3, query: "Code Re" })
    expect(mentionQuery("mail me@home", 12)).toBeNull()
    expect(mentionQuery("hi @Bu\nnext", 11)).toBeNull()
    expect(mentionQuery("no at here", 5)).toBeNull()
    expect(mentionQuery("（@Bu", 4)).toEqual({ start: 1, query: "Bu" })
    // Chinese text has no spaces: the engine starts a mention after any character that is not an ASCII word character.
    expect(mentionQuery("你好@Bu", 5)).toEqual({ start: 2, query: "Bu" })
    expect(mentionQuery("path/to@x", 9)).toBeNull()
    expect(mentionQuery(`x @${"y".repeat(65)}`, 70)).toBeNull()
    expect(mentionQuery("hi @a @b", 8)).toEqual({ start: 6, query: "b" })
  })
  test("candidates: prefix first, then contains, case-insensitive, bounded; an empty query lists them all; nothing matches nothing", () => {
    expect(mentionCandidates(list, "").map((m) => m.name)).toEqual(["Builder", "Code Reviewer"])
    expect(mentionCandidates(list, "e").map((m) => m.name)).toEqual(["Builder", "Code Reviewer"])
    expect(mentionCandidates(list, "CODE").map((m) => m.name)).toEqual(["Code Reviewer"])
    expect(mentionCandidates(list, "review").map((m) => m.name)).toEqual(["Code Reviewer"])
    expect(mentionCandidates(list, "Code R").map((m) => m.name)).toEqual(["Code Reviewer"])
    expect(mentionCandidates(list, "zzz")).toEqual([])
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: "agent" as const, agent: { ownerAccountId: O, agentId: `x${i}` }, name: `Agent ${i}`, handle: `Agent ${i}`, role: "member" as const }))
    expect(mentionCandidates(many, "agent")).toHaveLength(8)
  })
  test("accepting writes @handle and a space at the typed place and moves the caret after it", () => {
    expect(applyMention("hi @Bu", 6, 3, list[0]!)).toEqual({ text: "hi @Builder ", caret: 12 })
    expect(applyMention("hi @Bu there", 6, 3, list[0]!)).toEqual({ text: "hi @Builder there", caret: 12 })
    expect(applyMention("@", 1, 0, list[1]!)).toEqual({ text: "@Code Reviewer ", caret: 15 })
  })
  test("a finished text addresses exactly the Agents named by handle, with a delimiter, outside code", () => {
    expect(mentionsIn("@Builder please ask @Code Reviewer.", list)).toEqual([A1, A2])
    expect(mentionsIn("@Builders is not Builder", list)).toEqual([])
    expect(mentionsIn("mail@Builder.com", list)).toEqual([])
    expect(mentionsIn("`@Builder` and ```\n@Code Reviewer\n```", list)).toEqual([])
    expect(mentionsIn("@Builder, @Builder!", list)).toEqual([A1])
    expect(mentionsIn("@Builder", list)).toEqual([A1])
    expect(mentionsIn("nobody here", list)).toEqual([])
  })
  test("keyboard: arrows move and wrap, Enter and Tab accept, Escape closes, and nothing is taken while an input method composes", () => {
    const key = (k: string, extra = {}) => ({ key: k, isComposing: false, ...extra })
    expect(pickerStep(key("ArrowDown"), 0, 3)).toEqual({ kind: "move", index: 1 })
    expect(pickerStep(key("ArrowDown"), 2, 3)).toEqual({ kind: "move", index: 0 })
    expect(pickerStep(key("ArrowUp"), 0, 3)).toEqual({ kind: "move", index: 2 })
    expect(pickerStep(key("Enter"), 1, 3)).toEqual({ kind: "accept" })
    expect(pickerStep(key("Tab"), 1, 3)).toEqual({ kind: "accept" })
    expect(pickerStep(key("Escape"), 1, 3)).toEqual({ kind: "close" })
    expect(pickerStep(key("Enter", { isComposing: true }), 1, 3)).toEqual({ kind: "none" })
    expect(pickerStep(key("Enter", { keyCode: 229 }), 1, 3)).toEqual({ kind: "none" })
    expect(pickerStep(key("Enter", { shiftKey: true }), 1, 3)).toEqual({ kind: "none" })
    expect(pickerStep(key("ArrowDown"), 0, 0)).toEqual({ kind: "none" })
    expect(pickerStep(key("a"), 0, 3)).toEqual({ kind: "none" })
  })
})

// ---------------------------------------------------------------- New group

describe("New group dialog state", () => {
  const agents: AgentView[] = [
    { ref: `${O}/a1`, ownerAccountId: O, agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" },
    { ref: `${O}/a2`, ownerAccountId: O, agentId: "a2", name: "Reviewer", enabled: true, owned: true, callable: true, kind: "local", icon: "mint-kite" },
    { ref: "peer/x", ownerAccountId: "peer", agentId: "x", name: "Imported", enabled: true, owned: false, callable: true, kind: "a2a" },
    { ref: "other/y", ownerAccountId: "other", agentId: "y", name: "Shared", enabled: true, owned: false, callable: true, kind: "local" },
    { ref: `${O}/off`, ownerAccountId: O, agentId: "off", name: "Off", enabled: false, owned: true, callable: false, kind: "local" },
  ]
  const bots: BotView[] = [bot("voxloom", true), { id: "qoder", kind: "a2a", name: "Qoder helper", host: "api.qoder.com", capabilities: null, removable: true, hasKey: true }, { id: "p", kind: "a2a", name: "Peer", host: "peer.example", capabilities: null, removable: true, hasKey: false }]
  const choices = agentChoices(agents, bots, "voxloom")

  test("your own local Agents can be picked; imported, shared, disabled and Qoder ones are shown disabled with the reason", () => {
    expect(choices.map((c) => [c.name, c.disabled])).toEqual([
      ["Builder", null], ["Reviewer", null], ["Imported", "Only its owner can add this Agent"], ["Shared", "Only its owner can add this Agent"], ["Off", "Disabled"],
      ["Qoder helper", A2A_BOT_HINT], ["Peer", A2A_BOT_HINT],
    ])
    expect(choices.find((c) => c.name === "Qoder helper")!.target).toBeNull()
    expect(A2A_BOT_HINT).toContain("导入…")
  })

  describe("Qoder Cloud Agents this Flybots manages", () => {
    const REF = { ownerAccountId: O, agentId: "qoder" }
    const target = (state: QcaGroupTargetView["state"]): QcaGroupTargetView => ({ botId: "qoder", name: "Qoder helper", state, agent: state === "ready" ? REF : null })
    const row = (qca: QcaGroupTargetView[], host = "voxloom") => agentChoices(agents, bots, host, qca).find((c) => c.name === "Qoder helper")!
    test("registered with this computer's engine: addable, with the Qoder line, and the group is created with the engine's ref", () => {
      const ready = row([target("ready")])
      expect(ready).toMatchObject({ key: "qca:qoder", target: REF, disabled: null, qca: { line: "Runs in Qoder's cloud on your Qoder account" } })
      const all = agentChoices(agents, bots, "voxloom", [target("ready")])
      const d = newGroupReducer(newGroupReducer(newGroupDialog("voxloom"), { type: "name", value: "Crew" }), { type: "toggle", key: "qca:qoder", on: true })
      expect(canCreate(d)).toBe(true)
      expect(createPayload(d, all)).toEqual({ name: "Crew", agents: [REF] })
    })
    test("every missing piece has its own reason, and a disabled row can never be created with", () => {
      const reasons = Object.fromEntries((["not_managed", "engine_too_old", "worker_not_running", "engine_not_ready", "not_registered"] as const).map((state) => [state, row([target(state)]).disabled]))
      expect(reasons.not_managed).toContain("Connected without collaboration")
      expect(reasons.engine_too_old).toContain("too old for Qoder Agents in groups")
      expect(reasons.worker_not_running).toContain("not running")
      expect(reasons.engine_not_ready).toContain("not ready")
      expect(reasons.not_registered).toContain("Not registered with VoxLoom yet")
      expect(new Set(Object.values(reasons)).size).toBe(5)
      for (const state of ["not_managed", "engine_too_old", "not_registered"] as const) expect(row([target(state)]).target).toBeNull()
    })
    test("adding a registered target on a remote home waits for a connected group link", () => {
      expect(row([target("ready")], "srv-1")).toMatchObject({ target: null, disabled: expect.stringContaining("没有连上") })
    })
    test("a standalone A2A bot stays disabled and says to import it into VoxLoom, whatever the Qoder list says", () => {
      expect(agentChoices(agents, bots, "voxloom", [target("ready")]).find((c) => c.name === "Peer")).toMatchObject({ target: null, disabled: A2A_BOT_HINT })
    })
  })

  test("Create needs a name (0 local Agents allowed for a team); a long name is a problem; the Agents are capped at 16", () => {
    let d = newGroupDialog("voxloom")
    expect(canCreate(d)).toBe(false)
    d = newGroupReducer(d, { type: "name", value: "  Crew " })
    expect(canCreate(d)).toBe(true)
    d = newGroupReducer(d, { type: "toggle", key: `${O}/a1`, on: true })
    expect(canCreate(d)).toBe(true)
    expect(canCreate(newGroupReducer(d, { type: "name", value: "x".repeat(121) }))).toBe(false)
    expect(canCreate(newGroupReducer(d, { type: "creating" }))).toBe(false)
    let many = newGroupDialog("voxloom")
    for (let i = 0; i < 20; i++) many = newGroupReducer(many, { type: "toggle", key: `k${i}`, on: true })
    expect(many.picked).toHaveLength(16)
  })

  test("one Agent sends no routing; two send mention_only by default or the chosen facilitator", () => {
    let d = newGroupReducer(newGroupReducer(newGroupDialog("voxloom"), { type: "name", value: "Crew" }), { type: "toggle", key: `${O}/a1`, on: true })
    expect(createPayload(d, choices)).toEqual({ name: "Crew", agents: [A1] })
    d = newGroupReducer(d, { type: "toggle", key: `${O}/a2`, on: true })
    expect(createPayload(d, choices)).toEqual({ name: "Crew", agents: [A1, A2], routing: { policy: "mention_only" } })
    d = newGroupReducer(newGroupReducer(d, { type: "routing", value: "facilitator" }), { type: "facilitator", key: `${O}/a2` })
    expect(createPayload(d, choices)).toEqual({ name: "Crew", agents: [A1, A2], routing: { policy: "facilitator", facilitator: A2 } })
    // Un-picking the facilitator falls back to the first picked Agent; picking nothing sends an empty agents list.
    d = newGroupReducer(d, { type: "toggle", key: `${O}/a2`, on: false })
    expect(createPayload(d, choices)).toEqual({ name: "Crew", agents: [A1] })
    expect(createPayload(newGroupDialog("voxloom"), choices)).toEqual({ name: "", agents: [] })
  })

  test("a failure brings the form back with the reason", () => {
    const d = newGroupReducer(newGroupReducer(newGroupDialog("voxloom"), { type: "creating" }), { type: "failed", message: "VoxLoom is not running." })
    expect(d).toMatchObject({ phase: "form", problem: "VoxLoom is not running." })
  })

  test("the + of the rail: usable, or why not, per engine", () => {
    expect(groupsAvailability(bot("voxloom", true))).toEqual({ kind: "enabled" })
    expect(groupsAvailability(bot("voxloom", false))).toMatchObject({ kind: "disabled", reason: expect.stringContaining("no group chat yet") })
    expect(groupsAvailability(bots[1]!)).toMatchObject({ kind: "disabled", reason: expect.stringContaining("only available with a VoxLoom") })
    expect(groupsAvailability({ ...bot("voxloom", true), capabilities: null, problem: "VoxLoom is not running." })).toEqual({ kind: "disabled", reason: "VoxLoom is not running." })
    expect(groupsAvailability(null).kind).toBe("disabled")
  })
})
