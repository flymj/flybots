// Group memory (phase G3), the main-process half: the projections of pins and the Dream report (whitelists, bounds, unknown values dropped), the
// pin calls and the memory service over a scripted engine (routing, the owner door, the native confirmation of "forget"), the account hints, the
// validators and the channel lists.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type DreamReport } from "../vendor/voxloom-agent-client/src/index.ts"
import { hintExtraOf, hintKindOf } from "../src/main/account-events.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupMemoryService } from "../src/main/group-memory.ts"
import { GroupsService } from "../src/main/groups.ts"
import { toDreamReportView, toGroupMemoryHead } from "../src/main/project-memory.ts"
import { dreamHeadline, provenanceText, shareableChoiceOf, undecidedCandidates, undecidedSections, type DreamReportView } from "../src/shared/group-memory.ts"
import { ACCOUNT_HINT_KINDS, CHANNELS, CHANNEL_SURFACES, IpcValidationError, parseAccountHint, parsers } from "../src/shared/ipc.ts"
import { FakeBot, FakeGroupsBackend, groupIdOf, OWNER } from "./fakes.ts"

const G = groupIdOf(1)
const G2 = groupIdOf(2)
const A1 = { ownerAccountId: OWNER, agentId: "a1" }
const A2 = { ownerAccountId: OWNER, agentId: "a2" }
const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }

const candidate = (extra: Record<string, unknown> = {}) => ({
  candidateId: "gc_1", text: "Builds use bun, not npm", kind: "project_fact", partition: null, state: "proposed", auto: false, entryId: null,
  provenance: { seqs: 2, days: 2, chains: 2, ownerConfirmed: false, authors: [{ kind: "human", accountId: OWNER, isOwner: true }], runIds: ["run-secret-1"] },
  gates: [{ gate: "policy", by: "code", passed: true }, { gate: "generality", by: "model", passed: true }], ...extra,
})
function report(sections: unknown[] = [{ groupId: G, groupName: "Release crew", groupMemory: "may_be_learnt", promote: "ask", consolidated: 1, held: { count: 2, byReason: { single_occurrence: 2 } }, candidates: [candidate()] }], skipped: unknown[] = []): DreamReport {
  return { night: null, groups: { reportId: "gdr_2026-11-26_x", day: "2026-11-26", createdAt: 1, sections, skipped } } as never
}

function setup(confirm?: (input: { agent: string; group: string }) => Promise<boolean>) {
  const backend = new FakeGroupsBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const groups = new GroupsService({ registry, ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: "g1" }], backoffMs: () => 5 })
  const memory = new GroupMemoryService({ registry, routes: groups, ...(confirm === undefined ? {} : { confirmForget: confirm }) })
  return { backend, groups, memory }
}

