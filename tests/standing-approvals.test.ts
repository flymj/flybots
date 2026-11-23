// Standing approvals (design D5): the extended decision union, the standing-scope projection, and the main-process
// forwarding of list/set/revoke to VoxLoom's control tools through the generic `createChange` invoke path.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type ChangeInfo, type RunView } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import type { ChangeActionOutcome, ChangeView, RunViewModel, StandingListOutcome } from "../src/shared/model.ts"
import { secureDeps, changeInfo, FakeA2aBackend, FakeBackend, FakeBot, FakeChangesBackend, runView } from "./fakes.ts"

/** A revision-4 server that also knows the standing-approval control tools, scripted by a test. */
class StandingBackend extends FakeChangesBackend {
  created: Array<{ tool: string; args: Record<string, unknown> }> = []
  approvalsSent: Array<{ expectedRevision: number; decision: string }> = []
  standingRows: unknown[] = []
  /** Thrown by the next `createChange` (a server that cannot create the standing rule). */
  standingFailure: unknown | null = null
  /** The standing tools come back as confirm-tier proposals (the host must decide them itself). */
  pendingStanding = false
  /** A standing proposal that is not the tool asked for (must be rejected, never approved). */
  rogueStanding = false
  override async approve(_id = "", _approvalId = "", input: { expectedRevision: number; decision: "approve" | "reject" } = { expectedRevision: 0, decision: "approve" }): Promise<RunView> {
    this.calls.push("approve"); this.approvalsSent.push(input); return this.run
  }
  async createChange(input: { tool: string; args?: Record<string, unknown> }): Promise<{ result?: Record<string, unknown>; change: ChangeInfo }> {
    this.calls.push("createChange")
    this.created.push({ tool: input.tool, args: input.args ?? {} })
    if (this.standingFailure !== null) { const error = this.standingFailure; this.standingFailure = null; throw error }
    const applied = (tool: string, result?: Record<string, unknown>) => ({ ...(result === undefined ? {} : { result }), change: changeInfo({ changeId: `standing-${this.created.length}`, origin: "app", runId: undefined as never, tool, tier: "direct", state: "applied", items: [], digest: `sdig-${this.created.length}` }) })
    if (input.tool === "list_standing_approvals") return applied(input.tool, { approvals: this.standingRows })
    if (input.tool === "set_standing_approval" || input.tool === "revoke_standing_approval") {
      if (this.rogueStanding) return { change: this.add(changeInfo({ changeId: `rogue-${this.created.length}`, origin: "app", runId: undefined as never, tool: "update_agent", state: "pending", items: [], digest: `rogue-${this.created.length}` })) }
      if (this.pendingStanding) return { change: this.add(changeInfo({ changeId: `standing-${this.created.length}`, origin: "app", runId: undefined as never, tool: input.tool, state: "pending", items: [], digest: `sdig-${this.created.length}` })) }
      return applied(input.tool, { ok: true })
    }
    throw new AgentApiError("invalid_request", "unexpected tool", 400)
  }
}

/** A memory-write Change the server marks standing-eligible, with the exact scope a standing approval would cover. */
const eligibleChange = (partial: Partial<ChangeInfo> = {}): ChangeInfo => ({
  ...changeInfo({ tool: "memory_note", agent: { ownerAccountId: "o", agentId: "a" }, ...partial }),
  standingEligible: true,
  standingScope: { toolClass: "memory_note", label: "Memory writes", agentName: "Scout" },
} as unknown as ChangeInfo)

const standingRow = { approvalId: "sa-1", ownerAccountId: "o", agentId: "a", agentName: "Scout", toolClass: "memory_note", label: "Memory writes", createdAt: 1_000, expiresAt: null }

function setup(backend: FakeBackend = new StandingBackend(), options: { a2a?: boolean } = {}) {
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
  return { backend, botId: bot.id, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }) }
}
const value = <T>(result: unknown): T => { const r = result as { ok: boolean; value: T; error?: unknown }; if (!r.ok) throw new Error(`not ok: ${JSON.stringify(r.error)}`); return r.value }

