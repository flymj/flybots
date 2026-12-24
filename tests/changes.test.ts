import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { toChangeView, toRunView } from "../src/main/project.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ChangeView } from "../src/shared/model.ts"
import { secureDeps, changeInfo, FakeA2aBackend, FakeBackend, FakeBot, FakeChangesBackend, runView } from "./fakes.ts"

function setup(backend: FakeBackend = new FakeChangesBackend(), options: { a2a?: boolean } = {}) {
  const bot = options.a2a === true
    ? { id: "peer", kind: "a2a" as const, name: "Peer", backend: async () => backend, refreshCredential: async () => false, describe: async () => ({ id: "peer", kind: "a2a" as const, name: "Peer", capabilities: null, removable: true, hasKey: false }) }
    : new FakeBot("voxloom", backend)
  const registry = new BackendRegistry([bot])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined })
  const sink = { send: () => true }
  const botId = bot.id
  return { backend, botId, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }) }
}
const value = <T>(result: unknown): T => { const r = result as { ok: boolean; value: T; error?: unknown }; if (!r.ok) throw new Error(`not ok: ${JSON.stringify(r.error)}`); return r.value }

describe("the Change projection", () => {
  test("only host-written fields cross: no tool, no arguments, no unknown fields; text is bounded", () => {
    const view = toChangeView({ ...changeInfo(), tool: "update_agent", args: { secret: "leak" }, extra: "leak2", summary: "s".repeat(5_000) } as never)
    const json = JSON.stringify(view)
    expect(json).not.toContain("leak")
    expect(json).not.toContain("update_agent")
    expect(view.summary).toHaveLength(2_000)
    expect(view).toMatchObject({ changeId: "chg-1", origin: "model", state: "pending", digest: "dig-1", fields: [], undoable: false, items: [{ label: "Instructions", action: "change", before: "Be brief.", text: "Be brief and kind to everyone you meet." }] })
  })

  test("an unknown state stays visible as unknown; unreadable fields still mean needs input", () => {
    expect(toChangeView(changeInfo({ state: "frozen" as never })).state).toBe("unknown")
    // Only a connection the Agent proposed in the conversation opens the secure window by itself.
    const fields = [{ name: "webhook", label: "Webhook", secret: true }]
    const robot = { ...changeInfo(), origin: "model", tool: "voxloom_admin.add_dingtalk_webhook_robot", fields }
    expect(toChangeView(robot as never).opensInput).toBe(true)
    for (const other of [{ ...robot, origin: "app" }, { ...robot, fields: [] }, { ...robot, tool: "voxloom_admin.add_model_provider" }]) expect(toChangeView(other as never).opensInput).toBeUndefined()
    const odd = toChangeView({ ...changeInfo(), fields: [{ nope: 1 }] } as never)
    expect(odd.fields.length).toBeGreaterThan(0)
    const real = toChangeView({ ...changeInfo(), fields: [{ name: "apiKey", label: "API key", secret: true }] } as never)
    expect(real.fields).toEqual([{ name: "apiKey", label: "API key", secret: true }])
  })

  test("a failure code and the server's outcome line are kept; the run view carries its Changes", () => {
    const view = toRunView(runView({ changes: [changeInfo({ state: "failed", outcome: "It did not work.", failure: { code: "conflict" } })] }))
    expect(view.changes).toHaveLength(1)
    expect(view.changes[0]).toMatchObject({ state: "failed", outcome: "It did not work.", failureCode: "conflict" })
    expect(toRunView(runView()).changes).toEqual([])
  })
})