describe("projection: pins and the group's policy", () => {
  const view = (extra: Record<string, unknown>) => ({ groupId: G, settings: { memory: "may_be_learnt" }, members: [{ ref: { kind: "human", accountId: OWNER }, displayName: "Mei" }, { ref: { kind: "human", accountId: "acc-other" }, displayName: "Li Wei" }], ...extra }) as never

  test("an engine that says nothing of pins is `supported: false` and keeps the default policy", () => {
    expect(toGroupMemoryHead(view({}), OWNER)).toEqual({ supported: false, policy: "may_be_learnt", pins: [], proposals: [] })
    expect(toGroupMemoryHead(view({ settings: { memory: "stays_here" } }), OWNER).policy).toBe("stays_here")
    expect(toGroupMemoryHead(view({ settings: { memory: "whatever" } }), OWNER).policy).toBe("may_be_learnt")
  })

  test("pins say who confirmed (you, or a person by display name); text, ids and counts are bounded; sources become a count", () => {
    const head = toGroupMemoryHead(view({
      pins: [
        { pinId: "pin-1", text: "Release window is Wednesday", addedSeq: 5, confirmedBy: { kind: "human", accountId: OWNER } },
        { pinId: "pin-2", text: "x".repeat(2_000), addedSeq: 6, confirmedBy: { kind: "human", accountId: "acc-other" } },
        { pinId: "bad id", text: "nope", addedSeq: 7, confirmedBy: { kind: "human", accountId: OWNER } },
        { pinId: "pin-3", text: "   ", addedSeq: 8, confirmedBy: { kind: "human", accountId: OWNER } },
      ],
      pinProposals: [{ pinId: "pin-9", text: "Use bun", proposer: { kind: "agent", ownerAccountId: OWNER, agentId: "a1" }, sources: [3, 4, 5], proposedSeq: 9 }, { pinId: "pin-8", text: "no proposer", proposer: { kind: "human" }, sources: [], proposedSeq: 1 }],
    }), [OWNER])
    expect(head.supported).toBe(true)
    expect(head.pins.map((pin) => pin.pinId)).toEqual(["pin-1", "pin-2"])
    expect(head.pins[0]!.confirmedBy).toEqual({ kind: "you" })
    expect(head.pins[1]!.confirmedBy).toEqual({ kind: "person", name: "Li Wei" })
    expect(head.pins[1]!.text.length).toBe(1_000)
    expect(head.proposals).toEqual([{ pinId: "pin-9", text: "Use bun", proposer: A1, sources: 3, proposedSeq: 9 }])
    // No account id of another person crosses.
    expect(JSON.stringify(head)).not.toContain("acc-other")
  })

  test("pins are bounded at 100 and proposals at 20", () => {
    const pins = Array.from({ length: 150 }, (_, i) => ({ pinId: `pin-${i}`, text: `t${i}`, addedSeq: i, confirmedBy: { kind: "human", accountId: OWNER } }))
    const proposals = Array.from({ length: 40 }, (_, i) => ({ pinId: `pp-${i}`, text: `t${i}`, proposer: { kind: "agent", ownerAccountId: OWNER, agentId: "a1" }, sources: [1], proposedSeq: i }))
    const head = toGroupMemoryHead(view({ pins, pinProposals: proposals }), OWNER)
    expect([head.pins.length, head.proposals.length]).toEqual([100, 20])
  })
})

