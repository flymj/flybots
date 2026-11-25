// Placement (`agentPlacement`): a pending new-Agent proposal names a machine. Projection and resolution, the decision flows ("there": create on the
// other machine, then reject here; "here": the override; refusals), the run-approval door, retry idempotency. All with fakes at the SDK boundary: the
// "there" path needs two engines, which this machine cannot run for real (the "here" path is also run against one real engine in integration-placement).
import { describe, expect, test } from "bun:test"
import { AgentApiError, type ChangeInfo, type RunView } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { machinesOf, placedSubmission, placementName, resolvePlacement } from "../src/main/placement.ts"
import { toChangeView, toRunView } from "../src/main/project.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS, IpcValidationError, parsers, type InvokeChannel } from "../src/shared/ipc.ts"
import type { ChangeActionOutcome, ChangeView, RunViewModel } from "../src/shared/model.ts"
import { changeInfo, FakeBot, FakeCreationBackend, runView, secureDeps } from "./fakes.ts"

const value = <T>(r: unknown): T => { const x = r as { ok: boolean; value: T; error?: unknown }; if (!x.ok) throw new Error(`not ok: ${JSON.stringify(x.error)}`); return x.value }
const failure = (r: unknown): { code: string; message: string } => { const x = r as { ok: boolean; error: { code: string; message: string } }; if (x.ok) throw new Error("expected failure"); return x.error }

/** An engine with the placement capability; `log` is shared so a test can say what happened first. */
class Engine extends FakeCreationBackend {
  rejectedRuns: Array<{ runId: string; approvalId: string; decision: string; expectedRevision: number }> = []
  constructor(readonly name: string, readonly log: string[]) {
    super()
    this.metaValue = { ...this.metaValue, capabilities: { ...this.metaValue.capabilities, agentPlacement: true } }
  }
  override async createChange(input: { tool: string; args?: Record<string, unknown> }) { this.log.push(`${this.name}:create:${String(input.args?.name)}`); return super.createChange(input) }
  override async decideChange(id: string, input: { decision: "approve" | "reject"; digest: string; fields?: Record<string, string>; placement?: "here" }): Promise<ChangeInfo> { this.log.push(`${this.name}:${input.decision}:${id}`); return super.decideChange(id, input) }
  runs = new Map<string, RunView>()
  override async getRun(id?: string): Promise<RunView> { this.calls.push("getRun"); return (id === undefined ? undefined : this.runs.get(id)) ?? this.run }
  override async approve(runId?: string, approvalId?: string, input?: { expectedRevision: number; decision: "approve" | "reject" }): Promise<RunView> {
    this.log.push(`${this.name}:run-${input?.decision}:${approvalId}`)
    this.rejectedRuns.push({ runId: String(runId), approvalId: String(approvalId), decision: String(input?.decision), expectedRevision: input?.expectedRevision ?? -1 })
    const current = await this.getRun(runId)
    return { ...current, selfApprovals: (current.selfApprovals ?? []).map((a) => (a.approvalId === approvalId ? { ...a, state: input?.decision === "reject" ? "rejected" : "approved" } : a)) as RunView["selfApprovals"] }
  }
}

const proposal = (partial: Partial<ChangeInfo> & { placement?: string } = {}): ChangeInfo => changeInfo({
  changeId: "p1", origin: "model", runId: "run-1", tool: "agent_self.propose_create_agent", summary: "Create the Agent Scout", digest: "dp1",
  items: [
    { key: "displayName", field: "displayName", label: "名称", action: "add", before: "", after: "Scout" },
    { key: "limits", field: "limits", label: "额度", action: "add", before: "", after: "{}" },
    { key: "placement", field: "placement", label: "放置位置", action: "add", before: "", after: "Devbox" },
  ],
  placement: "Devbox", expiresAt: Date.now() + 600_000, ...partial,
} as Partial<ChangeInfo>)

