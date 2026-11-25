// Waiting group turns (SDK 1.4.18): the projection (the run id stays in main), the group-scoped calls over a scripted engine, the
// validators and channel lists, the timeline fold, and the words.
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupsService } from "../src/main/groups.ts"
import { toGroupDetailView, toGroupEventView, toGroupWaitingView } from "../src/main/project.ts"
import { NO_LONGER_WAITING, WAIT_CHOICES, WAIT_SECONDS, turnDetailText, turnOutcomeText, waitWords, waitingText, type GroupEventView } from "../src/shared/groups.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { activityOf, emptyTimeline, timelineReducer, type GroupTimeline, type TimelineAction } from "../src/renderer/state/groups.ts"
import { dockRows, waitReducer, type WaitEntries } from "../src/renderer/state/group-waiting.ts"
import { FakeBot, FakeGroupsBackend, groupIdOf, OWNER, runView } from "./fakes.ts"
const AT = { botId: "voxloom", place: { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false } } as const

const G = groupIdOf(1)
const A1 = { ownerAccountId: OWNER, agentId: "a1" }
const A2 = { ownerAccountId: OWNER, agentId: "a2" }
const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }

function setup() {
  const backend = new FakeGroupsBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const groups = new GroupsService({ registry, ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: "g1" }], backoffMs: () => 5 })
  return { backend, groups }
}
const approvalRun = (extra: Record<string, unknown> = {}): { approvals: never[] } => ({
  approvals: [{ approvalId: "ap-1", state: "pending", targetSummary: "Run `rm -rf build`", effectSummary: "Deletes the build folder", standingEligible: true, standingScope: { ownerAccountId: OWNER, agentId: "a1", toolClass: "shell", label: "Shell" }, ...extra }],
}) as { approvals: never[] }

async function parked(kind: "approval" | "input" = "approval", run: Record<string, unknown> = kind === "approval" ? approvalRun() : { question: "Which branch?" }) {
  const s = setup()
  const group = await s.groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
  expect(group.groupId).toBe(G)
  await s.groups.post("voxloom", G, { eventId: "evt-00000001", text: "go @Builder", mentions: [A1] })
  const wait = s.backend.parkTurn(G, "a1", kind, run as never)
  return { ...s, wait }
}

