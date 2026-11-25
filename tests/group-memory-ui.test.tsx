// Group memory in the chat window (phase G3), renderToStaticMarkup: the pin proposal row, its trace, the dock, the Pinned panel and the
// timeline; the reducers that say where a proposal stands (pure); and the group view with and without group memory.
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { GroupMemoryHeadView } from "../src/shared/group-memory.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import type { GroupDetailView, GroupEventView, GroupMemberView, GroupSummaryView } from "../src/shared/groups.ts"
import type { AgentView } from "../src/shared/model.ts"
import { GroupPinsPanel, PinDock, PinProposalRow, PinTrace, type PinActions } from "../src/renderer/components/GroupPins.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { GroupView } from "../src/renderer/components/GroupView.tsx"
import { emptyTimeline, groupReadsForHint, groupsReducer, initialGroups, pinStatusOf, pinTraceText, timelineReducer, type GroupTimeline as Timeline, type TimelineAction } from "../src/renderer/state/groups.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const G = "G0000000000000000000000001"
const noop = () => undefined
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const row = (): GroupSummaryView => ({ groupId: G, botId: "voxloom", place: here, name: "Release crew", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 4, unread: 0 })
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: A2, name: "Reviewer", handle: "Reviewer", role: "member" },
]
const head = (partial: Partial<GroupMemoryHeadView> = {}): GroupMemoryHeadView => ({ supported: true, policy: "may_be_learnt", pins: [], proposals: [], ...partial })
const detail = (memory: GroupMemoryHeadView = head(), partial: Partial<GroupDetailView> = {}): GroupDetailView => ({ ...row(), chain: { maxRuns: 12, maxRunsPerAgent: 3 }, members, waitSeconds: 1800, activeTurns: [], waiting: [], queued: [], memory, files: NO_FILES_VIEW, ...partial })
const agent = (id: string): AgentView => ({ ref: `${O}/${id}`, ownerAccountId: O, agentId: id, name: id === "a1" ? "Builder" : "Reviewer", enabled: true, owned: true, callable: true, kind: "local" })
let n = 0
const at = (seq: number) => ({ seq, at: 1_700_000_000_000 + seq * 1000, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const apply = (...actions: TimelineAction[]): Timeline => actions.reduce(timelineReducer, emptyTimeline)
const proposed = (seq: number, pinId = "pin-1", text = "Release window is Wednesday"): GroupEventView => ({ ...at(seq), type: "pin.proposed", pinId, text, proposer: A1, sources: 2 })
const decided = (seq: number, type: "pin.added" | "pin.rejected" | "pin.removed", pinId = "pin-1"): GroupEventView => (type === "pin.added"
  ? { ...at(seq), type, pinId, text: "Release window is Wednesday", by: { kind: "you" } } : { ...at(seq), type, pinId, by: { kind: "you" } })
const iconOf = () => "indigo-orbit" as const
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gu)].map((m) => m[1]!.replace(/<[^>]+>/gu, ""))
const actions = (status: PinActions["statusOf"], extra: Partial<PinActions> = {}): PinActions => ({ statusOf: status, busy: new Set(), errors: {}, decide: noop, ...extra })

