// Group memory (phase G3) against a REAL `voxloom up` (the committed tree at the vendored commit, which has group memory; FLYBOTS_VOXLOOM_WORKING_TREE=1
// for the sibling's working tree), through the app's own core and handlers. Only the upstream model is the SCRIPTED local endpoint of tests/fake-model.ts:
// it stands in for a model (it calls `memory_note` when a group message says NOTE-PLEASE or PIN-PLEASE, and judges the Dream's candidates as general
// project facts); it is not one. Follows ../voxloom/tests/groups-memory-e2e.test.ts for how notes, `dream_now` and a pin proposal are provoked.
//
// Real here: a group of one Agent, a pin proposed by that Agent (`pin.proposed` on the stream, a proposal in the group's detail), confirmed through
// `groups.pins.decide` (`pin.added`, listed in the pins, a `pins` hint), removed; two group turns that each note a fact, `dream_now` (the engine's own
// MCP tool, called with the app's key: the test plays the nightly scheduler), the `dream` hint naming the Agent, the report read through
// `dream.report.get`, approved through `dream.report.decide` (probation, then confirmed), `memory.shareable.set`, the Agent's per-group settings
// and the group's policy through `groups.memory.set`, and `groups.memory.forget` with the native confirmation hook (refused without it).
// NOT real: the renderer, a model that decides what to note, the nightly clock, two machines.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import type { DreamDecisionView, DreamReportView, ForgetView, GroupMemoryOverview } from "../src/shared/group-memory.ts"
import type { GroupDetailView, GroupStreamView } from "../src/shared/groups.ts"
import { CHANNELS, EVENT_GROUP, type AccountHint } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { NOTE_SENTINEL, PIN_SENTINEL, SCRIPTED_NOTE, SCRIPTED_PIN, startFakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-group-memory] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-group-memory-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite(`group memory against the real VoxLoom (${voxloomUnderTest(options)})`, () => {
  test("a pin is proposed, confirmed and removed; a note becomes a Dream candidate that is approved twice, shared, and forgotten; the policy and the Agent's settings are set", async () => {
    console.log(`[integration-group-memory] running against ${voxloomUnderTest(options)}`)
    const model = startFakeModel({ selfName: "Builder", log: "/tmp/claude-1000/-workspace-fly-family-flybots/593f1a36-35a9-4f99-ac8c-28eb397ba8ca/scratchpad/model.log" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const confirmations: Array<{ agent: string; group: string }> = []
    let confirmForget = false
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined, confirmForget: async (input) => { confirmations.push(input); return confirmForget } }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const quick = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "quick" })
    const hints: AccountHint[] = []
    core.onAccountChange((hint) => hints.push(hint))
    // The Dream runs on the console's own in-process Runtime, whose model catalog is a file of its own (VoxLoom's tests write the same file): it names the scripted model.
    mkdirSync(join(dir, "d", "runtime"), { recursive: true })
    writeFileSync(join(dir, "d", "runtime", "runtime-models.json"), JSON.stringify({ schema_version: "flyclaw.runtime.models.v1", providers: { scripted: { label: "Scripted", base_url: model.url, api_key: KEY } }, catalog: { "scripted.fake-1": { id: "scripted.fake-1", provider: "scripted", model: "fake-1", label: "Scripted", capabilities: ["text_generation"] } } }))
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      // The capability reaches the UI's gates.
      const bots = ok<Array<{ capabilities: { groupMemory?: boolean } }>>(await main(CHANNELS.botsList, {}))
      expect(bots[0]!.capabilities.groupMemory).toBe(true)

      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")
      const builder = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000031", name: "Builder", skills: [] }))
      if (builder.status !== "done") throw new Error(`Agent was not created: ${builder.status}`)
      const B = { ownerAccountId: builder.agent.ownerAccountId, agentId: builder.agent.agentId }
      const created = ok<GroupDetailView>(await main(CHANNELS.groupsCreate, { botId: "voxloom", name: "Release crew", agents: [B] }))
      const gid = created.groupId
      expect(created.memory).toEqual({ supported: true, policy: "may_be_learnt", pins: [], proposals: [] })
      ok(await main(CHANNELS.groupsOpen, { botId: "voxloom", groupId: gid }))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 20_000, "the opened group")
      const eventTypes = (): string[] => received.flatMap((m) => (m.type === "event" ? [m.event.type] : []))
      const ended = (): number => eventTypes().filter((type) => type === "turn.ended").length
      const post = async (eventId: string, text: string): Promise<void> => { ok(await main(CHANNELS.groupsPost, { botId: "voxloom", groupId: gid, eventId, text, mentions: [B] })) }

      // ---- 1. A pin: the Agent proposes, a person confirms through groups.pins.decide, it is listed, then removed.
      hints.length = 0
      await post("fb-integration-g3-0001", `${PIN_SENTINEL} please make the release window the room's agreement`)
      await waitFor(() => ended() >= 1, 120_000, `the proposing turn to end (events: ${eventTypes().join(", ")})`)
      const proposedEvent = received.flatMap((m) => (m.type === "event" && m.event.type === "pin.proposed" ? [m.event] : []))[0]
      expect(proposedEvent).toMatchObject({ type: "pin.proposed", text: SCRIPTED_PIN, proposer: B, sources: expect.any(Number) })
      let detail = ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid }))
      expect(detail.memory.pins).toEqual([])
      expect(detail.memory.proposals).toEqual([expect.objectContaining({ text: SCRIPTED_PIN, proposer: B })])
      const pinId = detail.memory.proposals[0]!.pinId
      await waitFor(() => hints.some((hint) => hint.kind === "pins" && hint.groupId === gid), 20_000, "the pins hint")
      for (const hint of hints.filter((h) => h.kind === "pins")) expect(Object.keys(hint).sort()).toEqual(["botId", "groupId", "kind"])

      detail = ok<GroupDetailView>(await main(CHANNELS.groupsPinsDecide, { botId: "voxloom", groupId: gid, pinId, decision: "confirm" }))
      expect(detail.memory.proposals).toEqual([])
      expect(detail.memory.pins).toEqual([expect.objectContaining({ pinId, text: SCRIPTED_PIN, confirmedBy: { kind: "you" } })])
      await waitFor(() => eventTypes().includes("pin.added"), 20_000, "pin.added on the stream")
      expect(received.flatMap((m) => (m.type === "event" && m.event.type === "pin.added" ? [m.event] : []))[0]).toMatchObject({ pinId, text: SCRIPTED_PIN, by: { kind: "you" } })
      // A proposal that is not there any more is refused in words.
      expect(await main(CHANNELS.groupsPinsDecide, { botId: "voxloom", groupId: gid, pinId: "pin-does-not-exist", decision: "confirm" })).toMatchObject({ ok: false, error: { code: "not_found" } })
      // The quick-ask window may not touch any of it.
      expect(await quick(CHANNELS.groupsPinsDecide, { botId: "voxloom", groupId: gid, pinId, decision: "confirm" })).toMatchObject({ ok: false, error: { code: "not_granted" } })
      detail = ok<GroupDetailView>(await main(CHANNELS.groupsPinsRemove, { botId: "voxloom", groupId: gid, pinId }))
      expect(detail.memory.pins).toEqual([])
      await waitFor(() => eventTypes().includes("pin.removed"), 20_000, "pin.removed on the stream")

      // ---- 2. The group's policy and the Agent's per-group settings.
      let overview = ok<GroupMemoryOverview>(await main(CHANNELS.groupsMemoryGet, { botId: "voxloom", groupId: gid }))
      expect(overview).toMatchObject({ policy: "may_be_learnt", supported: true, agents: [{ agent: B, name: "Builder", promote: "ask", onLeave: "archive_30d", supported: true }] })
      overview = ok<GroupMemoryOverview>(await main(CHANNELS.groupsMemorySet, { botId: "voxloom", groupId: gid, agent: B, promote: "auto", onLeave: "purge" }))
      expect(overview.agents[0]).toMatchObject({ promote: "auto", onLeave: "purge" })
      overview = ok<GroupMemoryOverview>(await main(CHANNELS.groupsMemorySet, { botId: "voxloom", groupId: gid, agent: B, promote: "ask", onLeave: "archive_30d" }))
      expect(overview.agents[0]).toMatchObject({ promote: "ask", onLeave: "archive_30d" })
      expect(ok<GroupMemoryOverview>(await main(CHANNELS.groupsMemorySet, { botId: "voxloom", groupId: gid, policy: "stays_here" })).policy).toBe("stays_here")
      expect(ok<GroupDetailView>(await main(CHANNELS.groupsGet, { botId: "voxloom", groupId: gid })).memory.policy).toBe("stays_here")
      expect(ok<GroupMemoryOverview>(await main(CHANNELS.groupsMemorySet, { botId: "voxloom", groupId: gid, policy: "may_be_learnt" })).policy).toBe("may_be_learnt")

      // ---- 3. Two notes (two chains), then the Dream: a candidate in the report, with the dream hint naming the Agent.
      expect(ok<DreamReportView | null>(await main(CHANNELS.dreamReportGet, { botId: "voxloom", agent: B }))).toBeNull()
      await post("fb-integration-g3-0002", `${NOTE_SENTINEL} what are our build conventions?`)
      await waitFor(() => ended() >= 2, 120_000, `the first note's turn to end (events: ${eventTypes().join(", ")})`)
      await post("fb-integration-g3-0003", `${NOTE_SENTINEL} remind me of the build conventions again`)
      await waitFor(() => ended() >= 3, 120_000, `the second note's turn to end (events: ${eventTypes().join(", ")})`)
      hints.length = 0
      // The nightly scheduler is played by the test: the engine's own `dream_now` control tool with the app's own key.
      const key = core.keys.current()!
      const tool = async (name: string, args: Record<string, unknown>): Promise<{ isError: boolean; payload: any }> => {
        const response = await fetch(`${key.origin}/api/mcp/v1`, { method: "POST", headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })
        const result = ((await response.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
        return { isError: result.isError === true, payload: JSON.parse(result.content[0]!.text) }
      }
      const rawEvents: string[] = []
      const stopRaw = new AbortController()
      void core.registry.call("voxloom", async (b) => { try { for await (const m of b.accountEvents!({ signal: stopRaw.signal })) rawEvents.push(JSON.stringify(m).slice(0, 200)) } catch { /* ended */ } })
      await new Promise((resolve) => setTimeout(resolve, 500))
      const started = await tool("dream_now", { agentId: B.agentId })
      expect(started.payload.state).toBe("started")
      console.log(`[integration-group-memory] dream_now answered ${JSON.stringify(started.payload).slice(0, 300)}`)
      let report: DreamReportView | null = null
      const diagnose = async (): Promise<string> => { const raw = await core.registry.call("voxloom", (b) => b.dreamReport!(B)).catch((e: unknown) => String(e)); return `${JSON.stringify(raw).slice(0, 1200)}` }
      try { await waitFor(() => { void (async () => { report = ok<DreamReportView | null>(await main(CHANNELS.dreamReportGet, { botId: "voxloom", agent: B })) })(); return report !== null && (report as DreamReportView).sections.length > 0 }, 120_000, `the Dream report (hints so far: ${JSON.stringify(hints)})`) } catch (error) { console.log(`[integration-group-memory] raw report: ${await diagnose()}; model requests: ${model.requests}; notes seen: ${eventTypes().join(",")}`); throw error }
      // The engine publishes `dream.report` when the report has a candidate; the app's account stream turns it into the narrow `dream` hint naming the Agent.
      await waitFor(() => hints.some((hint) => hint.kind === "dream"), 30_000, `the dream hint (hints: ${JSON.stringify(hints)}; raw account events: ${rawEvents.join(" | ")})`)
      stopRaw.abort()
      const dreamHint = hints.find((hint) => hint.kind === "dream")!
      expect(dreamHint).toEqual({ botId: "voxloom", kind: "dream", agent: B })
      expect(Object.keys(dreamHint).sort()).toEqual(["agent", "botId", "kind"])
      const section = report!.sections[0]!
      expect(section).toMatchObject({ groupId: gid, groupName: "Release crew", memory: "may_be_learnt", promote: "ask" })
      expect(section.candidates).toHaveLength(1)
      const candidate = section.candidates[0]!
      expect(candidate).toMatchObject({ text: SCRIPTED_NOTE, kind: "project_fact", state: "proposed", people: false, entryId: null })
      expect(candidate.provenance).toMatchObject({ chains: 2, authors: [{ kind: "you", name: "You" }] })
      expect(candidate.gates.map((gate) => `${gate.gate}:${gate.passed}`)).toEqual(["policy:true", "confidentiality:true", "source_trust:true", "corroboration:true", "generality:true", "other_people:true"])
      // Nothing of another person, no run id, no account id in what the page gets.
      expect(JSON.stringify(report!.sections)).not.toMatch(/"accountId"|runId|run-|acct/u)

      // ---- 4. The owner decides: a first approval is probation, a second confirms; then the entry may be used in groups.
      const first = ok<DreamDecisionView>(await main(CHANNELS.dreamReportDecide, { botId: "voxloom", agent: B, reportId: report!.reportId, decisions: [{ candidateId: candidate.candidateId, decision: "approve" }] }))
      expect(first.results).toEqual([{ candidateId: candidate.candidateId, decision: "approve", ok: true, state: "probation" }])
      const onProbation = first.report!.sections[0]!.candidates[0]!
      expect(onProbation).toMatchObject({ state: "probation" })
      expect(onProbation.entryId).not.toBeNull()
      const second = ok<DreamDecisionView>(await main(CHANNELS.dreamReportDecide, { botId: "voxloom", agent: B, reportId: report!.reportId, decisions: [{ candidateId: candidate.candidateId, decision: "approve" }] }))
      expect(second.report!.sections[0]!.candidates[0]!.state).toBe("confirmed")
      expect(ok<{ entryId: string; shareable: string | null }>(await main(CHANNELS.memoryShareableSet, { botId: "voxloom", agent: B, entryId: onProbation.entryId, shareable: `group:${gid}` }))).toEqual({ entryId: onProbation.entryId!, shareable: `group:${gid}` })
      expect(ok<{ shareable: string | null }>(await main(CHANNELS.memoryShareableSet, { botId: "voxloom", agent: B, entryId: onProbation.entryId, shareable: null })).shareable).toBeNull()
      // A decision the engine refuses comes back in words, per candidate.
      const again = ok<DreamDecisionView>(await main(CHANNELS.dreamReportDecide, { botId: "voxloom", agent: B, reportId: report!.reportId, decisions: [{ candidateId: candidate.candidateId, decision: "reject" }] }))
      expect(again.results[0]).toMatchObject({ ok: false })
      expect(typeof again.results[0]!.error).toBe("string")

      // ---- 5. Forget: with the memory entries too the native confirmation decides; refused, nothing is removed.
      expect(await main(CHANNELS.groupsMemoryForget, { botId: "voxloom", groupId: gid, agent: B, alsoPromoted: true })).toMatchObject({ ok: false, error: { code: "not_granted", message: "Nothing was removed: it was not confirmed." } })
      expect(confirmations).toEqual([{ agent: "Builder", group: "Release crew" }])
      expect(ok<DreamReportView>(await main(CHANNELS.dreamReportGet, { botId: "voxloom", agent: B })).sections[0]!.candidates[0]!.state).toBe("confirmed")
      confirmForget = true
      const forgotten = ok<ForgetView>(await main(CHANNELS.groupsMemoryForget, { botId: "voxloom", groupId: gid, agent: B, alsoPromoted: true }))
      expect(forgotten).toEqual({ notebook: true, candidates: 1, promoted: 1 })
      expect(confirmations).toHaveLength(2)
      // The two things that were asked of the page cross no secret.
      expect(JSON.stringify(received)).not.toMatch(/"accountId"|token|127\.0\.0\.1|"sig"/u)
    } finally {
      model.stop()
      await core.stop()
    }
  }, 600_000)
})
