// Group chat against a REAL `voxloom up` (the committed tree at the vendored commit; FLYBOTS_VOXLOOM_WORKING_TREE=1 for the sibling's working
// tree, see tests/voxloom-source.ts), through the app's own core and handlers. The model is the SCRIPTED local endpoint of
// tests/fake-model.ts (it answers "Understood." to a group turn): it stands in for a model, it is not one.
//
// Real here: creating two Agents, creating a group, opening it (the main process subscribes to the engine's group event stream), posting a
// message that @mentions one of them, the engine's routing (turn.granted), the Agent's run in the group, its reply, turn.ended, the `groups`
// hint of the account stream, the unread count and the read marker, history, and that the page's views carry no account id of a person.
// NOT real here: the renderer, a model that thinks, approvals (a turn that needs one ends `failed`: unit-tested), two machines.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { reviewText } from "../src/main/qca-review.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import type { GroupDetailView, GroupHistoryView, GroupPostView, GroupReadView, GroupStreamView, GroupSummaryView, GroupWaitingView, QcaGroupTargetView } from "../src/shared/groups.ts"
import { CHANNELS, EVENT_GROUP, type AccountHint } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { SLOW_SENTINEL, startFakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, hasOpenRouting, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-groups] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-groups-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite(`group chat against the real VoxLoom (${voxloomUnderTest(options)})`, () => {
  test("create two Agents and a group, open it, mention one Agent: the projected events arrive in order, the hint fires, unread and read work", async () => {
    console.log(`[integration-groups] running against ${voxloomUnderTest(options)}`)
    const model = startFakeModel({ selfName: "Alpha" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const hints: AccountHint[] = []
    core.onAccountChange((hint) => hints.push(hint))
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)

      // The capability reaches the UI's gates.
      const bots = ok<Array<{ capabilities: { groups?: boolean } }>>(await main(CHANNELS.botsList, {}))
      expect(bots[0]!.capabilities.groups).toBe(true)
      // No group yet is an empty list, not an error.
      expect(ok<GroupSummaryView[]>(await main(CHANNELS.groupsList))).toEqual([])

      // A model (the scripted endpoint), added the way the app does: non-secret values, then the key in the secure window's path.
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")

      const alpha = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000001", name: "Alpha", skills: [] }))
      const beta = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000002", name: "Beta", skills: [] }))
      if (alpha.status !== "done" || beta.status !== "done") throw new Error(`Agents were not created: ${alpha.status}, ${beta.status}`)
      const A = { ownerAccountId: alpha.agent.ownerAccountId, agentId: alpha.agent.agentId }
      const B = { ownerAccountId: beta.agent.ownerAccountId, agentId: beta.agent.agentId }

      // Create the group through the app's path: the owner comes in because they own the Agents.
      hints.length = 0
      const created = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Release crew", agents: [A, B] }))
      expect(created).toMatchObject({ name: "Release crew", agentCount: 2, memberCount: 3, routing: { policy: "mention_only" } })
      expect(created.members.map((m) => m.kind).sort()).toEqual(["agent", "agent", "you"])
      expect(created.members.find((m) => m.kind === "you")).toMatchObject({ via: expect.arrayContaining([A, B]) })
      // Only the whitelist crosses: no account id of a person, no token, no origin.
      expect(JSON.stringify(created)).not.toMatch(/"accountId"|token|origin|127\.0\.0\.1/u)
      const gid = created.groupId

      // The engine's account stream tells the main process; the page gets the narrow hint with the group.
      await waitFor(() => hints.some((hint) => hint.kind === "groups" && hint.groupId === gid), 20_000, "the groups hint")
      for (const hint of hints.filter((h) => h.kind === "groups")) expect(Object.keys(hint).sort()).toEqual(["botId", "groupId", "kind"])
      expect(ok<GroupSummaryView[]>(await main(CHANNELS.groupsList)).map((g) => g.groupId)).toEqual([gid])

      // Open it: the tail is replayed (created + two joins), then live.
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: gid }))
      const kinds = (): string[] => received.flatMap((m) => (m.type === "event" ? [m.event.type] : []))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live") && kinds().filter((k) => k === "member.joined").length >= 2, 20_000, "the opened group's tail")
      expect(kinds()[0]).toBe("group.created")

      // Post a message that mentions Alpha only.
      const posted = ok<GroupPostView>(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0001", text: "Hello @Alpha, please say hi", mentions: [A] }))
      expect(posted).toMatchObject({ replayed: false, event: { type: "message.posted", author: { kind: "you" }, mentions: [A] } })
      expect(ok<GroupPostView>(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0001", text: "Hello @Alpha, please say hi", mentions: [A] })).replayed).toBe(true)
      // A mention of something that is not in the group never reaches the engine.
      expect(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0002", text: "x", mentions: [{ ownerAccountId: A.ownerAccountId, agentId: "nobody" }] })).toMatchObject({ ok: false, error: { code: "invalid_request" } })

      await waitFor(() => kinds().filter((k) => k === "turn.ended").length === 1, 90_000, `Alpha's turn to end (events so far: ${kinds().join(", ")})`)
      const endedEvent = received.flatMap((m) => (m.type === "event" && m.event.type === "turn.ended" ? [m.event] : []))[0]!
      // The order of what happened in the group, after the opening: my message, the grant, the Agent's message (when the executor works), the end.
      const after = received.flatMap((m) => (m.type === "event" && m.event.seq > posted.event.seq - 1 ? [m.event] : []))
      // The engine now holds a run admitted while its executor reloads models, so the Agent's reply is asserted every time.
      expect(endedEvent).toMatchObject({ outcome: "replied" })
      expect(after.map((e) => e.type)).toEqual(["message.posted", "turn.granted", "message.posted", "turn.ended"])
      expect(after[2]).toMatchObject({ type: "message.posted", author: { kind: "agent", agent: A } })
      expect((after[2] as { text: string }).text.length).toBeGreaterThan(0)
      expect(after[3]).toMatchObject({ type: "turn.ended", agent: A, outcome: "replied", grantSeq: after[1]!.seq })
      expect(after[0]).toMatchObject({ author: { kind: "you" }, seq: posted.event.seq })
      expect(after[1]).toMatchObject({ type: "turn.granted", agent: A, reason: "mention" })
      expect(after.every((e, i) => i === 0 || e.seq === after[i - 1]!.seq + 1)).toBe(true)
      // Beta was not mentioned and was not asked.
      expect(received.some((m) => m.type === "event" && m.event.type === "turn.granted" && m.event.agent.agentId === B.agentId)).toBe(false)
      // Nothing but projected shapes reached the window.
      expect(JSON.stringify(received)).not.toMatch(/"accountId"|token|127\.0\.0\.1|"sig"/u)

      // An unread message from an Agent counts until the group is read.
      const listed = ok<GroupSummaryView[]>(await main(CHANNELS.groupsList))[0]!
      expect(listed.unread).toBeGreaterThanOrEqual(1)
      expect(listed.lastMessage).toMatchObject({ author: { kind: "agent", agent: A } })
      const read = ok<GroupReadView>(await main(CHANNELS.groupsRead, { botId: "voxloom", groupId: gid, seq: listed.headSeq }))
      expect(read).toEqual({ readSeq: listed.headSeq, unread: 0 })

      // History: the newest page, and the page before an event.
      const newest = ok<GroupHistoryView>(await main(CHANNELS.groupsHistory, { botId: "voxloom", groupId: gid, limit: 3 }))
      expect(newest.events.map((e) => e.seq)).toEqual([listed.headSeq - 2, listed.headSeq - 1, listed.headSeq])
      expect(newest.hasEarlier).toBe(true)
      const earlier = ok<GroupHistoryView>(await main(CHANNELS.groupsHistory, { botId: "voxloom", groupId: gid, before: 3, limit: 10 }))
      expect(earlier.events.map((e) => e.type)).toEqual(["group.created", "member.joined"])
      expect(earlier.hasEarlier).toBe(false)

      // Members: remove and add an Agent through the app's calls; the engine's own refusal of what it cannot do reaches the page in words.
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsMembersRemove, { botId: "voxloom", groupId: gid, agent: B })).agentCount).toBe(1)
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: gid, agents: [B] })).agentCount).toBe(2)
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: gid, name: "Renamed" })).name).toBe("Renamed")
      expect(await main(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: gid, agents: [B] })).toMatchObject({ ok: false })

      // Delete: the stream ends with `deleted`, the list is empty again.
      ok(await main(CHANNELS.groupsDelete, { botId: "voxloom", groupId: gid }))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "closed"), 20_000, "the stream to close")
      expect(received.at(-1)).toMatchObject({ type: "state", state: "closed", closed: "deleted" })
      expect(ok<GroupSummaryView[]>(await main(CHANNELS.groupsList))).toEqual([])
      expect(core.groups.open).toEqual([])
    } finally {
      model.stop()
      await core.stop()
    }
  }, 240_000)

  test("a turn that asks the owner a question parks: turn.waiting, the wait read and answered through groups.waiting.* (no run id crosses), then the Agent's answer and turn.ended", async () => {
    const model = startFakeModel({ selfName: "Builder" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")
      const builder = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000011", name: "Builder", skills: [] }))
      if (builder.status !== "done") throw new Error(`Agent was not created: ${builder.status}`)
      const B = { ownerAccountId: builder.agent.ownerAccountId, agentId: builder.agent.agentId }
      const gid = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Crew", agents: [B] })).groupId
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: gid }))
      const kinds = (): string[] => received.flatMap((m) => (m.type === "event" ? [m.event.type] : []))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 20_000, "the opened group")
      ok(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0101", text: "@Builder please ask me which environment to deploy to", mentions: [B] }))

      // The log says the turn is parked; it carries no run id.
      await waitFor(() => kinds().includes("turn.waiting"), 90_000, `turn.waiting (events so far: ${kinds().join(", ")})`)
      const waitEvent = received.flatMap((m) => (m.type === "event" && m.event.type === "turn.waiting" ? [m.event] : []))[0]!
      expect(waitEvent).toMatchObject({ type: "turn.waiting", agent: B, kind: "input" })
      expect(kinds()).not.toContain("turn.ended")
      // The group's own view lists the wait (without a run id) and the turn is still active.
      let detail = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid }))
      for (let i = 0; i < 300 && detail.waiting.length !== 1; i++) { await new Promise((resolve) => setTimeout(resolve, 100)); detail = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid })) }
      expect(detail.waiting).toEqual([{ agent: B, grantSeq: (waitEvent as { grantSeq: number }).grantSeq, kind: "input", sinceSeq: waitEvent.seq }])
      expect(detail.activeTurns).toHaveLength(1)
      // The page reads the wait: the question, as an ordinary run view without its id.
      const wait = ok<GroupWaitingView>(await main(CHANNELS.groupsWaitingGet, { botId: "voxloom", groupId: gid, agent: B, grantSeq: detail.waiting[0]!.grantSeq }))
      expect(wait).toMatchObject({ kind: "input", question: "Which environment?", status: "waiting_for_input", approvals: [] })
      expect(JSON.stringify([wait, detail, received])).not.toMatch(/"runId"|"taskId"/u)
      // A wait that does not exist is refused in words before any run is touched.
      expect(await main(CHANNELS.groupsWaitingGet, { botId: "voxloom", groupId: gid, agent: B, grantSeq: detail.waiting[0]!.grantSeq + 1 })).toMatchObject({ ok: false, error: { code: "not_found" } })
      // An approval decision on a question is refused.
      expect(await main(CHANNELS.groupsWaitingDecide, { botId: "voxloom", groupId: gid, agent: B, grantSeq: detail.waiting[0]!.grantSeq, approvalId: "x", expectedRevision: wait.revision, decision: "approve" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
      // The owner answers; the turn goes on and ends as an ordinary one.
      ok(await main(CHANNELS.groupsWaitingReply, { botId: "voxloom", groupId: gid, agent: B, grantSeq: detail.waiting[0]!.grantSeq, expectedRevision: wait.revision, message: "staging please" }))
      await waitFor(() => kinds().includes("turn.ended"), 90_000, `turn.ended (events so far: ${kinds().join(", ")})`)
      const tail = received.flatMap((m) => (m.type === "event" && m.event.seq >= waitEvent.seq ? [m.event] : []))
      expect(tail.map((e) => e.type)).toEqual(["turn.waiting", "message.posted", "turn.ended"])
      expect(tail[1]).toMatchObject({ author: { kind: "agent", agent: B } })
      expect((tail[1] as { text: string }).text).toContain("staging")
      expect(tail[2]).toMatchObject({ outcome: "replied", grantSeq: waitEvent.grantSeq })
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid })).waiting).toEqual([])
      expect(await main(CHANNELS.groupsWaitingGet, { botId: "voxloom", groupId: gid, agent: B, grantSeq: waitEvent.grantSeq })).toMatchObject({ ok: false, error: { code: "not_found" } })
      // The owner's setting reaches the engine and comes back.
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: gid, waitSeconds: 300 })).waitSeconds).toBe(300)
    } finally {
      model.stop()
      await core.stop()
    }
  }, 240_000)

  // Skipped (not failed) against a VoxLoom that predates free conversation: until the engine change is committed, run with FLYBOTS_VOXLOOM_WORKING_TREE=1.
  test.skipIf(!hasOpenRouting(options))("free conversation, @all and Stop (SDK 1.4.25): @all gives every Agent a turn with no expansion in the mentions; switching a group to free conversation, a message with no mention is heard one Agent at a time, and Stop ends it", async () => {
    const model = startFakeModel({ selfName: "Alpha" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const eventsOf = (gid: string) => received.flatMap((m) => (m.type === "event" && m.groupId === gid ? [m.event] : []))
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")
      const agents = []
      for (const [i, name] of ["Alpha", "Beta", "Gamma"].entries()) {
        const made = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: `6a0b0000-0000-4000-8000-0000000002${i}1`, name, skills: [] }))
        if (made.status !== "done") throw new Error(`Agent ${name} was not created: ${made.status}`)
        agents.push({ ownerAccountId: made.agent.ownerAccountId, agentId: made.agent.agentId })
      }
      const [A, B, C] = agents as [typeof agents[0], typeof agents[0], typeof agents[0]]

      // The capability reaches the page's gates as booleans, on the bot and on the group.
      expect(ok<Array<{ capabilities: { groupOpenRouting?: boolean } }>>(await main(CHANNELS.botsList, {}))[0]!.capabilities.groupOpenRouting).toBe(true)

      // ---- @all: every Agent is asked, in every policy; the expansion is not in the message's mentions.
      const crew = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Crew", agents: [A, B, C] }))
      expect(crew).toMatchObject({ openRouting: true, floor: "quiet", routing: { policy: "mention_only" } })
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: crew.groupId }))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 20_000, "the opened group")
      const hello = ok<GroupPostView>(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: crew.groupId, eventId: "fb-integration-0301", text: "@all please say hi", mentions: [] }))
      expect(hello.event).toMatchObject({ type: "message.posted", mentions: [] })
      await waitFor(() => eventsOf(crew.groupId).filter((e) => e.type === "turn.ended").length === 3, 120_000, `the three turns to end (events: ${eventsOf(crew.groupId).map((e) => e.type).join(", ")})`)
      const grants = eventsOf(crew.groupId).flatMap((e) => (e.type === "turn.granted" ? [e] : []))
      expect(grants.map((g) => g.reason)).toEqual(["mention", "mention", "mention"])
      expect(grants.map((g) => g.agent.agentId).sort()).toEqual([A, B, C].map((x) => x.agentId).sort())
      expect(eventsOf(crew.groupId).flatMap((e) => (e.type === "turn.ended" ? [e.outcome] : []))).toEqual(["replied", "replied", "replied"])

      // ---- free conversation: a group with no message yet starts nothing when it is switched on.
      const free = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Salon", agents: [A, B, C] }))
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: free.groupId }))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live" && m.groupId === free.groupId), 20_000, "the second group")
      const on = ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: free.groupId, routing: { policy: "open" } }))
      expect(on).toMatchObject({ routing: { policy: "open" }, openRouting: true })
      await waitFor(() => eventsOf(free.groupId).some((e) => e.type === "settings.changed" && e.routing?.policy === "open"), 20_000, "the settings change")
      expect(eventsOf(free.groupId).some((e) => e.type === "turn.granted")).toBe(false)
      // "No limits" is a change of the same routing; nothing starts either.
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: free.groupId, routing: { policy: "open", unbounded: true } })).routing).toEqual({ policy: "open", unbounded: true })
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: free.groupId, routing: { policy: "open" } })).routing).toEqual({ policy: "open" })

      // A message with no mention: heard by every Agent, one at a time.
      const message = ok<GroupPostView>(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: free.groupId, eventId: "fb-integration-0302", text: `${SLOW_SENTINEL} what should we call the new tool?`, mentions: [] }))
      expect(message.event).toMatchObject({ mentions: [] })
      await waitFor(() => eventsOf(free.groupId).filter((e) => e.type === "turn.granted").length >= 2, 120_000, `a second grant (events: ${eventsOf(free.groupId).map((e) => e.type).join(", ")})`)
      // One at a time: whatever the order, never two open grants at once, and every open grant is a free-conversation grant.
      const open = new Set<number>()
      let widest = 0
      for (const event of eventsOf(free.groupId)) {
        if (event.type === "turn.granted") { open.add(event.seq); widest = Math.max(widest, open.size) }
        if (event.type === "turn.ended" && event.grantSeq !== null) open.delete(event.grantSeq)
      }
      expect(widest).toBe(1)
      expect(eventsOf(free.groupId).flatMap((e) => (e.type === "turn.granted" ? [e.reason] : [])).every((reason) => reason === "routing.open")).toBe(true)
      expect(eventsOf(free.groupId).find((e) => e.type === "turn.granted")).toMatchObject({ triggerSeq: message.event.seq })
      // The group says it is running, and then Stop ends it.
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: free.groupId })).floor).toBe("running")
      const stop = ok<{ stopped: boolean; floor: string; pending: boolean }>(await main(CHANNELS.groupsStop, { botId: "voxloom", groupId: free.groupId }))
      expect(stop).toMatchObject({ stopped: true, pending: false })
      await waitFor(() => eventsOf(free.groupId).some((e) => e.type === "floor.stopped"), 30_000, "floor.stopped")
      let detail = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: free.groupId }))
      for (let i = 0; i < 300 && detail.floor !== "quiet"; i++) { await new Promise((resolve) => setTimeout(resolve, 100)); detail = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: free.groupId })) }
      expect(detail).toMatchObject({ floor: "quiet", routing: { policy: "open" } })
      const log = eventsOf(free.groupId)
      const stoppedAt = log.find((e) => e.type === "floor.stopped")!
      expect(stoppedAt).toMatchObject({ author: { kind: "you" } })
      // Nothing is granted after the stop (the routing stays: the next message starts again), and the turn it cancelled says why.
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      expect(eventsOf(free.groupId).filter((e) => e.type === "turn.granted" && e.seq > stoppedAt.seq)).toEqual([])
      expect(eventsOf(free.groupId).filter((e) => e.type === "turn.ended" && e.seq > stoppedAt.seq).every((e) => e.type === "turn.ended" && e.outcome === "cancelled" && e.reason === "stopped")).toBe(true)
      // A quiet room: Stop is idempotent and writes nothing.
      expect(ok<{ stopped: boolean; floor: string }>(await main(CHANNELS.groupsStop, { botId: "voxloom", groupId: free.groupId }))).toMatchObject({ stopped: false, floor: "quiet" })
      expect(JSON.stringify(received)).not.toMatch(/"accountId"|token|127\.0\.0\.1|"sig"/u)
    } finally {
      model.stop()
      await core.stop()
    }
  }, 300_000)

  test("a Qoder Cloud Agent registered with the engine (the desktop's side played by the test) joins a group as a qca member and answers through the outbound bridge", async () => {
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    // The fixture runs the outbound worker by hand. Mirror the desktop's
    // registered targets as well as the engine registration below.
    const registered: QcaGroupTargetView[] = []
    const groups = { qcaTargets: () => registered, historyTimeoutMs: 20_000 }
    const core = createCore({ groups, sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const account = core.keys.current()!.account.accountId
      // What QcaOutboundWorker does for a managed connection: register it under the bot id.
      const botId = "a2a-integration-qca"
      const cardUrl = "https://api.qoder.com/api/v1/forward/templates/tmpl_integration/a2a/agent-card.json?identity_id=idn_integration"
      const engine = <T,>(fn: (backend: import("../vendor/voxloom-agent-client/src/index.ts").AgentBackend) => Promise<T>): Promise<T> => core.registry.call("voxloom", fn)
      expect((await engine((b) => b.meta())).capabilities.qcaOutbound).toBe(true)
      await engine((b) => b.registerQcaOutbound!({ agentId: botId, region: "global", templateId: "tmpl_integration", identityId: "idn_integration", cardUrl, name: "Qoder helper" }))
      const Q = { ownerAccountId: account, agentId: botId }
      const crew = { botId: "voxloom", name: "Qoder crew", agents: [Q] }
      expect(await main(CHANNELS.groupsCreate, crew)).toMatchObject({ ok: false, error: { code: "not_granted" } })
      registered.push({ botId, name: "Qoder helper", state: "ready", agent: Q })
      const created = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, crew))
      expect(created.members.find((m) => m.kind === "agent")).toMatchObject({ kind: "agent", agent: Q, agentKind: "qca", name: "Qoder helper" })
      expect(created.members.find((m) => m.kind === "you")).toMatchObject({ via: [Q] })
      const gid = created.groupId
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: gid }))
      const kinds = (): string[] => received.flatMap((m) => (m.type === "event" ? [m.event.type] : []))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 20_000, "the opened group")
      ok(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0201", text: "@Qoder helper please summarise", mentions: [Q] }))
      // The desktop's side: the delivery waits for the owner's review, then is claimed and reported.
      let review = await engine((b) => b.reviewQcaOutbound!())
      for (let i = 0; i < 100 && review.length === 0; i++) { await new Promise((resolve) => setTimeout(resolve, 100)); review = await engine((b) => b.reviewQcaOutbound!()) }
      expect(review).toHaveLength(1)
      // What would be sent to Qoder is the group's transcript excerpt: the app's review text recognises it as a group delivery.
      expect(reviewText(review[0]!).group).toBe("Qoder crew")
      await engine((b) => b.decideQcaOutbound!({ deliveryId: review[0]!.deliveryId, digest: review[0]!.digest, approve: true }))
      let delivery = await engine((b) => b.claimQcaOutbound!())
      for (let i = 0; i < 100 && delivery === null; i++) { await new Promise((resolve) => setTimeout(resolve, 100)); delivery = await engine((b) => b.claimQcaOutbound!()) }
      expect(delivery).not.toBeNull()
      // The worker's own order: a session is opened, the message is sent, the answer comes.
      const report = (eventId: string, state: "session_opened" | "running" | "completed", extra: { sessionId?: string; text?: string }) => engine((b) => b.reportQcaOutbound!({ deliveryId: delivery!.deliveryId, leaseId: delivery!.leaseId, eventId, state, ...extra }))
      await report("e-1", "session_opened", { sessionId: "sess_integration" })
      await report("e-2", "running", { sessionId: "sess_integration" })
      await report("e-3", "completed", { sessionId: "sess_integration", text: "Summary from Qoder." })
      await waitFor(() => kinds().includes("turn.ended"), 60_000, `turn.ended (events so far: ${kinds().join(", ")})`)
      const tail = received.flatMap((m) => (m.type === "event" && m.event.type !== "group.created" && m.event.type !== "member.joined" ? [m.event] : []))
      expect(tail.map((e) => e.type)).toEqual(["message.posted", "turn.granted", "message.posted", "turn.ended"])
      expect(tail[2]).toMatchObject({ author: { kind: "agent", agent: Q }, text: "Summary from Qoder." })
      expect(tail[3]).toMatchObject({ outcome: "replied" })

      // A second mention that the owner's Flybots denies ends the turn in the engine's own words, which reach the page as a bounded detail.
      ok(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId: "fb-integration-0202", text: "@Qoder helper again", mentions: [Q] }))
      let again = await engine((b) => b.reviewQcaOutbound!())
      for (let i = 0; i < 100 && again.length === 0; i++) { await new Promise((resolve) => setTimeout(resolve, 100)); again = await engine((b) => b.reviewQcaOutbound!()) }
      await engine((b) => b.decideQcaOutbound!({ deliveryId: again[0]!.deliveryId, digest: again[0]!.digest, approve: false }))
      await waitFor(() => kinds().filter((k) => k === "turn.ended").length === 2, 60_000, "the denied turn to end")
      const denied = received.flatMap((m) => (m.type === "event" && m.event.type === "turn.ended" ? [m.event] : []))[1]!
      expect(denied).toMatchObject({ outcome: "failed", reason: "qca_egress_denied", detail: expect.stringContaining("did not authorize") })
      // A ref the engine does not know is refused by the engine in its words.
      expect(await main(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: gid, agents: [{ ownerAccountId: account, agentId: "a2a-unregistered" }] })).toMatchObject({ ok: false })
    } finally {
      await core.stop()
    }
  }, 240_000)
})