describe("the pin row, its trace and the dock", () => {
  test("a proposal is one compact row: who proposes what, with Confirm and Reject, in the approval dock's row style", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "Builder", text: "Release window is Wednesday", sources: 2, busy: false, onDecide: noop }))
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Release window is Wednesday")
    expect(html).toContain('class="ask approval pin-proposal"')
    expect(buttons(html)).toEqual(["Confirm", "Reject"])
    expect(html).toContain("cites 2 messages")
  })

  test("while it is being decided the buttons are off, and a refusal is said under the row", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "Builder", text: "x", sources: 0, busy: true, error: "The proposal changed while you looked at it.", onDecide: noop }))
    expect(html.match(/disabled=""/gu)).toHaveLength(2)
    expect(html).toContain('role="alert"')
    expect(html).toContain("The proposal changed")
    expect(html).not.toContain("cites")
  })

  test("agent text is plain text, never markup", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "<b>Builder</b>", text: "<img src=x onerror=alert(1)>", sources: 0, busy: false, onDecide: noop }))
    expect(html).not.toContain("<img")
    expect(html).not.toContain("<b>Builder")
    expect(html).toContain("&lt;img")
  })

  test("a settled proposal is one line, with how it ended", () => {
    const line = (status: Parameters<typeof PinTrace>[0]["status"]) => renderToStaticMarkup(createElement(PinTrace, { agentName: "Builder", text: "Use bun", status }))
    expect(line({ state: "added", by: { kind: "you" } })).toContain("Builder proposed to pin: “Use bun”. Pinned by you.")
    expect(line({ state: "rejected", by: { kind: "you" } })).toContain("Not pinned: rejected by you.")
    expect(line({ state: "removed", by: { kind: "person", name: "Li Wei" } })).toContain("Pinned, then removed by Li Wei.")
    expect(line({ state: "decided" })).toContain("Decided.")
    expect(pinTraceText("Builder", "t", { state: "added", by: null })).toBe("Builder proposed to pin: “t”. Pinned.")
    expect(buttons(line({ state: "added", by: null }))).toEqual([])
  })

  test("the dock lists every waiting proposal above the composer, with a count when there are several; none draws nothing", () => {
    const nameOf = (agentRef: { agentId: string }) => (agentRef.agentId === "a1" ? "Builder" : "Reviewer")
    const proposals = [{ pinId: "p1", text: "One", proposer: A1, sources: 1, proposedSeq: 3 }, { pinId: "p2", text: "Two", proposer: A2, sources: 0, proposedSeq: 4 }]
    const html = renderToStaticMarkup(createElement(PinDock, { proposals, nameOf, actions: actions(() => ({ state: "pending" })) }))
    expect(html).toContain('aria-label="Pin proposals waiting for you (2)"')
    expect(html).toContain("2 pin proposals are waiting for you")
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Reviewer proposes to pin:")
    expect(buttons(html)).toEqual(["Confirm", "Reject", "Confirm", "Reject"])
    expect(renderToStaticMarkup(createElement(PinDock, { proposals: [], nameOf, actions: actions(() => ({ state: "pending" })) }))).toBe("")
    expect(renderToStaticMarkup(createElement(PinDock, { proposals: proposals.slice(0, 1), nameOf, actions: actions(() => ({ state: "pending" })) }))).not.toContain("are waiting")
  })
})

describe("the Pinned panel", () => {
  const pins = [{ pinId: "p1", text: "Release window is Wednesday", addedSeq: 5, confirmedBy: { kind: "you" as const } }, { pinId: "p2", text: "Use bun", addedSeq: 6, confirmedBy: { kind: "person" as const, name: "Li Wei" } }]
  const panel = (props: Partial<Parameters<typeof GroupPinsPanel>[0]> = {}) => renderToStaticMarkup(createElement(GroupPinsPanel, { pins, addedAt: (id) => (id === "p1" ? 1_700_000_000_000 : null), removable: true, blocked: null, busy: new Set(), error: null, onRemove: noop, onClose: noop, ...props }))

  test("lists each pin with who confirmed it (and the day when this window saw it) and a Remove", () => {
    const html = panel()
    expect(html).toContain("Release window is Wednesday")
    expect(html).toContain("Confirmed by you, ")
    expect(html).toContain("Confirmed by Li Wei")
    expect(buttons(html).filter((label) => label === "Remove")).toHaveLength(2)
    expect(html).toContain("An Agent can only propose; a person confirms.")
  })

  test("an empty board says how a pin comes to be; a home that is away disables Remove with the reason", () => {
    expect(panel({ pins: [] })).toContain("Nothing is pinned yet")
    const away = panel({ blocked: "This group lives on Office, which is not connected" })
    expect(away).toContain("which is not connected")
    expect(away.match(/<button[^>]*disabled=""[^>]*>Remove<\/button>/gu)).toHaveLength(2)
    expect(panel({ error: "That pin is not there any more." })).toContain("That pin is not there any more.")
    expect(buttons(panel({ removable: false }))).not.toContain("Remove")
  })
})

