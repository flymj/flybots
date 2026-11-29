import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { WatchDock } from "../src/renderer/components/WatchDock.tsx"
import { readsForHint } from "../src/renderer/state/account-refresh.ts"
import { hintKindOf, AccountEventsService } from "../src/main/account-events.ts"
import { toWatchView } from "../src/main/project.ts"
import { parseAccountHint } from "../src/shared/ipc.ts"
import { Watches } from "../src/renderer/state/watches.ts"
import type { Result, WatchesListOutcome, WatchTriggeredNotice, WatchViewModel } from "../src/shared/model.ts"
import type { AccountEventMessage, WatchInfo } from "../vendor/voxloom-agent-client/src/index.ts"

const sampleWatch = (overrides: Partial<WatchViewModel> = {}): WatchViewModel => ({
  watchId: "w-1",
  ownerAccountId: "u1",
  agentId: "a1",
  conversationId: "conv-1",
  title: "CI Build #42",
  mode: "mcp_tool",
  status: "active",
  checksRun: 3,
  maxChecks: 120,
  lastProbeAt: 1_700_000_030_000,
  lastProbeSummary: "status=running, progress=45",
  lastError: null,
  nextCheckAt: 1_700_000_075_000,
  expiresAt: 1_700_007_200_000,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_030_000,
  ...overrides,
})

