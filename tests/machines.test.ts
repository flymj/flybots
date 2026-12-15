// Bots on several machines: what a run is told about them, how a replica is named on the other machine, what is left when a
// server is removed while it is offline, and that a server without openssl still gets its engine.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { BackendRegistry } from "../src/main/backends.ts"
import { remoteA2aCommand } from "../src/main/remote.ts"
import { Runs } from "../src/main/runs.ts"
import { ServersService } from "../src/main/servers.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { replicaName, syncSshAgentCards, type SshAgentCard } from "../src/main/ssh-agent-cards.ts"
import { CONVERSATION_STYLE_MAX } from "../src/shared/conversation-style.ts"
import { HOUSE_RULES_MAX, HOUSE_RULES_NOTE, MACHINES_LABEL, MACHINES_MAX, machinesNote } from "../src/shared/house-rules.ts"
import { setup as machinesNoteOfRun } from "./placement-setup.ts"
import type { AgentBackend, AgentInfo } from "../vendor/voxloom-agent-client/src/types.ts"

describe("what a run is told", () => {
  test("the house rules stay small and name the one way in for skills and for secrets", () => {
    expect(HOUSE_RULES_NOTE.length).toBeLessThanOrEqual(HOUSE_RULES_MAX)
    expect(HOUSE_RULES_MAX).toBeGreaterThan(CONVERSATION_STYLE_MAX)
    for (const phrase of ["host_skills.install", "~/.claude/skills", "绝对路径", "不出现在对话和工具参数里", "安全窗口", "serverId", "能访问就是可以用", "ssh"]) {
      expect(HOUSE_RULES_NOTE).toContain(phrase)
    }
    expect(HOUSE_RULES_NOTE).not.toContain("secretEnvNames")
    expect(HOUSE_RULES_NOTE).not.toContain("不要用远程命令工具冒充")
  })
  test("with one machine there is nothing to say about machines", () => {
    expect(machinesNote({ here: null, others: [] })).toBeNull()
    expect(machinesNote({ here: null, others: [{ name: " \u0000 ", connected: true }] })).toBeNull()
  })
  test("with servers, the Agent learns where it lives, what else exists, and that it cannot create elsewhere", () => {
    const note = machinesNote({ here: null, others: [{ name: "devbox", connected: true }, { name: "gpu`box\n", connected: false }] })!
    expect(note).toContain("你住在：主人的这台电脑")
    expect(note).toContain("「devbox」（已连接）")
    expect(note).toContain("「gpu box」（未连接）") // a name is data: no backtick, no line break reaches the note
    expect(note).toContain("Runs on")
    expect(note).toContain("@desktop")
    expect(machinesNote({ here: "devbox", others: [{ name: "desktop", connected: true }] })).toContain("你住在：服务器「devbox」")
  })
})

describe("the machines note and `placement`", () => {
  const others = [{ name: "devbox", connected: true }, { name: "gpu box", connected: false }]
  test("an engine that reports agentPlacement: the model may name a listed machine in propose_create_agent, and is no longer sent to the New Agent dialog", () => {
    const note = machinesNote({ here: null, others, placement: true })!
    expect(note).toContain("propose_create_agent")
    expect(note).toContain("placement 参数")
    expect(note).toContain("Create on 机器名")
    expect(note).toContain("只能填上面列出的名字")
    expect(note).toContain("「devbox」（已连接）")
    // The sentence that sent the owner to the dialog is gone, and SSH remote access is clearly separated from remote Flybots deployment.
    expect(note).not.toContain("Runs on")
    expect(note).not.toContain("左上角点 +")
    expect(note).not.toContain("无法指定别的托管引擎")
    expect(note).not.toContain("不要在本机建一个只是记着对方地址的 Agent")
    expect(note).not.toContain("不要用远程命令工具冒充")
    expect(note).toContain("能 ssh 访问就能用")
    expect(note).toContain("@desktop")
    // The next bullet starts on its own line.
    expect(note).toMatch(/\n- 其他托管机器上主人自己的 Agent/u)
  })
  test("an engine without it keeps the non-placement wording while separating SSH remote access from remote engine deployment", () => {
    for (const placement of [undefined, false]) {
      const note = machinesNote({ here: null, others, ...(placement === undefined ? {} : { placement }) })!
      expect(note).toContain('"Runs on"')
      expect(note).toContain("无法指定别的托管引擎")
      expect(note).not.toContain("placement")
      expect(note).not.toContain("不要在本机建一个只是记着对方地址的 Agent")
      expect(note).toContain("能 ssh 访问就能用")
    }
    expect(machinesNote({ here: null, others, placement: false })).toBe(machinesNote({ here: null, others }))
  })
  test("both variants stay within the size pin for the most machines Flybots allows (this computer and 8 servers, names of 80 characters)", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ name: `${i}`.repeat(80), connected: i % 2 === 0 }))
    for (const placement of [true, false]) {
      expect(machinesNote({ here: "x".repeat(80), others: [{ name: "desktop", connected: true }, ...many], placement })!.length).toBeLessThanOrEqual(MACHINES_MAX)
      expect(machinesNote({ here: null, others: many, placement })!.length).toBeLessThanOrEqual(MACHINES_MAX)
    }
    expect(MACHINES_MAX).toBeLessThan(32_000)
  })
})

describe("what a run on an engine is told, end to end", () => {
  test("the note follows the capability of the engine the run is on", async () => {
    for (const placement of [true, false]) {
      const note = await machinesNoteOfRun(placement)
      expect(note).toContain("devbox")
      expect(note.includes("placement 参数")).toBe(placement)
      expect(note.includes('"Runs on"')).toBe(!placement)
    }
  })
  test("the label is the app's own", () => { expect(MACHINES_LABEL).toBe("Flybots 机器") })
})