describe("where a proposal stands (pure)", () => {
  test("the log's later events decide, in whatever order they arrive; history can not undo a newer fate", () => {
    const tl = apply({ type: "events", events: [decided(7, "pin.added")] }, { type: "history", events: [proposed(3), decided(5, "pin.rejected")] })
    expect(tl.items.filter((item) => item.kind === "pin")).toHaveLength(1)
    expect(tl.pinFates["pin-1"]).toMatchObject({ state: "added", seq: 7 })
    expect(apply({ type: "events", events: [proposed(3), decided(5, "pin.added"), decided(9, "pin.removed")] }).pinFates["pin-1"]).toMatchObject({ state: "removed", seq: 9 })
    // The same events again change nothing.
    expect(timelineReducer(tl, { type: "events", events: [decided(7, "pin.added")] })).toBe(tl)
  })

  test("the group's own list of waiting proposals is the truth; without it the log is", () => {
    const waiting = head({ proposals: [{ pinId: "pin-1", text: "t", proposer: A1, sources: 1, proposedSeq: 3 }] })
    const tl = apply({ type: "events", events: [proposed(3)] })
    expect(pinStatusOf(tl, detail(waiting), "pin-1")).toEqual({ state: "pending" })
    expect(pinStatusOf(tl, undefined, "pin-1")).toEqual({ state: "pending" })
    // Decided somewhere else and not yet in this window's log: no longer pending, how it ended is read from the pin list, else "decided".
    expect(pinStatusOf(tl, detail(head({ pins: [{ pinId: "pin-1", text: "t", addedSeq: 5, confirmedBy: { kind: "you" } }] })), "pin-1")).toEqual({ state: "added", by: null })
    expect(pinStatusOf(tl, detail(head()), "pin-1")).toEqual({ state: "decided" })
    const done = apply({ type: "events", events: [proposed(3), decided(5, "pin.rejected")] })
    expect(pinStatusOf(done, detail(head()), "pin-1")).toMatchObject({ state: "rejected" })
    expect(pinStatusOf(done, undefined, "pin-1")).toMatchObject({ state: "rejected" })
    // An engine without group memory says nothing: the log decides.
    expect(pinStatusOf(tl, detail(NO_MEMORY_HEAD), "pin-1")).toEqual({ state: "pending" })
  })

  test("a detail's memory is not copied into the list's rows, and a pins hint reads that group only", () => {
    const state = groupsReducer(initialGroups, { type: "detail", botId: "voxloom", detail: detail(head({ pins: [{ pinId: "p", text: "t", addedSeq: 1, confirmedBy: { kind: "you" } }] })) })
    expect(state.details[G]!.memory.pins).toHaveLength(1)
    expect(JSON.stringify(state.list.rows)).not.toContain("pins")
    expect(groupReadsForHint({ botId: "voxloom", kind: "pins", groupId: G })).toEqual({ list: false, groupId: G })
    expect(groupReadsForHint({ botId: "voxloom", kind: "dream", agent: A1 })).toEqual({ list: false })
  })
})

