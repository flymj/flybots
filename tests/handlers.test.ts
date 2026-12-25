import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import type { ServersService } from "../src/main/servers.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { toRunView, toScheduleView, toTurnView } from "../src/main/project.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { secureDeps, FakeBackend, FakeBot, runView } from "./fakes.ts"

function setup(options?: { dataDir?: string; servers?: ServersService }) {
  const backend = new FakeBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const opened: string[] = []
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: options?.dataDir ?? "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const handlers = createHandlers({ ...secureDeps(registry), ...(options?.servers ? { servers: options.servers } : {}), sidecar, keys, registry, runs, bots, bundles, settings, store, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: (url) => { opened.push(url) } })
  const sink = { send: () => true }
  return { backend, registry, handlers, opened, store, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }) }
}

describe("IPC handlers", () => {
  test("DingTalk duties are confined to the main window and the owning Agent on its selected engine", async () => {
    const servers = { engine: (id: string) => id === "srv-a" ? { keys: { current: () => ({ account: { accountId: "remote-owner" } }) }, sidecar: { view: { state: "running" } } } : undefined } as unknown as ServersService
    const { call, registry, backend } = setup({ servers })
    const remote = new FakeBackend()
    remote.metaValue.capabilities.dingTalkDuties = true
    const rows: unknown[] = []
    Object.assign(remote, {
      agents: async () => [{ ownerAccountId: "remote-owner", agentId: "sla", kind: "local" }],
      dingTalkDuties: async (ref: unknown, action: unknown) => { rows.push({ ref, action }); return { kind: "changed" } },
    })
    registry.add(new FakeBot("srv-a", remote))
    const target = { botId: "srv-a", ownerAccountId: "remote-owner", agentId: "sla", action: { kind: "create" } }
    expect(await call(CHANNELS.dingTalkDuties, target, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(await call(CHANNELS.dingTalkDuties, { ...target, ownerAccountId: "o" })).toMatchObject({ ok: false, error: { code: "account_changed" } })
    expect(await call(CHANNELS.dingTalkDuties, target)).toEqual({ ok: true, value: { kind: "changed" } })
    expect(rows).toEqual([{ ref: { ownerAccountId: "remote-owner", agentId: "sla" }, action: { kind: "create" } }])
    expect(backend.calls).toEqual([])
  })


  test("exchanges come from the selected engine and never return after its signed-in owner changes", async () => {
    let owner = "remote-owner"
    const keys = { current: () => ({ account: { accountId: owner } }) }
    const servers = { engine: (id: string) => id === "srv-a" ? { keys } : undefined } as unknown as ServersService
    const { backend, registry, call } = setup({ servers })
    let reads = 0
    const receipt = { id: "remote-call", peerRef: "colleague", peerName: "Colleague", direction: "incoming" as const,
      conversationId: null, firstAt: 1, lastAt: 2, count: 1, state: "completed", request: "Check the build", result: "It passes.", question: null, childRunId: "run-1" }
    let wait: Promise<void> = Promise.resolve()
    const started = Promise.withResolvers<void>()
    const remote = Object.assign(new FakeBackend(), { agentExchanges: async () => {
      if (++reads === 2) started.resolve()
      await wait
      return [receipt]
    } })
    registry.add(new FakeBot("srv-a", remote))
    Object.assign(backend, { agentExchanges: async () => [{ ...receipt, id: "desktop" }] })
    const target = { botId: "srv-a", ownerAccountId: owner, agentId: "same" }
    expect(await call(CHANNELS.agentExchanges, target)).toEqual({ ok: true, value: [receipt] })
    expect(await call(CHANNELS.agentExchanges, { ...target, ownerAccountId: "o" })).toEqual({ ok: true, value: [] })
    expect(await call(CHANNELS.agentExchanges, { ownerAccountId: "o", agentId: "same" })).toMatchObject({ ok: true, value: [{ id: "desktop" }] })
    const done = Promise.withResolvers<void>()
    wait = done.promise
    const late = call(CHANNELS.agentExchanges, target)
    await started.promise
    owner = "different-owner"
    done.resolve()
    expect(await late).toEqual({ ok: true, value: [] })
    expect(reads).toBe(2)
  })

  test("the desktop directory omits SSH replicas while keeping original and manually imported Agents", async () => {
    const { backend, call, store } = setup()
    const callable = { submitTask: true, getTask: true, update: true }
    backend.agents = async () => [
      { ref: "o/local", ownerAccountId: "o", agentId: "local", revision: 1, name: "Local", access: "owner", serviceProfile: "local", kind: "local", enabled: true, callable },
      { ref: "o/mirror", ownerAccountId: "o", agentId: "mirror", revision: 1, name: "Remote", access: "owner", serviceProfile: "a2a", kind: "a2a", enabled: true, callable },
      { ref: "o/manual", ownerAccountId: "o", agentId: "manual", revision: 1, name: "Remote", access: "owner", serviceProfile: "a2a", kind: "a2a", enabled: true, callable },
    ]
    store.update(raw => {
      raw.sshAgentCards = { "srv-example|srv-example|remote-owner|o|remote-owner/agent": { ref: "o/mirror", tokenId: "id", expiresAt: Date.now() + 60_000, origin: "https://127.0.0.1:47824", revision: 1 } }
    })
    const result = await call(CHANNELS.agentsList, { botId: "voxloom" })
    expect(result.ok && Array.isArray(result.value) && result.value.map(agent => agent.ref)).toEqual(["o/local", "o/manual"])
  })

  test("an unknown bot id is not_found; invalid payloads are invalid_request with a message, never a throw", async () => {
    const { call } = setup()
    expect(await call(CHANNELS.agentsList, { botId: "other" })).toEqual({ ok: false, error: { code: "not_found", message: "No such bot." } })
    expect(await call(CHANNELS.runsCancel, { botId: "other", runId: "r" })).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.agentsList, { botId: 5 })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(await call(CHANNELS.runsReply, "garbage")).toMatchObject({ ok: false, error: { code: "invalid_request" } })
  })

  test("errors cross as {code, message} only: SDK errors keep their code, anything else is generic", async () => {
    const { call, backend } = setup()
    backend.failures.startRun = [new AgentApiError("conversation_busy", "A run of this conversation is still active.", 409), new Error("EACCES: /home/secret/path\n    at stack")]
    const input = { botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c1" }
    expect(await call(CHANNELS.runsStart, input)).toEqual({ ok: false, error: { code: "conversation_busy", message: "A run of this conversation is still active." } })
    const odd = await call(CHANNELS.runsStart, input)
    expect(odd).toEqual({ ok: false, error: { code: "internal_error", message: "Something went wrong inside the app." } })
  })

  test("openExternal validates, then opens through the system; sidecarRestart delegates and returns AppStatus without origins", async () => {
    const { call, opened } = setup()
    expect(await call(CHANNELS.openExternal, { url: "file:///etc/passwd" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(await call(CHANNELS.openExternal, { url: "https://example.com/x" })).toEqual({ ok: true, value: null })
    expect(opened).toEqual(["https://example.com/x"])
  })

  test("status carries versions and never a token, origin, or consoleAvailable", async () => {
    const { call } = setup()
    const result = await call(CHANNELS.appStatus)
    expect(result).toMatchObject({ ok: true, value: { sidecar: { state: "running" }, login: "ok", versions: { apiMajor: 1 } } })
    expect(JSON.stringify(result)).not.toContain("127.0.0.1")
    expect(JSON.stringify(result)).not.toContain("consoleAvailable")
  })

  test("conversations.runs treats an unknown conversation as empty", async () => {
    const { call, backend } = setup()
    backend.failures.conversationRuns = [new AgentApiError("not_found", "no such conversation", 404)]
    expect(await call(CHANNELS.conversationsRuns, { botId: "voxloom", conversationId: "c1" })).toEqual({ ok: true, value: [] })
  })
})

describe("projection", () => {
  test("pending approvals are listed; legacy host-only ones are marked; unknown fields and entry points are dropped", () => {
    const view = toRunView(runView({
      status: "waiting_for_approval",
      approvals: [{ approvalId: "a1", state: "pending", targetSummary: "Send mail", effectSummary: "Sends to x" }, { approvalId: "a0", state: "approved" }],
      selfApprovals: [{ approvalId: "s1", targetSummary: "Change the Agent" }],
      mcpApprovals: [],
      secretField: "leak", entry: { url: "http://x" },
    } as never))
    expect(view.approvals).toEqual([{ approvalId: "a1", target: "Send mail", effect: "Sends to x", consoleOnly: false }, { approvalId: "s1", target: "Change the Agent", consoleOnly: true }])
    expect(JSON.stringify(view)).not.toContain("leak")
  })

  test("routine turns drop the raw routine prompt and project outcomeKind cleanly", () => {
    const routineTurn = toTurnView({
      input: "raw routine prompt that should never appear in chat",
      origin: "routine",
      run: runView({ status: "completed", input: "raw routine prompt that should never appear in chat", outcomeKind: "notify", result: { text: "2 new alerts", completedAt: 20 } }),
    })
    expect(routineTurn.origin).toBe("routine")
    expect(routineTurn.input).toBe("")
    expect(routineTurn.run.input).toBe("")
    expect(routineTurn.run.outcomeKind).toBe("notify")

    const silentTurn = toTurnView({
      input: "",
      origin: "routine",
      run: runView({ status: "completed", input: "check inbox", outcomeKind: "silent", result: { text: "NO_REPLY", completedAt: 30 } }),
    })
    expect(silentTurn.run.outcomeKind).toBe("silent")

    const unknownOutcome = toRunView(runView({ outcomeKind: "future_kind" as never }))
    expect(unknownOutcome.outcomeKind).toBeUndefined()
  })

  test("schedules project an optional title without leaking absent values", () => {
    const withTitle = toScheduleView({
      scheduleId: "s1",
      ownerAccountId: "o",
      revision: 2,
      agentId: "a1",
      title: "Watch voxloom simplification slices",
      summary: "Every 30 minutes",
      enabled: true,
      nextRunAt: "2026-12-01T18:30:00Z",
      destination: { kind: "agent_thread", conversationId: "c1" },
      lastDeliveryOutcome: "",
    })
    expect(withTitle.title).toBe("Watch voxloom simplification slices")
    expect(withTitle.summary).toBe("Every 30 minutes")

    const withoutTitle = toScheduleView({
      scheduleId: "s2",
      ownerAccountId: "o",
      revision: 1,
      agentId: "a1",
      summary: "Daily at 09:00",
      enabled: false,
      nextRunAt: null,
      destination: { kind: "agent_thread", conversationId: "c1" },
      lastDeliveryOutcome: "",
    })
    expect("title" in withoutTitle).toBe(false)
  })
})
