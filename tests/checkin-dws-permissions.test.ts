// Golden check-in regression suite: DWS & tool-permission invariants (main process, IPC, projection, sidecar, duties).
// Pins the high-frequency failure modes that regress around DWS and tool permissions:
//   1. DWS physical outbound gate (serverId="dws") & external_send/destructive MCP tools NEVER become standing approvals,
//      even if upstream erroneously sends standingEligible: true; runs.approve rejects approve_always while allowing approve/reject.
//   2. MCP hostApprovals gating: hostApprovals=true exposes typed detail & revision; hostApprovals=false falls back to consoleOnly.
//   3. Trusted MCP server toggle validates strictly boolean in IPC and forwards cleanly through ExtensionsService.
//   4. Standing approvals stay main-window-only (never exposed to quick-ask or QCA), and group turns strip standing fields.
//   5. Sidecar bundled launch passes --native-dws-profiles so DWS organization discovery stays enabled.
//   6. DingTalk/DWS duties enforce owner match, block A2A/unprivileged keys, and map DWS auth/disconnect failures safely.
//   7. A2A remote bots never let Flybots decide their approvals locally.
import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AgentApiError, type ChangeInfo, type RunView } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { manageDingTalkDuty } from "../src/main/dingtalk-duties.ts"
import { ExtensionsService } from "../src/main/extensions.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { toGroupWaitingView, toRunView } from "../src/main/project.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { SidecarManager } from "../src/main/sidecar.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { standingViewOf, type Result, type RunViewModel } from "../src/shared/model.ts"
import { FakeA2aBackend, FakeBackend, FakeBot, FakeChangesBackend, runView, secureDeps } from "./fakes.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

class PermissionBackend extends FakeChangesBackend {
  approvedCalls: Array<{ runId: string; approvalId: string; decision: string; expectedRevision: number }> = []
  createdChanges: Array<{ tool: string; args: Record<string, unknown> }> = []
  override async approve(runId = "", approvalId = "", input: { expectedRevision: number; decision: "approve" | "reject" } = { expectedRevision: 0, decision: "approve" }): Promise<RunView> {
    this.approvedCalls.push({ runId, approvalId, decision: input.decision, expectedRevision: input.expectedRevision })
    return { ...this.run, status: "running", revision: this.run.revision + 1, mcpApprovals: [] }
  }
  async createChange(input: { tool: string; args?: Record<string, unknown> }): Promise<{ result?: Record<string, unknown>; change: ChangeInfo }> {
    this.createdChanges.push({ tool: input.tool, args: input.args ?? {} })
    return {
      result: { ok: true },
      change: {
        changeId: `chg-${this.createdChanges.length}`,
        origin: "app",
        tool: input.tool,
        summary: input.tool,
        tier: "direct",
        state: "applied",
        items: [],
        fields: [],
        digest: "dig-1",
        createdAt: 1,
        expiresAt: 1000,
        undoable: false,
      } as unknown as ChangeInfo,
    }
  }
}

function makeHandlers(backend: FakeBackend, kind: "voxloom" | "a2a" = "voxloom") {
  const bot = kind === "a2a"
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
  return {
    botId: bot.id,
    call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }),
  }
}

type McpApproval = NonNullable<RunView["mcpApprovals"]>[number]

const dwsApprovalRaw = (extra: Record<string, unknown> = {}): McpApproval => ({
  approvalId: "ap-dws-gate-1",
  kind: "mcp_tool",
  state: "pending",
  revision: 3,
  agentName: "SLA助手",
  serverId: "dws",
  tool: "chat.message.send",
  argsSummary: "cid123 · 发布通知",
  level: "high",
  reason: "external_send",
  standingEligible: true,
  standingScope: { toolClass: "mcp.dws.chat_send", label: "DWS chat send" },
  ...extra,
}) as unknown as McpApproval

