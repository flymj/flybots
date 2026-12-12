import { describe, expect, test } from "bun:test"
import type { A2aInboxExchange, A2aInboxSummary, A2aInviteInfo, AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"
import * as ipc from "../src/shared/ipc.ts"
import { A2aTransferService } from "../src/main/a2a-transfer.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { toA2aInboxExchangeView, toA2aInboxSummaryView, toA2aInviteView, toTurnView } from "../src/main/project.ts"
import { readsForHint } from "../src/renderer/state/account-refresh.ts"
import { FakeBackend, FakeBot, runView } from "./fakes.ts"

describe("L0 Activity elsewhere — Flybots IPC, projections and A2aTransferService", () => {
  test("a2aInboxList, a2aInboxGet and a2aInvitesUpdate are main-window only with strict validators", () => {
    for (const ch of [ipc.CHANNELS.a2aInvitesUpdate, ipc.CHANNELS.a2aInboxList, ipc.CHANNELS.a2aInboxGet, ipc.CHANNELS.a2aInboundPolicyGet, ipc.CHANNELS.a2aInboundPolicySet]) {
      expect(ipc.CHANNEL_SURFACES[ch]).toEqual(["main"])
    }

    expect(ipc.parsers[ipc.CHANNELS.a2aInboundPolicyGet]({ botId: "voxloom" })).toEqual({ botId: "voxloom" })
    expect(ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", defaultMode: "thread" })).toEqual({ botId: "voxloom", defaultMode: "thread" })
    expect(ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", agentId: "sla", mode: "inbox_only" })).toEqual({ botId: "voxloom", agentId: "sla", mode: "inbox_only" })
    expect(ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", agentId: "sla", mode: null })).toEqual({ botId: "voxloom", agentId: "sla", mode: null })
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", defaultMode: "bogus" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", agentId: "*", mode: "thread" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboundPolicySet]({ botId: "voxloom", agentId: "sla", mode: "bad" })).toThrow()

    expect(
      ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", label: "  QwenWork  ", wakeOnInbound: true }),
    ).toEqual({ botId: "voxloom", tokenId: "tok_1", label: "QwenWork", wakeOnInbound: true })
    expect(
      ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", label: "   " }),
    ).toEqual({ botId: "voxloom", tokenId: "tok_1", label: null })

    expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", label: "x".repeat(65) })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", label: "bad\nline" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", wakeOnInbound: "yes" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesUpdate]({ botId: "voxloom", tokenId: "tok_1", label: "ok", extra: 1 })).toThrow()

    expect(
      ipc.parsers[ipc.CHANNELS.a2aInboxList]({
        botId: "voxloom",
        agent: { ownerAccountId: "acct-1", agentId: "sla" },
        limit: 20,
        after: "1733818000000:task-1",
        caller: "QwenWork",
      }),
    ).toEqual({
      botId: "voxloom",
      agent: { ownerAccountId: "acct-1", agentId: "sla" },
      limit: 20,
      after: "1733818000000:task-1",
      caller: "QwenWork",
    })
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboxList]({ botId: "voxloom", agent: { ownerAccountId: "acct-1", agentId: "sla" }, limit: 0 })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboxList]({ botId: "voxloom", agent: { ownerAccountId: "acct-1", agentId: "sla" }, limit: 101 })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboxList]({ botId: "voxloom", agent: { ownerAccountId: "acct-1", agentId: "sla" }, after: "bad cursor!" })).toThrow()
    expect(() => ipc.parsers[ipc.CHANNELS.a2aInboxGet]({ botId: "voxloom", agent: { ownerAccountId: "acct-1", agentId: "sla" }, taskId: "bad id" })).toThrow()
  })

  test("a2a.inbound account event projects to a2a_inbound hint without leaking message bodies", () => {
    expect(hintKindOf({ type: "a2a.inbound", seq: 12 })).toBe("a2a_inbound")
    expect(ipc.parseAccountHint({ botId: "voxloom", kind: "a2a_inbound" })).toEqual({ botId: "voxloom", kind: "a2a_inbound" })
    expect(ipc.parseAccountHint({ botId: "voxloom", kind: "a2a_inbound", body: "secret" })).toBeNull()
    expect(readsForHint({ botId: "voxloom", kind: "a2a_inbound" }, "voxloom")).toEqual({
      agents: false,
      models: false,
      changes: false,
      watches: false,
    })
  })

  test("projections bound invite labels, inbox summaries/exchanges and a2a wake turns", () => {
    const invite: A2aInviteInfo = {
      tokenId: "tok_1",
      agentRef: "acct-1/sla",
      agentName: "SLA大屎",
      label: "  QwenWork\nBot  ",
      wakeOnInbound: true,
      audience: "https://internal-listener.local:47822",
      createdAt: 1_000,
      expiresAt: 2_000,
      lastUsedAt: 1_500,
      revokedAt: null,
    }
    expect(toA2aInviteView(invite)).toEqual({
      tokenId: "tok_1",
      agentRef: "acct-1/sla",
      agentName: "SLA大屎",
      label: "QwenWork Bot",
      wakeOnInbound: true,
      createdAt: 1_000,
      expiresAt: 2_000,
      lastUsedAt: 1_500,
      revokedAt: null,
    })

    const summary: A2aInboxSummary = {
      taskId: "22d6e333-bd36-41a2-97c6-81bbdf7dba75",
      contextId: "ctx-1",
      tokenId: "tok_1",
      callerLabel: "QwenWork",
      state: "completed",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_005_000,
      requestExcerpt: "12-10 补拉报告...",
      answerExcerpt: "已收到并汇总...",
      requestChars: 3471,
      answerChars: 820,
    }
    expect(toA2aInboxSummaryView(summary).callerLabel).toBe("QwenWork")

    const full: A2aInboxExchange = {
      ...summary,
      requestText: "完整报告全文",
      answerText: "完整回复全文",
      truncated: false,
    }
    expect(toA2aInboxExchangeView(full)).toMatchObject({
      taskId: summary.taskId,
      requestText: "完整报告全文",
      answerText: "完整回复全文",
      truncated: false,
    })

    const turn = toTurnView({
      input: "ignored host notice",
      origin: "wake",
      wake: { kind: "a2a", title: "QwenWork" },
      run: runView({
        taskId: "run-wake-1",
        status: "completed",
        revision: 1,
        title: "Wake",
        input: "ignored host notice",
        createdAt: 1_000,
        conversation: "conv-1",
        result: { text: "已为你汇总 QwenWork 发来的报告。", completedAt: 1_500 },
      }),
    })
    expect(turn.origin).toBe("wake")
    expect(turn.wake).toEqual({ kind: "a2a", title: "QwenWork" })
  })

  test("A2aTransferService lists/gets inbox and updates invites on capable VoxLoom and degrades cleanly on older engines", async () => {
    const fake = new FakeBackend()
    fake.metaValue = { ...fake.metaValue, capabilities: { a2aInvites: true, a2aInbox: true, a2aInboundPolicy: true } }
    const backend = fake as AgentBackend
    backend.getA2aInboundPolicy = async () => ({ defaultMode: "context", overrides: { sla: "thread" } })
    backend.setA2aInboundPolicy = async (patch) => ({
      defaultMode: patch.defaultMode ?? "context",
      overrides: patch.agentId && patch.mode ? { [patch.agentId]: patch.mode } : {},
    })

    const item: A2aInboxSummary = {
      taskId: "task-qw-1",
      contextId: "ctx-1",
      tokenId: "tok-1",
      callerLabel: "QwenWork",
      state: "completed",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_010_000,
      requestExcerpt: "补拉报告摘要",
      answerExcerpt: "表格汇总",
      requestChars: 3471,
      answerChars: 640,
    }
    backend.listA2aInbox = async (agent, options) => {
      expect(agent).toEqual({ ownerAccountId: "acct-1", agentId: "sla" })
      expect(options).toEqual({ limit: 10 })
      return { items: [item], nextCursor: "1700000010000:task-qw-1" }
    }
    backend.getA2aInboxExchange = async (_agent, taskId) => ({
      ...item,
      taskId,
      requestText: "3471字完整报告原文",
      answerText: "完整表格回复",
      truncated: false,
    })
    backend.updateA2aInvite = async (tokenId, patch) => ({
      tokenId,
      agentRef: "acct-1/sla",
      agentName: "SLA大屎",
      label: patch.label ?? null,
      wakeOnInbound: patch.wakeOnInbound ?? false,
      audience: "a2a",
      createdAt: 100,
      expiresAt: 200,
      lastUsedAt: null,
      revokedAt: null,
    })

    const transfer = new A2aTransferService({
      registry: new BackendRegistry([new FakeBot("voxloom", fake)]),
      sidecar: {} as never,
      keys: {} as never,
      bots: {} as never,
      clipboard: { readText: async () => "" },
    })

    const list = await transfer.listInbox("voxloom", { ownerAccountId: "acct-1", agentId: "sla" }, { limit: 10 })
    expect(list.status).toBe("ok")
    if (list.status === "ok") {
      expect(list.items).toHaveLength(1)
      expect(list.items[0]?.callerLabel).toBe("QwenWork")
      expect(list.nextCursor).toBe("1700000010000:task-qw-1")
    }

    const full = await transfer.getInboxExchange("voxloom", { ownerAccountId: "acct-1", agentId: "sla" }, "task-qw-1")
    expect(full.requestText).toBe("3471字完整报告原文")

    const updated = await transfer.updateInvite("voxloom", "tok-1", { label: "QwenWork", wakeOnInbound: true })
    expect(updated.label).toBe("QwenWork")
    expect(updated.wakeOnInbound).toBe(true)

    const policy = await transfer.getInboundPolicy("voxloom")
    expect(policy).toEqual({ status: "ok", policy: { defaultMode: "context", overrides: { sla: "thread" } } })
    expect(await transfer.setInboundPolicy("voxloom", { defaultMode: "thread" })).toEqual({ defaultMode: "thread", overrides: {} })

    // Older engine without capabilities.a2aInbox / a2aInboundPolicy degrades cleanly
    fake.metaValue = { ...fake.metaValue, capabilities: { a2aInvites: true } }
    const unsupported = await transfer.listInbox("voxloom", { ownerAccountId: "acct-1", agentId: "sla" })
    expect(unsupported.status).toBe("unsupported")
    const unsupportedPolicy = await transfer.getInboundPolicy("voxloom")
    expect(unsupportedPolicy.status).toBe("unsupported")
  })
})
