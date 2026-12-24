// Component tests (JSX-importing, like approval-dock.test.tsx): the rail section, the New group dialog, the group timeline, the mention list,
// the members panel and the whole group view. renderToStaticMarkup: what is drawn for a state, not what a click does (that is state/).
import { describe, expect, test } from "bun:test"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { GroupDetailView, GroupEventView, GroupMemberView, GroupSummaryView, QcaGroupTargetView } from "../src/shared/groups.ts"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { GroupRail, countLabel } from "../src/renderer/components/GroupRail.tsx"
import { GroupMembersPanel } from "../src/renderer/components/GroupMembersPanel.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { GroupComposer, MentionList } from "../src/renderer/components/GroupComposer.tsx"
import { GroupView } from "../src/renderer/components/GroupView.tsx"
import { NewGroupDialogView } from "../src/renderer/components/NewGroupDialog.tsx"
import { agentMembers, mentionCandidates } from "../src/renderer/state/mentions.ts"
import { agentChoices, createPayload, newGroupDialog, newGroupReducer, withHost } from "../src/renderer/state/new-group.ts"
import { emptyTimeline, timelineReducer, type GroupTimeline as Timeline, type TimelineAction } from "../src/renderer/state/groups.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const G = "G0000000000000000000000001"
const noop = () => undefined
const bot = (groups: boolean, extra: Partial<BotView> = {}): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true, ...(groups ? { groups: true } : {}) }, ...extra })
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const row = (partial: Partial<GroupSummaryView> = {}): GroupSummaryView => ({ groupId: G, botId: "voxloom", place: here, name: "Release crew", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 4, unread: 0, ...partial })
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: A2, name: "Reviewer", handle: "Reviewer", role: "member" },
]
const detail = (partial: Partial<GroupDetailView> = {}): GroupDetailView => ({ ...row(), chain: { maxRuns: 12, maxRunsPerAgent: 3 }, members, waitSeconds: 1800, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW, ...partial })
const agent = (id: string, extra: Partial<AgentView> = {}): AgentView => ({ ref: `${O}/${id}`, ownerAccountId: O, agentId: id, name: id === "a1" ? "Builder" : id === "a2" ? "Reviewer" : id, enabled: true, owned: true, callable: true, kind: "local", ...extra })
let n = 0
const at = (seq: number) => ({ seq, at: 1_700_000_000_000 + seq * 1000, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const apply = (...actions: TimelineAction[]): Timeline => actions.reduce(timelineReducer, emptyTimeline)
const events = (list: GroupEventView[]): TimelineAction => ({ type: "events", events: list })
const iconOf = () => "indigo-orbit" as const
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gu)].map((m) => m[1]!.replace(/<[^>]+>/gu, ""))

describe("rail: Groups section", () => {
  const list = { status: "ok" as const, rows: [row({ unread: 3 }), row({ groupId: "G0000000000000000000000002", name: "Reading club", unread: 0 })], error: null }
  const rail = (props: Partial<Parameters<typeof GroupRail>[0]> = {}) => renderToStaticMarkup(createElement(GroupRail, { bots: [bot(true)], list, selectedGroupId: null, onSelect: noop, onNew: noop, ...props }))

  test("names every group with its unread count, and a + that opens New group", () => {
    const html = rail()
    expect(html).toContain("Release crew")
    expect(html).toContain("Reading club")
    expect(html).toContain('aria-label="3 unread"')
    expect(html).not.toContain("0 unread")
    expect(html).toContain('aria-label="New group"')
    expect(html).not.toMatch(/aria-label="New group"[^>]*disabled/u)
  })

  test("the selected group is the only highlighted row and shows no count", () => {
    const html = rail({ selectedGroupId: G })
    expect(html.match(/aria-current="true"/gu)).toHaveLength(1)
    expect(html).not.toContain("unread")
  })

  test("where the engine lacks groups the + is disabled and the reason is on the page and in its title", () => {
    const html = rail({ bots: [bot(false)], list: { status: "idle", rows: [], error: null } })
    expect(html).toMatch(/aria-label="New group" disabled=""/u)
    expect(html).toContain("This engine has no group chat yet")
    expect(html).toContain('title="This engine has no group chat yet')
    expect(html).not.toContain('class="row group-row')
  })

  test("an engine that is not up says why, an empty list says what to do, a failed read says what happened", () => {
    expect(rail({ bots: [bot(false, { capabilities: null, problem: "VoxLoom is not running." })], list: { status: "idle", rows: [], error: null } })).toContain("VoxLoom is not running.")
    expect(rail({ list: { status: "ok", rows: [], error: null } })).toContain("No groups yet. Press + to start one")
    expect(rail({ list: { status: "failed", rows: [], error: { code: "unavailable", message: "VoxLoom did not answer." } } })).toContain("VoxLoom did not answer.")
  })

  test("counts fit the rail", () => { expect(countLabel(7)).toBe("7"); expect(countLabel(250)).toBe("99+") })
})