describe("the timeline and the group view with pins", () => {
  const timeline = (tl: Timeline, d: GroupDetailView | undefined, pins?: PinActions) => renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: d, iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop }, ...(pins === undefined ? {} : { pins }) }))

  test("a waiting proposal is a row with the buttons at its place; a settled one is a quiet line", () => {
    const tl = apply({ type: "events", events: [proposed(3), proposed(4, "pin-2", "Use bun"), decided(5, "pin.added", "pin-1")] })
    const d = detail(head({ proposals: [{ pinId: "pin-2", text: "Use bun", proposer: A1, sources: 2, proposedSeq: 4 }] }))
    const html = timeline(tl, d, actions((id) => pinStatusOf(tl, d, id)))
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Use bun")
    expect(html).toContain("Builder proposed to pin: “Release window is Wednesday”. Pinned by you.")
    expect(buttons(html).filter((label) => label !== "Show earlier messages")).toEqual(["Confirm", "Reject"])
  })

  const api = { post: async () => true, retry: async () => undefined, dismiss: noop, loadEarlier: async () => undefined, rename: async () => null, setRouting: async () => null, setWaitSeconds: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: async () => null, decidePin: async () => null, removePin: async () => null }
  const view = (d: GroupDetailView | undefined, tl: Timeline | undefined = apply({ type: "events", events: [proposed(3)] })) => renderToStaticMarkup(createElement(GroupView, { summary: row(), detail: d, detailError: null, timeline: tl, agents: [agent("a1"), agent("a2")], api }))

  test("the header counts the pins; a pending proposal is in the timeline AND docked above the composer", () => {
    const html = view(detail(head({ pins: [{ pinId: "p0", text: "Old pin", addedSeq: 1, confirmedBy: { kind: "you" } }], proposals: [{ pinId: "pin-1", text: "Release window is Wednesday", proposer: A1, sources: 2, proposedSeq: 3 }] })))
    expect(html).toContain("Pinned 1")
    expect(html.match(/Builder proposes to pin:/gu)).toHaveLength(2)
    expect(html).toContain('aria-label="Pin proposals waiting for you (1)"')
    expect(html.indexOf("group-pin-dock")).toBeLessThan(html.indexOf('aria-label="Message"'))
  })

  test("an engine without group memory shows no Pinned button, no dock and no pin controls", () => {
    const html = view(detail(NO_MEMORY_HEAD))
    expect(html).not.toContain("Pinned")
    expect(html).not.toContain("group-pin-dock")
    expect(html).not.toContain("Confirm")
    expect(view(undefined)).not.toContain("Pinned")
  })
})

// ---------------------------------------------------------------- the Dream card

import type { DreamCandidateView, DreamReportView } from "../src/shared/group-memory.ts"
import { DreamCard, type DreamCardActions } from "../src/renderer/components/DreamCard.tsx"
import { dreamReducer, dreamRows, dreamVisible, emptyDream, type DreamState } from "../src/renderer/state/dream.ts"

const G2 = "G0000000000000000000000002"
const cand = (id: string, state: DreamCandidateView["state"], extra: Partial<DreamCandidateView> = {}): DreamCandidateView => ({
  candidateId: id, text: `Fact ${id}`, kind: "project_fact", people: false, state, auto: false, entryId: state === "probation" || state === "confirmed" ? `entry-${id}` : null,
  provenance: { seqs: 2, days: 2, chains: 2, ownerConfirmed: false, authors: [{ kind: "you", name: "You" }] }, gates: [{ gate: "policy", by: "code", passed: true }, { gate: "generality", by: "model", passed: true }, { gate: "corroboration", by: "code", passed: false }], ...extra,
})
const report = (candidates: DreamCandidateView[], extra: Partial<DreamReportView> = {}): DreamReportView => ({
  reportId: "gdr_1", day: "2026-11-26", agent: A1, skipped: [],
  sections: [{ groupId: G, groupName: "Release crew", memory: "may_be_learnt", promote: "ask", consolidated: 0, held: 0, candidates }], ...extra,
})
const dreamState = (r: DreamReportView | null, extra: Partial<DreamState> = {}): DreamState => ({ ...emptyDream("k"), status: "ready", report: r, ...extra })
const noActions: DreamCardActions = { decide: noop, toggle: noop, close: noop, share: noop }
const card = (state: DreamState, actions: DreamCardActions = noActions) => renderToStaticMarkup(createElement(DreamCard, { state, agentName: "Builder", actions }))

