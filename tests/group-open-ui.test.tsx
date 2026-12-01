// Component tests (renderToStaticMarkup: what is drawn for a state; what a click does is state/group-flow.ts, tested in group-open-state.test.ts):
// the switch in the group view, the Stop line, the mention picker with @all, the composer, the timeline, the members panel and the New group dialog.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { FREE_CONVERSATION_HELP, NO_LIMITS_HELP, type GroupDetailView, type GroupEventView, type GroupMemberView } from "../src/shared/groups.ts"
import type { BotView } from "../src/shared/model.ts"
import { setEngineKind } from "../src/shared/engine-words.ts"
import { GroupFlowControl, GroupFloorBar } from "../src/renderer/components/GroupFloor.tsx"
import { GroupComposer, MentionList } from "../src/renderer/components/GroupComposer.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { GroupMembersPanel } from "../src/renderer/components/GroupMembersPanel.tsx"
import { GroupView } from "../src/renderer/components/GroupView.tsx"
import { NewGroupDialogView } from "../src/renderer/components/NewGroupDialog.tsx"
import { floorOf } from "../src/renderer/state/group-flow.ts"
import { emptyTimeline, timelineReducer, type GroupTimeline as Timeline, type TimelineAction } from "../src/renderer/state/groups.ts"
import { agentMembers, everyoneWords, mentionOptions } from "../src/renderer/state/mentions.ts"
import { agentChoices, newGroupDialog, newGroupReducer } from "../src/renderer/state/new-group.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const G = "G0000000000000000000000001"
const noop = () => undefined
const iconOf = () => "indigo-orbit" as const
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: A2, name: "Reviewer", handle: "Reviewer", role: "member" },
]
const detail = (partial: Partial<GroupDetailView> = {}, list: GroupMemberView[] = members): GroupDetailView => ({
  groupId: G, botId: "voxloom", place: here, name: "Release crew", routing: { policy: "mention_only" }, memberCount: list.length, agentCount: list.filter((m) => m.kind === "agent").length, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 0, unread: 0,
  chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: true, floor: "quiet", waitSeconds: 1800, members: list, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW,
  people: { multiPerson: false, myRole: "admin", closed: null }, ...partial,
})
let n = 0
const at = (seq: number) => ({ seq, at: 1_700_000_000_000 + seq * 1000, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const apply = (...actions: TimelineAction[]): Timeline => actions.reduce(timelineReducer, emptyTimeline)
const events = (list: GroupEventView[]): TimelineAction => ({ type: "events", events: list })
const grant = (seq: number, agent = A1, reason: "routing.open" | "mention" = "routing.open"): GroupEventView => ({ ...at(seq), type: "turn.granted", agent, reason, triggerSeq: 1 })
const nameOf = (agent: { agentId: string }): string => (agent.agentId === "a1" ? "Builder" : "Reviewer")
const stopAll = async () => ({ error: null, note: null })

describe("the switch in the group view", () => {
  const view = (d: GroupDetailView, helpOpen = false) => renderToStaticMarkup(createElement(GroupFlowControl, { detail: d, onRouting: async () => null, helpOpen }))
  const esc = (text: string) => text.replaceAll("'", "&#x27;")

  test("one thin row: two checkboxes and a '?' button; the help paragraph is not there until '?' is pressed, but is each box's title", () => {
    const html = view(detail())
    expect(html).not.toContain('class="group-flow-help"')
    expect(html).toMatch(/<button[^>]*class="group-flow-more"[^>]*aria-label="About free conversation"[^>]*aria-expanded="false"/u)
    // The help is each box's tooltip: the first the cost of free conversation, the second what No limits removes.
    expect(html).toContain(`title="${esc(FREE_CONVERSATION_HELP)}"`)
    expect(html).toContain(`title="${esc(NO_LIMITS_HELP)}"`)
    expect(html).not.toContain("group-flow-reason")
    expect(html).toContain('role="group" aria-label="Free conversation"')
  })

  test("pressing '?' shows the help (aria-expanded true), anchored to the row", () => {
    const html = view(detail(), true)
    expect(html).toMatch(/aria-expanded="true"/u)
    expect(html).toContain(`class="group-flow-help"`)
    expect(html).toContain(esc(FREE_CONVERSATION_HELP))
  })

  test("two checkboxes, 'Free conversation' and 'No limits'; No limits is disabled while the first is unchecked", () => {
    const html = view(detail())
    expect(html).toContain("Free conversation")
    expect(html).toContain("No limits")
    const boxes = [...html.matchAll(/<input type="checkbox"([^>]*)\/>/gu)].map((m) => m[1]!)
    expect(boxes).toHaveLength(2)
    expect(boxes[0]).not.toContain("disabled")
    expect(boxes[0]).not.toContain("checked")
    expect(boxes[1]).toContain('disabled=""')
  })

  test("checked and enabled when the group is a free conversation; No limits is checked when the routing says unbounded, and its help is shown", () => {
    const html = view(detail({ routing: { policy: "open", unbounded: true } }), true)
    const boxes = [...html.matchAll(/<input type="checkbox"([^>]*)\/>/gu)].map((m) => m[1]!)
    expect(boxes[0]).toContain('checked=""')
    expect(boxes[1]).toContain('checked=""')
    expect(boxes[1]).not.toContain("disabled")
    expect(html).toContain(NO_LIMITS_HELP)
    // The help is truthful about cost and about how it ends.
    expect(html).toContain("model run on its owner&#x27;s account")
    expect(html).toContain("until the Agents have nothing more to say, you press Stop, or you address them with @ (for example @all)")
    expect(html).toContain("Turning it on asks every Agent about the newest message at once")
  })

  test("an engine without the capability: both boxes disabled and a sentence about VoxLoom on that machine, in the words of the engine in use", () => {
    setEngineKind("system")
    const html = view(detail({ openRouting: false }))
    expect([...html.matchAll(/<input type="checkbox"([^>]*)\/>/gu)].every((m) => m[1]!.includes("disabled"))).toBe(true)
    expect(html).toContain("VoxLoom on This computer has no free conversation, @all or Stop for groups yet")
    expect(html).toContain("voxloom update")
    setEngineKind("bundled")
    const bundled = view(detail({ openRouting: false }))
    setEngineKind("system")
    expect(bundled).not.toContain("voxloom update")
    expect(bundled).toContain("install the latest Flybots")
  })

  test("a member who is not an admin sees it read-only with the reason", () => {
    const html = view(detail({ people: { multiPerson: true, myRole: "member", closed: null } }, [{ ...members[0]!, role: "member" } as GroupMemberView, ...members.slice(1)]))
    expect(html).toContain("Only an admin of this group can change this.")
    // One muted line at the end of the row (full text in its title), and the reason is also each disabled box's title instead of the help.
    expect(html).toContain('class="group-flow-reason" role="status" title="Only an admin of this group can change this."')
    expect(html.match(/<label class="group-flow-check" title="Only an admin of this group can change this\.">/gu)).toHaveLength(2)
    expect(html).not.toContain('class="group-flow-help"')
    expect([...html.matchAll(/<input type="checkbox"([^>]*)\/>/gu)].every((m) => m[1]!.includes("disabled"))).toBe(true)
  })

  test("a group of one Agent says what unchecking does", () => {
    const html = view(detail({ routing: { policy: "open" } }, [members[0]!, members[1]!]), true)
    expect(html).toContain("turning free conversation off goes back to that Agent answering every message")
  })

  test("the group view carries it, above the composer; a group whose link ended carries none", () => {
    const props = { summary: null, detail: detail(), detailError: null, timeline: emptyTimeline, agents: [], api: { post: async () => true, retry: noop, dismiss: noop, loadEarlier: noop, rename: async () => null, setRouting: async () => null, setWaitSeconds: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: noop } }
    const html = renderToStaticMarkup(createElement(GroupView, props as never))
    expect(html).toContain('aria-label="Free conversation"')
    expect(html.indexOf('class="group-flow"')).toBeLessThan(html.indexOf('class="composer group-composer"'))
    const closed = renderToStaticMarkup(createElement(GroupView, { ...props, detail: detail({ people: { multiPerson: true, myRole: null, closed: "removed" } }) } as never))
    expect(closed).not.toContain('class="group-flow"')
  })
})

describe("Stop and the running line", () => {
  const bar = (tl: Timeline, extra: Partial<Parameters<typeof GroupFloorBar>[0]> = {}) => renderToStaticMarkup(createElement(GroupFloorBar, { floor: floorOf(tl), nameOf, canStop: true, everyone: true, onStop: stopAll, ...extra }))

  test("nothing while the room is quiet", () => {
    expect(bar(emptyTimeline)).toBe("")
  })

  test("while running: who has the floor, a Stop button, and @all as the other way to end it", () => {
    const html = bar(apply(events([grant(2)])))
    expect(html).toContain("Conversation running: Builder has the floor.")
    expect(html).toMatch(/<button type="button" class="danger group-stop">Stop<\/button>/u)
    expect(html).toContain("Press Stop, or address the Agents with @ (for example @all), to end it.")
    expect(html).toContain('data-floor="running"')
    expect(bar(apply(events([grant(2)])), { everyone: false })).toContain("Press Stop to end it.")
  })

  test("after Stop the button is disabled and the line says it is stopping until the cancelled turns end", () => {
    const html = bar(apply(events([grant(2), { ...at(3), type: "floor.stopped", author: { kind: "you" } }])))
    expect(html).toContain('data-floor="stopping"')
    expect(html).toContain("Stopping… waiting for Builder to finish.")
    expect(html).toMatch(/<button type="button" class="danger group-stop" disabled="">Stopping…<\/button>/u)
  })

  test("without the capability (or out of the group) there is the line but no button", () => {
    const html = bar(apply(events([grant(2)])), { canStop: false })
    expect(html).toContain("Conversation running")
    expect(html).not.toContain("group-stop")
  })

  test("in the group view it follows the timeline's open grants", () => {
    const props = (timeline: Timeline) => ({ summary: null, detail: detail({ routing: { policy: "open" } }), detailError: null, timeline, agents: [], api: { post: async () => true, retry: noop, dismiss: noop, loadEarlier: noop, rename: async () => null, setRouting: async () => null, setWaitSeconds: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: noop, stop: async () => ({ ok: true as const, value: { stopped: true, floor: "quiet" as const, pending: false } }) } })
    const running = renderToStaticMarkup(createElement(GroupView, props(apply(events([grant(2)]))) as never))
    expect(running).toContain("group-stop")
    expect(running).toContain("Builder is thinking…")
    const quiet = renderToStaticMarkup(createElement(GroupView, props(apply(events([grant(2), { ...at(3), type: "turn.ended", agent: A1, outcome: "silent", grantSeq: 2, triggerSeq: 1 }]))) as never))
    expect(quiet).not.toContain("group-stop")
  })
})

describe("the timeline of a free conversation", () => {
  const timeline = (tl: Timeline, d: GroupDetailView | undefined = detail({ routing: { policy: "open" } })) => renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: d, iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop }, everyone: true }))
  const ended = (seq: number, grantSeq: number, outcome: "silent" | "cancelled", agent = A1, reason?: string): GroupEventView => ({ ...at(seq), type: "turn.ended", agent, outcome, grantSeq, triggerSeq: 1, ...(reason === undefined ? {} : { reason }) })

  test("an Agent that passes in a free conversation leaves nothing; a mention that is answered with silence still says so", () => {
    const html = timeline(apply(events([{ ...at(1), type: "message.posted", author: { kind: "you" }, text: "ideas?", mentions: [] }, grant(2, A1, "routing.open"), ended(3, 2, "silent"), grant(4, A2, "mention"), ended(5, 4, "silent", A2)])))
    expect(html).not.toContain("Builder had nothing to add")
    expect(html).toContain("Reviewer had nothing to add.")
  })

  test("a stop is one notice; the turns it cancelled say nothing", () => {
    const html = timeline(apply(events([{ ...at(1), type: "message.posted", author: { kind: "you" }, text: "go on", mentions: [] }, grant(2), { ...at(3), type: "floor.stopped", author: { kind: "you" } }, ended(4, 2, "cancelled", A1, "stopped")])))
    expect(html.match(/You stopped the conversation\./gu)).toHaveLength(1)
    expect(html).not.toContain("turn was cancelled")
    expect(html).not.toContain('data-outcome="cancelled"')
  })

  test("a free conversation's settings change is a notice in words", () => {
    const html = timeline(apply(events([{ ...at(1), type: "settings.changed", routing: { policy: "open", unbounded: true } }])))
    expect(html).toContain("Free conversation is on, with no limits")
  })

  test("the empty-group hint mentions @all, and says the Agents may answer by themselves when it is a free conversation", () => {
    const loaded = apply(events([]))
    const free = timeline(loaded)
    expect(free).toContain("free conversation: write below and the Agents may answer by themselves")
    expect(free).toContain("@all to ask every Agent")
    const mentionOnly = timeline(loaded, detail())
    expect(mentionOnly).toContain("which answers only when it is mentioned")
    expect(mentionOnly).toContain("Write @all to ask every Agent")
    const old = renderToStaticMarkup(createElement(GroupTimeline, { timeline: loaded, detail: detail({ openRouting: false }), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop } }))
    expect(old).not.toContain("@all")
  })
})

