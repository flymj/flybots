// Agent bundles against the REAL `voxloom up` from the sibling checkout (through a wrapper script standing in for the
// installed binary), on a throwaway data directory: export the default Agent with no memory to a file through the app's
// own export path, read it back through preview, confirm the import, and find a second Agent. No model is needed.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { readBundleFile, writeBundleFile } from "../src/main/bundle-files.ts"
import type { BundleFiles } from "../src/main/bundles.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { AgentView, BundleConfirmOutcome, BundleExportOutcome, BundlePreviewOutcome, Result } from "../src/shared/model.ts"
import { cleanup, script, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)

const voxloomMain = join(import.meta.dir, "..", "..", "voxloom", "src", "main.ts")
const available = existsSync(voxloomMain) && existsSync(join(import.meta.dir, "..", "..", "voxloom", "node_modules"))
const suite = available ? describe : describe.skip

suite("Agent bundles against the real `voxloom up` (sibling checkout)", () => {
  test("export the default Agent (memory none), preview the file, confirm: a second Agent exists", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `exec ${process.execPath} ${voxloomMain} "$@"`)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", PATH: process.env.PATH, VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const target = join(dir, "exported.vxagent")
    // The native dialogs are replaced by fixed answers; the file layer is the real one.
    const files: BundleFiles = {
      chooseSavePath: async () => ({ path: target, exists: false }),
      chooseOpenPath: async () => target,
      read: readBundleFile,
      write: writeBundleFile,
    }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 45_000 }, appVersion: "test", openExternal: () => undefined, bundleFiles: files })
    const ctx = { sink: { send: () => true }, surface: "main" as const }
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 15_000, "login state")
      const listed = async (): Promise<AgentView[]> => ((await core.handlers[CHANNELS.agentsList]({ botId: "voxloom" }, ctx)) as { value: AgentView[] }).value
      const before = await listed()
      const assistant = before.find((agent) => agent.name === "Assistant")!
      expect(assistant.owned).toBe(true)
      const bots = (await core.handlers[CHANNELS.botsList](undefined, ctx)) as { value: Array<{ capabilities: { bundles: boolean } }> }
      expect(bots.value[0]!.capabilities.bundles).toBe(true)

      // Export: the app's own handler, the real server, the real file layer.
      const exported = (await core.handlers[CHANNELS.bundlesExport]({ botId: "voxloom", agent: { ownerAccountId: assistant.ownerAccountId, agentId: assistant.agentId }, memory: "none", knowledge: "none" }, ctx)) as Result<BundleExportOutcome>
      expect(exported).toMatchObject({ ok: true, value: { saved: true, fileName: "exported.vxagent" } })
      expect(statSync(target).mode & 0o777).toBe(0o600)
      expect(readFileSync(target).subarray(0, 2).toString()).toBe("PK")
      expect(JSON.stringify(exported)).not.toContain(dir)

      // Preview: the plan comes back, the bytes do not.
      const previewed = (await core.handlers[CHANNELS.bundlesImportPreview]({ botId: "voxloom" }, ctx)) as Result<BundlePreviewOutcome>
      expect(previewed.ok).toBe(true)
      const ready = (previewed as { value: Extract<BundlePreviewOutcome, { status: "ready" }> }).value
      expect(ready.status).toBe("ready")
      expect(ready.plan.agentName).toBe("Assistant")
      expect(ready.plan.memory).toBeNull()
      expect(ready.plan.integrity).toContain("unsigned")
      expect(ready.plan.confirm).toMatch(/^[0-9a-f]{64}$/u)
      expect(JSON.stringify(ready)).not.toContain(dir)

      // Confirm: a NEW Agent in the same account; the original is untouched.
      const confirmed = (await core.handlers[CHANNELS.bundlesImportConfirm]({ handle: ready.handle, confirm: ready.plan.confirm }, ctx)) as Result<BundleConfirmOutcome>
      expect(confirmed).toMatchObject({ ok: true, value: { status: "imported" } })
      const imported = (confirmed as { value: Extract<BundleConfirmOutcome, { status: "imported" }> }).value.result
      const after = await listed()
      expect(after).toHaveLength(before.length + 1)
      expect(after.find((agent) => agent.ref === imported.agent.ref)).toMatchObject({ owned: true })
      expect(after.find((agent) => agent.agentId === assistant.agentId)).toBeDefined()
      expect(imported.agent.agentId).not.toBe(assistant.agentId)

      // The handle was one-use.
      expect(await core.handlers[CHANNELS.bundlesImportConfirm]({ handle: ready.handle, confirm: ready.plan.confirm }, ctx)).toMatchObject({ ok: false, error: { code: "not_found" } })
    } finally {
      await core.stop()
    }
  }, 150_000)
})