describe("the Dream card: when it is drawn", () => {
  test("nothing is drawn without a report, or when nothing waits", () => {
    expect(card(dreamState(null))).toBe("")
    expect(card(dreamState(report([cand("c1", "confirmed"), cand("c2", "rejected")])))).toBe("")
    expect(dreamVisible(dreamState(report([cand("c1", "proposed")])))).toBe(true)
  })

  test("a group set to stay here, or to never, has nothing to decide", () => {
    const r = report([cand("c1", "proposed")])
    expect(card(dreamState({ ...r, sections: [{ ...r.sections[0]!, memory: "stays_here" }] }))).toBe("")
    expect(card(dreamState({ ...r, sections: [{ ...r.sections[0]!, promote: "never" }] }))).toBe("")
  })

  test("after the owner decided, the card stays to show how it went until it is closed; a new report starts clean", () => {
    const after = report([cand("c1", "probation")])
    const touched = dreamState(after, { touched: true })
    expect(dreamRows(touched)).toHaveLength(1)
    expect(dreamRows({ ...touched, closed: true })).toHaveLength(0)
    expect(dreamRows(dreamState(after))).toHaveLength(0)
    let state = dreamReducer(touched, { type: "close" })
    expect(dreamVisible(state)).toBe(false)
    state = dreamReducer(state, { type: "loaded", key: "k", report: { ...after, reportId: "gdr_2" } })
    expect(state).toMatchObject({ touched: false, closed: false })
    // The same report read again changes nothing the owner did.
    expect(dreamReducer(touched, { type: "loaded", key: "k", report: after })).toMatchObject({ touched: true })
  })

  test("an answer for another Agent is dropped", () => {
    const state = dreamState(report([cand("c1", "proposed")]))
    expect(dreamReducer(state, { type: "loaded", key: "other", report: null })).toBe(state)
    expect(dreamReducer(state, { type: "reset", key: "other" })).toMatchObject({ key: "other", report: null })
  })

  test("a refused candidate keeps its reason; an accepted one marks the card as touched", () => {
    const state = dreamReducer(dreamState(report([cand("c1", "proposed"), cand("c2", "proposed")])), { type: "decided", key: "k", report: report([cand("c1", "probation"), cand("c2", "proposed")]), results: [{ candidateId: "c1", ok: true }, { candidateId: "c2", ok: false, error: "You chose never to take anything from this group." }] })
    expect(state.notes).toEqual({ c2: "You chose never to take anything from this group." })
    expect(state.touched).toBe(true)
    expect(dreamReducer(dreamState(report([cand("c1", "proposed")])), { type: "decided", key: "k", report: null, results: [{ candidateId: "c1", ok: false, error: "x" }] }).touched).toBe(false)
  })
})

