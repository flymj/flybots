// F5 against a REAL `voxloom up`: Add a model end to end, through the app's own handlers and the secure-input service.
// WHICH VOXLOOM: this needs VoxLoom V4 (changeFields, add_model_provider). While V4 is uncommitted in ../voxloom the test runs against its
// WORKING TREE, and only when asked: FLYBOTS_VOXLOOM_WORKING_TREE=1 (see tests/voxloom-source.ts). Without the variable it runs against the
// committed tree at the vendored commit, and skips itself when that commit has no `changeFields`. The first line of output says which ran.
// The model is a syntactically valid provider at a closed local port with a fake key: the server only stores it; nothing calls it here.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import type { DesktopHooks } from "../src/main/desktop.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ChangeView, ModelAddOutcome, ModelListOutcome, ModelSpecOutcome, NewAgentOutcome, Result, SecureEndedView, SecureRequestView, SecureSubmitOutcome } from "../src/shared/model.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-models] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-integration-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const bad = (result: unknown): { code: string; message: string } => { const r = result as Result<unknown>; if (r.ok) throw new Error("expected a failure"); return r.error }

suite(`Add a model against the real VoxLoom (${voxloomUnderTest(options)})`, () => {
  test("no model, Agent refused with the tool's code, Add a model through the secure-input service, a model is ready, an Agent can be created", async () => {
    console.log(`[integration-models] running against ${voxloomUnderTest(options)}`)
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const ended: SecureEndedView[] = []
    const shell = { shown: 0, closed: 0 }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => { shell.shown += 1 }, closeSecureInput: () => { shell.closed += 1 }, secureEnded: (view) => { ended.push(view) } }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const door = <T>(fn: (backend: any) => Promise<T>): Promise<T> => core.registry.call("voxloom", fn)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      expect(core.sidecar.view.ready).toMatchObject({ model: "missing" })
      const bots = ok<Array<{ capabilities: { changeFields: boolean } }>>(await main(CHANNELS.botsList))
      expect(bots[0]!.capabilities.changeFields).toBe(true)
      expect(describeStatus(core.status(), { canAddModel: true }).addModel).toBe(true)

      // 1. The app's creation path on a modelless server: the tool's own code, no message parsing.
      const refused = bad(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "11111111-aaaa-bbbb-cccc-000000000001", name: "Scout", skills: [] }))
      expect(refused.code).toBe("default_model_unavailable")
      // ...and the model list says why: there is no configured LLM model to choose (auto-discovered local ACP CLIs may appear, never as default).
      const empty = ok<ModelListOutcome>(await main(CHANNELS.modelsList, { botId: "voxloom" }))
      expect(empty.status).toBe("listed")
      if (empty.status !== "listed") return
      const isAcp = (id: string) => id.startsWith("acp:")
      expect(empty.models.filter((m) => !isAcp(m.id))).toEqual([])
      expect(empty.models.filter((m) => m.isDefault)).toEqual([])
      // This engine (SDK 1.4.17+) says whether its executor has read the model configuration: the page may say "loading the new model" from it.
      expect(typeof (empty as { executorCurrent?: unknown }).executorCurrent).toBe("boolean")

      // 2. The form comes from the server's own schema.
      const spec = ok<ModelSpecOutcome>(await main(CHANNELS.modelsSpec, { botId: "voxloom" }))
      expect(spec.status).toBe("ready")
      if (spec.status !== "ready") return
      expect(spec.fields.map((f) => f.name)).toEqual(["providerId", "label", "baseUrl", "apiFormat", "models"])
      expect(spec.fields.find((f) => f.name === "apiFormat")).toMatchObject({ kind: "choice" })

      // 3. The server's own validation is shown inline; nothing opened.
      const invalid = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "bad id", label: "L", baseUrl: "http://127.0.0.1:9/v1", models: ["m1"] } }))
      expect(invalid.status).toBe("invalid")
      expect(shell.shown).toBe(0)

      // 4. A valid request: an app-origin Change with fields, always pending, and the window opened for it.
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "local", label: "Local", baseUrl: "http://127.0.0.1:9/v1", models: ["m1", "m2"] } }))
      expect(added.status).toBe("awaiting_key")
      if (added.status !== "awaiting_key") return
      expect(shell.shown).toBe(1)
      const listed = ok<ChangeView[]>(await main(CHANNELS.changesList, { botId: "voxloom" }))
      const change = listed.find((c) => c.changeId === added.changeId)!
      expect(change).toMatchObject({ origin: "app", state: "pending", tier: "confirm", fields: [{ name: "apiKey", secret: true }] })
      expect(JSON.stringify(change)).not.toContain("add_model_provider")

      // 5. The chat window cannot read or submit; the secure window sees host-written facts only.
      expect(bad(await main(CHANNELS.secureRequest)).code).toBe("not_granted")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(view.fields).toEqual([{ name: "apiKey", label: expect.any(String), secret: true }])
      expect(JSON.stringify(view)).not.toContain(KEY)

      // 6. Without fields the server refuses the approval (door call), and wrong or missing fields are refused before the server by the app.
      const raw = await door<any>((b) => b.getChange(added.changeId))
      const noFields = await door((b) => b.decideChange(added.changeId, { decision: "approve", digest: raw.digest })).catch((e: { code: string }) => e)
      expect((noFields as { code: string }).code).toBe("invalid_request")
      expect(bad(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { wrongName: KEY } })).message).toContain("apiKey")
      const serverRefusal = await door((b) => b.decideChange(added.changeId, { decision: "approve", digest: raw.digest, fields: { apiKey: KEY, extra: "x" } })).catch((e: Error) => e)
      expect((serverRefusal as Error).message).not.toContain(KEY)
      expect((await door<any>((b) => b.getChange(added.changeId))).state).toBe("pending")

      // 7. Submit: applied; the window is closed; the follow-up says what happened; the status line's "no model" is gone.
      expect(ok<SecureSubmitOutcome>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      expect(shell.closed).toBe(1)
      expect(ended).toHaveLength(1)
      expect(ended[0]).toMatchObject({ status: "applied", changeId: added.changeId, model: { restart: "not_needed" } })
      expect(JSON.stringify(ended)).not.toContain(KEY)
      expect(core.sidecar.view.ready?.model).toBe("ready")
      expect(describeStatus(core.status(), { canAddModel: true }).addModel).toBeUndefined()
      const after = await door<any>((b) => b.getChange(added.changeId))
      expect(after.state).toBe("applied")
      expect(JSON.stringify(after)).not.toContain(KEY)

      // 8. The server has a model now: creating an Agent through the app path succeeds where step 1 was refused.
      const created = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "11111111-aaaa-bbbb-cccc-000000000001", name: "Scout", skills: [] }))
      expect(created).toMatchObject({ status: "done", agent: { name: "Scout" } })
      if (created.status !== "done") return

      // 9. The models the app can offer: both configured provider models, one of them the default, ids and labels only.
      const models = ok<ModelListOutcome>(await main(CHANNELS.modelsList, { botId: "voxloom" }))
      expect(models.status).toBe("listed")
      if (models.status !== "listed") return
      const providerModels = models.models.filter((m) => !isAcp(m.id))
      expect(providerModels).toHaveLength(2)
      // The executor reads the new model configuration when it is idle: the engine's own flag turns true (no timer of the app's decides it).
      for (let i = 0; i < 100 && !(await (async () => { const again = ok<ModelListOutcome>(await main(CHANNELS.modelsList, { botId: "voxloom" })); return again.status === "listed" && again.executorCurrent === true })()); i++) await new Promise((resolve) => setTimeout(resolve, 200))
      expect(ok<ModelListOutcome>(await main(CHANNELS.modelsList, { botId: "voxloom" }))).toMatchObject({ status: "listed", executorCurrent: true })
      expect(providerModels.filter((m) => m.isDefault)).toHaveLength(1)
      expect(JSON.stringify(models)).not.toContain("127.0.0.1")
      expect(JSON.stringify(models)).not.toContain(KEY)
      const other = providerModels.find((m) => !m.isDefault)!
      // 10. A bot with the other model: the server stores exactly that model; an id it does not list is refused before anything is created.
      const pinned = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "11111111-aaaa-bbbb-cccc-000000000002", name: "Pinned", skills: [], model: other.id }))
      expect(pinned.status).toBe("done")
      if (pinned.status !== "done") return
      const rows = await door<Array<{ ref: string; modelId?: string; modelSource?: unknown }>>((b) => b.agents())
      expect(rows.find((a) => a.ref === pinned.agent.ref)).toMatchObject({ modelSource: "explicit", modelId: other.id })
      // The Agent made without a model follows the default and pins nothing.
      expect(rows.find((a) => a.ref === created.agent.ref)).toMatchObject({ modelSource: "platform_default" })
      expect(rows.find((a) => a.ref === created.agent.ref)).not.toHaveProperty("modelId")
      const before = (await door<unknown[]>((b) => b.agents())).length
      expect(bad(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "11111111-aaaa-bbbb-cccc-000000000003", name: "Nope", skills: [], model: "local:not-listed" })).code).toBe("model_unavailable")
      expect((await door<unknown[]>((b) => b.agents())).length).toBe(before)

      // 11. The header's model choice on the real server: pin the default-following Agent, then let it follow the default again.
      const row = async (ref: string) => (await door<Array<{ ref: string; modelId?: string; modelSource?: unknown }>>((b) => b.agents())).find((a) => a.ref === ref)
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetModel, { botId: "voxloom", ref: created.agent.ref, model: other.id }))).toEqual({ status: "done" })
      expect(await row(created.agent.ref)).toMatchObject({ modelSource: "explicit", modelId: other.id })
      const views = ok<Array<{ ref: string; model?: unknown }>>(await main(CHANNELS.agentsList, { botId: "voxloom" }))
      expect(views.find((v) => v.ref === created.agent.ref)?.model).toEqual({ kind: "pinned", id: other.id })
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetModel, { botId: "voxloom", ref: created.agent.ref, model: other.id }))).toEqual({ status: "unchanged" })
      expect(ok<{ status: string }>(await main(CHANNELS.agentsSetModel, { botId: "voxloom", ref: created.agent.ref, model: null }))).toEqual({ status: "done" })
      expect(await row(created.agent.ref)).toMatchObject({ modelSource: "platform_default" })
      expect(await row(created.agent.ref)).not.toHaveProperty("modelId")
      // Nothing waits in the inbox: each pick was one Change, approved.
      expect(ok<ChangeView[]>(await main(CHANNELS.changesList, { botId: "voxloom" })).filter((c) => c.state === "pending")).toEqual([])
    } finally { await core.stop() }
  }, 180_000)
})