function setup(options: { remoteConnected?: boolean; servers?: Array<{ id: string; name: string }>; capability?: boolean } = {}) {
  const log: string[] = []
  const local = new Engine("local", log)
  const remote = new Engine("dev", log)
  if (options.capability === false) local.metaValue = { ...local.metaValue, capabilities: { ...local.metaValue.capabilities, agentPlacement: false } }
  const registry = new BackendRegistry([new FakeBot("voxloom", local), new FakeBot("dev", remote)])
  const store = new SettingsStore(memorySettingsIo())
  const servers = options.servers ?? [{ id: "dev", name: "Devbox" }]
  store.update((raw) => { raw.servers = servers.map((s) => ({ ...s, host: `me@${s.name.toLowerCase()}` })) })
  registry.placements = (onBotId, raw) => resolvePlacement(raw, onBotId, machinesOf(store.read().servers))
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const connected = options.remoteConnected !== false
  const handlers = createHandlers({
    ...secureDeps(registry), sidecar, keys, registry, runs, bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }),
    bundles: new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } }),
    settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }), store, clipboard: { readText: async () => "" }, appVersion: "0", openExternal: () => undefined,
    servers: { statuses: () => ({ dev: { sidecar: { state: connected ? "running" : "stopped" } } }), engine: () => undefined, has: () => false } as never,
  })
  const call = (channel: InvokeChannel, payload?: unknown) => handlers[channel](payload, { sink: { send: () => true }, surface: "main" })
  return { log, local, remote, registry, store, call }
}
const decide = (s: ReturnType<typeof setup>, extra: Record<string, unknown> = {}, id = "p1", digest = "dp1") => s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: id, decision: "approve", digest, ...extra })

describe("resolving a placement name", () => {
  const machines = machinesOf([{ id: "dev", name: "Devbox" }, { id: "nas", name: "Home NAS" }])
  test("this computer is desktop, a server is named as the user named it, case does not matter, and the machine the Change is on is here", () => {
    expect(resolvePlacement("Devbox", "voxloom", machines)).toEqual({ name: "Devbox", target: { botId: "dev", name: "Devbox" } })
    expect(resolvePlacement("  devBOX ", "voxloom", machines)).toEqual({ name: "devBOX", target: { botId: "dev", name: "Devbox" } })
    expect(resolvePlacement("home nas", "voxloom", machines)?.target).toEqual({ botId: "nas", name: "Home NAS" })
    expect(resolvePlacement("desktop", "dev", machines)?.target).toEqual({ botId: "voxloom", name: "desktop" })
    expect(resolvePlacement("Desktop", "voxloom", machines)?.target).toBe("here")
    expect(resolvePlacement("devbox", "dev", machines)?.target).toBe("here")
    expect(resolvePlacement("mainframe", "voxloom", machines)).toEqual({ name: "mainframe", target: "unknown" })
  })
  test("the raw string is data: one bounded line, nothing else is read from it", () => {
    expect(placementName("a\nb\u0000c`d")).toBe("a b c d")
    expect(placementName("x".repeat(500))!.length).toBe(80)
    for (const bad of ["", "   ", "\n", 5, null, undefined, {}]) expect(placementName(bad)).toBeUndefined()
    expect(resolvePlacement("Dev\nbox", "voxloom", machines)?.target).toBe("unknown")
  })
  test("the submission id is derived from the Change and the target, stable, and a valid key", () => {
    expect(placedSubmission("p1", "dev")).toBe(placedSubmission("p1", "dev"))
    expect(placedSubmission("p1", "dev")).not.toBe(placedSubmission("p2", "dev"))
    expect(placedSubmission("p1", "dev")).not.toBe(placedSubmission("p1", "nas"))
    expect(placedSubmission("p1", "dev")).toMatch(/^placed-[0-9a-f]{32}$/u)
  })
})

