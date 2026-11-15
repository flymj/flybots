// F4a against a REAL `voxloom up`, started from the sibling checkout's committed tree at the vendored commit (see
// tests/voxloom-source.ts). No model is configured there, so what is executed is the control plane's own behaviour:
// a management run is admitted (and then ends with VoxLoom's `personal_model_unavailable`), and Changes created on the
// owner door are listed, decided with their digest and undone through the app's own IPC handlers and card reducer.
// NOT executed here (needs a model): a model proposing a Change in a run, and host approvals of a held MCP call; those are
// covered with fakes in tests/changes.test.ts and recorded as unverified against a real model in the F4a report.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { AgentView, ChangeActionOutcome, ChangeView, Result, RunStartView, RunStreamMessage } from "../src/shared/model.ts"
import { cardKind, changesReducer, initialChanges, settledState } from "../src/renderer/state/changes.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { committedVoxloomProblem, extractCommittedVoxloom, vendoredCommit } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = committedVoxloomProblem()
if (problem !== null) console.warn(`[integration-changes] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip

const main = { sink: { send: () => true }, surface: "main" as const }
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite(`management runs and Changes against the real VoxLoom at the vendored commit`, () => {
  test("a management run is admitted; a pending Change is listed, refused on a stale digest, approved; an applied Change is undone", async () => {
    const source = extractCommittedVoxloom()
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined })
    const call = (channel: keyof typeof core.handlers, payload?: unknown, surface: "main" | "quick" = "main") => core.handlers[channel](payload, { ...main, surface })
    /** What the owner's other doors do (F4b will do this from the app): a configuration write through `createChange`. */
    const door = (fn: (backend: any) => Promise<any>): Promise<any> => core.registry.call("voxloom", fn)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 20_000, "login")
      expect(vendoredCommit()).toMatch(/^[0-9a-f]{40}$/u)

      // 1. Capabilities reach the UI's gates.
      const bots = ok<Array<{ capabilities: { management: boolean; changes: boolean; hostApprovals: boolean } }>>(await call(CHANNELS.botsList))
      expect(bots[0]!.capabilities).toMatchObject({ management: true, changes: true, hostApprovals: true })
      const agents = ok<AgentView[]>(await call(CHANNELS.agentsList, { botId: "voxloom" }))
      const assistant = agents.find((agent) => agent.name === "Assistant")!
      const target = { ownerAccountId: assistant.ownerAccountId, agentId: assistant.agentId }

      // 2. A management run is admitted (the server did not refuse `management` with scope_required/unsupported) and ends at the missing model.
      const messages: RunStreamMessage[] = []
      const sink: RunSink = { send: (_channel, message) => { messages.push(message); return true } }
      const started = ok<RunStartView>(await core.handlers[CHANNELS.runsStart]({ botId: "voxloom", agent: target, input: "which models do I have?", conversation: "f4a-1", management: true }, { sink, surface: "main" }))
      expect(started.management).toEqual({ asked: true })
      await core.handlers[CHANNELS.runsAttach]({ botId: "voxloom", runId: started.runId }, { sink, surface: "main" })
      await waitFor(() => messages.some((message) => message.type === "end"), 40_000, "management run end")
      const terminal = messages.flatMap((message) => (message.type === "event" && message.event.event.kind === "terminal" ? [message.event.event as { code: string; reasonCode?: string }] : []))[0]
      expect(terminal).toMatchObject({ code: "failed", reasonCode: "personal_model_unavailable" })
      const ended = messages.find((message) => message.type === "end") as Extract<RunStreamMessage, { type: "end" }>
      expect(ended.run?.changes).toEqual([])
      // The same message from quick ask never asks, whatever its page claims.
      const quick = ok<RunStartView>(await core.handlers[CHANNELS.runsStart]({ botId: "voxloom", agent: target, input: "hi", conversation: "f4a-2", management: true }, { sink: { send: () => true }, surface: "quick" }))
      expect(quick.management).toEqual({ asked: false, reason: "quick_ask" })
      expect(await call(CHANNELS.changesList, { botId: "voxloom" }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })

      // 3. A pending Change: an Agent the owner deletes needs their approval (irreversible). Set it up the way another door would.
      const revision = async (ref: string): Promise<number> => (await door((b) => b.agents())).find((agent: { ref: string }) => agent.ref === ref).revision
      const made = await door((b) => b.createChange({ tool: "create_agent", args: { name: "Scratch", model: "platform:default", idempotencyKey: "f4a-scratch" } }))
      const scratchRef: string = made.result.ref
      await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: scratchRef, expectedRevision: await revision(scratchRef), enabled: false } }))
      const pendingRaw = await door(async (b) => b.createChange({ tool: "delete_agent", args: { ref: scratchRef, expectedRevision: await revision(scratchRef) } }))
      expect(pendingRaw.change.state).toBe("pending")

      let state = initialChanges
      const listed = ok<ChangeView[]>(await call(CHANNELS.changesList, { botId: "voxloom" }))
      expect(listed.map((change) => change.changeId)).toContain(pendingRaw.change.changeId)
      state = changesReducer(state, { type: "inbox_loaded", changes: listed })
      const pending = state.entries[pendingRaw.change.changeId]!.change
      expect(pending).toMatchObject({ origin: "app", state: "pending", tier: "confirm", fields: [], undoable: false })
      expect(pending.runId).toBeUndefined() // an app-origin Change has no run
      expect(cardKind(pending, Date.now())).toBe("confirm")
      expect(pending.items[0]).toMatchObject({ action: "change" })
      expect(JSON.stringify(pending)).not.toContain("delete_agent") // no tool name reaches the page

      // 4. A decision on a digest that is not the Change's own is refused by the server, and the card is given the Change as it stands.
      const wrong = ok<ChangeActionOutcome>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: pending.changeId, decision: "approve", digest: "0".repeat(64) }))
      expect(wrong).toMatchObject({ status: "refreshed", reason: "confirmation_mismatch", change: { state: "pending", digest: pending.digest } })
      state = changesReducer(changesReducer(state, { type: "busy", id: pending.changeId, action: "approve" }), { type: "outcome", id: pending.changeId, outcome: wrong })
      expect(state.entries[pending.changeId]!.notice).toMatchObject({ kind: "digest_changed" })

      // 5. Approve with the right digest: the server applies it.
      const approved = ok<ChangeActionOutcome>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: pending.changeId, decision: "approve", digest: pending.digest }))
      expect(approved.status).toBe("done")
      expect(approved.change.state).toBe("applied")
      expect((await door((b) => b.agents())).some((agent: { ref: string }) => agent.ref === scratchRef)).toBe(false)
      // Deciding again is refused by the server (revision_conflict); the card is given the Change as it stands, still applied.
      const again = ok<ChangeActionOutcome>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: pending.changeId, decision: "approve", digest: pending.digest }))
      expect(again).toMatchObject({ status: "refreshed", reason: "revision_conflict", change: { state: "applied" } })

      // 6. Reject another pending Change: settled as rejected, nothing deleted.
      const other = await door((b) => b.createChange({ tool: "create_agent", args: { name: "Keep", model: "platform:default", idempotencyKey: "f4a-keep" } }))
      const keepRef: string = other.result.ref
      await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: keepRef, expectedRevision: await revision(keepRef), enabled: false } }))
      const second = await door(async (b) => b.createChange({ tool: "delete_agent", args: { ref: keepRef, expectedRevision: await revision(keepRef) } }))
      const rejected = ok<ChangeActionOutcome>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: second.change.changeId, decision: "reject", digest: second.change.digest }))
      expect(rejected.change.state).toBe("rejected")
      expect(settledState(rejected.change, Date.now())).toBe("rejected")
      expect((await door((b) => b.agents())).some((agent: { ref: string }) => agent.ref === keepRef)).toBe(true)

      // 7. An applied Change with an inverse is a receipt with Undo; undoing it restores the Agent. A moved Agent refuses the undo.
      const first = await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: assistant.ref, expectedRevision: await revision(assistant.ref), name: "Scout" } }))
      const receipt = ok<ChangeView>(await call(CHANNELS.changesGet, { botId: "voxloom", changeId: first.change.changeId }))
      expect(cardKind(receipt, Date.now())).toBe("receipt")
      expect(receipt.undoable).toBe(true)
      const undone = ok<ChangeActionOutcome>(await call(CHANNELS.changesUndo, { botId: "voxloom", changeId: receipt.changeId }))
      expect(undone.status).toBe("done")
      expect(undone.change.undoneAt).not.toBeNull()
      expect(settledState(undone.change, Date.now())).toBe("undone")
      expect((await door((b) => b.agents())).find((agent: { ref: string }) => agent.ref === assistant.ref).name).toBe("Assistant")

      const renamed = await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: assistant.ref, expectedRevision: await revision(assistant.ref), name: "First" } }))
      await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: assistant.ref, expectedRevision: await revision(assistant.ref), name: "Second" } }))
      const moved = ok<ChangeActionOutcome>(await call(CHANNELS.changesUndo, { botId: "voxloom", changeId: renamed.change.changeId }))
      expect(moved).toMatchObject({ status: "refreshed", reason: "revision_conflict", change: { undoable: false } })

      // 8. A Change the server does not hold is said plainly.
      const gone = await call(CHANNELS.changesGet, { botId: "voxloom", changeId: "00000000-0000-0000-0000-000000000000" }) as { ok: false; error: { code: string; message: string } }
      expect(gone.error.code).toBe("not_found")
      expect(gone.error.message).toContain("Ask the Agent again")
    } finally {
      await core.stop()
    }
  }, 240_000)
})