describe("New group dialog", () => {
  const agents = [agent("a1"), agent("a2"), agent("imp", { kind: "a2a", owned: false, name: "Imported" }), agent("off", { enabled: false, callable: false })]
  const bots = [bot(true), { id: "qoder", kind: "a2a" as const, name: "Qoder helper", host: "api.qoder.com", capabilities: null, removable: true, hasKey: true }]
  const choices = agentChoices(agents, bots, "voxloom")
  const dialog = (...actions: Parameters<typeof newGroupReducer>[1][]) => actions.reduce(newGroupReducer, newGroupDialog("voxloom"))
  const view = (d: ReturnType<typeof dialog>, extra: Partial<Parameters<typeof NewGroupDialogView>[0]> = {}) => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: d, dispatch: noop, choices, agentsError: null, hosts: [bot(true)], onHost: noop, onCreate: noop, onClose: noop, ...extra }))

  test("lists your Agents to pick; an imported Agent is shown disabled with its reason; Create waits for a name and an Agent", () => {
    const html = view(dialog())
    expect(html).toContain("New group")
    expect(html).toContain("Builder")
    expect(html).toMatch(/<input type="checkbox" disabled=""[^>]*\/><[^>]*><span>[^]*?Imported<\/strong>(?: <span class="chip a2a-chip"[^]*?<\/span><span class="muted group-a2a-line">[^]*?<\/span>)?<span class="muted"> — Only its owner can add this Agent/u)
    expect(html).toContain("Only its owner can add this Agent")
    expect(html).not.toContain("Not supported in groups yet")
    expect(html).toContain("Disabled")
    expect(html).toMatch(/<button class="primary" disabled="">Create<\/button>/u)
  })

  test("the owner row says you are added because you own the Agents picked", () => {
    expect(view(dialog({ type: "toggle", key: `${O}/a1`, on: true }))).toContain("You — added because you own Builder")
    expect(view(dialog({ type: "toggle", key: `${O}/a1`, on: true }, { type: "toggle", key: `${O}/a2`, on: true }))).toContain("You — added because you own Builder and Reviewer")
  })

  test("routing appears with two Agents (only-when-mentioned first, a picker for the other), and one Agent gets a plain sentence", () => {
    const one = view(dialog({ type: "name", value: "Crew" }, { type: "toggle", key: `${O}/a1`, on: true }))
    expect(one).not.toContain("Only when mentioned")
    expect(one).toContain("every message goes to it")
    expect(one).not.toMatch(/<button class="primary" disabled="">/u)
    const two = view(dialog({ type: "toggle", key: `${O}/a1`, on: true }, { type: "toggle", key: `${O}/a2`, on: true }))
    expect(two).toContain("Only when mentioned")
    expect(two).toContain("One Agent answers unaddressed messages")
    expect(two).toMatch(/name="routing" checked=""/u)
    expect(two).not.toContain('aria-label="Agent that answers"')
    const facilitator = view(dialog({ type: "toggle", key: `${O}/a1`, on: true }, { type: "toggle", key: `${O}/a2`, on: true }, { type: "routing", value: "facilitator" }, { type: "facilitator", key: `${O}/a2` }))
    expect(facilitator).toContain('aria-label="Agent that answers"')
    expect(facilitator).toMatch(/<option value="acct-owner\/a2" selected="">Reviewer<\/option>/u)
  })

  test("friends can be brought along, with or without an Agent, when the group lives where they are", () => {
    const friends = [{ contactId: "ct_bob", name: "Bob" }], alone = dialog({ type: "name", value: "Trip" }, { type: "toggle_friend", contactId: "ct_bob", on: true })
    expect(view(alone, { friends })).toMatch(/<input type="checkbox" checked=""\/>(?:(?!<\/label>).)*Bob/su)
    expect(view(alone, { friends })).not.toMatch(/<button class="primary" disabled="">/u)
    expect(createPayload(alone, choices)).toEqual({ name: "Trip", agents: [] })
    expect(createPayload(dialog({ type: "name", value: "Trip" }), choices)).toBeNull()
    expect(view(dialog(), { friends: null })).toContain("lives where your account is")
    expect(view(dialog())).not.toContain("Friends")
    expect(withHost(alone, "srv").friends).toEqual([])
  })

  test("states: reading the Agents, none usable, a failed read, a refusal after Create, and while it creates", () => {
    expect(view(dialog(), { choices: null })).toContain("Reading your Agents…")
    expect(view(dialog(), { choices: [] })).toContain("You have no Agent here that can join a group yet")
    expect(view(dialog(), { choices: null, agentsError: { code: "unavailable", message: "VoxLoom is not running." } })).toContain("VoxLoom is not running.")
    expect(view(dialog({ type: "failed", message: "Group not created: the engine said no." }))).toContain("Group not created: the engine said no.")
    const creating = view(dialog({ type: "name", value: "Crew" }, { type: "toggle", key: `${O}/a1`, on: true }, { type: "creating" }))
    expect(creating).toContain("Creating the group…")
    expect(buttons(creating)).toEqual(["Select all", "Creating…", "Cancel"])
    expect(creating).toMatch(/<fieldset class="choice-group" disabled="">(?:(?!<\/fieldset>).)*Select all<\/button>/su)
    expect(creating).toMatch(/<button class="primary" disabled="">Creating…/u)
  })

  test("the engine to live on is a choice only when there is more than one", () => {
    expect(view(dialog())).not.toContain("Lives on")
    expect(view(dialog(), { hosts: [bot(true), bot(true, { id: "srv", name: "devbox" })] })).toContain("Lives on")
  })
})