describe("projection", () => {
  const reading = { placementOf: (raw: unknown) => resolvePlacement(raw, "voxloom", machinesOf([{ id: "dev", name: "Devbox" }])) }
  test("a Change carries its placement resolved in main; without the resolver (no capability) or without a placement there is none", () => {
    expect(toChangeView(proposal(), reading).placement).toEqual({ name: "Devbox", target: { botId: "dev", name: "Devbox" } })
    expect(toChangeView(proposal({ placement: "desktop" } as never), reading).placement).toEqual({ name: "desktop", target: "here" })
    expect(toChangeView(proposal({ placement: "Mars" } as never), reading).placement).toEqual({ name: "Mars", target: "unknown" })
    expect(toChangeView(proposal(), {}).placement).toBeUndefined()
    expect(toChangeView(changeInfo(), reading).placement).toBeUndefined()
    expect("placement" in toChangeView(changeInfo(), reading)).toBe(false)
  })
  test("an agent_create self approval carries it too; other approvals and non-host servers do not", () => {
    const self = { approvalId: "p1", kind: "agent_create", state: "pending", revision: 3, agentRevision: 0, items: [{ key: "displayName", field: "displayName", label: "n", action: "add", tier: "confirm", before: "", after: "Scout" }], createdAt: 1, expiresAt: 2, outcome: null, placement: "Devbox" }
    const view = toRunView(runView({ selfApprovals: [self, { ...self, approvalId: "d", kind: "agent_delete" }] as never }), { hostApprovals: true, changeFields: true, placementOf: reading.placementOf })
    expect(view.approvals.find((a) => a.approvalId === "p1")?.placement).toEqual({ name: "Devbox", target: { botId: "dev", name: "Devbox" } })
    expect(view.approvals.find((a) => a.approvalId === "d")?.placement).toBeUndefined()
    expect(toRunView(runView({ selfApprovals: [self] as never }), { hostApprovals: false }).approvals[0]?.placement).toBeUndefined()
  })
})

describe("the decision payloads", () => {
  test("where is there or here, and only with approve", () => {
    const base = { botId: "voxloom", changeId: "p1", digest: "dp1" }
    expect(parsers[CHANNELS.changesDecide]({ ...base, decision: "approve", where: "there" })).toMatchObject({ where: "there" })
    expect(parsers[CHANNELS.changesDecide]({ ...base, decision: "approve" })).not.toHaveProperty("where")
    for (const bad of [{ decision: "reject", where: "there" }, { decision: "approve_always", where: "here" }, { decision: "approve", where: "elsewhere" }, { decision: "approve", where: 1 }]) expect(() => parsers[CHANNELS.changesDecide]({ ...base, ...bad })).toThrow(IpcValidationError)
    const run = { botId: "voxloom", runId: "r1", approvalId: "p1", expectedRevision: 2 }
    expect(parsers[CHANNELS.runsApprove]({ ...run, decision: "approve", where: "here" })).toMatchObject({ where: "here" })
    expect(() => parsers[CHANNELS.runsApprove]({ ...run, decision: "reject", where: "there" })).toThrow(IpcValidationError)
  })
})