describe("projection: the Dream report", () => {
  const A = { ownerAccountId: OWNER, agentId: "a1" }

  test("candidates carry text, kind, state, gates and provenance as counts and names: no account id, no run id, no seq list", () => {
    const view = toDreamReportView(report(), A)!
    expect(view).toMatchObject({ reportId: "gdr_2026-11-26_x", day: "2026-11-26", agent: A })
    const c = view.sections[0]!.candidates[0]!
    expect(c).toMatchObject({ candidateId: "gc_1", text: "Builds use bun, not npm", kind: "project_fact", state: "proposed", people: false, auto: false, entryId: null })
    expect(c.provenance).toEqual({ seqs: 2, days: 2, chains: 2, ownerConfirmed: false, authors: [{ kind: "you", name: "You" }] })
    expect(c.gates).toEqual([{ gate: "policy", by: "code", passed: true }, { gate: "generality", by: "model", passed: true }])
    expect(JSON.stringify(view.sections)).not.toMatch(new RegExp(`${OWNER}|run-secret|accountId|runIds`, "u"))
  })

  test("other authors are named by the group's members, else \"Someone\" / \"An Agent\"", () => {
    const raw = report([{ groupId: G, groupName: "Crew", groupMemory: "may_be_learnt", promote: "ask", consolidated: 0, held: { count: 0, byReason: {} }, candidates: [candidate({ provenance: { seqs: 1, days: 1, chains: 1, ownerConfirmed: true, authors: [{ kind: "human", accountId: "acc-li", isOwner: false }, { kind: "human", accountId: "acc-ghost", isOwner: false }, { kind: "agent", ownerAccountId: OWNER, agentId: "a2" }, { kind: "agent", ownerAccountId: OWNER, agentId: "zz" }] } })] }])
    const names = { human: (id: string) => (id === "acc-li" ? "Li Wei" : null), agent: (a: { agentId: string }) => (a.agentId === "a2" ? "Reviewer" : null) }
    const authors = toDreamReportView(raw, A, () => names)!.sections[0]!.candidates[0]!.provenance.authors
    expect(authors).toEqual([{ kind: "person", name: "Li Wei" }, { kind: "person", name: "Someone" }, { kind: "agent", name: "Reviewer" }, { kind: "agent", name: "An Agent" }])
    expect(JSON.stringify(authors)).not.toContain("acc-")
  })

  test("a kind, state, gate or skipped reason this app does not know is dropped; room_logistics is never drawn; text is bounded", () => {
    const view = toDreamReportView(report([{
      groupId: G, groupName: "Crew", groupMemory: "may_be_learnt", promote: "ask", consolidated: 0, held: { count: 3, byReason: {} },
      candidates: [candidate({ candidateId: "gc_ok", text: "y".repeat(3_000), gates: [{ gate: "policy", by: "code", passed: true }, { gate: "mystery", by: "code", passed: true }, { gate: "generality", by: "robot", passed: true }] }),
        candidate({ candidateId: "gc_k", kind: "room_logistics" }), candidate({ candidateId: "gc_n", kind: "new_kind" }), candidate({ candidateId: "gc_s", state: "held" }), candidate({ candidateId: "gc_s2", state: "weird" }), candidate({ candidateId: "bad id" }), candidate({ candidateId: "gc_e", text: " " })],
    }, { groupId: "not-a-group", groupName: "x", candidates: [] }], [{ groupId: G2, groupName: "Old", reason: "no_new_notes" }, { groupId: G2, groupName: null, reason: "mystery" }, { groupId: "bad", groupName: "z", reason: "budget" }]), A)!
    expect(view.sections).toHaveLength(1)
    expect(view.sections[0]!.held).toBe(3)
    expect(view.sections[0]!.candidates.map((c) => c.candidateId)).toEqual(["gc_ok"])
    expect(view.sections[0]!.candidates[0]!.text.length).toBe(1_000)
    expect(view.sections[0]!.candidates[0]!.gates).toEqual([{ gate: "policy", by: "code", passed: true }])
    expect(view.skipped).toEqual([{ groupId: G2, groupName: "Old", reason: "no_new_notes" }])
  })

  test("no report with group sections is null; sections, candidates and skipped are bounded; person_at_work is the people partition", () => {
    expect(toDreamReportView({ night: null, groups: null } as never, A)).toBeNull()
    expect(toDreamReportView({ night: null } as never, A)).toBeNull()
    expect(toDreamReportView({ groups: { reportId: "bad id", sections: [] } } as never, A)).toBeNull()
    const many = Array.from({ length: 30 }, (_, i) => ({ groupId: groupIdOf(i + 1), groupName: `G${i}`, groupMemory: "may_be_learnt", promote: "ask", consolidated: 0, held: { count: 0, byReason: {} }, candidates: Array.from({ length: 80 }, (_, j) => candidate({ candidateId: `gc_${i}_${j}` })) }))
    const view = toDreamReportView(report(many, Array.from({ length: 50 }, (_, i) => ({ groupId: groupIdOf(i + 1), groupName: "n", reason: "budget" }))), A)!
    expect(view.sections).toHaveLength(10)
    expect(view.sections[0]!.candidates).toHaveLength(50)
    expect(view.skipped).toHaveLength(20)
    const people = toDreamReportView(report([{ groupId: G, groupName: "C", groupMemory: "stays_here", promote: "never", consolidated: 0, held: { count: 0, byReason: {} }, candidates: [candidate({ kind: "person_at_work", partition: "people" })] }]), A)!
    expect(people.sections[0]).toMatchObject({ memory: "stays_here", promote: "never" })
    expect(people.sections[0]!.candidates[0]!.people).toBe(true)
  })
})