describe("group timeline", () => {
  const draw = (tl: Timeline, d: GroupDetailView | undefined = detail()) => renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: d, iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
  const posted = (seq: number, text: string, author: { kind: "you" } | { kind: "agent"; agent: typeof A1 }, eventId?: string): GroupEventView => ({ ...at(seq), ...(eventId === undefined ? {} : { eventId }), type: "message.posted", author, text, mentions: [] })

  test("each message has its author: an Agent with its avatar and name, you on the right; Markdown is rendered", () => {
    const html = draw(apply(events([posted(1, "hi @Builder", { kind: "you" }), posted(2, "Done: **built**", { kind: "agent", agent: A1 })])))
    expect(html).toContain('class="group-msg group-you"')
    expect(html).toContain('<div class="bubble user">hi @Builder</div>')
    expect(html).toContain('aria-label="Builder"')
    expect(html).toContain('<span class="group-author">Builder')
    expect(html).toContain("<strong>built</strong>")
    expect(html).toContain('class="agent-avatar"')
    expect(html).not.toContain("is thinking")
  })

  test("a granted turn is 'Builder is thinking…', a streamed reply is its text, and the logged message replaces both", () => {
    const granted: GroupEventView = { ...at(3), type: "turn.granted", agent: A1, reason: "mention", triggerSeq: 2 }
    const thinking = apply(events([posted(2, "go", { kind: "you" }), granted]))
    expect(draw(thinking)).toContain("Builder is thinking…")
    const streaming = timelineReducer(thinking, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 3, delta: "Working on **it**" } })
    const html = draw(streaming)
    expect(html).toContain("bubble agent streaming")
    expect(html).toContain("<strong>it</strong>")
    expect(html).not.toContain("is thinking")
    const done = timelineReducer(streaming, events([posted(4, "All done", { kind: "agent", agent: A1 }), { ...at(5), type: "turn.ended", agent: A1, outcome: "replied", grantSeq: 3, triggerSeq: 2 }]))
    const after = draw(done)
    expect(after).not.toContain("streaming")
    expect(after).not.toContain("thinking")
    expect(after).toContain("All done")
  })

  test("a turn that ended without a message is one quiet line with the reason in words", () => {
    const end = (seq: number, outcome: "silent" | "failed" | "unavailable" | "cancelled", reason?: string, agent = A1): GroupEventView => ({ ...at(seq), type: "turn.ended", agent, outcome, grantSeq: null, triggerSeq: 1, ...(reason === undefined ? {} : { reason }) })
    const html = draw(apply(events([end(2, "failed", "waiting_for_approval"), end(3, "silent", undefined, A2), end(4, "unavailable", "chain_runs"), end(5, "cancelled")])))
    expect(html).toContain("Builder needed your approval, and this VoxLoom cannot ask for it inside a group.")
    expect(html).not.toContain("do not support")
    expect(html).toContain("Reviewer had nothing to add.")
    expect(html).toContain("limit of runs")
    expect(html).toContain("Builder&#x27;s turn was cancelled.")
    expect(html.match(/class="group-outcome/gu)).toHaveLength(4)
    expect(html).toContain('data-outcome="failed"')
  })

  test("a message being sent, one that was not sent (with the reason, Retry and Dismiss), and who joined", () => {
    const sending = apply({ type: "post_start", post: { eventId: "evt-aaaaaaaa", text: "hello", mentions: [], at: 1, status: "sending" } })
    expect(draw(sending)).toContain("Sending…")
    const failed = timelineReducer(sending, { type: "post_failed", eventId: "evt-aaaaaaaa", error: { code: "unavailable", message: "VoxLoom is not running." } })
    const html = draw(failed)
    expect(html).toContain("Not sent: VoxLoom is not running.")
    expect(buttons(html)).toEqual(["Retry", "Dismiss"])
    expect(html).toContain("pending failed")
    const joined: GroupEventView = { ...at(2), type: "member.joined", member: { kind: "agent", agent: A2 }, name: "Reviewer", handle: "Reviewer", role: "member" }
    expect(draw(apply(events([joined])))).toContain("Reviewer joined.")
  })

  test("an empty group says what to do; an opened one with earlier messages offers them; before the first read it says it is opening", () => {
    expect(draw(apply(events([])))).toContain("No messages yet.")
    expect(draw(emptyTimeline)).toContain("Opening the group…")
    expect(draw(apply({ type: "history", events: [posted(8, "later", { kind: "you" })] }))).toContain("Show earlier messages")
    expect(draw(apply(events([posted(1, "first", { kind: "you" })])))).not.toContain("Show earlier messages")
  })
})