describe("Create on <machine> (changes.decide, where: there)", () => {
  test("creates the Agent on the target engine with only the machine fields, THEN rejects the proposal; the outcome says where", async () => {
    const s = setup()
    s.local.add(proposal())
    const outcome = value<ChangeActionOutcome>(await decide(s, { where: "there" }))
    expect(s.log).toEqual(["dev:create:Scout", "local:reject:p1"])
    // Only the name, the starter persona (no instructions were exposed) and the idempotency key; no model, no limits, no placement.
    const args = s.remote.created[0]!.args
    expect(Object.keys(args).sort()).toEqual(["idempotencyKey", "instructions", "name"])
    expect(args.idempotencyKey).toBe(`flybots-new-agent:${placedSubmission("p1", "dev")}`)
    expect(String(args.instructions)).toContain("Scout")
    expect(outcome).toMatchObject({ status: "placed", placed: { botId: "dev", machine: "Devbox", rejected: true, agent: { name: "Scout" } }, change: { state: "rejected", changeId: "p1" } })
    expect(s.local.decidedPlacements).toEqual([undefined])
    expect(s.local.created).toEqual([])
  })
  test("instructions are carried only when the proposal exposes them as a machine field with their full text; a model id never is", async () => {
    const s = setup()
    s.local.add(proposal({ items: [
      { key: "displayName", field: "displayName", label: "n", action: "add", before: "", after: "Scout" },
      { key: "instructions", field: "instructions", label: "i", action: "add", before: "", after: "Be brief…", text: "Be brief and always cite sources." },
      { key: "model", field: "model", label: "m", action: "add", before: "", after: "local-model-id" },
    ] }))
    value(await decide(s, { where: "there" }))
    expect(s.remote.created[0]!.args).toMatchObject({ name: "Scout", instructions: "Be brief and always cite sources." })
    expect(s.remote.created[0]!.args).not.toHaveProperty("model")
    expect(JSON.stringify(s.remote.created)).not.toContain("local-model-id")
  })
  test("a target that fails leaves the proposal pending and says what to do; nothing is rejected", async () => {
    const s = setup()
    s.local.add(proposal())
    s.remote.failures.createChange = [new AgentApiError("unavailable", "ssh closed", 0)]
    const err = failure(await decide(s, { where: "there" }))
    expect(err.code).toBe("unavailable")
    expect(err.message).toContain("Could not create the Agent on Devbox")
    expect(err.message).toContain("still waiting")
    expect(s.log).toEqual(["dev:create:Scout"])
    expect(s.local.changes.get("p1")!.state).toBe("pending")
    // The target has no model: the sentence names the machine and what to do.
    s.remote.noModel = true
    expect(failure(await decide(s, { where: "there" })).message).toContain("Devbox has no model yet")
    expect(s.local.changes.get("p1")!.state).toBe("pending")
  })
  test("a machine that is not connected: Connect <machine> first, and nothing is created or rejected", async () => {
    const s = setup({ remoteConnected: false })
    s.local.add(proposal())
    const err = failure(await decide(s, { where: "there" }))
    expect(err.message).toContain("Connect Devbox first")
    expect(s.log).toEqual([])
    expect(s.local.changes.get("p1")!.state).toBe("pending")
  })
  test("a machine Flybots does not run is refused with the way out; the card's other choices still work", async () => {
    const s = setup()
    s.local.add(proposal({ placement: "Mainframe" } as never))
    expect(failure(await decide(s, { where: "there" })).message).toContain("Flybots runs no machine named “Mainframe”")
    expect(s.log).toEqual([])
    expect(value<ChangeView>(await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "p1" })).placement).toEqual({ name: "Mainframe", target: "unknown" })
    expect(value<ChangeActionOutcome>(await decide(s, { where: "here" }))).toMatchObject({ status: "done", change: { state: "applied" } })
    s.local.add(proposal({ changeId: "p2", digest: "dp2", placement: "Mainframe" } as never))
    expect(value<ChangeActionOutcome>(await s.call(CHANGES_DECIDE, { botId: "voxloom", changeId: "p2", decision: "reject", digest: "dp2" }))).toMatchObject({ status: "done", change: { state: "rejected" } })
  })
  test("a proposal that moved (another digest) is shown again and nothing is created", async () => {
    const s = setup()
    s.local.add(proposal({ digest: "dp-new" }))
    const outcome = value<ChangeActionOutcome>(await decide(s, { where: "there" }))
    expect(outcome).toMatchObject({ status: "refreshed", reason: "confirmation_mismatch", change: { digest: "dp-new" } })
    expect(s.log).toEqual([])
  })
  test("only a pending new-Agent proposal that names a machine can be placed", async () => {
    const s = setup()
    s.local.add(proposal({ state: "applied" }))
    expect(failure(await decide(s, { where: "there" })).message).toContain("applied")
    s.local.add(proposal({ changeId: "q", digest: "dq", tool: "voxloom_admin.update_agent", placement: undefined } as never))
    expect(failure(await decide(s, { where: "there" }, "q", "dq")).message).toContain("does not name a machine")
    s.local.add(proposal({ changeId: "r", digest: "dr", tool: "voxloom_admin.update_agent" }))
    expect(failure(await decide(s, { where: "there" }, "r", "dr")).message).toContain("not a proposal to create an Agent")
    expect(s.log).toEqual([])
  })
  test("a retry cannot create a second Agent: the rejection failed once, the second attempt replays the same creation and rejects", async () => {
    const s = setup()
    s.local.add(proposal())
    s.local.failures.decideChange = [new AgentApiError("unavailable", "VoxLoom restarting", 0)]
    const first = value<ChangeActionOutcome>(await decide(s, { where: "there" }))
    expect(first).toMatchObject({ status: "placed", placed: { rejected: false, machine: "Devbox", message: expect.stringContaining("could not be rejected") }, change: { state: "pending" } })
    expect(s.remote.agentsList).toHaveLength(1)
    const second = value<ChangeActionOutcome>(await decide(s, { where: "there" }))
    expect(second).toMatchObject({ status: "placed", placed: { rejected: true }, change: { state: "rejected" } })
    expect(s.remote.agentsList).toHaveLength(1)
    expect(s.remote.created.map((c) => c.args.idempotencyKey)).toEqual([`flybots-new-agent:${placedSubmission("p1", "dev")}`, `flybots-new-agent:${placedSubmission("p1", "dev")}`])
  })
  test("a server without the capability, or an A2A bot, cannot place; nothing is projected for it", async () => {
    const s = setup({ capability: false })
    s.local.add(proposal())
    expect(failure(await decide(s, { where: "there" })).code).toBe("unsupported")
    expect(value<ChangeView>(await s.call(CHANNELS.changesGet, { botId: "voxloom", changeId: "p1" })).placement).toBeUndefined()
    expect(s.log).toEqual([])
  })
})