describe("projection: the log, the group view and one waiting run", () => {
  test("turn.waiting is an event of its own; a bad Agent, grant or kind is `other` and keeps its place", () => {
    const ev = (body: unknown) => ({ groupId: G, seq: 7, eventId: "evt-7", author: { kind: "system" }, at: 1, type: "turn.waiting", body }) as never
    expect(toGroupEventView(ev({ agent: A1, chainId: "c", grantSeq: 3, kind: "approval" }), OWNER)).toMatchObject({ type: "turn.waiting", agent: A1, grantSeq: 3, kind: "approval", seq: 7 })
    expect(toGroupEventView(ev({ agent: A1, chainId: "c", grantSeq: 3, kind: "input" }), OWNER)).toMatchObject({ kind: "input" })
    for (const body of [{ agent: A1, grantSeq: 3, kind: "other" }, { agent: A1, grantSeq: 0, kind: "input" }, { agent: { ownerAccountId: "bad id", agentId: "a" }, grantSeq: 3, kind: "input" }]) expect(toGroupEventView(ev(body), OWNER)).toMatchObject({ type: "other", seq: 7 })
  })

  test("turn.ended carries the engine's detail as one bounded line", () => {
    const end = (detail: unknown) => toGroupEventView({ groupId: G, seq: 8, eventId: "evt-8", author: { kind: "system" }, at: 1, type: "turn.ended", body: { agent: A1, outcome: "failed", chainId: "c", grantSeq: 3, triggerSeq: 2, reason: "qca_failed", detail } } as never, OWNER) as Extract<GroupEventView, { type: "turn.ended" }>
    expect(end("It failed.\n\u0007Open the chat").detail).toBe("It failed. Open the chat")
    expect(Array.from(end("é".repeat(900)).detail!).length).toBe(300)
    expect(end(42).detail).toBeUndefined()
    expect(end("   ").detail).toBeUndefined()
    expect(turnDetailText(undefined)).toBeNull()
  })

  test("the detail has the waiting list without any run id, and the engine's wait seconds (default and bounds)", async () => {
    const { groups, wait } = await parked()
    const detail = await groups.get("voxloom", G)
    expect(detail.waiting).toHaveLength(1)
    expect(detail.waiting[0]).toMatchObject({ agent: A1, kind: "approval", sinceSeq: wait.seq })
    expect(JSON.stringify(detail)).not.toContain(wait.runId)
    expect(detail.waitSeconds).toBe(1800)
    const raw = (seconds: unknown) => toGroupDetailView({ groupId: G, name: "x", routing: { policy: "mention_only" }, memberCount: 0, agentCount: 0, headSeq: 1, createdAt: 1, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0, settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 }, waiting: { ownerTimeoutSeconds: seconds } }, members: [], activeTurns: [] } as never, OWNER, AT)!.waitSeconds
    expect([raw(300), raw(59), raw(86_401), raw("x"), raw(undefined)]).toEqual([300, WAIT_SECONDS.default, WAIT_SECONDS.default, WAIT_SECONDS.default, WAIT_SECONDS.default])
    // An engine older than SDK 1.4.18 has no waiting list at all.
    expect(toGroupDetailView({ groupId: G, name: "x", routing: { policy: "mention_only" }, memberCount: 0, agentCount: 0, headSeq: 1, createdAt: 1, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0, settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 } }, members: [], activeTurns: [] } as never, OWNER, AT)!.waiting).toEqual([])
  })

  test("toGroupWaitingView: approvals as for a run; no run id, no standing offer, no placement, no Changes", () => {
    const run = runView({ taskId: "run-secret", status: "waiting_for_approval", revision: 5, approvals: approvalRun().approvals, selfApprovals: [{ approvalId: "ap-2", state: "pending", kind: "agent_create", revision: 2, targetSummary: "Create Agent", placement: "laptop", items: [] }] as never, question: null })
    const view = toGroupWaitingView(run, { agent: A1, grantSeq: 4, kind: "approval" }, { hostApprovals: true, placementOf: () => ({ kind: "machine", machine: "x" } as never) })
    expect(JSON.stringify(view)).not.toContain("run-secret")
    expect(view).toMatchObject({ agent: A1, grantSeq: 4, kind: "approval", revision: 5, status: "waiting_for_approval", question: null })
    expect(view.approvals.map((a) => a.approvalId)).toEqual(["ap-1", "ap-2"])
    for (const item of view.approvals) { expect(item).not.toHaveProperty("standingEligible"); expect(item).not.toHaveProperty("standingScope"); expect(item).not.toHaveProperty("placement") }
    expect(view.approvals[1]).toMatchObject({ revision: 2 })
    expect(Object.keys(view).sort()).toEqual(["agent", "approvals", "grantSeq", "kind", "question", "revision", "status"])
  })
})