describe("words and selectors of the Dream card", () => {
  const view = (sections: Array<{ memory?: "may_be_learnt" | "stays_here"; promote?: "ask" | "auto" | "never"; states: string[] }>): DreamReportView => ({
    reportId: "r", day: "2026-11-26", agent: A1, skipped: [],
    sections: sections.map((s, i) => ({ groupId: groupIdOf(i + 1), groupName: `Group ${i + 1}`, memory: s.memory ?? "may_be_learnt", promote: s.promote ?? "ask", consolidated: 0, held: 0, candidates: s.states.map((state, j) => ({ candidateId: `c${i}${j}`, text: "t", kind: "skill" as const, people: false, state: state as never, auto: false, entryId: null, provenance: { seqs: 1, days: 1, chains: 1, ownerConfirmed: false, authors: [] }, gates: [] })) })),
  })

  test("only proposed candidates of a group that may be learnt and is not set to never are undecided", () => {
    const r = view([{ states: ["proposed", "probation", "proposed"] }, { memory: "stays_here", states: ["proposed"] }, { promote: "never", states: ["proposed"] }, { states: ["confirmed", "rejected"] }])
    expect(undecidedCandidates(r).map((item) => item.candidate.candidateId)).toEqual(["c00", "c02"])
    expect(undecidedSections(r).map((s) => s.groupName)).toEqual(["Group 1"])
    expect(undecidedCandidates(null)).toEqual([])
  })

  test("headline, provenance and shareable values in words", () => {
    expect(dreamHeadline("Release crew", "Builder", 3)).toBe("From Release crew Builder would like to remember 3 things")
    expect(dreamHeadline("Release crew", "Builder", 1)).toBe("From Release crew Builder would like to remember 1 thing")
    const p = (days: number, chains: number, authors: Array<{ kind: "you" | "person" | "agent"; name: string }>, ownerConfirmed = false) => provenanceText({ seqs: 2, days, chains, ownerConfirmed, authors })
    expect(p(2, 2, [{ kind: "you", name: "You" }])).toBe("You said this on 2 days.")
    expect(p(1, 2, [{ kind: "you", name: "You" }, { kind: "agent", name: "Reviewer" }])).toBe("You and Reviewer said this in 2 separate conversations.")
    expect(p(1, 1, [{ kind: "person", name: "Li Wei" }], true)).toBe("Li Wei said this once; you confirmed it.")
    expect(p(1, 1, [])).toBe("This was noted once.")
    expect(shareableChoiceOf(null)).toBeNull()
    expect(shareableChoiceOf("groups")).toBe("groups")
    expect(shareableChoiceOf(`group:${G}`)).toEqual({ groupId: G })
    expect(shareableChoiceOf("group:short")).toBeUndefined()
  })
})

describe("pins through the groups service (routed to the group's home)", () => {
  test("a proposal shows in the detail with its proposer; confirming puts it in the pins, rejecting drops it; removing takes a pin off", async () => {
    const { backend, groups } = setup()
    await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    const pinId = backend.proposePin(G, "a1", "Release window is Wednesday", [2, 3])
    let detail = await groups.get("voxloom", G)
    expect(detail.memory).toMatchObject({ supported: true, policy: "may_be_learnt", pins: [], proposals: [{ pinId, text: "Release window is Wednesday", proposer: A1, sources: 2 }] })
    detail = await groups.pinDecide("voxloom", G, pinId, "confirm")
    expect(detail.memory.proposals).toEqual([])
    expect(detail.memory.pins).toEqual([expect.objectContaining({ pinId, text: "Release window is Wednesday", confirmedBy: { kind: "you" } })])
    const second = backend.proposePin(G, "a2", "Use bun")
    detail = await groups.pinDecide("voxloom", G, second, "reject")
    expect(detail.memory.pins).toHaveLength(1)
    expect(detail.memory.proposals).toEqual([])
    detail = await groups.pinRemove("voxloom", G, pinId)
    expect(detail.memory.pins).toEqual([])
  })

  test("a proposal that is gone, and an engine without group memory, are refused in words", async () => {
    const { backend, groups } = setup()
    await groups.create("voxloom", { name: "Crew", agents: [A1] })
    await expect(groups.pinDecide("voxloom", G, "pin-nope", "confirm")).rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("not there any more") })
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groupMemory: false } }
    await expect(groups.pinDecide("voxloom", G, "pin-1", "confirm")).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("voxloom update") })
  })
})

