// Placement against a REAL `voxloom up` (the committed tree at the vendored commit), the "here" path only: one engine plays the proposing side
// and the machine the Agent is created on, which is the only honest thing one engine can do. The "there" path (two engines) is covered with
// fakes in tests/placement.test.ts. The model is the scripted endpoint of tests/fake-model.ts: it calls the self door's propose_create_agent
// with a `placement` on request, standing in for a model.
//
// Real here: the engine reports `agentPlacement`; the Agent's proposal carries `placement`; Flybots projects it resolved ("desktop" is this engine: here);
// a plain approve of a proposal for ANOTHER machine is refused by the engine (`placement_elsewhere`) and shown in words; approving a proposal
// that names this machine (through the run-approval door, which cannot carry the override: main decides the same proposal through its Change with
// `placement: "here"`) creates the Agent on this engine; "Create here instead" does the same for an unknown machine.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { AgentView, ChangeView, ModelAddOutcome, NewAgentOutcome, Result, RunViewModel, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { startFakeModel } from "./fake-model.ts"
import { committedVoxloomProblem, extractCommittedVoxloom } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = committedVoxloomProblem()
if (problem !== null) console.warn(`[integration-placement] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-placement-key-0123456789"
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const bad = (result: unknown): { code: string; message: string } => { const r = result as Result<unknown>; if (r.ok) throw new Error("expected a failure"); return r.error }

suite("placement against the real VoxLoom (the here path)", () => {
  test("a proposal that names this machine, another machine, or none Flybots runs", async () => {
    const model = startFakeModel({ selfName: "Pilot", log: "/tmp/claude-1000/-workspace-fly-family-flybots/593f1a36-35a9-4f99-ac8c-28eb397ba8ca/scratchpad/fm.log" })
    const source = extractCommittedVoxloom()
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const bots = ok<Array<{ capabilities: Record<string, unknown> }>>(await main(CHANNELS.botsList, {}))
      expect((await core.registry.features("voxloom", { fresh: true })).placement).toBe(true)
      void bots

      ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      ok(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model to be ready")
      const pilot = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "7a1c0000-0000-4000-8000-000000000001", name: "Pilot", skills: [] }))
      if (pilot.status !== "done") throw new Error("no Agent")
      const P = { ownerAccountId: pilot.agent.ownerAccountId, agentId: pilot.agent.agentId }
      const agentNames = async (): Promise<string[]> => ok<AgentView[]>(await main(CHANNELS.agentsList, { botId: "voxloom" })).map((a) => a.name).sort()

      const propose = async (machine: string, conversation: string): Promise<{ run: RunViewModel; approvalId: string }> => {
        // A run that fails at once (the engine's executor was replaced after the previous step) is started again, up to three times.
        for (let attempt = 1; ; attempt++) {
          const started = ok<{ runId: string }>(await main(CHANNELS.runsStart, { botId: "voxloom", agent: P, input: `Please propose creating an Agent named "Scout ${machine}" on "${machine}".`, conversation: `${conversation}-${attempt}` }))
          let run: RunViewModel | undefined
          await waitFor(() => { void main(CHANNELS.runsGet, { botId: "voxloom", runId: started.runId }).then((r) => { run = (r as { value?: RunViewModel }).value }); return run !== undefined && (run.approvals.some((a) => a.placement !== undefined) || run.status === "completed" || run.status === "failed") }, 90_000, `the proposal for ${machine} (${model.requests} model requests)`)
          const approval = run!.approvals.find((a) => a.placement !== undefined)
          if (approval !== undefined) return { run: run!, approvalId: approval.approvalId }
          if (attempt >= 3) throw new Error(`no placed approval after ${attempt} runs; last ${run!.status}`)
          await new Promise((resolve) => setTimeout(resolve, 3_000))
        }
      }
      const approveOf = (run: RunViewModel, approvalId: string) => run.approvals.find((a) => a.approvalId === approvalId)!

      // 1. This machine, by the name the app lists ("desktop"): resolved here; a plain approve creates the Agent on this engine.
      const here = await propose("Desktop", "placement-1")
      expect(approveOf(here.run, here.approvalId).placement).toEqual({ name: "Desktop", target: "here" })
      const before = await agentNames()
      const approved = ok<RunViewModel>(await main(CHANNELS.runsApprove, { botId: "voxloom", runId: here.run.runId, approvalId: here.approvalId, expectedRevision: approveOf(here.run, here.approvalId).revision, decision: "approve" }))
      expect(approved.placed).toBeUndefined()
      expect(await agentNames()).toEqual([...before, "Scout Desktop"].sort())

      // 2. Another machine (not one Flybots knows here): resolved unknown; a plain approve is refused by the engine, in words, and creates nothing.
      const other = await propose("Mainframe", "placement-2")
      expect(approveOf(other.run, other.approvalId).placement).toEqual({ name: "Mainframe", target: "unknown" })
      const item = approveOf(other.run, other.approvalId)
      const refused = bad(await main(CHANNELS.runsApprove, { botId: "voxloom", runId: other.run.runId, approvalId: other.approvalId, expectedRevision: item.revision, decision: "approve" }))
      expect(refused.code).toBe("placement_elsewhere")
      expect(refused.message).toContain("Create here instead")
      // "there" at an unknown machine is refused by Flybots before anything is created.
      expect(bad(await main(CHANNELS.runsApprove, { botId: "voxloom", runId: other.run.runId, approvalId: other.approvalId, expectedRevision: item.revision, decision: "approve", where: "there" })).message).toContain("Flybots runs no machine named")
      expect(await agentNames()).toEqual([...before, "Scout Desktop"].sort())
      // "Create here instead": the same proposal, decided through its Change with placement: here.
      const created = ok<RunViewModel>(await main(CHANNELS.runsApprove, { botId: "voxloom", runId: other.run.runId, approvalId: other.approvalId, expectedRevision: item.revision, decision: "approve", where: "here" }))
      expect(created.placed).toBeUndefined()
      expect(await agentNames()).toEqual([...before, "Scout Desktop", "Scout Mainframe"].sort())

      // 3. The Change door: the proposal is a Change too; its view carries the same placement and the app decides it with the override.
      const third = await propose("desktop", "placement-3")
      const changes = ok<ChangeView[]>(await main(CHANNELS.changesList, { botId: "voxloom" }))
      const change = changes.find((c) => c.placement !== undefined)
      expect(change?.placement).toEqual({ name: "desktop", target: "here" })
      const decided = ok<{ status: string; change: ChangeView }>(await main(CHANNELS.changesDecide, { botId: "voxloom", changeId: change!.changeId, decision: "approve", digest: change!.digest }))
      expect(decided).toMatchObject({ status: "done", change: { state: "applied" } })
      expect(await agentNames()).toContain("Scout desktop")
      void third
    } finally { await core.stop(); model.stop() }
  }, 240_000)
})