describe("main: reading and deciding a waiting turn", () => {
  test("get answers the run's approvals; the run id is the engine's, never in the answer", async () => {
    const { groups, wait } = await parked()
    const detail = await groups.get("voxloom", G)
    const view = await groups.waitingGet("voxloom", G, A1, detail.waiting[0]!.grantSeq)
    expect(view).toMatchObject({ kind: "approval", revision: 3, approvals: [{ approvalId: "ap-1", target: "Run `rm -rf build`" }] })
    expect(JSON.stringify(view)).not.toContain(wait.runId)
    expect(view.approvals[0]).not.toHaveProperty("standingScope")
  })

  test("decide goes through the engine's approve with the revision the page saw; the answer has nothing left to decide", async () => {
    const { groups, backend, wait } = await parked()
    const grantSeq = (await groups.get("voxloom", G)).waiting[0]!.grantSeq
    const view = await groups.waitingDecide("voxloom", G, A1, grantSeq, { approvalId: "ap-1", expectedRevision: 3, decision: "approve" })
    expect(backend.decided).toEqual([{ runId: wait.runId, approvalId: "ap-1", expectedRevision: 3, decision: "approve" }])
    expect(view.approvals).toEqual([])
    expect(view.status).toBe("running")
    // The turn is not waiting any more: another decision is refused in words, before the engine's approve is called again.
    await expect(groups.waitingDecide("voxloom", G, A1, grantSeq, { approvalId: "ap-1", expectedRevision: 4, decision: "reject" })).rejects.toMatchObject({ code: "not_found", message: NO_LONGER_WAITING })
    expect(backend.decided).toHaveLength(1)
  })

  test("a question is answered through reply; an approval cannot be replied to and a question cannot be approved", async () => {
    const q = await parked("input")
    const grantSeq = (await q.groups.get("voxloom", G)).waiting[0]!.grantSeq
    expect(await q.groups.waitingGet("voxloom", G, A1, grantSeq)).toMatchObject({ kind: "input", question: "Which branch?", approvals: [] })
    await expect(q.groups.waitingDecide("voxloom", G, A1, grantSeq, { approvalId: "x", expectedRevision: 3, decision: "approve" })).rejects.toMatchObject({ code: "invalid_request" })
    await q.groups.waitingReply("voxloom", G, A1, grantSeq, { expectedRevision: 3, message: "main" })
    expect(q.backend.replied).toEqual([{ runId: q.wait.runId, expectedRevision: 3, message: "main" }])
    const a = await parked("approval")
    await expect(a.groups.waitingReply("voxloom", G, A1, (await a.groups.get("voxloom", G)).waiting[0]!.grantSeq, { expectedRevision: 3, message: "yes" })).rejects.toMatchObject({ code: "invalid_request" })
    expect(a.backend.replied).toEqual([])
  })

  test("the wait is looked up by agent and grant in the group's own list: another Agent, another grant or another group never reaches a run", async () => {
    const { groups, backend } = await parked()
    const grantSeq = (await groups.get("voxloom", G)).waiting[0]!.grantSeq
    for (const [agent, grant] of [[A2, grantSeq], [A1, grantSeq + 1], [{ ownerAccountId: "someone", agentId: "a1" }, grantSeq]] as const) {
      await expect(groups.waitingGet("voxloom", G, agent, grant)).rejects.toMatchObject({ code: "not_found" })
      await expect(groups.waitingDecide("voxloom", G, agent, grant, { approvalId: "ap-1", expectedRevision: 3, decision: "approve" })).rejects.toMatchObject({ code: "not_found" })
    }
    await expect(groups.waitingGet("voxloom", groupIdOf(9), A1, grantSeq)).rejects.toMatchObject({ code: "not_found" })
    expect(backend.decided).toEqual([])
  })

  test("an engine's refusal (a changed revision) reaches the caller with its code", async () => {
    const { groups, backend } = await parked()
    backend.failures.approve = [new AgentApiError("conflict", "The approval changed.", 409)]
    const grantSeq = (await groups.get("voxloom", G)).waiting[0]!.grantSeq
    await expect(groups.waitingDecide("voxloom", G, A1, grantSeq, { approvalId: "ap-1", expectedRevision: 1, decision: "approve" })).rejects.toMatchObject({ code: "conflict" })
  })

  test("waitSeconds is sent as settings.waiting.ownerTimeoutSeconds and read back", async () => {
    const { groups } = await parked()
    expect((await groups.update("voxloom", G, { waitSeconds: 7_200 })).waitSeconds).toBe(7_200)
    await expect(groups.update("voxloom", G, { waitSeconds: 10 })).rejects.toMatchObject({ code: "invalid_request" })
  })
})