describe("the decision union round-trips approve_always", () => {
  test("runs.approve and changes.decide accept it; anything else is still refused", () => {
    expect(parsers[CHANNELS.runsApprove]({ botId: "voxloom", runId: "r1", approvalId: "ap1", expectedRevision: 0, decision: "approve_always" })).toMatchObject({ decision: "approve_always" })
    expect(parsers[CHANNELS.changesDecide]({ botId: "voxloom", changeId: "chg_1", decision: "approve_always", digest: "dig-1" })).toMatchObject({ decision: "approve_always" })
    for (const decision of ["always", "approveAlways", "approve-always", ""]) {
      expect(() => parsers[CHANNELS.runsApprove]({ botId: "b", runId: "r", approvalId: "a", expectedRevision: 1, decision })).toThrow(IpcValidationError)
      expect(() => parsers[CHANNELS.changesDecide]({ botId: "b", changeId: "c", decision, digest: "d" })).toThrow(IpcValidationError)
    }
  })

  test("the standing channels are validated, chat-window only, and the page never names a tool", () => {
    expect(parsers[CHANNELS.standingList]({ botId: "voxloom" })).toEqual({ botId: "voxloom" })
    expect(parsers[CHANNELS.standingRevoke]({ botId: "voxloom", approvalId: "sa-1" })).toEqual({ botId: "voxloom", approvalId: "sa-1" })
    expect(parsers[CHANNELS.standingSetTtl]({ botId: "voxloom", approvalId: "sa-1", ttlSeconds: null })).toEqual({ botId: "voxloom", approvalId: "sa-1", ttlSeconds: null })
    expect(parsers[CHANNELS.standingSetTtl]({ botId: "voxloom", approvalId: "sa-1", ttlSeconds: 86_400 })).toMatchObject({ ttlSeconds: 86_400 })
    expect(() => parsers[CHANNELS.standingSetTtl]({ botId: "b", approvalId: "a", ttlSeconds: 0 })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.standingSetTtl]({ botId: "b", approvalId: "a", ttlSeconds: 1.5 })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.standingSetTtl]({ botId: "b", approvalId: "a", ttlSeconds: 999_999_999 })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.standingList]({ botId: "voxloom", tool: "set_standing_approval" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.standingRevoke]({ botId: "voxloom", approvalId: "a b" })).toThrow(IpcValidationError)
    for (const channel of [CHANNELS.standingList, CHANNELS.standingRevoke, CHANNELS.standingSetTtl]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  })
})

describe("the standing scope crosses only when the server marks the kind eligible", () => {
  test("list and get project standingEligible and the exact scope; a plain Change carries neither", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange())
    backend.add(changeInfo({ changeId: "chg-plain" }))
    const listed = value<ChangeView[]>(await s.call(CHANNELS.changesList, { botId: "voxloom" }))
    expect(listed.find((c) => c.changeId === "chg-1")).toMatchObject({ standingEligible: true, standingScope: { ownerAccountId: "o", agentId: "a", agentName: "Scout", toolClass: "memory_note", label: "Memory writes" } })
    const plain = listed.find((c) => c.changeId === "chg-plain")!
    expect(plain.standingEligible).toBeUndefined()
    expect(plain.standingScope).toBeUndefined()
    expect(value<ChangeView>(await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "chg-1" })).standingScope?.toolClass).toBe("memory_note")
  })

  test("a destructive class never crosses as eligible, even when a server marks it so; a Change without an Agent has no scope", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange({ changeId: "chg-del", tool: "delete_agent" }))
    const destructive = { ...eligibleChange({ changeId: "chg-del2" }), standingScope: { toolClass: "delete_agent" } } as unknown as ChangeInfo
    backend.add(destructive)
    const noAgent = { ...eligibleChange({ changeId: "chg-noagent" }), agent: undefined } as unknown as ChangeInfo
    backend.add(noAgent)
    const listed = value<ChangeView[]>(await s.call(CHANNELS.changesList, { botId: "voxloom" }))
    for (const id of ["chg-del", "chg-del2", "chg-noagent"]) {
      const view = listed.find((c) => c.changeId === id)!
      expect(view.standingEligible).toBeUndefined()
      expect(view.standingScope).toBeUndefined()
    }
  })

  test("a run view carries the scope on its approvals and Changes", async () => {
    const backend = new StandingBackend()
    backend.run = runView({
      status: "waiting_for_approval",
      selfApprovals: [{ approvalId: "s1", kind: "control_tool", state: "pending", revision: 4, agentRevision: 2, items: [], createdAt: 1, expiresAt: 9, outcome: null, standingEligible: true, standingScope: { toolClass: "schedule_create", label: "Routines" } }] as never,
      mcpApprovals: [],
      changes: [eligibleChange()],
    })
    const view = value<RunViewModel>(await setup(backend).call(CHANNELS.runsGet, { botId: "voxloom", runId: "run-1" }))
    expect(view.approvals[0]).toMatchObject({ standingEligible: true, standingScope: { ownerAccountId: "o", agentId: "a", toolClass: "schedule_create", label: "Routines" } })
    expect(view.changes[0]).toMatchObject({ standingEligible: true, standingScope: { toolClass: "memory_note" } })
  })
})