describe("the memory service over a scripted engine", () => {
  async function withGroup(confirm?: (input: { agent: string; group: string }) => Promise<boolean>) {
    const s = setup(confirm)
    await s.groups.create("voxloom", { name: "Release crew", agents: [A1, A2] })
    return s
  }

  test("overview: the group's policy and one row per YOUR Agent with its settings; a policy change goes to the home", async () => {
    const { backend, memory } = await withGroup()
    expect(await memory.overview("voxloom", G)).toMatchObject({ policy: "may_be_learnt", supported: true, agents: [{ agent: A1, name: "Builder", promote: "ask", onLeave: "archive_30d", supported: true }, { agent: A2, name: "Reviewer" }] })
    const changed = await memory.setPolicy("voxloom", G, "stays_here")
    expect(changed.policy).toBe("stays_here")
    expect(backend.groupMemory.get(G)).toBe("stays_here")
  })

  test("an Agent's settings are set on the engine it lives on; an Agent that is not a member or not yours is refused in words", async () => {
    const { backend, memory } = await withGroup()
    const after = await memory.setAgent("voxloom", G, A1, { promote: "never", onLeave: "purge" })
    expect(after.agents.find((a) => a.agent.agentId === "a1")).toMatchObject({ promote: "never", onLeave: "purge" })
    expect(backend.memorySettings.get(`a1/${G}`)).toMatchObject({ promote: "never", onLeave: "purge" })
    await expect(memory.setAgent("voxloom", G, { ownerAccountId: OWNER, agentId: "ghost" }, { promote: "ask" })).rejects.toMatchObject({ code: "invalid_request" })
    await expect(memory.setAgent("voxloom", G, { ownerAccountId: "someone-else", agentId: "a1" }, { promote: "ask" })).rejects.toMatchObject({ code: "not_granted", message: expect.stringContaining("not yours") })
  })

  test("an engine without group memory: the overview says so and nothing is asked", async () => {
    const { backend, memory } = await withGroup()
    const raw = backend.getGroup
    backend.getGroup = async (id: string) => { const { pins: _p, pinProposals: _q, ...rest } = await raw.call(backend, id); return rest as never }
    expect(await memory.overview("voxloom", G)).toEqual({ policy: "may_be_learnt", supported: false, agents: [] })
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groupMemory: false } }
    await expect(memory.dreamReport("voxloom", A1)).rejects.toMatchObject({ code: "unsupported" })
    await expect(memory.setShareable("voxloom", A1, "entry-1", "groups")).rejects.toMatchObject({ code: "unsupported" })
  })

  test("forget: without alsoPromoted nothing native is asked; with it the native confirmation is required and its refusal removes nothing", async () => {
    const asked: Array<{ agent: string; group: string }> = []
    let answer = false
    const { backend, memory } = await withGroup(async (input) => { asked.push(input); return answer })
    expect(await memory.forget("voxloom", G, A1, false)).toEqual({ notebook: true, candidates: 2, promoted: 0 })
    expect(asked).toEqual([])
    await expect(memory.forget("voxloom", G, A1, true)).rejects.toMatchObject({ code: "not_granted", message: "Nothing was removed: it was not confirmed." })
    expect(asked).toEqual([{ agent: "Builder", group: "Release crew" }])
    expect(backend.forgotten).toEqual([{ agentId: "a1", groupId: G, alsoPromoted: false }])
    answer = true
    expect(await memory.forget("voxloom", G, A1, true)).toEqual({ notebook: true, candidates: 2, promoted: 1 })
    expect(backend.forgotten.at(-1)).toEqual({ agentId: "a1", groupId: G, alsoPromoted: true })
  })

  test("forget with alsoPromoted and no desktop hook is refused (the page cannot skip the confirmation)", async () => {
    const { backend, memory } = await withGroup()
    await expect(memory.forget("voxloom", G, A1, true)).rejects.toMatchObject({ code: "not_granted" })
    expect(backend.forgotten).toEqual([])
    await expect(memory.forget("voxloom", G, { ownerAccountId: "someone-else", agentId: "a1" }, false)).rejects.toMatchObject({ code: "not_granted" })
  })

  test("the Dream report is read through the Agent's engine; decisions come back in words with the report as it is now (probation, then confirmed)", async () => {
    const { backend, memory } = await withGroup()
    expect(await memory.dreamReport("voxloom", A1)).toBeNull()
    backend.dream = report()
    const read = (await memory.dreamReport("voxloom", A1))!
    expect(read.sections[0]!.candidates[0]).toMatchObject({ state: "proposed" })
    const first = await memory.dreamDecide("voxloom", A1, { reportId: read.reportId, decisions: [{ candidateId: "gc_1", decision: "approve" }] })
    expect(first.results).toEqual([{ candidateId: "gc_1", decision: "approve", ok: true, state: "probation" }])
    expect(first.report!.sections[0]!.candidates[0]).toMatchObject({ state: "probation", entryId: "entry-gc_1" })
    const second = await memory.dreamDecide("voxloom", A1, { reportId: read.reportId, decisions: [{ candidateId: "gc_1", decision: "approve" }] })
    expect(second.report!.sections[0]!.candidates[0]!.state).toBe("confirmed")
    const third = await memory.dreamDecide("voxloom", A1, { reportId: read.reportId, decisions: [{ candidateId: "gc_1", decision: "reject" }] })
    expect(third.results[0]).toMatchObject({ ok: false, error: expect.stringContaining("decided already") })
  })

  test("\"Not from this group again\" sends the group policy; the report then has nothing to decide", async () => {
    const { backend, memory } = await withGroup()
    backend.dream = report()
    const done = await memory.dreamDecide("voxloom", A1, { reportId: "gdr_2026-11-26_x", decisions: [], groupPolicy: "never", groupId: G })
    expect(backend.dreamDecisions.at(-1)).toMatchObject({ groupPolicy: "never", groupId: G })
    expect(done.report!.sections[0]).toMatchObject({ promote: "never" })
    expect(undecidedCandidates(done.report)).toEqual([])
  })

  test("shareable is set on the Agent's engine and answered as it is stored", async () => {
    const { backend, memory } = await withGroup()
    expect(await memory.setShareable("voxloom", A1, "entry-1", `group:${G}`)).toEqual({ entryId: "entry-1", shareable: `group:${G}` })
    expect(await memory.setShareable("voxloom", A1, "entry-1", null)).toEqual({ entryId: "entry-1", shareable: null })
    expect(backend.shared).toEqual([{ agentId: "a1", candidateId: "entry-1", shareable: `group:${G}` }, { agentId: "a1", candidateId: "entry-1", shareable: null }])
    await expect(memory.setShareable("voxloom", { ownerAccountId: "someone-else", agentId: "a1" }, "entry-1", "groups")).rejects.toMatchObject({ code: "not_granted" })
    backend.setMemoryShareable = async () => { throw new AgentApiError("invalid_state", "A sensitive entry cannot be shared with a group.", 409) }
    await expect(memory.setShareable("voxloom", A1, "entry-1", "groups")).rejects.toMatchObject({ code: "invalid_state" })
  })
})