describe("validators and channel lists", () => {
  test("the three channels are served to the chat window only", () => {
    for (const channel of [CHANNELS.groupsWaitingGet, CHANNELS.groupsWaitingDecide, CHANNELS.groupsWaitingReply]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  })
  test("they name the wait by group, Agent and grant: no run id is accepted", () => {
    const ok = { botId: "voxloom", groupId: G, agent: A1, grantSeq: 4 }
    expect(parsers[CHANNELS.groupsWaitingGet](ok)).toEqual(ok)
    reject(CHANNELS.groupsWaitingGet, { ...ok, runId: "run-1" })
    reject(CHANNELS.groupsWaitingGet, { ...ok, grantSeq: 0 })
    reject(CHANNELS.groupsWaitingGet, { ...ok, grantSeq: 1.5 })
    reject(CHANNELS.groupsWaitingGet, { ...ok, groupId: "nope" })
    reject(CHANNELS.groupsWaitingGet, { ...ok, agent: { ownerAccountId: "a" } })
    const decide = { ...ok, approvalId: "ap-1", expectedRevision: 3, decision: "approve" as const }
    expect(parsers[CHANNELS.groupsWaitingDecide](decide)).toEqual(decide)
    expect(parsers[CHANNELS.groupsWaitingDecide]({ ...decide, decision: "reject" })).toMatchObject({ decision: "reject" })
    reject(CHANNELS.groupsWaitingDecide, { ...decide, decision: "approve_always" })
    reject(CHANNELS.groupsWaitingDecide, { ...decide, where: "there" })
    reject(CHANNELS.groupsWaitingDecide, { ...decide, expectedRevision: -1 })
    reject(CHANNELS.groupsWaitingDecide, { ...decide, approvalId: "" })
    const reply = { ...ok, expectedRevision: 3, message: "main" }
    expect(parsers[CHANNELS.groupsWaitingReply](reply)).toEqual(reply)
    reject(CHANNELS.groupsWaitingReply, { ...reply, message: "" })
    reject(CHANNELS.groupsWaitingReply, { ...reply, message: "x".repeat(4_001) })
  })
  test("groups.update takes waitSeconds within the engine's bounds, alone or with a name", () => {
    const base = { botId: "voxloom", groupId: G }
    expect(parsers[CHANNELS.groupsUpdate]({ ...base, waitSeconds: 300 })).toMatchObject({ waitSeconds: 300 })
    expect(parsers[CHANNELS.groupsUpdate]({ ...base, name: "x", waitSeconds: 86_400 })).toMatchObject({ waitSeconds: 86_400 })
    for (const bad of [59, 86_401, 90.5, "300", null]) reject(CHANNELS.groupsUpdate, { ...base, waitSeconds: bad })
    reject(CHANNELS.groupsUpdate, base)
  })
})

const at = (seq: number) => ({ seq, at: 1_000 + seq, eventId: `evt-${String(seq).padStart(8, "0")}` })
const granted = (seq: number, agent = A1): GroupEventView => ({ ...at(seq), type: "turn.granted", agent, reason: "mention", triggerSeq: 1 })
const waiting = (seq: number, grantSeq: number, kind: "approval" | "input" = "approval", agent = A1): GroupEventView => ({ ...at(seq), type: "turn.waiting", agent, grantSeq, kind })
const ended = (seq: number, grantSeq: number, outcome: "replied" | "failed" | "cancelled" = "failed", reason?: string, detail?: string): GroupEventView => ({ ...at(seq), type: "turn.ended", agent: A1, outcome, grantSeq, triggerSeq: 1, ...(reason === undefined ? {} : { reason }), ...(detail === undefined ? {} : { detail }) })
const apply = (tl: GroupTimeline, ...actions: TimelineAction[]): GroupTimeline => actions.reduce(timelineReducer, tl)

describe("the timeline", () => {
  test("turn.waiting is a line of its own and the Agent is no longer 'thinking'", () => {
    const tl = apply(emptyTimeline, { type: "events", events: [granted(2), waiting(3, 2)] })
    expect(tl.items.map((item) => item.kind)).toEqual(["waiting"])
    expect(tl.waits).toEqual([{ agent: A1, grantSeq: 2, kind: "approval", sinceSeq: 3 }])
    expect(activityOf(tl)).toEqual([])
    expect(waitingText("Builder", "approval")).toBe("Builder is waiting for you")
    expect(waitingText("Builder", "input")).toBe("Builder asked you a question")
    expect(waitingText("Builder", "approval", false)).toBe("Builder waited for your approval")
  })
  test("turn.ended clears the wait; so does the live typing frame of a resumed turn; a replay does not bring one back", () => {
    let tl = apply(emptyTimeline, { type: "events", events: [granted(2), waiting(3, 2)] })
    expect(apply(tl, { type: "events", events: [ended(4, 2, "replied")] }).waits).toEqual([])
    const resumed = apply(tl, { type: "live", frame: { type: "turn.typing", agent: A1, grantSeq: 2 } })
    expect(resumed.waits).toEqual([])
    expect(activityOf(resumed)).toEqual([{ agent: A1, grantSeq: 2, text: "" }])
    tl = apply(tl, { type: "events", events: [ended(4, 2, "failed", "owner_timeout")] })
    expect(apply(tl, { type: "events", events: [waiting(3, 2)] }).waits).toEqual([])
    expect(tl.items.map((item) => item.kind)).toEqual(["waiting", "outcome"])
  })
  test("the group's own waiting list seeds a wait the log did not show, drops one it no longer lists, and keeps one newer than the list", () => {
    const wait = { agent: A1, grantSeq: 2, kind: "approval" as const, sinceSeq: 3 }
    let tl = apply(emptyTimeline, { type: "seed_waits", waits: [wait], headSeq: 5 })
    expect(tl.waits).toEqual([wait])
    expect(apply(tl, { type: "seed_waits", waits: [], headSeq: 5 }).waits).toEqual([])
    expect(apply(tl, { type: "seed_waits", waits: [], headSeq: 2 }).waits).toEqual([wait])
    tl = apply(tl, { type: "events", events: [ended(6, 2)] })
    expect(apply(tl, { type: "seed_waits", waits: [wait], headSeq: 5 }).waits).toEqual([])
  })
  test("an older page never starts a wait", () => {
    expect(apply(emptyTimeline, { type: "history", events: [granted(2), waiting(3, 2)] }).waits).toEqual([])
  })
})

describe("the dock's state", () => {
  const w = { agent: A1, grantSeq: 2, kind: "approval" as const, sinceSeq: 3 }
  const view = (extra: Record<string, unknown> = {}) => ({ agent: A1, grantSeq: 2, kind: "approval" as const, revision: 3, status: "waiting_for_approval", question: null, approvals: [{ approvalId: "ap-1", consoleOnly: false }], ...extra }) as never
  test("loading, ready, sent (nothing left to decide), failed, and pruned with the turn", () => {
    let entries: WaitEntries = {}
    expect(dockRows([w], entries)).toEqual([{ kind: "loading", wait: w }])
    entries = waitReducer(entries, { type: "loading", grantSeq: 2 })
    expect(dockRows([w], entries)[0]!.kind).toBe("loading")
    entries = waitReducer(entries, { type: "view", grantSeq: 2, view: view() })
    expect(dockRows([w], entries)[0]!.kind).toBe("approval")
    entries = waitReducer(waitReducer(entries, { type: "busy", grantSeq: 2, busy: true }), { type: "refused", grantSeq: 2, error: { code: "conflict", message: "Changed." } })
    expect(entries[2]).toMatchObject({ busy: false, error: { message: "Changed." } })
    expect(dockRows([w], waitReducer(entries, { type: "view", grantSeq: 2, view: view({ approvals: [], status: "running" }) }))[0]!.kind).toBe("sent")
    expect(dockRows([w], waitReducer(entries, { type: "failed", grantSeq: 2, error: { code: "not_found", message: NO_LONGER_WAITING } }))[0]!.kind).toBe("failed")
    expect(waitReducer(entries, { type: "prune", grants: [] })).toEqual({})
    const q = { ...w, kind: "input" as const }
    const asked = waitReducer({}, { type: "view", grantSeq: 2, view: view({ kind: "input", approvals: [], question: "Which branch?" }) })
    expect(dockRows([q], asked)[0]).toMatchObject({ kind: "question", text: "Which branch?" })
    expect(dockRows([q], waitReducer(asked, { type: "view", grantSeq: 2, view: view({ kind: "input", approvals: [], question: null }) }))[0]!.kind).toBe("sent")
  })
})

describe("words", () => {
  test("owner_timeout and the old-engine endings are in words and never say groups cannot take approvals", () => {
    expect(turnOutcomeText("Builder", "failed", "owner_timeout")).toBe("Builder stopped waiting for you: nobody decided in time, so its turn was cancelled. Ask again; \"Wait for me up to\" in Members sets how long it waits.")
    for (const reason of ["waiting_for_approval", "waiting_for_input"]) expect(turnOutcomeText("Builder", "failed", reason)).not.toMatch(/groups do not support|not supported/u)
  })
  test("durations", () => {
    expect(WAIT_CHOICES.map((c) => waitWords(c.seconds))).toEqual(["5 minutes", "30 minutes", "2 hours", "24 hours"])
    expect([waitWords(60), waitWords(3_600), waitWords(5_400), waitWords(90)]).toEqual(["1 minute", "1 hour", "90 minutes", "90 seconds"])
    for (const c of WAIT_CHOICES) expect(c.seconds >= WAIT_SECONDS.min && c.seconds <= WAIT_SECONDS.max).toBe(true)
  })
})