describe("approve_always decides once and asks the backend for the standing rule", () => {
  test("changes.decide approves with the SDK's approve and creates the (agent, tool-class) standing approval", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange())
    const outcome = value<ChangeActionOutcome>(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve_always", digest: "dig-1" }))
    expect(outcome).toMatchObject({ status: "done", change: { state: "applied" }, standing: { status: "created", scope: { ownerAccountId: "o", agentId: "a", toolClass: "memory_note" } } })
    expect(backend.decisions).toEqual([{ id: "chg-1", decision: "approve", digest: "dig-1" }])
    expect(backend.created).toEqual([{ tool: "set_standing_approval", args: { ownerAccountId: "o", agentId: "a", toolClass: "memory_note" } }])
  })

  test("a kind the server did not mark eligible is refused before anything is decided", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(changeInfo())
    expect(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve_always", digest: "dig-1" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(backend.decisions).toEqual([])
    expect(backend.created).toEqual([])
  })

  test("a destructive kind is refused even when the server marks it eligible", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange({ tool: "forget_memory" }))
    expect(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve_always", digest: "dig-1" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(backend.decisions).toEqual([])
  })

  test("when the standing rule cannot be created, the Change is still approved and the failure is said plainly", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange())
    backend.standingFailure = new AgentApiError("unavailable", "VoxLoom could not write the standing approval.", 0)
    const outcome = value<ChangeActionOutcome>(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve_always", digest: "dig-1" }))
    expect(outcome).toMatchObject({ status: "done", change: { state: "applied" }, standing: { status: "failed" } })
    expect(outcome.status === "done" && outcome.standing?.status === "failed" && outcome.standing.message).toContain("could not write")
  })

  test("a stale digest still answers confirmation_mismatch; no standing rule is created", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.add(eligibleChange({ digest: "dig-2" }))
    const outcome = value<ChangeActionOutcome>(await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "chg-1", decision: "approve_always", digest: "dig-1" }))
    expect(outcome).toMatchObject({ status: "refreshed", reason: "confirmation_mismatch" })
    expect(backend.created).toEqual([])
  })

  test("runs.approve approves with the SDK's approve and creates the standing rule for the run's Agent", async () => {
    const backend = new StandingBackend()
    backend.run = runView({
      status: "waiting_for_approval",
      selfApprovals: [{ approvalId: "s1", kind: "control_tool", state: "pending", revision: 4, agentRevision: 2, items: [], createdAt: 1, expiresAt: 9, outcome: null, standingEligible: true, standingScope: { toolClass: "schedule_create", label: "Routines" } }] as never,
    })
    const s = setup(backend)
    const view = value<RunViewModel>(await s.call(CHANNELS.runsApprove, { botId: "voxloom", runId: "run-1", approvalId: "s1", expectedRevision: 4, decision: "approve_always" }))
    expect(backend.approvalsSent).toEqual([{ expectedRevision: 4, decision: "approve" }])
    expect(backend.created).toEqual([{ tool: "set_standing_approval", args: { ownerAccountId: "o", agentId: "a", toolClass: "schedule_create" } }])
    expect(view.standing).toMatchObject({ status: "created", scope: { toolClass: "schedule_create" } })
  })

  test("runs.approve refuses approve_always for an approval without an eligible scope; nothing is decided", async () => {
    const backend = new StandingBackend()
    backend.run = runView({ status: "waiting_for_approval", selfApprovals: [{ approvalId: "s1", kind: "agent_config", state: "pending", revision: 4, agentRevision: 2, items: [], createdAt: 1, expiresAt: 9, outcome: null }] as never })
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsApprove, { botId: "voxloom", runId: "run-1", approvalId: "s1", expectedRevision: 4, decision: "approve_always" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(backend.approvalsSent).toEqual([])
    expect(backend.created).toEqual([])
  })
})

