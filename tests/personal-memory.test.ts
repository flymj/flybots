import { describe, expect, test } from "bun:test"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { PersonalMemoryService } from "../src/main/personal-memory.ts"
import { canConfirmMemory, memoryKindLabel, memoryTierLabel } from "../src/shared/personal-memory.ts"
import type { AgentBackend, PersonalMemoryEntry } from "../vendor/voxloom-agent-client/src/index.ts"

const reject = (channel: keyof typeof parsers, payload: unknown): void => {
  expect(() => parsers[channel](payload)).toThrow(IpcValidationError)
}

const agent = { ownerAccountId: "acc-1", agentId: "agent-1" }

describe("personal memory IPC surface & validators", () => {
  test("every personal memory channel is restricted to the main chat window", () => {
    for (const channel of [
      CHANNELS.personalMemoryList,
      CHANNELS.personalMemoryRemember,
      CHANNELS.personalMemoryEdit,
      CHANNELS.personalMemoryConfirm,
      CHANNELS.personalMemoryForget,
      CHANNELS.personalMemoryDream,
    ]) {
      expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
    }
  })

  test("validators accept documented payloads and reject malformed ones", () => {
    expect(parsers[CHANNELS.personalMemoryList]({ botId: "voxloom", agent })).toEqual({ botId: "voxloom", agent })
    expect(parsers[CHANNELS.personalMemoryRemember]({ botId: "voxloom", agent, text: "请叫我小罗", scope: "person" })).toEqual({
      botId: "voxloom", agent, text: "请叫我小罗", scope: "person",
    })
    expect(parsers[CHANNELS.personalMemoryEdit]({ botId: "voxloom", agent, candidateId: "c1", content: "更新后", expectedRevision: 2 })).toEqual({
      botId: "voxloom", agent, candidateId: "c1", content: "更新后", expectedRevision: 2,
    })
    expect(parsers[CHANNELS.personalMemoryConfirm]({ botId: "voxloom", agent, candidateId: "c1", expectedRevision: 1, use: "profile" })).toEqual({
      botId: "voxloom", agent, candidateId: "c1", expectedRevision: 1, use: "profile",
    })
    expect(parsers[CHANNELS.personalMemoryForget]({ botId: "voxloom", agent, candidateId: "c1", expectedRevision: 3 })).toEqual({
      botId: "voxloom", agent, candidateId: "c1", expectedRevision: 3,
    })
    expect(parsers[CHANNELS.personalMemoryDream]({ botId: "voxloom", agent })).toEqual({ botId: "voxloom", agent })

    reject(CHANNELS.personalMemoryDream, { botId: "voxloom", agent, extra: 1 })

    reject(CHANNELS.personalMemoryRemember, { botId: "voxloom", agent, text: "   ", scope: "agent" })
    reject(CHANNELS.personalMemoryRemember, { botId: "voxloom", agent, text: "ok", scope: "group" })
    reject(CHANNELS.personalMemoryEdit, { botId: "voxloom", agent, candidateId: "c1", content: "x", expectedRevision: 0 })
    reject(CHANNELS.personalMemoryConfirm, { botId: "voxloom", agent, candidateId: "c1", expectedRevision: 1, use: "other" })
    reject(CHANNELS.personalMemoryForget, { botId: "voxloom", agent, candidateId: "bad/id", expectedRevision: 1 })
    reject(CHANNELS.personalMemoryList, { botId: "voxloom", agent, extra: true })
  })
})

