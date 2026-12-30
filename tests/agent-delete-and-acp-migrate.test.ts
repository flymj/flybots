import { describe, expect, test } from "bun:test"
import type { AgentBackend, AgentInfo, ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { AgentCreation } from "../src/main/agent-creation.ts"
import { migrateLegacyAcpBots } from "../src/main/acp-migrate.ts"
import { BackendRegistry, LOCAL_VOXLOOM_ID, type Bot } from "../src/main/backends.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { CHANNEL_SURFACES, CHANNELS, parsers } from "../src/shared/ipc.ts"

function fakeVoxBot(id: string, backend: Partial<AgentBackend>): Bot {
  const full = {
    meta: async () => ({
      product: "VoxLoom",
      version: "0.1.7",
      api: { agentApiRevision: 4 },
      capabilities: { changes: true, changeFields: true, models: true },
    }),
    agents: async () => [],
    ...backend,
  } as unknown as AgentBackend
  return {
    id,
    kind: "voxloom",
    name: "VoxLoom",
    backend: async () => full,
    refreshCredential: async () => false,
    describe: async () => ({ id, kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }),
  }
}

describe("AgentCreation.delete", () => {
  test("disables an enabled owned local Agent first, then approves the delete_agent Change", async () => {
    let enabled = true
    let revision = 3
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = []
    const decisions: Array<{ id: string; decision: string; digest: string }> = []

    const bot = fakeVoxBot(LOCAL_VOXLOOM_ID, {
      agents: async (): Promise<AgentInfo[]> => [{
        ref: "owner/a1",
        ownerAccountId: "owner",
        agentId: "a1",
        revision,
        name: "TempBot",
        access: "owner",
        serviceProfile: "usage",
        kind: "local",
        enabled,
        callable: { submitTask: true, getTask: true, update: true },
      }],
      createChange: async ({ tool, args }) => {
        const payload = args ?? {}
        calls.push({ tool, args: payload })
        if (tool === "update_agent" && payload.enabled === false) {
          enabled = false
          revision = 4
          return {
            change: {
              changeId: "chg-disable",
              tool: "update_agent",
              state: "applied",
              tier: "direct",
              digest: "dig-disable",
              items: [],
              outcome: null,
            } as unknown as ChangeInfo,
          }
        }
        if (tool === "delete_agent") {
          return {
            change: {
              changeId: "chg-del",
              tool: "delete_agent",
              state: "pending",
              tier: "confirm",
              digest: "dig-del",
              items: [{ key: "agent", label: "Agent TempBot", before: "存在", after: "删除（无法恢复）" }],
              outcome: null,
            } as unknown as ChangeInfo,
          }
        }
        throw new Error(`unexpected tool: ${tool}`)
      },
      decideChange: async (id, input) => {
        decisions.push({ id, decision: input.decision, digest: input.digest })
        return { changeId: id, state: "applied", outcome: null } as unknown as ChangeInfo
      },
    })

    const creation = new AgentCreation(new BackendRegistry([bot]))
    await creation.delete({ botId: LOCAL_VOXLOOM_ID, ref: "owner/a1" })

    expect(calls).toEqual([
      { tool: "update_agent", args: { ref: "owner/a1", expectedRevision: 3, enabled: false } },
      { tool: "delete_agent", args: { ref: "owner/a1", expectedRevision: 4 } },
    ])
    expect(decisions).toEqual([{ id: "chg-del", decision: "approve", digest: "dig-del" }])
  })

  test("rejects and refuses to approve if server proposes a mismatched Change", async () => {
    const decisions: Array<{ id: string; decision: string }> = []
    const bot = fakeVoxBot(LOCAL_VOXLOOM_ID, {
      agents: async (): Promise<AgentInfo[]> => [{
        ref: "owner/a1",
        ownerAccountId: "owner",
        agentId: "a1",
        revision: 2,
        name: "TempBot",
        access: "owner",
        serviceProfile: "usage",
        kind: "local",
        enabled: false,
        callable: { submitTask: true, getTask: true, update: true },
      }],
      createChange: async () => ({
        change: {
          changeId: "chg-weird",
          tool: "update_agent",
          state: "pending",
          tier: "confirm",
          digest: "dig-weird",
          items: [{ key: "other", label: "something else", before: "a", after: "b" }],
          outcome: null,
        } as unknown as ChangeInfo,
      }),
      decideChange: async (id, input) => {
        decisions.push({ id, decision: input.decision })
        return { changeId: id, state: "rejected", outcome: null } as unknown as ChangeInfo
      },
    })

    const creation = new AgentCreation(new BackendRegistry([bot]))
    await expect(creation.delete({ botId: LOCAL_VOXLOOM_ID, ref: "owner/a1" })).rejects.toThrow(/different change/u)
    expect(decisions).toEqual([{ id: "chg-weird", decision: "reject" }])
  })

  test("deletes Agents whose VoxLoom access is off/registered/public when callable.update is true, including imported kind: a2a", async () => {
    for (const [access, kind] of [["off", "local"], ["registered", "local"], ["public", "local"], ["off", "a2a"]] as const) {
      let enabled = true
      const calls: Array<{ tool: string; args: Record<string, unknown> }> = []
      const bot = fakeVoxBot(LOCAL_VOXLOOM_ID, {
        agents: async (): Promise<AgentInfo[]> => [{
          ref: `owner/${kind}-${access}`,
          ownerAccountId: "owner",
          agentId: `${kind}-${access}`,
          revision: 1,
          name: `Agent-${kind}-${access}`,
          access,
          serviceProfile: "usage",
          kind,
          enabled,
          callable: { submitTask: true, getTask: true, update: true },
        }],
        createChange: async ({ tool, args }) => {
          calls.push({ tool, args: args ?? {} })
          if (tool === "update_agent") {
            enabled = false
            return { change: { changeId: "chg-1", tool, state: "applied", tier: "direct", digest: "d1", items: [], outcome: null } as unknown as ChangeInfo }
          }
          return { change: { changeId: "chg-2", tool, state: "pending", tier: "confirm", digest: "d2", items: [{ key: "agent", label: `Agent Agent-${kind}-${access}`, before: "存在", after: "删除（无法恢复）" }], outcome: null } as unknown as ChangeInfo }
        },
        decideChange: async (id) => ({ changeId: id, state: "applied", outcome: null } as unknown as ChangeInfo),
      })
      const creation = new AgentCreation(new BackendRegistry([bot]))
      await creation.delete({ botId: LOCAL_VOXLOOM_ID, ref: `owner/${kind}-${access}` })
      expect(calls.map((c) => c.tool)).toEqual(["update_agent", "delete_agent"])
    }
  })

  test("refuses non-owned Agents when callable.update is false and access is not owner", async () => {
    const bot = fakeVoxBot(LOCAL_VOXLOOM_ID, {
      agents: async (): Promise<AgentInfo[]> => [
        {
          ref: "other/shared", ownerAccountId: "other", agentId: "shared", revision: 1, name: "Shared",
          access: "registered", serviceProfile: "usage", kind: "local", enabled: true,
          callable: { submitTask: true, getTask: true, update: false },
        },
      ],
      createChange: async () => { throw new Error("should not be called") },
      decideChange: async () => { throw new Error("should not be called") },
    })

    const creation = new AgentCreation(new BackendRegistry([bot]))
    await expect(creation.delete({ botId: LOCAL_VOXLOOM_ID, ref: "other/shared" })).rejects.toThrow(/Only the owner/u)
  })
})

describe("migrateLegacyAcpBots", () => {
  test("migrates standard legacy ACP bots to VoxLoom Agents, skips custom commands and unavailable presets, and is idempotent", async () => {
    const store = new SettingsStore(memorySettingsIo(JSON.stringify({
      acpBots: [
        { id: "acp-qoder-111111111111", name: "qoder大屎", preset: "qodercli" },
        { id: "acp-existing-222222222", name: "AlreadyThere", preset: "opencode" },
        { id: "acp-custom-33333333333", name: "CustomPath", preset: "qodercli", command: "/opt/custom/qodercli" },
        { id: "acp-missing-4444444444", name: "NoCodex", preset: "codex" },
      ],
    })))
    const created: Array<Record<string, unknown>> = []
    const removed: string[] = []
    const bot = fakeVoxBot(LOCAL_VOXLOOM_ID, {
      listModels: async () => [
        { modelId: "acp:qodercli", label: "Qoder CLI (ACP)", default: false },
        { modelId: "acp:opencode", label: "OpenCode (ACP)", default: false },
      ],
      agents: async (): Promise<AgentInfo[]> => [{
        ref: "owner/op1",
        ownerAccountId: "owner",
        agentId: "op1",
        revision: 1,
        name: "AlreadyThere",
        modelId: "acp:opencode",
        access: "owner",
        serviceProfile: "usage",
        kind: "local",
        enabled: true,
        callable: { submitTask: true, getTask: true, update: true },
      }],
      createChange: async ({ tool, args }) => {
        expect(tool).toBe("create_agent")
        created.push(args ?? {})
        return { change: { changeId: "c1", state: "applied" } as unknown as ChangeInfo, result: { ref: "owner/new1", agentId: "new1" } }
      },
    })

    const res = await migrateLegacyAcpBots({
      store,
      registry: new BackendRegistry([bot]),
      bots: { remove: (id) => { removed.push(id) } },
    })

    expect(res.migrated).toEqual(["qoder大屎", "AlreadyThere"])
    expect(res.skipped).toEqual(["acp-custom-33333333333", "acp-missing-4444444444"])
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      name: "qoder大屎",
      model: "acp:qodercli",
      idempotencyKey: "flybots-migrate-acp:acp-qoder-111111111111",
    })
    expect(removed).toEqual(["acp-qoder-111111111111", "acp-existing-222222222"])
  })
})

describe("agents.delete IPC surface", () => {
  test("agents.delete is restricted to the main chat window and validates botId + ref", () => {
    expect([...CHANNEL_SURFACES[CHANNELS.agentsDelete]]).toEqual(["main"])
    const parse = parsers[CHANNELS.agentsDelete]
    expect(parse({ botId: "voxloom", ref: "owner/agent-1" })).toEqual({ botId: "voxloom", ref: "owner/agent-1" })
    expect(() => parse({ botId: "voxloom", ref: "" })).toThrow()
    expect(() => parse({ botId: "voxloom", ref: "bad ref\n" })).toThrow()
    expect(() => parse({ botId: "voxloom", ref: "owner/agent-1", extra: 1 })).toThrow()
  })
})