describe("host approvals follow the capability", () => {
  const run = runView({
    status: "waiting_for_approval",
    selfApprovals: [{ approvalId: "s1", kind: "agent_config", state: "pending", revision: 4, agentRevision: 2, items: [{ key: "k", field: "name", label: "Name", action: "change", tier: "confirm", before: "A", after: "B" }], createdAt: 1, expiresAt: 9, outcome: null }] as never,
    mcpApprovals: [{ approvalId: "m1", kind: "mcp_tool", state: "pending", revision: 7, agentName: "Scout", serverId: "docs", tool: "delete_page", argsSummary: "page=12", level: "high", reason: "destructive", createdAt: 1, expiresAt: 9, outcome: null }] as never,
  })

  test("with hostApprovals they are actionable and typed, with their own revision", () => {
    const view = toRunView(run, { hostApprovals: true })
    expect(view.approvals).toEqual([
      { approvalId: "s1", consoleOnly: false, revision: 4, detail: { kind: "agent_config", expiresAt: 9, items: [{ label: "Name", action: "change", before: "A", after: "B" }] } },
      { approvalId: "m1", consoleOnly: false, revision: 7, detail: { kind: "mcp_tool", agentName: "Scout", server: "docs", tool: "delete_page", args: "page=12", level: "high", reason: "destructive", expiresAt: 9 } },
    ])
  })

  test("without it they keep the Console-only mark and carry no typed detail", () => {
    const view = toRunView(run)
    expect(view.approvals.map((item) => item.consoleOnly)).toEqual([true, true])
    expect(view.approvals.every((item) => item.detail === undefined && item.revision === undefined)).toBe(true)
  })

  test("runs.get follows what the server advertises", async () => {
    const withCap = new FakeBackend(); withCap.run = run
    expect(value<{ approvals: Array<{ consoleOnly: boolean }> }>(await setup(withCap).call(CHANNELS.runsGet, { botId: "voxloom", runId: "run-1" })).approvals.map((a) => a.consoleOnly)).toEqual([false, false])
    const without = new FakeBackend(); without.run = run
    without.metaValue = { ...without.metaValue, api: { agent: { major: 1, revision: 3 } }, capabilities: { conversations: true } }
    expect(value<{ approvals: Array<{ consoleOnly: boolean }> }>(await setup(without).call(CHANNELS.runsGet, { botId: "voxloom", runId: "run-1" })).approvals.map((a) => a.consoleOnly)).toEqual([true, true])
  })
})