describe("the composer and the picker", () => {
  const composer = (extra: Partial<Parameters<typeof GroupComposer>[0]> = {}) => renderToStaticMarkup(createElement(GroupComposer, { members: agentMembers(detail()), iconSeedOf: () => "s", enabled: true, reason: null, groupName: "Release crew", onSend: async () => true, ...extra }))

  test("the placeholder offers @all where the engine has it, and says Agents may answer by themselves in a free conversation", () => {
    expect(composer()).toContain('placeholder="Message Release crew — @ to mention an Agent"')
    expect(composer({ everyone: ["all", "everyone"] })).toContain('placeholder="Message Release crew — @ to mention an Agent, @all for everyone"')
    expect(composer({ everyone: ["all"], freeConversation: true })).toContain("@all for everyone. Agents may answer by themselves")
    expect(composer({ freeConversation: true })).toContain("Agents may answer by themselves")
  })

  test("the list shows 'all: every Agent in this group' first, marked as an option, then the Agents", () => {
    const options = mentionOptions(agentMembers(detail()), "", everyoneWords(detail()))
    const html = renderToStaticMarkup(createElement(MentionList, { candidates: options, index: 0, onPick: noop, iconOf }))
    expect(html).toContain("<strong>all</strong>: every Agent in this group")
    expect(html.match(/role="option"/gu)).toHaveLength(3)
    expect(html.indexOf("every Agent in this group")).toBeLessThan(html.indexOf("Builder"))
    expect(html).toMatch(/aria-selected="true" class="mention-everyone active"/u)
  })

  test("without the capability the list has no such row", () => {
    const options = mentionOptions(agentMembers(detail()), "", everyoneWords(detail({ openRouting: false })))
    expect(renderToStaticMarkup(createElement(MentionList, { candidates: options, index: 0, onPick: noop, iconOf }))).not.toContain("every Agent")
  })
})

