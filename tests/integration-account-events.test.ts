// The account event stream against a REAL `voxloom up` (the committed tree at the vendored commit, see tests/voxloom-source.ts),
// through the app's own core: the engine comes up, the service subscribes by itself, an Agent rename made on the owner door
// produces exactly the narrow `agents` hint, and what reaches the listener carries nothing else.
// NOT real here: the renderer's reaction (no Electron), key rotation on an engine restart, and an engine without the capability.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { CHANNELS, type AccountHint } from "../src/shared/ipc.ts"
import type { AgentView, Result } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { committedVoxloomProblem, extractCommittedVoxloom, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = committedVoxloomProblem()
if (problem !== null) console.warn(`[integration-account-events] skipped: ${problem}`)
else console.warn(`[integration-account-events] running against ${voxloomUnderTest()}`)
const suite = problem === null ? describe : describe.skip

const main = { sink: { send: () => true }, surface: "main" as const }
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite("account events against the real VoxLoom at the vendored commit", () => {
  test("an Agent rename on the real engine reaches the page as one narrow `agents` hint", async () => {
    const source = extractCommittedVoxloom()
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined })
    const hints: AccountHint[] = []
    core.onAccountChange((hint) => hints.push(hint))
    const door = (fn: (backend: any) => Promise<any>): Promise<any> => core.registry.call("voxloom", fn)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 20_000, "login")
      // The capability reaches the UI's gates (it drives the slow safety-net poll).
      const bots = ok<Array<{ capabilities: { accountEvents?: boolean } }>>(await core.handlers[CHANNELS.botsList]({}, main))
      expect(bots[0]!.capabilities.accountEvents).toBe(true)
      const agents = ok<AgentView[]>(await core.handlers[CHANNELS.agentsList]({ botId: "voxloom" }, main))
      const assistant = agents.find((agent) => agent.name === "Assistant")!
      const revision = async (): Promise<number> => (await door((b) => b.agents())).find((a: { ref: string }) => a.ref === assistant.ref).revision

      // The service subscribes on its own once the engine is up and logged in; give the stream a moment to open, then change something.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      hints.length = 0
      const change = await door(async (b) => b.createChange({ tool: "update_agent", args: { ref: assistant.ref, expectedRevision: await revision(), name: "Scout" } }))
      expect(change.change.state).toBe("applied")
      await waitFor(() => hints.some((hint) => hint.kind === "agents"), 15_000, "the agents hint")
      expect((await door((b) => b.agents())).find((a: { ref: string }) => a.ref === assistant.ref).name).toBe("Scout")
      // Nothing but the narrow view: botId and kind, no identifiers.
      for (const hint of hints) expect(Object.keys(hint).sort()).toEqual(["botId", "kind"])
      expect(JSON.stringify(hints)).not.toContain(assistant.agentId)
      expect(JSON.stringify(hints)).not.toContain(assistant.ownerAccountId)
      expect(hints.every((hint) => hint.botId === "voxloom")).toBe(true)
    } finally {
      await core.stop()
    }
  }, 120_000)
})