describe("changes handlers", () => {
  test("list defaults to pending, get returns one, both as ChangeViews", async () => {
    const s = setup()
    const backend = s.backend as FakeChangesBackend
    backend.add(changeInfo()); backend.add(changeInfo({ changeId: "chg-2", state: "applied", undoable: true }))
    expect(value<ChangeView[]>(await s.call(CHANNELS.changesList, { botId: "voxloom" })).map((c) => c.changeId)).toEqual(["chg-1"])
    expect(value<ChangeView[]>(await s.call(CHANNELS.changesList, { botId: "voxloom", state: "applied" })).map((c) => c.changeId)).toEqual(["chg-2"])
    expect(value<ChangeView>(await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "chg-2" })).undoable).toBe(true)
  })

  test("approve quotes the digest it was given; the Change comes back applied", async () => {
    const s = setup()
    const backend = s.backend as FakeChangesBackend
    backend.add(changeInfo())
    const outcome = value<{ status: string; change: ChangeView }>(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve", digest: "dig-1" }))
    expect(outcome).toMatchObject({ status: "done", change: { state: "applied", undoable: true } })
    expect(backend.decisions).toEqual([{ id: "chg-1", decision: "approve", digest: "dig-1" }])
  })

  test("confirmation_mismatch refetches and re-shows the Change; nothing is applied", async () => {
    const s = setup()
    const backend = s.backend as FakeChangesBackend
    backend.add(changeInfo({ digest: "dig-2", items: [{ key: "instructions", field: "instructions", label: "Instructions", action: "change", before: "x", after: "new text", text: "new text, longer" }] }))
    const outcome = value<{ status: string; reason: string; change: ChangeView }>(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve", digest: "dig-1" }))
    expect(outcome).toMatchObject({ status: "refreshed", reason: "confirmation_mismatch", change: { state: "pending", digest: "dig-2" } })
    expect(backend.changes.get("chg-1")!.state).toBe("pending")
  })

  test("undo of an applied Change; revision_conflict shows the Change as it stands", async () => {
    const s = setup()
    const backend = s.backend as FakeChangesBackend
    backend.add(changeInfo({ state: "applied", undoable: true }))
    expect(value(await s.call(CHANNELS.changesUndo, { botId: "voxloom", changeId: "chg-1" }))).toMatchObject({ status: "done", change: { undoneAt: 2_000, undoable: false } })
    backend.add(changeInfo({ changeId: "chg-2", state: "applied", undoable: false }))
    expect(value(await s.call(CHANNELS.changesUndo, { botId: "voxloom", changeId: "chg-2" }))).toMatchObject({ status: "refreshed", reason: "revision_conflict", change: { changeId: "chg-2", undoable: false } })
  })

  test("a decision that hits revision_conflict is shown as it stands now (stale)", async () => {
    const s = setup()
    const backend = s.backend as FakeChangesBackend
    backend.add(changeInfo({ state: "stale" }))
    backend.failures.decideChange = [new AgentApiError("revision_conflict", "The Agent moved.", 409)]
    expect(value(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve", digest: "dig-1" }))).toMatchObject({ status: "refreshed", reason: "revision_conflict", change: { state: "stale" } })
  })

  test("a Change the server forgot is said plainly with what to do; other errors pass through", async () => {
    const s = setup()
    const gone = await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "nope" }) as { ok: false; error: { code: string; message: string } }
    expect(gone.error.code).toBe("not_found")
    expect(gone.error.message).toContain("Ask the Agent again")
    ;(s.backend as FakeChangesBackend).failures.listChanges = [new AgentApiError("scope_required", "usage key", 403)]
    expect(await s.call(CHANNELS.changesList, { botId: "voxloom" })).toEqual({ ok: false, error: { code: "scope_required", message: "usage key" } })
  })

  test("an older server is refused in this app's words, not with a 404", async () => {
    const backend = new FakeChangesBackend()
    backend.metaValue = { ...backend.metaValue, api: { agent: { major: 1, revision: 3 } }, capabilities: { conversations: true } }
    const result = await setup(backend).call(CHANNELS.changesList, { botId: "voxloom" }) as { ok: false; error: { code: string; message: string } }
    expect(result.error.code).toBe("unsupported")
    expect(result.error.message).toContain("too old")
    expect(backend.calls).not.toContain("listChanges")
  })

  test("an A2A bot has no Changes, and no call reaches it", async () => {
    const backend = new FakeA2aBackend()
    const s = setup(backend, { a2a: true })
    for (const [channel, payload] of [[CHANNELS.changesList, { botId: "peer" }], [CHANNELS.changesGet, { botId: "peer", changeId: "c" }], [CHANNELS.changesDecide, { botId: "peer", changeId: "c", decision: "approve", digest: "d" }], [CHANNELS.changesUndo, { botId: "peer", changeId: "c" }]] as const) {
      expect(await s.call(channel, payload)).toMatchObject({ ok: false, error: { code: "unsupported" } })
    }
    expect(backend.calls).toEqual([])
  })

  test("the quick-ask window cannot reach any of them", async () => {
    const s = setup()
    for (const [channel, payload] of [[CHANNELS.changesList, { botId: "voxloom" }], [CHANNELS.changesGet, { botId: "voxloom", changeId: "c" }], [CHANNELS.changesDecide, { botId: "voxloom", changeId: "c", decision: "approve", digest: "d" }], [CHANNELS.changesUndo, { botId: "voxloom", changeId: "c" }]] as const) {
      expect(await s.call(channel, payload, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
    expect((s.backend as FakeChangesBackend).calls).toEqual([])
  })
})