describe("mention list and composer", () => {
  test("the list is a listbox of the matching Agents with the highlighted one marked", () => {
    const candidates = mentionCandidates(agentMembers(detail()), "")
    const html = renderToStaticMarkup(createElement(MentionList, { candidates, index: 1, onPick: noop, iconOf }))
    expect(html).toContain('role="listbox"')
    expect(html).toContain('id="mention-list"')
    expect(html.match(/role="option"/gu)).toHaveLength(2)
    expect(html).toMatch(/aria-selected="false"[^>]*><span class="agent-avatar"[^]*?<span>Builder<\/span>/u)
    expect(html).toMatch(/aria-selected="true" class="active"[^>]*>[^]*?<span>Reviewer<\/span>/u)
  })

  test("the composer offers @ in its placeholder, is off for a group that is gone, and says why", () => {
    const draw = (extra: Partial<Parameters<typeof GroupComposer>[0]> = {}) => renderToStaticMarkup(createElement(GroupComposer, { members: agentMembers(detail()), iconSeedOf: () => "s", enabled: true, reason: null, groupName: "Release crew", onSend: async () => true, ...extra }))
    expect(draw()).toContain("Message Release crew — @ to mention an Agent")
    expect(draw()).not.toContain("mention-list")
    const off = draw({ enabled: false, reason: "This group is gone, so nothing can be posted in it." })
    expect(off).toContain("This group is gone")
    expect(off).toMatch(/<textarea[^>]*disabled=""/u)
    expect(draw({ members: [] })).toContain('placeholder="Message Release crew"')
  })
})