const CHANGES_DECIDE = CHANNELS.changesDecide

describe("the override and its refusals (changes.decide)", () => {
  test("a placement that resolves to this machine is approved with placement: here; so is the owner's \"Create here instead\"", async () => {
    const s = setup()
    s.local.add(proposal({ placement: "Desktop" } as never))
    expect(value<ChangeActionOutcome>(await decide(s))).toMatchObject({ status: "done", change: { state: "applied" } })
    expect(s.local.decidedPlacements).toEqual(["here"])
    s.local.add(proposal({ changeId: "p2", digest: "dp2" }))
    expect(value<ChangeActionOutcome>(await decide(s, { where: "here" }, "p2", "dp2"))).toMatchObject({ status: "done", change: { state: "applied" } })
    expect(s.local.decidedPlacements).toEqual(["here", "here"])
    expect(s.log.filter((l) => l.startsWith("dev:"))).toEqual([])
  })
  test("a Change without a placement is decided exactly as before (no override, no extra read)", async () => {
    const s = setup()
    s.local.add(changeInfo({ changeId: "plain", digest: "dpl" }))
    value(await decide(s, {}, "plain", "dpl"))
    expect(s.local.decidedPlacements).toEqual([undefined])
  })
  test("a plain approve of a proposal for another machine is not overridden: the engine's refusal comes back as a sentence that names the choices", async () => {
    const s = setup()
    s.local.add(proposal())
    const err = failure(await decide(s))
    expect(err.code).toBe("placement_elsewhere")
    expect(err.message).toContain("Create on")
    expect(err.message).toContain("Create here instead")
    expect(s.local.changes.get("p1")!.state).toBe("pending")
  })
  test("a plain reject needs no override", async () => {
    const s = setup()
    s.local.add(proposal())
    expect(value<ChangeActionOutcome>(await s.call(CHANGES_DECIDE, { botId: "voxloom", changeId: "p1", decision: "reject", digest: "dp1" }))).toMatchObject({ status: "done", change: { state: "rejected" } })
  })
})