describe("standing list / revoke / TTL forward to VoxLoom's control tools", () => {
  test("list invokes list_standing_approvals and projects the rows", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.standingRows = [standingRow, { nope: true }, { ...standingRow, approvalId: "sa-2", expiresAt: 9_000 }]
    const outcome = value<StandingListOutcome>(await s.call(CHANNELS.standingList, { botId: "voxloom" }))
    expect(backend.created).toEqual([{ tool: "list_standing_approvals", args: {} }])
    expect(outcome).toEqual({ status: "ok", approvals: [{ ...standingRow, revokedAt: null }, { ...standingRow, approvalId: "sa-2", expiresAt: 9_000, revokedAt: null }] })
  })

  test("a server without the tool says so in this app's words; an A2A bot has none", async () => {
    const s = setup()
    ;(s.backend as StandingBackend).standingFailure = new AgentApiError("unsupported", "unknown tool", 0)
    expect(value<StandingListOutcome>(await s.call(CHANNELS.standingList, { botId: "voxloom" }))).toMatchObject({ status: "unsupported" })
    const a2a = setup(new FakeA2aBackend(), { a2a: true })
    expect(value<StandingListOutcome>(await a2a.call(CHANNELS.standingList, { botId: "peer" }))).toMatchObject({ status: "unsupported" })
    expect((a2a.backend as FakeA2aBackend).calls).toEqual([])
  })

  test("revoke invokes revoke_standing_approval with the id and returns the list as it stands now", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.standingRows = [standingRow]
    const outcome = value<StandingListOutcome>(await s.call(CHANNELS.standingRevoke, { botId: "voxloom", approvalId: "sa-1" }))
    expect(backend.created[0]).toEqual({ tool: "revoke_standing_approval", args: { approvalId: "sa-1" } })
    expect(backend.created[1]).toEqual({ tool: "list_standing_approvals", args: {} })
    expect(outcome).toMatchObject({ status: "ok" })
  })

  test("a confirm-tier standing proposal is approved only when it is exactly the tool asked for", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.pendingStanding = true
    backend.standingRows = [standingRow]
    value(await s.call(CHANNELS.standingRevoke, { botId: "voxloom", approvalId: "sa-1" }))
    expect(backend.decisions.some((d) => d.decision === "approve" && d.id.startsWith("standing-"))).toBe(true)
    backend.pendingStanding = false
    backend.rogueStanding = true
    expect(await s.call(CHANNELS.standingRevoke, { botId: "voxloom", approvalId: "sa-1" })).toMatchObject({ ok: false, error: { code: "proposal_changed" } })
    expect(backend.decisions.some((d) => d.decision === "reject" && d.id.startsWith("rogue-"))).toBe(true)
  })

  test("setTtl finds the row's scope and upserts it with the new ttlSeconds; an unknown id is not_found", async () => {
    const s = setup()
    const backend = s.backend as StandingBackend
    backend.standingRows = [standingRow]
    value(await s.call(CHANNELS.standingSetTtl, { botId: "voxloom", approvalId: "sa-1", ttlSeconds: 86_400 }))
    expect(backend.created).toEqual([
      { tool: "list_standing_approvals", args: {} },
      { tool: "set_standing_approval", args: { ownerAccountId: "o", agentId: "a", toolClass: "memory_note", ttlSeconds: 86_400 } },
      { tool: "list_standing_approvals", args: {} },
    ])
    expect(await s.call(CHANNELS.standingSetTtl, { botId: "voxloom", approvalId: "nope", ttlSeconds: null })).toMatchObject({ ok: false, error: { code: "not_found" } })
  })

  test("the quick-ask window reaches none of them", async () => {
    const s = setup()
    for (const [channel, payload] of [[CHANNELS.standingList, { botId: "voxloom" }], [CHANNELS.standingRevoke, { botId: "voxloom", approvalId: "sa-1" }], [CHANNELS.standingSetTtl, { botId: "voxloom", approvalId: "sa-1", ttlSeconds: null }]] as const) {
      expect(await s.call(channel, payload, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    }
    expect((s.backend as StandingBackend).calls).toEqual([])
  })
})
describe("revoked standing approvals are history, never re-granted", () => {
  test("list projects revokedAt; an expiry edit on a revoked row is refused and creates nothing", async () => {
    const backend = new StandingBackend()
    backend.standingRows = [
      { ...standingRow, approvalId: "sa-live", revokedAt: null },
      { ...standingRow, approvalId: "sa-dead", revokedAt: 5_000 },
    ]
    const { call } = setup(backend)
    const list = value<StandingListOutcome>(await call(CHANNELS.standingList, { botId: "voxloom" }))
    expect(list.status).toBe("ok")
    if (list.status !== "ok") throw new Error("unreachable")
    const live = list.approvals.find((r) => r.approvalId === "sa-live")
    const dead = list.approvals.find((r) => r.approvalId === "sa-dead")
    expect(live?.revokedAt).toBeNull()
    expect(dead?.revokedAt).toBe(5_000)
    backend.created.length = 0
    const edited = await call(CHANNELS.standingSetTtl, { botId: "voxloom", approvalId: "sa-dead", ttlSeconds: 86_400 }) as { ok: boolean }
    expect(edited.ok).toBe(false)
    expect(backend.created.some((c) => c.tool === "set_standing_approval")).toBe(false)
    // a live row still accepts an expiry edit
    const okEdit = await call(CHANNELS.standingSetTtl, { botId: "voxloom", approvalId: "sa-live", ttlSeconds: 86_400 }) as { ok: boolean }
    expect(okEdit.ok).toBe(true)
    expect(backend.created.some((c) => c.tool === "set_standing_approval")).toBe(true)
  })
})