describe("the Dream card: what it says", () => {
  const waiting = dreamState(report([cand("c1", "proposed"), cand("c2", "proposed")], { skipped: [{ groupId: G2, groupName: "Reading club", reason: "no_new_notes" }, { groupId: G2, groupName: null, reason: "group_cap" }] }))

  test("the headline, and the three actions of the card", () => {
    const html = card(waiting)
    expect(html).toContain("From <strong>Release crew</strong> Builder would like to remember 2 things")
    expect(buttons(html)).toEqual(["Approve all", "Review", "Not from this group again"])
    expect(html).toContain('class="approval-dock dream-dock"')
    expect(html).toContain('class="ask dream-card"')
    // Candidates are not listed until Review.
    expect(html).not.toContain("Fact c1")
  })

  test("groups not looked at are listed quietly with the reason in words", () => {
    const html = card(waiting)
    expect(html).toContain("Not looked at (2)")
    expect(html).toContain("Reading club: nothing new since the last look.")
    expect(html).toContain("A group: not looked at: the Agent reads the five most recently active groups each night.")
  })

  test("Review lists each candidate: text, kind in words, who said it and how often, state, and its own Approve and Reject", () => {
    const html = card({ ...waiting, expanded: [G] })
    expect(html).toContain("Fact c1")
    expect(html).toContain("a fact about the project. You said this on 2 days.")
    expect(html).toContain("Waiting for you.")
    expect(html).toContain("Not in its memory yet.")
    expect(buttons(html).filter((label) => label === "Approve")).toHaveLength(2)
    expect(buttons(html).filter((label) => label === "Reject")).toHaveLength(2)
    expect(buttons(html)).toContain("Hide")
    expect(html).toContain("Checked: the group and you allow it; useful outside this group.")
    expect(html).not.toContain("seen more than once")
  })

  test("probation says it will be confirmed after it proves useful, or by approving again; confirmed offers who may use it", () => {
    const html = card(dreamState(report([cand("c1", "probation"), cand("c2", "confirmed"), cand("c3", "rejected"), cand("c4", "proposed", { kind: "person_at_work", people: true })]), { expanded: [G] }))
    expect(html).toContain("On probation.")
    expect(html).toContain("It will be confirmed after it proves useful, or approve it again to confirm now.")
    expect(buttons(html)).toContain("Confirm now")
    expect(buttons(html)).toContain("Withdraw")
    expect(html).toContain("Confirmed.")
    expect(html).toContain("Rejected.")
    expect(html).toContain("how a colleague works (kept apart, never an instruction)")
    expect(html).toContain("May be used in groups")
    expect(html).toContain("<option value=\"none\" selected=\"\">No</option>")
    expect(html).toContain("<option value=\"groups\">All my groups</option>")
    expect(html).toContain("Only Release crew")
    // Only the confirmed entry has the control; the probation one does not (it is not confirmed yet).
    expect(html.match(/May be used in groups<\/span>/gu)).toHaveLength(1)
  })

  test("what the owner set is what shows; an automatic entry says so", () => {
    const html = card(dreamState(report([cand("c2", "confirmed"), cand("c1", "probation", { auto: true })]), { touched: true, expanded: [G], shareable: { "entry-c2": `group:${G}` } }))
    expect(html).toContain('<option value="this" selected="">Only Release crew</option>')
    expect(html).toContain("(added automatically)")
  })

  test("a refusal of one candidate and a refusal of the call are said under it", () => {
    const html = card(dreamState(report([cand("c1", "proposed")]), { expanded: [G], notes: { c1: "This was decided already." }, error: "VoxLoom did not answer." }))
    expect(html).toContain("This was decided already.")
    expect(html).toContain("VoxLoom did not answer.")
    expect(html.match(/role="alert"/gu)).toHaveLength(2)
  })

  test("while a decision is on its way every button of the card is off", () => {
    const html = card({ ...waiting, busy: true, expanded: [G] })
    const labelled = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gu)].filter((m) => ["Approve all", "Not from this group again", "Approve", "Reject"].includes(m[2]!))
    expect(labelled.length).toBeGreaterThanOrEqual(4)
    for (const match of labelled) expect(match[1]).toContain('disabled=""')
  })

  test("a decided group says how many things were decided and offers Done", () => {
    const html = card(dreamState(report([cand("c1", "probation"), cand("c2", "confirmed")]), { touched: true }))
    expect(html).toContain("You decided on 2 things from <strong>Release crew</strong>")
    expect(buttons(html)).toEqual(["Review", "Done"])
  })

  test("what the Agent proposed is plain text, never markup", () => {
    const html = card(dreamState(report([cand("c1", "proposed", { text: "<script>alert(1)</script>" })]), { expanded: [G] }))
    expect(html).not.toContain("<script>")
    expect(html).toContain("&lt;script&gt;")
  })

  test("Approve all sends one call with every waiting candidate of the group; Not from this group again sends the policy; one candidate sends its own decision", () => {
    const calls: unknown[] = []
    const actions: DreamCardActions = { ...noActions, decide: (input) => calls.push(input) }
    // The buttons are plain closures: rendering with a recording `decide` and invoking through the element tree.
    const tree = DreamCard({ state: { ...waiting, expanded: [G] }, agentName: "Builder", actions }) as unknown as { props: { children: { props: { children: unknown } } } }
    expect(tree).toBeDefined()
    // Drive the handlers through a minimal walker over the element tree.
    const found: Array<{ label: string; click: () => void }> = []
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== "object") return
      if (Array.isArray(node)) { node.forEach(walk); return }
      const element = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } }
      if (typeof element.type === "function") { walk((element.type as (props: unknown) => unknown)(element.props)); return }
      if (element.type === "button" && element.props?.onClick !== undefined) found.push({ label: [element.props.children].flat(5).filter((part) => typeof part === "string").join(""), click: element.props.onClick })
      walk(element.props?.children)
    }
    walk(tree)
    found.find((item) => item.label === "Approve all")!.click()
    found.find((item) => item.label === "Not from this group again")!.click()
    found.filter((item) => item.label === "Reject")[1]!.click()
    expect(calls).toEqual([
      { decisions: [{ candidateId: "c1", decision: "approve" }, { candidateId: "c2", decision: "approve" }] },
      { decisions: [], groupPolicy: "never", groupId: G },
      { decisions: [{ candidateId: "c2", decision: "reject" }] },
    ])
  })
})