describe("account hints for pins and the Dream", () => {
  test("pin.changed and dream.report become `pins` (with the group) and `dream` (with the Agent); a frame without its subject says nothing", () => {
    expect(hintKindOf({ type: "pin.changed", seq: 1, groupId: G } as never)).toBe("pins")
    expect(hintKindOf({ type: "dream.report", seq: 1 } as never)).toBe("dream")
    expect(hintExtraOf("pins", { type: "pin.changed", seq: 1, groupId: G } as never)).toEqual({ groupId: G })
    expect(hintExtraOf("pins", { type: "pin.changed", seq: 1, groupId: "bad" } as never)).toBeNull()
    expect(hintExtraOf("dream", { type: "dream.report", seq: 1, ownerAccountId: OWNER, agentId: "a1", reportId: "r" } as never)).toEqual({ agent: A1 })
    expect(hintExtraOf("dream", { type: "dream.report", seq: 1, ownerAccountId: OWNER } as never)).toBeNull()
  })

  test("parseAccountHint takes the subject of a pins or dream hint and nothing else", () => {
    expect(ACCOUNT_HINT_KINDS).toEqual(expect.arrayContaining(["pins", "dream"]))
    expect(parseAccountHint({ botId: "voxloom", kind: "pins", groupId: G })).toEqual({ botId: "voxloom", kind: "pins", groupId: G })
    expect(parseAccountHint({ botId: "voxloom", kind: "pins" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "pins", groupId: "bad" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "pins", groupId: G, seq: 1 })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "dream", agent: A1 })).toEqual({ botId: "voxloom", kind: "dream", agent: A1 })
    expect(parseAccountHint({ botId: "voxloom", kind: "dream" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "dream", agent: { ...A1, reportId: "r" } })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "dream", agent: { ownerAccountId: "a b", agentId: "x" } })).toBeNull()
  })
})