describe("replicas carry their machine", () => {
  test("the name says where the Agent lives and stays within the limit", () => {
    expect(replicaName("Builder", "devbox")).toBe("Builder @devbox")
    expect(replicaName("Builder", undefined)).toBe("Builder")
    expect(replicaName("x".repeat(200), "devbox")).toHaveLength(80)
    expect(replicaName("x".repeat(200), "devbox").endsWith(" @devbox")).toBe(true)
  })
  test("a card imported before names carried the machine is imported again under the new name, once", async () => {
    const agent = { kind: "local", enabled: true, access: "owner", agentId: "a", ownerAccountId: "o", ref: "o/a", name: "Builder", revision: 1 } as AgentInfo
    const targetRows: AgentInfo[] = [{ ...agent, ref: "t/old", kind: "a2a", name: "Builder" } as AgentInfo]
    const cards: Record<string, SshAgentCard> = { "o/a": { ref: "t/old", tokenId: "0", expiresAt: Date.now() + 86_400_000, origin: "https://127.0.0.1:47824", revision: 1 } }
    const revoked: string[] = []
    const names: string[] = []
    let issued = 0
    const source = {
      agents: async () => [agent],
      createA2aInvite: async () => ({ address: "https://127.0.0.1:47824/a2a/agents/a", key: "k", tokenId: String(++issued), expiresAt: Date.now() + 86_400_000, certPin: "a".repeat(64) }),
      revokeA2aInvite: async (id: string) => { revoked.push(id) },
    } as unknown as Pick<AgentBackend, "agents" | "createA2aInvite" | "revokeA2aInvite">
    const run = () => syncSshAgentCards({
      source, target: { agents: async () => targetRows }, origin: "https://127.0.0.1:47824", cards, machine: "devbox",
      save: (ref, card) => { if (card) cards[ref] = card; else delete cards[ref] },
      importCard: async (name) => { names.push(name); const ref = `t/new-${names.length}`; targetRows.push({ ...agent, ref, kind: "a2a", name } as AgentInfo); return ref },
      removeCard: async (ref) => { targetRows.splice(targetRows.findIndex((row) => row.ref === ref), 1) },
    })
    await run()
    await run()
    expect(names).toEqual(["Builder @devbox"])
    expect(targetRows.map((row) => row.name)).toEqual(["Builder @devbox"])
    expect(revoked).toEqual(["0"])
    expect(cards["o/a"]).toMatchObject({ ref: "t/new-1", name: "Builder @devbox" })
  })
})

describe("a server removed while it is offline", () => {
  test("its replicas on this machine are removed and its card records forgotten", async () => {
    const cards = {
      "srv-1|srv-1|ro|lo|ro/builder": { ref: "lo/replica", tokenId: "r1", expiresAt: 9e12, origin: "https://127.0.0.1:47824", revision: 1 },
      "srv-1|voxloom|lo|ro|lo/main": { ref: "ro/replica", tokenId: "l1", expiresAt: 9e12, origin: "https://127.0.0.1:47823", revision: 1 },
      "srv-2|srv-2|ro|lo|ro/other": { ref: "lo/other", tokenId: "r2", expiresAt: 9e12, origin: "https://127.0.0.1:47825", revision: 1 },
    }
    const store = new SettingsStore(memorySettingsIo(JSON.stringify({ servers: [{ id: "srv-1", name: "Dev", host: "deadhost", collaborationPort: 47824 }], sshAgentCards: cards })))
    const registry = new BackendRegistry([])
    const removed: string[] = []
    const servers = new ServersService({
      store, registry, runs: new Runs(registry), desktop: { confirmServer: async () => true }, sidecar: { env: { VOXLOOM_PERSONAL_SSH_A2A_ORIGIN: "https://127.0.0.1:47823" } }, onChange: () => undefined,
      collaboration: { local: { view: { state: "running" } } as never, keys: { current: () => null } as never, transfer: { removeA2aAgent: async (botId: string, ref: string) => { removed.push(`${botId}:${ref}`); return null } } as never },
    })
    // Never started: the server is unreachable, so the two-sided clear cannot run.
    await servers.remove("srv-1")
    expect(removed).toEqual(["voxloom:lo/replica"])
    expect(Object.keys(store.read().sshAgentCards)).toEqual(["srv-2|srv-2|ro|lo|ro/other"])
    expect(store.read().servers).toEqual([])
  })
})

describe("the engine on a server does not depend on openssl", () => {
  const command = remoteA2aCommand("exec echo ENGINE", 47824)
  const run = (path: string): string => execFileSync("/bin/sh", ["-c", `cd "$HOME" && ${command.replaceAll("exec echo ENGINE", 'exec /bin/sh -c \'echo "ENGINE origin=${VOXLOOM_PERSONAL_SSH_A2A_ORIGIN-none}"\'')}`], { encoding: "utf8", env: { PATH: path, HOME: execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim() } })
  test("without openssl the engine still starts, without the A2A listener", () => {
    const bare = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim()
    for (const tool of ["mkdir", "test"]) { try { execFileSync("/bin/sh", ["-c", `ln -s "$(command -v ${tool})" "${bare}/${tool}"`]) } catch { /* a shell builtin needs no link */ } }
    expect(run(bare).trim()).toBe("ENGINE origin=none")
  })
  test("with openssl the listener's identity is prepared and passed", () => {
    let has = true
    try { execFileSync("/bin/sh", ["-c", "command -v openssl"]) } catch { has = false }
    if (!has) return
    expect(run(process.env.PATH ?? "/usr/bin:/bin").trim()).toBe("ENGINE origin=https://127.0.0.1:47824")
  })
})