describe("members panel", () => {
  const draw = (d = detail(), list: AgentView[] = [agent("a1"), agent("a2"), agent("a3", { name: "Scribe" }), agent("imp", { kind: "a2a", owned: false, name: "Imported" })]) =>
    renderToStaticMarkup(createElement(GroupMembersPanel, { detail: d, agents: list, iconOf, onRename: async () => null, onRouting: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))

  test("members with why you are there, your Agents to remove, and the Agents that can be added or why not", () => {
    const html = draw()
    expect(html).toContain("You — added because you own Builder and Reviewer")
    expect(buttons(html)).toContain("Remove")
    expect(html).toContain('aria-label="Remove Builder"')
    expect(html).toContain('aria-label="Add Scribe"')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Add Imported"/u)
    expect(html).toContain("Only its owner can add this Agent")
    expect(html).not.toContain('aria-label="Add Builder"')
  })

  test("a sole mention-only member has an explicit way to answer all messages, available to a connected admin", () => {
    const solo = detail({ members: members.slice(0, 2), agentCount: 1, routing: { policy: "mention_only" } })
    const html = draw(solo)
    expect(html).toContain("only @mentioned Agents answer")
    expect(html).not.toContain("The one Agent answers every message.")
    expect(html).toMatch(/<button type="button">Let Builder answer every message<\/button>/)
    expect(draw({ ...solo, place: { ...solo.place, viaHome: false, away: true } })).toMatch(/<button type="button" disabled="">Let Builder answer every message/)
    expect(draw({ ...solo, members: [{ ...members[0]!, role: "member" }, members[1]!] })).not.toContain("Let Builder answer every message")
  })

  test("two machines may have the same Agent id: the saved facilitator is selected by owner and Agent", () => {
    const peer = { ownerAccountId: "devbox-account", agentId: A1.agentId }
    const html = draw(detail({ routing: { policy: "facilitator", facilitator: peer }, members: [members[0]!, members[1]!, { kind: "agent", agent: peer, name: "Devbox Builder", role: "member", handle: "devbox-builder" }] }))
    expect(html).toMatch(/<option [^>]*selected="">Devbox Builder<\/option>/)
    expect(html).not.toMatch(/<option [^>]*selected="">Builder<\/option>/)
  })

  test("routing is a choice with two Agents, a sentence with one; delete asks first", () => {
    expect(draw()).toContain("Only when mentioned")
    expect(draw()).toContain("Now: only @mentioned Agents answer.")
    const solo = draw(detail({ members: members.slice(0, 2), agentCount: 1, routing: { policy: "single" } }))
    expect(solo).toContain("The one Agent answers every message.")
    expect(solo).not.toContain("Only when mentioned")
    const html = draw()
    expect(html).toContain("Delete group…")
    expect(html).not.toContain("alertdialog")
    expect(html).not.toContain("Keep it")
  })

  test("reopening Members shows a pending deletion or lets the user retry its refusal", () => {
    const panel = (deletion: Parameters<typeof GroupMembersPanel>[0]["deletion"]) => renderToStaticMarkup(createElement(GroupMembersPanel, {
      detail: detail(), agents: [], iconOf, deletion, onRename: async () => null, onRouting: async () => null,
      onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: noop, onClose: noop,
    }))
    const pending = panel({ status: "pending" })
    expect(pending).toContain('role="status">Deleting this group…')
    expect(pending).not.toContain("Delete group…")
    const failed = panel({ status: "failed", reason: "The home is away." })
    expect(failed).toContain('role="alert">Could not delete this group. The home is away.')
    expect(failed).toContain("Delete group…")
    expect(failed).not.toContain("alertdialog")
  })

  test("at the engine's member limit it says so instead of offering Add", () => {
    const html = draw(detail({ memberCount: 32 }))
    expect(html).toContain("the most members VoxLoom allows")
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Add Scribe"/u)
  })
})

describe("the group view", () => {
  const api = { post: async () => true, retry: async () => undefined, dismiss: noop, loadEarlier: async () => undefined, rename: async () => null, setRouting: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: async () => null }
  const view = (tl: Timeline | undefined, d: GroupDetailView | undefined = detail()) => renderToStaticMarkup(createElement(GroupView, { summary: row(), detail: d, detailError: null, timeline: tl, agents: [agent("a1"), agent("a2")], api }))

  test("shows the group, its Agents and routing, the timeline and the composer — and none of an Agent's own controls", () => {
    const html = view(apply(events([{ ...at(1), type: "message.posted", author: { kind: "you" }, text: "hello", mentions: [] }])))
    expect(html).toContain("Release crew")
    expect(html).toContain("only @mentioned Agents answer")
    expect(html).toContain("Members 3")
    expect(html).toContain('aria-label="Message"')
    for (const absent of ["Model", "Thinking effort", "Run details", "approval-dock", "Approve", "Always allow", "Stop the run", "Skills", "Routines"]) expect(html).not.toContain(absent)
  })

  test("a connection that dropped, and a group that is gone, are said above the timeline; a gone group cannot be posted in", () => {
    const reconnecting = view(apply(events([]), { type: "stream", state: "reconnecting", message: "The engine is not running." }))
    expect(reconnecting).toContain("The engine is not running. Reconnecting…")
    const gone = view(apply(events([]), { type: "stream", state: "closed", closed: "deleted" }))
    expect(gone).toContain("This group was deleted.")
    expect(gone).toMatch(/<textarea[^>]*disabled=""/u)
    expect(view(apply(events([])), detail({ members: members.slice(0, 1), agentCount: 0 }))).toContain("There is no Agent in this group yet")
  })

  test("before the detail is read, the list's row is enough to show the name; an unreadable group says so", () => {
    expect(view(undefined, undefined)).toContain("Release crew")
    const html = renderToStaticMarkup(createElement(GroupView, { summary: null, detail: undefined, detailError: { code: "not_found", message: "Group not found." }, timeline: undefined, agents: [], api }))
    expect(html).toContain("Group not found.")
  })
})

// ---------------------------------------------------------------- waiting turns

import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { GroupWaitingDock } from "../src/renderer/components/GroupWaitingDock.tsx"
import { dockRows, waitReducer, type WaitEntries } from "../src/renderer/state/group-waiting.ts"

describe("waiting turns in the group view", () => {
  const wait = { agent: A1, grantSeq: 2, kind: "approval" as const, sinceSeq: 3 }
  const approvalView = { agent: A1, grantSeq: 2, kind: "approval" as const, revision: 3, status: "waiting_for_approval", question: null, approvals: [{ approvalId: "ap-1", target: "Run `rm -rf build`", effect: "Deletes the build folder", consoleOnly: false }] }
  const dock = (waits: typeof wait[], entries: WaitEntries) => renderToStaticMarkup(createElement(GroupWaitingDock, { rows: dockRows(waits, entries), nameOf: (a) => (a.agentId === "a1" ? "Builder" : "Reviewer"), onDecide: async () => ({ consoleOnly: false }), onReply: noop }))
  const ready = (view: object, extra: Record<string, unknown> = {}): WaitEntries => ({ ...waitReducer({}, { type: "view", grantSeq: 2, view: view as never }), ...extra })

  test("the timeline says who is waiting for you, and says it in the past once the wait is over", () => {
    const log = events([{ ...at(2), type: "turn.granted", agent: A1, reason: "mention", triggerSeq: 1 }, { ...at(3), type: "turn.waiting", agent: A1, grantSeq: 2, kind: "approval" }, { ...at(4), type: "turn.waiting", agent: A2, grantSeq: 3, kind: "input" }])
    const tl = apply(log)
    const html = renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: detail(), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
    expect(html).toContain("Builder is waiting for you")
    expect(html).toContain("Reviewer asked you a question")
    expect(html).not.toContain("is thinking")
    const after = apply(log, events([{ ...at(5), type: "turn.ended", agent: A1, outcome: "replied", grantSeq: 2, triggerSeq: 1 }]))
    expect(renderToStaticMarkup(createElement(GroupTimeline, { timeline: after, detail: detail(), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))).toContain("Builder waited for your approval")
  })

  test("an approval is the compact approval line of an Agent's conversation: Approve and Reject, Details; no Always allow", () => {
    const html = dock([wait], ready(approvalView))
    expect(html).toContain("Needs your approval")
    expect(html).toContain("rm -rf build")
    expect(buttons(html)).toEqual(["Approve", "Reject"])
    expect(html).not.toMatch(/always/iu)
    expect(html).toContain("Builder is waiting for you")
    expect(html).toContain("<summary>Details</summary>")
  })

  test("an approval that carries a standing offer still shows none here: the card is told a group has no \"always allow\"", () => {
    const standing = { ...approvalView.approvals[0]!, standingEligible: true as const, standingScope: { ownerAccountId: O, agentId: "a1", agentName: "Builder", toolClass: "shell", label: "Shell" } }
    const html = dock([wait], ready({ ...approvalView, approvals: [standing] }))
    expect(buttons(html)).toEqual(["Approve", "Reject"])
    expect(html).not.toMatch(/always/iu)
    // The same view in an Agent's own conversation (no noStanding) does offer it: the difference is the prop, not the data.
    const own = renderToStaticMarkup(createElement(ApprovalCard, { compact: true, run: { approvals: [standing] }, busy: false, onNeedView: noop, onDecide: async () => ({ consoleOnly: false }) }))
    expect(buttons(own)).toContain("Always allow")
  })

  test("a question is the question card, with a reply box", () => {
    const html = dock([{ ...wait, kind: "input" }], ready({ ...approvalView, kind: "input", approvals: [], question: "Which branch should I use?" }))
    expect(html).toContain("Builder asked you a question")
    expect(html).toContain("Which branch should I use?")
    expect(html).toContain('aria-label="Your answer"')
    expect(buttons(html)).toEqual(["Reply"])
  })

  test("loading, sent and a read that failed are said in words; a refused decision keeps its sentence under the card", () => {
    expect(dock([wait], {})).toContain("Reading what Builder is waiting for…")
    expect(dock([wait], ready({ ...approvalView, approvals: [] }))).toContain("Sent. Waiting for Builder to carry on…")
    expect(dock([wait], waitReducer({}, { type: "failed", grantSeq: 2, error: { code: "not_found", message: "This Agent is not waiting for you any more: the turn ended, or was decided somewhere else." } }))).toContain("not waiting for you any more")
    expect(dock([wait], waitReducer(ready(approvalView), { type: "refused", grantSeq: 2, error: { code: "conflict", message: "The approval changed." } }))).toContain("The approval changed.")
    expect(dock([], {})).toBe("")
  })

  test("the members panel offers 'Wait for me up to' with the engine's value selected, and the New group dialog no longer says approvals are unsupported", () => {
    const panel = (d: GroupDetailView) => renderToStaticMarkup(createElement(GroupMembersPanel, { detail: d, agents: [], iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    const html = panel(detail({ waitSeconds: 7_200 }))
    expect(html).toContain("Wait for me up to")
    for (const label of ["5 minutes", "30 minutes", "2 hours", "24 hours"]) expect(html).toContain(`>${label}</option>`)
    expect(html).toMatch(/<option value="7200" selected="">2 hours<\/option>/u)
    expect(panel(detail({ waitSeconds: 600 }))).toContain('<option value="600" selected="">10 minutes</option>')
    const dialog = renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: newGroupDialog("voxloom"), dispatch: noop, choices: [], agentsError: null, hosts: [], onHost: noop, onCreate: noop, onClose: noop }))
    expect(dialog).not.toMatch(/cannot take approvals|not supported|do not support/iu)
    expect(dialog).toContain("waits for you in the group")
  })

  test("a turn that ended 'owner_timeout' is one line in words", () => {
    const html = renderToStaticMarkup(createElement(GroupTimeline, { timeline: apply(events([{ ...at(3), type: "turn.ended", agent: A1, outcome: "failed", grantSeq: 2, triggerSeq: 1, reason: "owner_timeout" }])), detail: detail(), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
    expect(html).toContain("Builder stopped waiting for you")
  })
})

// ---------------------------------------------------------------- Qoder Cloud Agents as members

describe("Qoder Cloud Agents in groups", () => {
  const REF = { ownerAccountId: O, agentId: "qoder" }
  const qcaBots = [bot(true), { id: "qoder", kind: "a2a" as const, name: "Qoder helper", host: "api.qoder.com", capabilities: null, removable: true, hasKey: true }]
  const target = (state: QcaGroupTargetView["state"]): QcaGroupTargetView => ({ botId: "qoder", name: "Qoder helper", state, agent: state === "ready" ? REF : null })
  const machines = [
    { botId: "voxloom", name: "This computer", local: true, state: "ready", link: "linked", canHost: true },
    { botId: "srv-1", name: "Devbox", local: false, state: "ready", link: "linked", canHost: true },
  ] as const
  const remotePlace = { ...here, homeBotId: "srv-1", homeName: "Devbox" }
  const dialogWith = (state: QcaGroupTargetView["state"], host = "voxloom") => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: newGroupDialog(host), dispatch: noop, choices: agentChoices([agent("a1")], qcaBots, host, [target(state)], machines), agentsError: null, hosts: machines, onHost: noop, onCreate: noop, onClose: noop }))
  const qcaMember: GroupMemberView = { kind: "agent", agent: REF, name: "Qoder helper", handle: "Qoder helper", role: "member", agentKind: "qca" }
  const withQca = (): GroupDetailView => detail({ members: [...members, qcaMember], memberCount: 4, agentCount: 3 })

  test("New group: a registered Qoder Agent is a pickable row with the Qoder chip and its line", () => {
    const html = dialogWith("ready")
    expect(html).toContain('<span class="chip qoder-chip">Qoder</span>')
    expect(html).toContain("Runs in Qoder&#x27;s cloud on your Qoder account")
    expect(html).toMatch(/<input type="checkbox"\/>[^]*Qoder helper/u)
  })

  test("an SSH home takes the registered desktop Qoder ref and refuses it after a link or registration change", () => {
    const dialog = { ...newGroupDialog("srv-1"), name: "Review", picked: ["qca:qoder"] }
    const current = (state: QcaGroupTargetView["state"], links: Parameters<typeof agentChoices>[4]) => agentChoices([], qcaBots, "srv-1", [target(state)], links)
    const choices = current("ready", machines)
    expect(choices.find(choice => choice.qca)).toMatchObject({ target: REF, disabled: null, machine: "This computer" })
    expect(createPayload(dialog, choices)).toEqual({ name: "Review", agents: [REF] })
    expect(createPayload(dialog, current("not_registered", machines))).toBeNull()
    for (const machine of machines) {
      const disconnected = machines.map(item => item.botId === machine.botId ? { ...item, link: "failed" as const } : item)
      const unavailable = current("ready", disconnected)
      expect(unavailable.find(choice => choice.qca)?.disabled).toContain(machine.name)
      expect(createPayload(dialog, unavailable)).toBeNull()
    }
  })

  test("New group: a Qoder Agent that cannot join is disabled with the precise reason, for every missing piece", () => {
    expect(dialogWith("not_registered")).toContain("Not registered with VoxLoom yet")
    expect(dialogWith("worker_not_running")).toContain("Qoder connection to VoxLoom is not running")
    expect(dialogWith("engine_too_old")).toContain("too old for Qoder Agents in groups")
    expect(dialogWith("not_managed")).toContain("Connected without collaboration")
    expect(dialogWith("ready", "srv-1")).toContain('class="chip group-machine">This computer<')
    for (const html of [dialogWith("not_registered"), dialogWith("engine_too_old")]) expect(html).toMatch(/<input type="checkbox" disabled=""\/>[^]*Qoder helper/u)
  })

  test("the members panel marks a Qoder member, and offers the Qoder Agents that are not in the group yet", () => {
    const panel = (d: GroupDetailView, qca: QcaGroupTargetView[] | null) => renderToStaticMarkup(createElement(GroupMembersPanel, { detail: d, agents: [], qca, machines, iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    const member = panel(withQca(), [target("ready")])
    expect(member).toContain("Qoder helper")
    expect(member).toContain("Runs in Qoder&#x27;s cloud on your Qoder account")
    expect(member).not.toContain("Add a Qoder Cloud Agent")
    const offer = panel(detail(), [target("ready")])
    expect(offer).toContain("Add a Qoder Cloud Agent")
    expect(offer).toMatch(/aria-label="Add Qoder helper"/u)
    expect(offer).not.toMatch(/disabled="" aria-label="Add Qoder helper"/u)
    expect(panel(detail(), [target("engine_too_old")])).toMatch(/disabled="" aria-label="Add Qoder helper"/u)
    const remote = detail({ botId: "srv-1", place: remotePlace, members: [] })
    expect(panel(remote, [target("ready")])).not.toContain('disabled="" aria-label="Add Qoder helper"')
    expect(panel({ ...remote, place: { ...remotePlace, legacy: true } }, [target("ready")])).toContain('disabled="" aria-label="Add Qoder helper"')
    // A member can have joined from the desktop without an Agent; the owner engine checks their actual membership at Add time.
    expect(panel({ ...remote, people: { multiPerson: true, myRole: "member", closed: null } }, [target("ready")])).not.toContain('disabled="" aria-label="Add Qoder helper"')
    expect(panel({ ...remote, people: { multiPerson: true, myRole: "admin", closed: null } }, [target("ready")])).not.toContain('disabled="" aria-label="Add Qoder helper"')
    expect(panel(detail(), null)).not.toContain("Qoder Cloud Agent")
  })

  test("the timeline marks a Qoder member's messages and turns with the chip", () => {
    const html = renderToStaticMarkup(createElement(GroupTimeline, { timeline: apply(events([{ ...at(2), type: "message.posted", author: { kind: "agent", agent: REF }, text: "Summary done", mentions: [] }, { ...at(3), type: "message.posted", author: { kind: "agent", agent: A1 }, text: "Local reply", mentions: [] }])), detail: withQca(), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
    expect(html.match(/qoder-chip/gu)).toHaveLength(1)
    expect(html).toMatch(/Qoder helper[^]*qoder-chip[^]*Summary done/u)
  })

  test("every qca_* ending is a sentence in words; the engine's detail is shown as quoted, bounded text and never as markup", () => {
    const end = (seq: number, reason: string, detail?: string, outcome: "failed" | "unavailable" = "failed"): GroupEventView => ({ ...at(seq), type: "turn.ended", agent: REF, outcome, grantSeq: null, triggerSeq: 1, reason, ...(detail === undefined ? {} : { detail }) })
    const reasons = ["qca_offline", "qca_failed", "qca_egress_denied", "qca_timeout", "qca_needs_input", "qca_start_failed", "qca_unknown_outcome"]
    const html = renderToStaticMarkup(createElement(GroupTimeline, { timeline: apply(events(reasons.map((reason, i) => end(i + 2, reason, reason === "qca_needs_input" ? "The Qoder Cloud Agent asked a question instead of answering: Which <b>branch</b>?" : undefined, reason === "qca_offline" ? "unavailable" : "failed")))), detail: withQca(), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
    expect(html.match(/class="group-outcome/gu)).toHaveLength(7)
    expect(html).toContain("Qoder helper is offline")
    expect(html).toContain("Qoder reported a failure")
    expect(html).toContain("did not authorise sending this group")
    expect(html).toContain("asked a question instead of answering")
    expect(html).toContain('<q class="group-detail">The Qoder Cloud Agent asked a question instead of answering: Which &lt;b&gt;branch&lt;/b&gt;?</q>')
    expect(html).not.toContain("<b>branch</b>")
    expect(html.match(/<q /gu)).toHaveLength(1)
  })
})