describe("the Members panel and the New group dialog", () => {
  const panel = (d: GroupDetailView) => renderToStaticMarkup(createElement(GroupMembersPanel, { detail: d, agents: [], iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: noop, onClose: noop }))

  test("a third option, free conversation, with No limits under it only when it is chosen", () => {
    const html = panel(detail())
    expect(html).toContain("Only when mentioned")
    expect(html).toContain("One Agent answers unaddressed messages")
    expect(html).toContain("Free conversation")
    expect(html.match(/name="members-routing"/gu)).toHaveLength(3)
    expect(html).not.toContain("group-no-limits")
    const on = panel(detail({ routing: { policy: "open", unbounded: true } }))
    expect(on).toMatch(/name="members-routing" checked=""[^>]*\/><span><strong>Free conversation/u)
    expect(on).toContain("group-no-limits")
    expect(on).toMatch(/<label class="choice group-no-limits"><input type="checkbox" checked=""/u)
    expect(on).toContain("Now: free conversation with no limits")
  })

  test("the option is disabled, with the machine's update words, where the engine lacks it", () => {
    const html = panel(detail({ openRouting: false }))
    expect(html).toMatch(/type="radio" disabled="" name="members-routing"\/><span><strong>Free conversation/u)
    expect(html).toContain("VoxLoom on This computer has no free conversation")
  })

  test("a group of one Agent gets the same switch", () => {
    const html = panel(detail({}, [members[0]!, members[1]!]))
    expect(html).toContain('aria-label="Free conversation"')
  })

  const choices = agentChoices([{ ref: `${O}/a1`, ownerAccountId: O, agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local" } as never, { ref: `${O}/a2`, ownerAccountId: O, agentId: "a2", name: "Reviewer", enabled: true, owned: true, callable: true, kind: "local" } as never], [], "voxloom")
  const dialog = (...actions: Parameters<typeof newGroupReducer>[1][]) => actions.reduce(newGroupReducer, newGroupDialog("voxloom"))
  const dlg = (d: ReturnType<typeof dialog>, extra: Partial<Parameters<typeof NewGroupDialogView>[0]> = {}) => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: d, dispatch: noop, choices, agentsError: null, hosts: [], onHost: noop, onCreate: noop, onClose: noop, openRouting: true, ...extra }))
  const two = [{ type: "name", value: "Crew" } as const, { type: "toggle", key: `${O}/a1`, on: true } as const, { type: "toggle", key: `${O}/a2`, on: true } as const]

  test("New group: the third routing option and, when chosen, No limits; Create is enabled", () => {
    const html = dlg(dialog(...two))
    expect(html.match(/name="routing"/gu)).toHaveLength(3)
    expect(html).toContain("Free conversation")
    expect(html).not.toContain("group-no-limits")
    const chosen = dlg(dialog(...two, { type: "routing", value: "open" }, { type: "no_limits", on: true }))
    expect(chosen).toContain("group-no-limits")
    expect(chosen).toMatch(/<label class="choice group-no-limits"><input type="checkbox" checked=""/u)
    expect(chosen).toMatch(/<button class="primary">Create<\/button>/u)
  })

  test("New group: where the machine lacks it the option is disabled with the reason, and Create waits if it was chosen", () => {
    const html = dlg(dialog(...two), { openRouting: false })
    expect(html).toMatch(/type="radio" disabled="" name="routing"\/><span><strong>Free conversation/u)
    expect(html).toContain("This VoxLoom has no free conversation")
    expect(dlg(dialog(...two, { type: "routing", value: "open" }), { openRouting: false })).toMatch(/<button class="primary" disabled="">Create<\/button>/u)
  })

  test("New group with one Agent: a Free conversation checkbox, and the sentence that follows the choice", () => {
    const one = dialog({ type: "name", value: "Solo" }, { type: "toggle", key: `${O}/a1`, on: true })
    const html = dlg(one)
    expect(html).toContain('class="choice-group group-one-agent"')
    expect(html).toContain("With one Agent, every message goes to it")
    const free = dlg(newGroupReducer(one, { type: "routing", value: "open" }))
    expect(free).toContain("in free conversation, it decides by itself")
    expect(free).toContain("group-no-limits")
  })

  test("a bot's capabilities carry the flag", () => {
    const bot: BotView = { id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true, groups: true, groupOpenRouting: true } as never }
    expect(bot.capabilities?.groupOpenRouting).toBe(true)
  })
})
