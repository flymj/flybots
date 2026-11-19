// The thinking-effort chain against a REAL `voxloom up`: Create carries an effort, the header's pick goes through the server's own
// Change tiers (a decrease applies at once, an increase is one pending Change the pick approves), and a level the model does not
// offer is refused before anything is written. WHICH VOXLOOM: the committed tree at the vendored commit, or the sibling's working
// tree when asked: FLYBOTS_VOXLOOM_WORKING_TREE=1 (see tests/voxloom-source.ts).
// The model is a syntactically valid provider at a closed local port with a fake key: the server only stores it; nothing calls it here.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import type { DesktopHooks } from "../src/main/desktop.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { AgentView, ChangeView, ModelAddOutcome, ModelListOutcome, NewAgentOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-effort] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-integration-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const bad = (result: unknown): { code: string; message: string } => { const r = result as Result<unknown>; if (r.ok) throw new Error("expected a failure"); return r.error }

suite(`thinking effort against the real VoxLoom (${voxloomUnderTest(options)})`, () => {
  test("Create with auto, back to the default, up through a confirmed Change; a level without a profile writes nothing", async () => {
    console.log(`[integration-effort] running against ${voxloomUnderTest(options)}`)
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const door = <T>(fn: (backend: any) => Promise<T>): Promise<T> => core.registry.call("voxloom", fn)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)

      // A model the runtime has no reasoning profile for: the list carries none, so the page offers no effort select for it.
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "local", label: "Local", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"] } }))
      expect(added.status).toBe("awaiting_key")
      if (added.status !== "awaiting_key") return
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 30_000, "the model to be ready")
      const models = ok<ModelListOutcome>(await main(CHANNELS.modelsList, { botId: "voxloom" }))
      expect(models.status).toBe("listed")
      if (models.status !== "listed") return
      expect(models.models.every((m) => m.reasoning === undefined)).toBe(true)

      // Create with auto: the runtime always admits it, whatever the profile.
      const created = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "22222222-aaaa-bbbb-cccc-000000000001", name: "Thinker", skills: [], thinkingEffort: "auto" }))
      expect(created.status).toBe("done")
      if (created.status !== "done") return
      const row = async (ref: string) => (await door<Array<{ ref: string; thinkingEffort?: string | null }>>((b) => b.agents())).find((a) => a.ref === ref)
      expect(await row(created.agent.ref)).toMatchObject({ thinkingEffort: "auto" })
      const views = ok<AgentView[]>(await main(CHANNELS.agentsList, { botId: "voxloom" }))
      expect(views.find((v) => v.ref === created.agent.ref)?.thinkingEffort).toBe("auto")

      // Down to the model default: the direct tier applies at once; asking again changes nothing.
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: created.agent.ref, effort: null }))).toEqual({ status: "done" })
      expect(await row(created.agent.ref)).toMatchObject({ thinkingEffort: null })
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: created.agent.ref, effort: null }))).toEqual({ status: "unchanged" })

      // Up to auto: the confirm tier — one pending Change, exactly the effort, approved with its own digest; nothing waits after.
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: created.agent.ref, effort: "auto" }))).toEqual({ status: "done" })
      expect(await row(created.agent.ref)).toMatchObject({ thinkingEffort: "auto" })
      expect(ok<ChangeView[]>(await main(CHANNELS.changesList, { botId: "voxloom" })).filter((c) => c.state === "pending")).toEqual([])

      // A concrete level the model's (absent) profile does not offer: refused before any write, on both doors.
      expect(bad(await main(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: created.agent.ref, effort: "high" })).code).toBe("effort_unsupported")
      expect(await row(created.agent.ref)).toMatchObject({ thinkingEffort: "auto" })
      const before = (await door<unknown[]>((b) => b.agents())).length
      expect(bad(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "22222222-aaaa-bbbb-cccc-000000000002", name: "Nope", skills: [], thinkingEffort: "low" })).code).toBe("effort_unsupported")
      expect((await door<unknown[]>((b) => b.agents())).length).toBe(before)
    } finally { await core.stop() }
  }, 180_000)
})