// ---------------------------------------------------------------- the Memory section of the members panel

import { setEngineKind } from "../src/shared/engine-words.ts"
import type { GroupMemoryOverview } from "../src/shared/group-memory.ts"
import { GroupMembersPanel } from "../src/renderer/components/GroupMembersPanel.tsx"
import type { MemoryActions } from "../src/renderer/components/GroupMemorySection.tsx"
import { emptyMemory, forgottenText, memoryProblem, memoryReducer, type MemoryState } from "../src/renderer/state/group-memory.ts"

describe("the Memory section", () => {
  const overview = (extra: Partial<GroupMemoryOverview> = {}): GroupMemoryOverview => ({ policy: "may_be_learnt", supported: true, agents: [
    { agent: A1, name: "Builder", promote: "ask", onLeave: "archive_30d", supported: true },
    { agent: A2, name: "Reviewer", promote: "never", onLeave: "purge", supported: true },
  ], ...extra })
  const memoryActions = (state: MemoryState): MemoryActions => ({ state, setPolicy: async () => null, setAgent: async () => null, forget: async () => ({ result: { notebook: true, candidates: 0, promoted: 0 } }) })
  const panel = (d: GroupDetailView, memory?: MemoryActions) => renderToStaticMarkup(createElement(GroupMembersPanel, {
    detail: d, agents: [agent("a1"), agent("a2")], iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop,
    ...(memory === undefined ? {} : { memory }),
  }))
  const ready = (o: GroupMemoryOverview): MemoryState => ({ status: "ready", overview: o, error: null })

  test("the group's policy in its two sentences, with the one in force chosen", () => {
    const html = panel(detail(), memoryActions(ready(overview())))
    expect(html).toContain("Memory</h3>")
    expect(html).toContain("What is said here may be learnt by members&#x27; Agents")
    expect(html).toContain("What is said here stays here")
    expect(html).toMatch(/checked=""[^>]*\/><span><strong>May be learnt/u)
    const stays = panel(detail(head({ policy: "stays_here" })), memoryActions(ready(overview({ policy: "stays_here" }))))
    expect(stays).toMatch(/checked=""[^>]*\/><span><strong>Stays here/u)
  })

  test("each of YOUR Agents has its promote and on-leave choice in words, and a Forget", () => {
    const html = panel(detail(), memoryActions(ready(overview())))
    for (const label of ["Ask me", "Automatically for skills and facts", "Never", "Keep 30 days", "Delete"]) expect(html).toContain(label)
    expect(html).toContain('<option value="ask" selected="">Ask me</option>')
    expect(html).toContain('<option value="never" selected="">Never</option>')
    expect(html).toContain('<option value="purge" selected="">Delete</option>')
    expect(html).toContain("Forget what Builder learnt in this group…")
    expect(html).toContain("Forget what Reviewer learnt in this group…")
    expect(html).toContain("Nothing from this group is proposed to you.")
  })

  test("an Agent whose engine could not be asked says why instead of showing choices", () => {
    const html = panel(detail(), memoryActions(ready(overview({ agents: [{ agent: A1, name: "Builder", promote: "ask", onLeave: "archive_30d", supported: true, error: "Office is not connected." }] }))))
    expect(html).toContain("Office is not connected.")
    expect(html).not.toContain("Builder: promote")
    expect(html).not.toContain("Forget what Builder")
  })

  test("while it is read it says so; a failed read says what happened; no Agent of yours says that", () => {
    expect(panel(detail(), memoryActions({ ...emptyMemory, status: "loading" }))).toContain("Reading what your Agents keep…")
    expect(panel(detail(), memoryActions({ status: "failed", overview: null, error: "VoxLoom did not answer." }))).toContain("VoxLoom did not answer.")
    expect(panel(detail(), memoryActions(ready(overview({ agents: [] }))))).toContain("None of your Agents is in this group")
  })

  test("an engine without group memory: the section says so in the words of the engine in use, and offers nothing", () => {
    try {
      setEngineKind("bundled")
      const html = panel(detail(NO_MEMORY_HEAD), memoryActions(emptyMemory))
      expect(html).toContain("This engine does not keep what Agents learn in groups apart yet.")
      expect(html).toContain("install the latest Flybots")
      expect(html).not.toContain("voxloom update")
      expect(html).not.toContain("members-memory-policy")
      expect(memoryProblem(detail(NO_MEMORY_HEAD))).toContain("install the latest Flybots")
    } finally { setEngineKind("system") }
    expect(memoryProblem(detail())).toBeNull()
  })

  test("a group whose home is away shows the policy but cannot change it", () => {
    const away = detail(head(), { place: { ...here, viaHome: false, away: true, homeName: "Office", reason: "Office cannot be reached right now." } })
    const html = panel(away, memoryActions(ready(overview())))
    expect(html).toMatch(/<fieldset[^>]*disabled=""[^>]*>(?:(?!<\/fieldset>).)*members-memory-policy/u)
    expect(html).toContain("The group&#x27;s setting waits for that machine.")
  })

  test("without the memory prop the panel is as before", () => { expect(panel(detail())).not.toContain("Memory</h3>") })

  test("the reducer keeps what it had when a re-read fails; Forget says what it did", () => {
    const loaded = memoryReducer(emptyMemory, { type: "loaded", overview: overview() })
    expect(memoryReducer(loaded, { type: "failed", error: "x" })).toMatchObject({ status: "ready", error: "x", overview: loaded.overview })
    expect(memoryReducer(loaded, { type: "loading" })).toBe(loaded)
    expect(memoryReducer(emptyMemory, { type: "failed", error: "x" }).status).toBe("failed")
    expect(forgottenText("Builder", { notebook: true, candidates: 2, promoted: 1 }, true)).toBe("Builder's notes about this group are gone; 2 things it had proposed to remember were dropped; 1 entry came out of its memory.")
    expect(forgottenText("Builder", { notebook: false, candidates: 0, promoted: 0 }, true)).toBe("Builder had no notes about this group; nothing in its memory came from this group.")
    expect(forgottenText("Builder", { notebook: true, candidates: 1, promoted: 0 }, false)).toBe("Builder's notes about this group are gone; 1 thing it had proposed to remember was dropped.")
  })
})