describe("PersonalMemoryService", () => {
  const sample = (over: Partial<PersonalMemoryEntry>): PersonalMemoryEntry => ({
    candidateId: "id-1",
    shortCode: "ABC123",
    title: "标题",
    excerpt: "摘要",
    content: "完整记忆内容",
    kind: "preference",
    tier: "observation",
    use: "retrieval",
    status: "active",
    origin: "extractor",
    createdAt: 1_000,
    expiresAt: 2_000,
    revision: 1,
    validUntil: null,
    usage: { confirmed: 0, used: 0, corrected: 0, ignored: 0 },
    expired: false,
    ...over,
  })

  test("lists and partitions agent memories, cross-agent person memories, and tool outcomes with confirmed-first sorting", async () => {
    const calls: string[] = []
    const backend: Partial<AgentBackend> = {
      listPersonalMemories: async (_a, opts) => {
        calls.push(`list:${opts?.status ?? "active"}`)
        if (opts?.status === "pending") {
          return {
            agent: [sample({ candidateId: "pend", tier: "observation", status: "pending", createdAt: 1_500, content: "导入待确认条目" })],
            person: [],
            forgetEpoch: 1,
            personForgetEpoch: 1,
          }
        }
        return {
          agent: [
            sample({ candidateId: "obs", tier: "observation", createdAt: 2_000, content: "观察条目" }),
            sample({ candidateId: "conf", tier: "confirmed", use: "profile", createdAt: 1_000, content: "已确认条目" }),
            sample({ candidateId: "ret", tier: "observation", status: "retired", createdAt: 500, content: "已归档不展示" }),
            sample({ candidateId: "out", kind: "outcome", content: "tool|other_failure|x" }),
          ],
          person: [sample({ candidateId: "p1", tier: "confirmed", content: "用户偏好简洁回答" })],
          forgetEpoch: 1,
          personForgetEpoch: 1,
        }
      },
      rememberPersonalMemory: async (_a, input) => { calls.push(`remember:${input.scope}`); return { kind: "entry", title: "t", candidateId: "n1", shortCode: "NEW123", revision: 1, status: "active", use: "profile", forgetEpoch: 1 } },
      editPersonalMemory: async (_a, id) => { calls.push(`edit:${id}`); return { candidateId: id, shortCode: "ABC123", revision: 2, status: "active", use: "profile", forgetEpoch: 1 } },
      confirmPersonalMemory: async (_a, id) => { calls.push(`confirm:${id}`); return { candidateId: id, shortCode: "ABC123", revision: 2, status: "active", use: "profile", forgetEpoch: 1 } },
      forgetPersonalMemory: async (_a, id) => { calls.push(`forget:${id}`); return { candidateId: id, forgetEpoch: 2, forgotten: 1 } },
      dreamPersonalMemory: async () => { calls.push("dream"); return { state: "started", day: "2026-12-15", used: 1, limit: 2 } },
    }
    const service = new PersonalMemoryService({
      registry: {
        get: (id) => (id === "voxloom" ? { id, kind: "voxloom", name: "VoxLoom" } as never : undefined),
        features: async () => ({ personalMemory: true } as never),
        call: async (_id, fn) => fn(backend as AgentBackend),
      },
    })

    const listed = await service.list("voxloom", agent)
    expect(listed.supported).toBe(true)
    expect(listed.agent.map((item) => item.candidateId)).toEqual(["conf", "obs"])
    expect(listed.pending?.map((item) => item.candidateId)).toEqual(["pend"])
    expect(listed.outcomes.map((item) => item.candidateId)).toEqual(["out"])
    expect(listed.person.map((item) => item.candidateId)).toEqual(["p1"])

    await service.remember("voxloom", agent, { text: "请叫我小罗", scope: "person" })
    await service.edit("voxloom", agent, { candidateId: "conf", content: "新内容", expectedRevision: 1 })
    await service.confirm("voxloom", agent, { candidateId: "obs", expectedRevision: 1, use: "profile" })
    await service.forget("voxloom", agent, { candidateId: "out", expectedRevision: 1 })
    expect(await service.dream("voxloom", agent)).toEqual({ state: "started", day: "2026-12-15", used: 1, limit: 2 })
    expect(calls).toEqual(["list:active", "list:pending", "remember:person", "list:active", "list:pending", "edit:conf", "list:active", "list:pending", "confirm:obs", "list:active", "list:pending", "forget:out", "list:active", "list:pending", "dream"])
  })

  test("returns supported=false cleanly for A2A bots or engines without personalMemory", async () => {
    const unsupported = new PersonalMemoryService({
      registry: {
        get: () => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom" } as never),
        features: async () => ({ personalMemory: false } as never),
        call: async () => { throw new Error("should not call") },
      },
    })
    expect(await unsupported.list("voxloom", agent)).toEqual({ supported: false, agent: [], person: [], pending: [], outcomes: [] })
  })

  test("shared display helpers classify labels and confirmability", () => {
    expect(memoryTierLabel({ tier: "confirmed", status: "active" })).toBe("已确认")
    expect(memoryTierLabel({ tier: "observation", status: "active" })).toBe("未确认观察")
    expect(memoryKindLabel("preference")).toBe("偏好")
    expect(canConfirmMemory({ tier: "observation", status: "active", kind: "preference" })).toBe(true)
    expect(canConfirmMemory({ tier: "confirmed", status: "active", kind: "preference" })).toBe(false)
    expect(canConfirmMemory({ tier: "observation", status: "active", kind: "outcome" })).toBe(false)
  })
})