describe("the run-approval door for an agent_create self approval", () => {
  const selfApproval = (partial: Record<string, unknown> = {}) => ({
    approvalId: "p1", kind: "agent_create", state: "pending", revision: 7, agentRevision: 0, createdAt: 1, expiresAt: Date.now() + 600_000, outcome: null, placement: "Devbox", targetSummary: "Create Scout",
    items: [{ key: "displayName", field: "displayName", label: "名称", action: "add", tier: "confirm", before: "", after: "Scout" }, { key: "limits", field: "limits", label: "额度", action: "add", tier: "confirm", before: "", after: "{}" }, { key: "placement", field: "placement", label: "放置位置", action: "add", tier: "confirm", before: "", after: "Devbox" }], ...partial,
  })
  const withRun = (s: ReturnType<typeof setup>, approval: Record<string, unknown>) => { s.local.runs.set("run-1", runView({ taskId: "run-1", status: "waiting_for_approval", revision: 4, selfApprovals: [approval] as never })) }
  const approve = (s: ReturnType<typeof setup>, extra: Record<string, unknown> = {}, revision = 7) => s.call(CHANNELS.runsApprove, { botId: "voxloom", runId: "run-1", approvalId: "p1", expectedRevision: revision, decision: "approve", ...extra })

  test("there: creates on the other machine, then rejects the approval here; the view says where", async () => {
    const s = setup()
    withRun(s, selfApproval())
    const view = value<RunViewModel>(await approve(s, { where: "there" }))
    expect(s.log).toEqual(["dev:create:Scout", "local:run-reject:p1"])
    expect(s.local.rejectedRuns).toEqual([{ runId: "run-1", approvalId: "p1", decision: "reject", expectedRevision: 7 }])
    expect(view.placed).toMatchObject({ botId: "dev", machine: "Devbox", rejected: true, agent: { name: "Scout" } })
  })
  test("there: a stale revision, a failed target and an offline machine create nothing here and leave the approval pending", async () => {
    let s = setup()
    withRun(s, selfApproval())
    expect(failure(await approve(s, { where: "there" }, 6)).code).toBe("revision_conflict")
    s.remote.failures.createChange = [new AgentApiError("unavailable", "down", 0)]
    expect(failure(await approve(s, { where: "there" })).message).toContain("Could not create the Agent on Devbox")
    expect(s.local.rejectedRuns).toEqual([])
    s = setup({ remoteConnected: false })
    withRun(s, selfApproval())
    expect(failure(await approve(s, { where: "there" })).message).toContain("Connect Devbox first")
    expect(s.log).toEqual([])
  })
  test("there: when rejecting fails after creating, the Agent stays and the view says to reject it; a retry replays the creation", async () => {
    const s = setup()
    withRun(s, selfApproval())
    s.local.approve = async () => { throw new AgentApiError("unavailable", "restarting", 0) }
    const first = value<RunViewModel>(await approve(s, { where: "there" }))
    expect(first.placed).toMatchObject({ rejected: false, message: expect.stringContaining("could not be rejected") })
    expect(s.remote.agentsList).toHaveLength(1)
    s.local.approve = Engine.prototype.approve.bind(s.local)
    value(await approve(s, { where: "there" }))
    expect(s.remote.agentsList).toHaveLength(1)
  })
  test("here: this door cannot carry the override, so the same proposal is decided through its Change with placement: here", async () => {
    const s = setup()
    withRun(s, selfApproval())
    s.local.add(proposal())
    value(await approve(s, { where: "here" }))
    expect(s.local.decisions).toEqual([{ id: "p1", decision: "approve", digest: "dp1" }])
    expect(s.local.decidedPlacements).toEqual(["here"])
    expect(s.local.rejectedRuns).toEqual([])
  })
  test("here is refused when the Change is not exactly the approval the card showed", async () => {
    const s = setup()
    withRun(s, selfApproval())
    s.local.add(proposal({ items: [{ key: "displayName", field: "displayName", label: "n", action: "add", before: "", after: "Another name" }] }))
    expect(failure(await approve(s, { where: "here" })).code).toBe("confirmation_mismatch")
    expect(s.local.decisions).toEqual([])
  })
  test("a placement that resolves here needs no choice; another machine without a choice is the engine's refusal in words; other approvals are untouched", async () => {
    let s = setup()
    withRun(s, selfApproval({ placement: "desktop" }))
    s.local.add(proposal({ placement: "desktop" } as never))
    value(await approve(s))
    expect(s.local.decidedPlacements).toEqual(["here"])
    s = setup()
    withRun(s, selfApproval({ kind: "agent_config", placement: undefined }))
    value(await approve(s))
    expect(s.local.decisions).toEqual([])
    expect(s.local.rejectedRuns).toEqual([{ runId: "run-1", approvalId: "p1", decision: "approve", expectedRevision: 7 }])
  })
})
