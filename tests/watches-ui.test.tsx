import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { WatchDock } from "../src/renderer/components/WatchDock.tsx"
import { readsForHint } from "../src/renderer/state/account-refresh.ts"
import { hintKindOf, AccountEventsService } from "../src/main/account-events.ts"
import { toWatchView } from "../src/main/project.ts"
import { parseAccountHint } from "../src/shared/ipc.ts"
import type { WatchTriggeredNotice, WatchViewModel } from "../src/shared/model.ts"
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
        busyIds={new Set()}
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
        busyIds={new Set()}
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