describe("validators and channel lists", () => {
  const base = { botId: "voxloom", groupId: G }
  test("every group memory channel is the chat window's alone", () => {
    for (const channel of [CHANNELS.groupsPinsDecide, CHANNELS.groupsPinsRemove, CHANNELS.groupsMemoryGet, CHANNELS.groupsMemorySet, CHANNELS.groupsMemoryForget, CHANNELS.dreamReportGet, CHANNELS.dreamReportDecide, CHANNELS.memoryShareableSet]) {
      expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
      expect(parsers[channel]).toBeDefined()
    }
  })

  test("pins: a decision is confirm or reject, ids are one token, nothing else is taken", () => {
    const ok = { ...base, pinId: "pin-1", decision: "confirm" as const }
    expect(parsers[CHANNELS.groupsPinsDecide](ok)).toEqual(ok)
    reject(CHANNELS.groupsPinsDecide, { ...ok, decision: "approve" })
    reject(CHANNELS.groupsPinsDecide, { ...ok, pinId: "has space" })
    reject(CHANNELS.groupsPinsDecide, { ...ok, extra: 1 })
    reject(CHANNELS.groupsPinsDecide, { ...ok, groupId: "short" })
    expect(parsers[CHANNELS.groupsPinsRemove]({ ...base, pinId: "pin-1" })).toEqual({ ...base, pinId: "pin-1" })
    reject(CHANNELS.groupsPinsRemove, { ...base })
  })

  test("memory.set takes the policy or an Agent's settings, never both and never nothing", () => {
    expect(parsers[CHANNELS.groupsMemorySet]({ ...base, policy: "stays_here" })).toEqual({ ...base, policy: "stays_here" })
    expect(parsers[CHANNELS.groupsMemorySet]({ ...base, agent: A1, promote: "auto" })).toEqual({ ...base, agent: A1, promote: "auto" })
    expect(parsers[CHANNELS.groupsMemorySet]({ ...base, agent: A1, onLeave: "purge", promote: "never" })).toEqual({ ...base, agent: A1, onLeave: "purge", promote: "never" })
    reject(CHANNELS.groupsMemorySet, { ...base })
    reject(CHANNELS.groupsMemorySet, { ...base, agent: A1 })
    reject(CHANNELS.groupsMemorySet, { ...base, policy: "stays_here", agent: A1, promote: "ask" })
    reject(CHANNELS.groupsMemorySet, { ...base, policy: "forever" })
    reject(CHANNELS.groupsMemorySet, { ...base, agent: A1, promote: "sometimes" })
    reject(CHANNELS.groupsMemorySet, { ...base, agent: A1, onLeave: "keep" })
    reject(CHANNELS.groupsMemorySet, { ...base, agent: { ownerAccountId: "a b", agentId: "x" }, promote: "ask" })
  })

  test("forget needs an explicit boolean", () => {
    expect(parsers[CHANNELS.groupsMemoryForget]({ ...base, agent: A1, alsoPromoted: true })).toEqual({ ...base, agent: A1, alsoPromoted: true })
    reject(CHANNELS.groupsMemoryForget, { ...base, agent: A1 })
    reject(CHANNELS.groupsMemoryForget, { ...base, agent: A1, alsoPromoted: "yes" })
  })

  test("dream decisions: known words, one decision per candidate, at most 100, groupPolicy only `never` and with its group", () => {
    const ok = { botId: "voxloom", agent: A1, reportId: "gdr_2026-11-26_x", decisions: [{ candidateId: "gc_1", decision: "approve" as const }, { candidateId: "gc_2", decision: "reject" as const }] }
    expect(parsers[CHANNELS.dreamReportDecide](ok)).toEqual(ok)
    expect(parsers[CHANNELS.dreamReportDecide]({ ...ok, decisions: [], groupPolicy: "never", groupId: G })).toEqual({ ...ok, decisions: [], groupPolicy: "never", groupId: G })
    reject(CHANNELS.dreamReportDecide, { ...ok, decisions: [{ candidateId: "gc_1", decision: "maybe" }] })
    reject(CHANNELS.dreamReportDecide, { ...ok, decisions: [{ candidateId: "gc_1", decision: "approve" }, { candidateId: "gc_1", decision: "reject" }] })
    reject(CHANNELS.dreamReportDecide, { ...ok, decisions: Array.from({ length: 101 }, (_, i) => ({ candidateId: `gc_${i}`, decision: "approve" })) })
    reject(CHANNELS.dreamReportDecide, { ...ok, decisions: [] })
    reject(CHANNELS.dreamReportDecide, { ...ok, groupPolicy: "always", groupId: G })
    reject(CHANNELS.dreamReportDecide, { ...ok, groupPolicy: "never" })
    reject(CHANNELS.dreamReportDecide, { ...ok, groupId: G })
    reject(CHANNELS.dreamReportDecide, { ...ok, reportId: "has space" })
    reject(CHANNELS.dreamReportGet, { botId: "voxloom" })
    expect(parsers[CHANNELS.dreamReportGet]({ botId: "voxloom", agent: A1 })).toEqual({ botId: "voxloom", agent: A1 })
  })

  test("shareable is null, \"groups\" or \"group:<id>\" and nothing else", () => {
    const ok = { botId: "voxloom", agent: A1, entryId: "entry-1" }
    for (const shareable of [null, "groups", `group:${G}`]) expect(parsers[CHANNELS.memoryShareableSet]({ ...ok, shareable })).toEqual({ ...ok, shareable })
    for (const shareable of ["all", "group:short", "group:", undefined, 1, "Groups"]) reject(CHANNELS.memoryShareableSet, { ...ok, shareable })
    reject(CHANNELS.memoryShareableSet, { ...ok, shareable: null, entryId: "a b" })
  })
})
