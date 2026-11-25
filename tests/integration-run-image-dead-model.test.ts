// F3: a run with a PICTURE sent to a model whose endpoint is dead, against the real engine. A text run to the same model must fail fast; the picture
// run must reach a terminal state too (it was reported not to within 170 s in a headless pass). Times are logged. Run alone.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import type { AttachmentFiles } from "../src/main/attachments.ts"
import type { StageResultView } from "../src/shared/attachments.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, RunStartView, RunViewModel, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { startFakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, voxloomProblem } from "./voxloom-source.ts"
import { PNG_1X1, WEBP_1X1 } from "./support/pictures.ts"

afterAll(cleanup)
const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
const suite = problem === null ? describe : describe.skip
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const TERMINAL = ["completed", "failed", "cancelled", "expired", "rejected"]

suite("a run with a picture against a dead model endpoint", () => {
  test("a text run and a picture run both end, and how long each took", async () => {
    const model = startFakeModel({ selfName: "Alpha" })
    const source = extractVoxloomForTest(options)
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    writeFileSync(join(dir, "dot.png"), PNG_1X1)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const files: AttachmentFiles = { chooseOpen: async () => [], chooseSave: async () => null, clipboardImage: async () => null, confirmOpen: async () => true, openPath: async () => "" }
    const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop, attachmentFiles: files, attachmentsTempDir: join(dir, "open"),
      imageCodec: { webp: async () => ({ bytes: WEBP_1X1, width: 1, height: 1 }), reencode: async () => null } })
    const sink = { send: () => true }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, "login")
      expect(ok<{ status: string }>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } })).status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      ok(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: "sk-fake-dead-model-0123456789" } }))
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, "the model")
      const alpha = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: "6a0b0000-0000-4000-8000-000000000051", name: "Alpha", skills: [] }))
      if (alpha.status !== "done") throw new Error("no agent")
      const A = { ownerAccountId: alpha.agent.ownerAccountId, agentId: alpha.agent.agentId }
      // Declare vision so the picture is accepted at all, then kill the endpoint.
      const walk = (folder: string, depth: number, found: string[] = []): string[] => { if (depth > 6) return found; for (const entry of readdirSync(folder, { withFileTypes: true })) { const path = join(folder, entry.name); if (entry.isDirectory()) walk(path, depth + 1, found); else if (entry.name === "runtime-models.json") found.push(path) } return found }
      for (const file of walk(join(dir, "d"), 0)) { const parsed = JSON.parse(readFileSync(file, "utf8")) as { catalog: Record<string, { capabilities?: string[] }> }; for (const entry of Object.values(parsed.catalog)) entry.capabilities = [...new Set([...(entry.capabilities ?? ["text_generation"]), "image_input"])]; writeFileSync(file, JSON.stringify(parsed)) }
      // `FLYBOTS_DEAD_MODE=hang`: the endpoint accepts the connection and never answers (a black hole), instead of refusing it.
      const port = Number(new URL(model.url).port)
      model.stop()
      if (process.env.FLYBOTS_DEAD_MODE === "hang") { await new Promise((r) => setTimeout(r, 300)); const hole = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Promise<Response>(() => undefined) }); void hole }
      const took = async (label: string, payload: Record<string, unknown>): Promise<number> => {
        const t0 = Date.now()
        const started = ok<RunStartView>(await main(CHANNELS.runsStart, { botId: "voxloom", agent: A, ...payload }))
        let status = ""
        for (let i = 0; i < (process.env.FLYBOTS_DEAD_MODE === "hang" ? 240 : 400) && !TERMINAL.includes(status); i++) { status = ok<RunViewModel>(await main(CHANNELS.runsGet, { botId: "voxloom", runId: started.runId })).status; if (!TERMINAL.includes(status)) await new Promise((r) => setTimeout(r, 500)) }
        const ms = Date.now() - t0
        console.log(`[run-image-dead-model] ${label}: ${status} after ${ms} ms`)
        if (process.env.FLYBOTS_DEAD_MODE !== "hang") expect(TERMINAL).toContain(status)
        return ms
      }
      const text = await took("text", { input: "hello", conversation: "6a0b0000-0000-4000-8000-0000000000d1" })
      const [shot] = ok<StageResultView>(await main(CHANNELS.attachDrop, { scope: "run:6a0b0000-0000-4000-8000-0000000000d2", paths: [join(dir, "dot.png")] })).staged
      const picture = await took("picture", { input: "what is this", conversation: "6a0b0000-0000-4000-8000-0000000000d2", images: [shot!.handle] })
      if (process.env.FLYBOTS_DEAD_MODE !== "hang") { expect(text).toBeLessThan(60_000); expect(picture).toBeLessThan(120_000) }
    } finally { await core.stop() }
  }, 400_000)
})