describe("WatchDock UI & projections", () => {
  test("renders nothing when no watches are active", () => {
    const html = renderToStaticMarkup(
      <WatchDock
        watches={[sampleWatch({ status: "triggered" })]}
        now={1_700_000_045_000}
        pending={new Map()}
        feedback={new Map()}
        listError={null}
        onRefresh={() => {}}
        onDismiss={() => {}}
        onCheckNow={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(html).toBe("")
  })

  test("renders active watch details, countdown, mode badge, summary, and actions", () => {
    const html = renderToStaticMarkup(
      <WatchDock
        watches={[
          sampleWatch(),
          sampleWatch({ watchId: "w-2", title: "Webhook deploy", mode: "event", nextCheckAt: null, lastProbeSummary: null }),
        ]}
        now={1_700_000_045_000}
        pending={new Map()}
        feedback={new Map()}
        listError={null}
        onRefresh={() => {}}
        onDismiss={() => {}}
        onCheckNow={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(html).toContain("后台监控中（2）")
    expect(html).toContain("CI Build #42")
    expect(html).toContain("自动轮询")
    expect(html).toContain("已检 3/120")
    expect(html).toContain("30秒后复检")
    expect(html).toContain("status=running, progress=45")
    expect(html).toContain("立即检查")
    expect(html).toContain("Webhook deploy")
    expect(html).toContain("等待回调")
    expect(html).toContain("等待外部推送")
  })

  test("announces an action outcome even after the last active watch disappears", () => {
    const html = renderToStaticMarkup(
      <WatchDock
        watches={[]}
        now={1_700_000_045_000}
        pending={new Map()}
        feedback={new Map([["w-1", { kind: "success", text: "CI Build #42：监控已取消。" }]])}
        listError={null}
        onCheckNow={() => {}}
        onCancel={() => {}}
        onRefresh={() => {}}
        onDismiss={() => {}}
      />,
    )
    expect(html).toContain('role="status"')
    expect(html).toContain("CI Build #42：监控已取消。")
  })

  test("announces failures and provides a manual list refresh even when no rows remain", () => {
    const html = renderToStaticMarkup(
      <WatchDock
        watches={[]}
        now={1_700_000_045_000}
        pending={new Map()}
        feedback={new Map([["w-1", { kind: "error", text: "CI Build #42：取消失败。Watch not found." }]])}
        listError="Engine offline."
        onCheckNow={() => {}}
        onCancel={() => {}}
        onRefresh={() => {}}
        onDismiss={() => {}}
      />,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain("Watch not found.")
    expect(html).toContain("Engine offline.")
    expect(html).toContain("刷新监控列表")
  })

  test("toWatchView whitelists safe display fields and drops unknown/secret fields", () => {
    const raw = {
      watchId: "w-9",
      ownerAccountId: "u1",
      agentId: "a1",
      conversationId: "conv-9",
      title: "Generic task",
      mode: "mcp_task",
      status: "active",
      checksRun: 2,
      maxChecks: 50,
      lastProbeAt: 1000,
      lastProbeSummary: "working",
      lastError: null,
      nextCheckAt: 2000,
      expiresAt: 9000,
      triggeredRequestId: null,
      destination: { kind: "agent_thread", conversationId: "conv-9" },
      createdAt: 500,
      updatedAt: 1000,
      wakeToken: "secret-should-be-dropped",
      origin: "http://127.0.0.1:9999",
    } as unknown as WatchInfo
    const projected = toWatchView(raw) as unknown as Record<string, unknown>
    expect(projected.watchId).toBe("w-9")
    expect(projected.mode).toBe("mcp_task")
    expect(projected.wakeToken).toBeUndefined()
    expect(projected.origin).toBeUndefined()
  })

  test("account event hints map watch.changed and watch.triggered to watches and trigger OS notification hook", async () => {
    expect(hintKindOf({ type: "watch.changed", seq: 1, at: 1, watchId: "w-1", status: "active" })).toBe("watches")
    expect(hintKindOf({ type: "watch.triggered", seq: 2, at: 2, watchId: "w-1", status: "triggered", title: "Done", ownerAccountId: "u1", agentId: "a1", conversationId: "c1" })).toBe("watches")
    expect(parseAccountHint({ botId: "voxloom", kind: "watches" })).toEqual({ botId: "voxloom", kind: "watches" })
    expect(readsForHint({ botId: "voxloom", kind: "watches" }, "voxloom")).toEqual({ agents: false, models: false, changes: false, watches: true })
    expect(readsForHint({ botId: "voxloom", kind: "watches" }, "other")).toEqual({ agents: false, models: false, changes: false, watches: false })

    const notices: WatchTriggeredNotice[] = []
    const hints: unknown[] = []
    async function* stream(): AsyncGenerator<AccountEventMessage> {
      yield { type: "ready", seq: 1 }
      yield { type: "watch.triggered", seq: 2, at: 100, watchId: "w-1", status: "triggered", title: "Job #7", ownerAccountId: "u1", agentId: "a1", conversationId: "conv-7" }
    }
    const service = new AccountEventsService({
      registry: {
        has: (id) => id === "voxloom",
        get: (id) => id !== "voxloom" ? undefined : {
          id: "voxloom",
          kind: "voxloom",
          name: "VoxLoom",
          backend: async () => ({
            meta: async () => ({ product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { accountEvents: true, watches: true } }),
            accountEvents: () => stream(),
          }) as never,
          refreshCredential: async () => false,
          describe: async () => ({} as never),
        },
      },
      engines: () => [{ botId: "voxloom", generation: "g1" }],
      emit: (hint) => hints.push(hint),
      onWatchTriggered: (notice) => notices.push(notice),
      schedule: () => () => {},
    })
    service.reconcile()
    await new Promise((resolve) => setTimeout(resolve, 25))
    service.stop()

    expect(hints).toEqual([{ botId: "voxloom", kind: "watches" }])
    expect(notices).toEqual([{
      botId: "voxloom",
      watchId: "w-1",
      status: "triggered",
      title: "Job #7",
      ownerAccountId: "u1",
      agentId: "a1",
      conversationId: "conv-7",
    }])
  })
})

const listed = (row: WatchViewModel): Result<WatchesListOutcome> => ({ ok: true, value: { status: "ok", watches: [row] } })

describe("Watch actions through the typed bridge", () => {
  test("late action results stay with their initiating bot and agent, even when IDs collide", async () => {
    const cancelA = Promise.withResolvers<Result<WatchViewModel>>()
    const checkB = Promise.withResolvers<Result<WatchViewModel>>()
    const reads: [string, string | undefined][] = []
    const calls: [string, string, string][] = []
    const watches = new Watches({
      listWatches: async (botId, options) => {
        reads.push([botId, options?.agentId])
        return listed(sampleWatch({ agentId: options?.agentId, title: `${botId}/${options?.agentId}` }))
      },
      cancelWatch: (botId, watchId) => { calls.push(["cancel", botId, watchId]); return cancelA.promise },
      checkWatch: (botId, watchId) => { calls.push(["check", botId, watchId]); return checkB.promise },
    })
    await watches.refresh("local", "a1")
    const cancelled = watches.act("local", "a1", "w-1", "cancel")
    await watches.act("local", "a1", "w-1", "check")
    await watches.refresh("local", "b1")
    const checked = watches.act("local", "b1", "w-1", "check")
    await watches.refresh("remote", "a1")
    expect(watches.view("remote", "a1").pending.size).toBe(0)

    cancelA.resolve({ ok: true, value: sampleWatch({ status: "cancelled" }) })
    await cancelled
    expect(watches.view("local", "b1").pending.get("w-1")).toBe("check")
    expect(watches.view("remote", "a1").rows).toHaveLength(1)
    expect(watches.view("remote", "a1").feedback.size).toBe(0)
    expect(watches.view("local", "a1").rows).toEqual([])
    expect(watches.view("local", "a1").feedback.get("w-1")).toEqual({ kind: "success", text: "local/a1：监控已取消。" })

    checkB.resolve({ ok: false, error: { code: "forbidden", message: "Credential expired." } })
    await checked
    expect(watches.view("local", "b1").rows).toHaveLength(1)
    expect(watches.view("local", "b1").pending.size).toBe(0)
    expect(watches.view("local", "b1").feedback.get("w-1")).toMatchObject({ kind: "error", text: expect.stringContaining("Credential expired. 请刷新监控列表后重试。") })
    expect(calls).toEqual([["cancel", "local", "w-1"], ["check", "local", "w-1"]])
    expect(reads).toEqual([["local", "a1"], ["local", "b1"], ["remote", "a1"]])
  })

  test("applies the returned watch and keeps it when an older list resolves or a refresh fails", async () => {
    const initial = sampleWatch()
    const updated = sampleWatch({ checksRun: 4, lastProbeSummary: "progress=70" })
    const staleList = Promise.withResolvers<Result<WatchesListOutcome>>()
    const staleFailure = Promise.withResolvers<Result<WatchesListOutcome>>()
    const lists = [
      Promise.resolve(listed(initial)), staleList.promise, staleFailure.promise,
      Promise.resolve<Result<WatchesListOutcome>>({ ok: false, error: { code: "offline", message: "Engine offline." } }),
      Promise.resolve(listed(updated)),
    ]
    const watches = new Watches({
      listWatches: () => lists.shift()!,
      checkWatch: async () => ({ ok: true, value: updated }),
      cancelWatch: async () => { throw new Error("bridge disconnected") },
    })
    await watches.refresh("local", "a1")
    const stale = watches.refresh("local", "a1")
    await watches.act("local", "a1", "w-1", "check")
    const newWatch = sampleWatch({ watchId: "w-2" })
    staleList.resolve({ ok: true, value: { status: "ok", watches: [initial, newWatch] } })
    await stale
    expect(watches.view("local", "a1").rows).toEqual([updated, newWatch])
    expect(watches.view("local", "a1").feedback.get("w-1")).toMatchObject({ kind: "success" })

    const earlier = watches.refresh("local", "a1")
    await watches.refresh("local", "a1")
    expect(watches.view("local", "a1")).toMatchObject({ rows: [updated, newWatch], listError: "Engine offline." })
    await watches.refresh("local", "a1")
    staleFailure.resolve({ ok: false, error: { code: "offline", message: "Obsolete error" } })
    await earlier
    expect(watches.view("local", "a1").listError).toBeNull()
    await watches.act("local", "a1", "w-1", "cancel")
    expect(watches.view("local", "a1").feedback.get("w-1")).toMatchObject({ kind: "error", text: expect.stringContaining("取消失败") })
    expect(watches.view("local", "a1").pending.size).toBe(0)
  })

  test("an older check result cannot reinsert a watch or overwrite a newer list row", async () => {
    const initial = sampleWatch()
    const other = sampleWatch({ watchId: "w-2" })
    const newer = sampleWatch({ watchId: "w-2", updatedAt: other.updatedAt + 1000, checksRun: 6 })
    const check = Promise.withResolvers<Result<WatchViewModel>>()
    const checkOther = Promise.withResolvers<Result<WatchViewModel>>()
    const snapshots = [[initial, other], [newer]]
    const watches = new Watches({
      listWatches: async () => ({ ok: true, value: { status: "ok", watches: snapshots.shift()! } }),
      checkWatch: (_, id) => id === initial.watchId ? check.promise : checkOther.promise,
      cancelWatch: async () => { throw new Error("unexpected cancellation") },
    })
    await watches.refresh("local", "a1")
    const first = watches.act("local", "a1", initial.watchId, "check")
    const second = watches.act("local", "a1", other.watchId, "check")
    await watches.refresh("local", "a1")
    check.resolve({ ok: true, value: initial })
    checkOther.resolve({ ok: true, value: other })
    await Promise.all([first, second])
    expect(watches.view("local", "a1").rows).toEqual([newer])
    expect(watches.view("local", "a1").pending.size).toBe(0)
  })

  test("a terminal check response wins over an intervening active row with a later timestamp", async () => {
    const row = sampleWatch()
    const newerList = sampleWatch({ updatedAt: row.updatedAt + 1000, checksRun: 4 })
    const delayed = Promise.withResolvers<Result<WatchViewModel>>()
    const snapshots = [row, newerList]
    const watches = new Watches({
      listWatches: async () => listed(snapshots.shift()!),
      checkWatch: () => delayed.promise,
      cancelWatch: async () => { throw new Error("unexpected cancellation") },
    })
    await watches.refresh("local", "a1")
    const pending = watches.act("local", "a1", "w-1", "check")
    await watches.refresh("local", "a1")
    delayed.resolve({ ok: true, value: sampleWatch({ status: "completed", checksRun: 3 }) })
    await pending
    expect(watches.view("local", "a1").rows).toEqual([])
  })

  test("an active check response with fewer checks cannot replace a same-timestamp list row", async () => {
    const row = sampleWatch()
    const newerList = sampleWatch({ checksRun: 4 })
    const delayed = Promise.withResolvers<Result<WatchViewModel>>()
    const snapshots = [row, newerList]
    const watches = new Watches({
      listWatches: async () => listed(snapshots.shift()!),
      checkWatch: () => delayed.promise,
      cancelWatch: async () => { throw new Error("unexpected cancellation") },
    })
    await watches.refresh("local", "a1")
    const pending = watches.act("local", "a1", "w-1", "check")
    await watches.refresh("local", "a1")
    delayed.resolve({ ok: true, value: sampleWatch({ status: "active", checksRun: 3 }) })
    await pending
    expect(watches.view("local", "a1").rows).toEqual([newerList])
  })

  test("reports transient and terminal probe failures carried in successful IPC replies", async () => {
    const row = sampleWatch()
    const transient = sampleWatch({ checksRun: 4, lastError: "MCP timeout" })
    const failed = sampleWatch({ checksRun: 5, status: "failed", lastError: "Tool no longer available" })
    const replies = [transient, failed]
    const watches = new Watches({
      listWatches: async () => listed(row),
      checkWatch: async () => ({ ok: true, value: replies.shift()! }),
      cancelWatch: async () => { throw new Error("unexpected cancellation") },
    })
    await watches.refresh("local", "a1")
    await watches.act("local", "a1", "w-1", "check")
    expect(watches.view("local", "a1").rows).toEqual([transient])
    expect(watches.view("local", "a1").feedback.get("w-1")).toMatchObject({ kind: "error", text: expect.stringContaining("MCP timeout") })
    await watches.act("local", "a1", "w-1", "check")
    expect(watches.view("local", "a1").rows).toEqual([])
    expect(watches.view("local", "a1").feedback.get("w-1")).toMatchObject({ kind: "error", text: expect.stringContaining("Tool no longer available") })
  })
})