describe("DWS & tool-permission check-in invariants", () => {
  test("DWS physical outbound gate and external_send/destructive approvals NEVER become standing-eligible", () => {
    const agent = { ownerAccountId: "o", agentId: "a" }

    // 1. serverId === "dws" is always denied standing eligibility even if reason is omitted.
    expect(standingViewOf({
      kind: "mcp_tool", serverId: "dws", tool: "todo.create", level: "write",
      standingEligible: true, standingScope: { toolClass: "mcp.dws.todo", label: "DWS todo" },
    }, agent)).toEqual({})

    // 2. Any MCP external_send is denied standing eligibility.
    expect(standingViewOf({
      kind: "mcp_tool", serverId: "mail", tool: "send_mail", level: "high", reason: "external_send",
      standingEligible: true, standingScope: { toolClass: "mcp.mail.send", label: "Send mail" },
    }, agent)).toEqual({})

    // 3. Any MCP destructive call is denied standing eligibility.
    expect(standingViewOf({
      kind: "mcp_tool", serverId: "repo", tool: "drop_branch", level: "high", reason: "destructive",
      standingEligible: true, standingScope: { toolClass: "mcp.repo.drop", label: "Drop branch" },
    }, agent)).toEqual({})

    // 4. Ordinary write-tier non-DWS MCP call remains standing-eligible when server marks it so.
    expect(standingViewOf({
      kind: "mcp_tool", serverId: "coop", tool: "update_work_item", level: "write",
      standingEligible: true, standingScope: { toolClass: "mcp.coop.write", label: "Coop writes" },
    }, agent)).toMatchObject({ standingEligible: true, standingScope: { toolClass: "mcp.coop.write" } })
  })

  test("runs.approve rejects approve_always for DWS gate while permitting one-shot approve and reject", async () => {
    const backend = new PermissionBackend()
    backend.metaValue.capabilities.hostApprovals = true
    backend.run = runView({
      taskId: "run-dws-1",
      status: "waiting_for_approval",
      revision: 3,
      mcpApprovals: [dwsApprovalRaw()],
    })
    const { botId, call } = makeHandlers(backend)

    // Projected run view must NOT carry standingEligible on the DWS approval.
    const got = await call(CHANNELS.runsGet, { botId, runId: "run-dws-1" }) as Result<RunViewModel>
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.value.approvals).toHaveLength(1)
      expect(got.value.approvals[0]!.consoleOnly).toBe(false)
      expect(got.value.approvals[0]!.detail).toMatchObject({ kind: "mcp_tool", server: "dws", tool: "chat.message.send", reason: "external_send" })
      expect(got.value.approvals[0]!.standingEligible).toBeUndefined()
    }

    // Attempting approve_always over IPC must fail before touching backend.approve or set_standing_approval.
    const alwaysRes = await call(CHANNELS.runsApprove, {
      botId, runId: "run-dws-1", approvalId: "ap-dws-gate-1", expectedRevision: 3, decision: "approve_always",
    }) as Result<RunViewModel>
    expect(alwaysRes.ok).toBe(false)
    if (!alwaysRes.ok) expect(alwaysRes.error.code).toBe("invalid_request")
    expect(backend.approvedCalls).toHaveLength(0)
    expect(backend.createdChanges).toHaveLength(0)

    // One-shot approve succeeds without creating any standing rule.
    const onceRes = await call(CHANNELS.runsApprove, {
      botId, runId: "run-dws-1", approvalId: "ap-dws-gate-1", expectedRevision: 3, decision: "approve",
    }) as Result<RunViewModel>
    expect(onceRes.ok).toBe(true)
    expect(backend.approvedCalls).toEqual([{ runId: "run-dws-1", approvalId: "ap-dws-gate-1", decision: "approve", expectedRevision: 3 }])
    expect(backend.createdChanges).toHaveLength(0)
  })

  test("hostApprovals=false projects MCP/DWS approvals as consoleOnly; group waiting turns always strip standing offers", () => {
    const rawRun = runView({
      taskId: "run-legacy",
      status: "waiting_for_approval",
      revision: 2,
      mcpApprovals: [dwsApprovalRaw()],
    })
    const legacyView = toRunView(rawRun, { hostApprovals: false })
    expect(legacyView.approvals[0]!.consoleOnly).toBe(true)
    expect(legacyView.approvals[0]!.detail).toBeUndefined()

    const modernView = toRunView(rawRun, { hostApprovals: true })
    expect(modernView.approvals[0]!.consoleOnly).toBe(false)
    expect(modernView.approvals[0]!.detail).toMatchObject({ kind: "mcp_tool", server: "dws" })

    const groupWait = toGroupWaitingView(rawRun, { agent: { ownerAccountId: "o", agentId: "a" }, grantSeq: 1, kind: "approval" }, { hostApprovals: true })
    expect(groupWait.approvals).toHaveLength(1)
    expect(groupWait.approvals[0]!.standingEligible).toBeUndefined()
    expect(groupWait.approvals[0]!.standingScope).toBeUndefined()
  })

  test("A2A remote bots refuse local runs.approve and standing channels stay main-window-only", async () => {
    const { botId, call } = makeHandlers(new FakeA2aBackend(), "a2a")
    const res = await call(CHANNELS.runsApprove, {
      botId, runId: "r-a2a", approvalId: "ap-1", expectedRevision: 1, decision: "approve",
    }) as Result<RunViewModel>
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe("unsupported")

    for (const ch of [CHANNELS.standingList, CHANNELS.standingRevoke, CHANNELS.standingSetTtl, CHANNELS.dingTalkDuties, CHANNELS.mcpUpdate]) {
      expect(CHANNEL_SURFACES[ch]).toEqual(["main"])
    }
  })

  test("MCP trusted flag validates strictly boolean in IPC and propagates through ExtensionsService.updateMcpServer", async () => {
    expect(parsers[CHANNELS.mcpUpdate]({ botId: "voxloom", serverId: "coop", trusted: true })).toEqual({ botId: "voxloom", serverId: "coop", trusted: true })
    expect(parsers[CHANNELS.mcpUpdate]({ botId: "voxloom", serverId: "coop", trusted: false })).toEqual({ botId: "voxloom", serverId: "coop", trusted: false })
    expect(() => parsers[CHANNELS.mcpUpdate]({ botId: "voxloom", serverId: "coop", trusted: "yes" })).toThrow(IpcValidationError)

    const changes: Array<{ tool: string; args: Record<string, unknown> }> = []
    const backend = {
      meta: async () => ({ capabilities: { changes: true, mcpManagement: true } }),
      createChange: async ({ tool, args }: { tool: string; args?: Record<string, unknown> }) => {
        changes.push({ tool, args: args ?? {} })
        return { change: { changeId: "c-trust", tool, state: "pending", digest: "d-trust", items: [], fields: [] } }
      },
      decideChange: async (id: string) => ({ changeId: id, tool: "update_mcp_server", state: "applied", outcome: null }),
    }
    const registry = {
      get: () => ({ id: "voxloom", kind: "voxloom" as const }),
      call: async <T,>(_id: string, fn: (b: unknown) => Promise<T>): Promise<T> => await fn(backend),
    } as unknown as BackendRegistry
    const service = new ExtensionsService({ registry, secure: { open: () => ({ opened: true }) } as never })
    await service.updateMcpServer({ botId: "voxloom", serverId: "coop", trusted: true })
    expect(changes).toEqual([{ tool: "update_mcp_server", args: { serverId: "coop", trusted: true } }])
  })

  test("bundled SidecarManager launches VoxLoom with --native-dws-profiles enabled", async () => {
    const dir = tempDir()
    const argsFile = join(dir, "sidecar-args.txt")
    const ready = JSON.stringify({ event: "ready", origin: "http://127.0.0.1:4321", pid: 1, owner: { accountId: "o", username: "u" }, executor: "connected", model: "ready", agent: "Assistant" })
    const bin = script(dir, "voxloom-bundled", `printf '%s\\n' "$@" > "${argsFile}"\necho '${ready}'\ncat >/dev/null`)
    const manager = new SidecarManager({
      bundled: () => ({ ok: true, path: bin, version: "0.1.7" }),
      env: { PATH: "/usr/bin:/bin" },
      dataDir: join(dir, "data"),
      readyTimeoutMs: 2_000,
      stopGraceMs: 2_000,
      killGraceMs: 200,
      backoffMs: [5],
      maxImmediateFailures: 1,
    }, { readEndpoint: () => null })
    try {
      const view = await manager.start()
      expect(view.state).toBe("running")
      const argv = readFileSync(argsFile, "utf8").trim().split("\n")
      expect(argv).toContain("--native-dws-profiles")
    } finally {
      await manager.stop()
    }
  })

  test("DingTalk DWS duties block unauthorized engines and map DWS permission/auth errors to actionable recovery copy", async () => {
    class DwsErrorBackend extends FakeBackend {
      nextError: AgentApiError | null = null
      constructor() {
        super()
        this.metaValue.capabilities.dingTalkDuties = true
        this.metaValue.capabilities.dingTalkDutyOrganizations = true
      }
      override async agents() {
        return [{
          ref: "o/sla", ownerAccountId: "o", agentId: "sla", name: "SLA", revision: 1, kind: "local" as const,
          enabled: true, access: "owner" as const, serviceProfile: "local" as const,
          callable: { submitTask: true, getTask: true, update: true },
        }]
      }
      async dingTalkDuties() {
        if (this.nextError !== null) throw this.nextError
        return { kind: "list" as const, twins: [], profiles: [] }
      }
    }
    const backend = new DwsErrorBackend()
    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
    const call = (action: Parameters<typeof manageDingTalkDuty>[1]["action"]) =>
      manageDingTalkDuty(registry, { botId: "voxloom", ownerAccountId: "o", agentId: "sla", action }, () => "o")

    backend.nextError = new AgentApiError("unavailable", "raw-secret-token", 503, "twin_dws_search_auth_rejected")
    await expect(call({ kind: "search", twinId: "2ed64170-9d5a-4ef4-911e-11ae74299af3", query: "值守" }))
      .rejects.toMatchObject({ message: expect.stringContaining("群搜索授权") })

    backend.nextError = new AgentApiError("unavailable", "raw-secret-token", 503, "twin_native_dws_profiles_unavailable")
    await expect(call({ kind: "list" }))
      .rejects.toMatchObject({ code: "dws_organization_discovery_failed", message: expect.stringContaining("DWS 诊断与登录") })

    // Recovery action on engine without dingTalkDutyRecovery must fail cleanly before calling engine.
    backend.nextError = null
    await expect(call({ kind: "diagnose" })).rejects.toMatchObject({ code: "dws_recovery_unsupported" })
  })
})
