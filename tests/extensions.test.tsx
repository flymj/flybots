// Unit & integration tests for Flybots App-level Skills & MCP native management:
// 1. parseMcpServersJson: strips secrets into bearer/secretHeaderNames/secretEnvNames, never retains raw tokens/secrets.
// 2. ExtensionsService: skill inspect, per-agent skills, local folder picker (path stays in main process), exact-tool Change guard,
//    MCP list/test/add/update/remove/rotate/mount, and SecureInput handoff for all credentialed MCP servers.
// 3. VivariumMarketplace: library target (ref: "library") and auto-refresh sync when Flybots & VoxLoom revisions drift.
// 4. ExtensionsPage SSR render smoke test.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { ExtensionsService } from "../src/main/extensions.ts"
import { VivariumMarketplace } from "../src/main/marketplace.ts"
import type { BackendRegistry } from "../src/main/backends.ts"
import type { SecureInput } from "../src/main/secure-input.ts"
import { ExtensionsPage, McpServerControls } from "../src/renderer/components/ExtensionsPage.tsx"
import { parseMcpServersJson } from "../src/shared/extensions.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import type { BotView } from "../src/shared/model.ts"
import type { AgentBackend, ChangeInfo, Meta } from "../vendor/voxloom-agent-client/src/index.ts"

const FULL_META: Meta = {
  backend: "agent-api",
  service: "voxloom",
  version: "0.9.0",
  api: "voxloom.agent.v1",
  revision: 4,
  capabilities: {
    changes: true,
    changeFields: true,
    librarySkills: true,
    skillInspect: true,
    agentSkills: true,
    mcpManagement: true,
    skillSourceHosts: true,
    marketplaceSkills: true,
  },
} as unknown as Meta

function fakeChange(tool: string, opts: { fields?: ChangeInfo["fields"]; state?: ChangeInfo["state"]; summary?: string } = {}): ChangeInfo {
  return {
    changeId: `chg-${tool}`,
    origin: "app",
    tool,
    summary: opts.summary ?? `Summary for ${tool}`,
    items: [{ key: "k", field: "f", label: "Item", action: "change", tier: "confirm", before: "old", after: "new" }],
    fields: opts.fields ?? [],
    tier: "confirm",
    state: opts.state ?? "pending",
    digest: "sha256:abc",
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    undoable: false,
  } as unknown as ChangeInfo
}

function makeFixture(overrides: Partial<AgentBackend> = {}, chooseSkillFolder?: () => Promise<string | null>) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = []
  const secureOpens: Array<{ botId: string; changeId: string; tool: string; kind: string }> = []
  const backend: Partial<AgentBackend> = {
    meta: async () => FULL_META,
    inspectLibrarySkill: async (name) => ({
      name,
      description: `${name} desc`,
      digest: "deadbeef1234",
      level: "read",
      access: { declared: "read", detected: { level: "read", reasons: [] }, override: null, effective: "read" },
      files: ["SKILL.md"],
      skillMarkdown: "---\nname: demo\n---\nHello",
      truncated: false,
    }),
    listAgentSkills: async (agent) => ({
      agentId: agent.agentId,
      ref: `${agent.ownerAccountId}/${agent.agentId}`,
      name: "Helper",
      revision: 3,
      enabled: [{ name: "priv-1", digest: "aaa" }],
      installed: [{
        name: "priv-1", description: "Private skill", digest: "aaa", level: "write",
        enabled: true, source: "git:github.com/org/repo", shadowsLibrary: true, libraryDigestDiffers: true,
      }],
      library: [{ name: "priv-1", description: "Lib copy", level: "read", active: false, shadowedByAgent: true }],
    }),
    listMcpServers: async () => ({
      allowStdio: true,
      servers: [{
        serverId: "gh",
        label: "GitHub",
        transport: "streamable-http",
        authKind: "bearer",
        readOnly: true,
        trusted: false,
        timeoutMs: 15_000,
        credentialConfigured: true,
        hasCredentials: true,
        mountedAgents: ["u1/a1"],
        createdAt: "2026-12-06T00:00:00Z",
        host: "api.githubcopilot.com",
        path: "/mcp",
      }],
    }),
    testMcpServer: async (serverId) => ({
      serverId,
      label: "GitHub",
      readOnly: true,
      tools: [{ name: "list_prs", level: "read", levelSource: "server", description: "List pull requests" }],
    }),
    listSkillSourceHosts: async () => ({
      hosts: ["github.com", "gitlab-sp.alibaba-inc.com"],
      canManage: true,
    }),
    agents: async () => [
      { kind: "local", ownerAccountId: "u1", agentId: "a1", ref: "u1/a1", name: "Alpha", enabled: true, revision: 2, mcpServers: ["gh"], callable: { update: true } },
      { kind: "local", ownerAccountId: "u1", agentId: "a2", ref: "u1/a2", name: "Beta", enabled: true, revision: 4, mcpServers: [], callable: { update: true } },
    ] as never,
    createChange: async ({ tool, args }) => {
      calls.push({ tool, args: args ?? {} })
      const needsSecret = tool === "add_mcp_server_with_token"
        || tool === "add_mcp_server_with_headers"
        || tool === "rotate_mcp_server_credentials"
        || (tool === "add_stdio_mcp_server" && (Array.isArray(args?.secretEnvNames) && args.secretEnvNames.length > 0 || Array.isArray(args?.secretFiles) && args.secretFiles.length > 0))
      return {
        change: fakeChange(tool, {
          fields: needsSecret ? [{ name: "token", label: "Bearer token", secret: true }] : [],
          state: tool === "update_agent" ? "applied" : "pending",
        }),
      }
    },
    decideChange: async (id) => fakeChange(id.replace(/^chg-/u, ""), { state: "applied" }),
    ...overrides,
  }
  const registry = {
    get: (id: string) => id === "bot-1" ? { id, kind: "voxloom" as const } : id === "a2a-1" ? { id, kind: "a2a" as const } : undefined,
    call: async <T,>(_id: string, fn: (b: AgentBackend) => Promise<T>): Promise<T> => await fn(backend as AgentBackend),
  } as unknown as BackendRegistry
  const secure = {
    open: (botId: string, change: ChangeInfo, kind: string) => {
      secureOpens.push({ botId, changeId: change.changeId, tool: change.tool, kind })
      return { opened: true as const }
    },
  } as unknown as SecureInput
  const service = new ExtensionsService({ registry, secure, chooseSkillFolder })
  return { service, calls, secureOpens }
}

describe("parseMcpServersJson", () => {
  test("parses Claude/Cursor mcpServers JSON and strips secrets from HTTP bearer, headers, and stdio env", () => {
    const raw = JSON.stringify({
      mcpServers: {
        "GitHub Copilot!": {
          url: "https://api.githubcopilot.com/mcp",
          headers: {
            Authorization: "Bearer super-secret-ghp-12345",
            "X-Custom-Tenant": "acme",
          },
        },
        "Stripe API": {
          type: "streamable-http",
          url: "https://mcp.stripe.com/v1",
          headers: {
            "X-Api-Key": "sk_live_never_keep_me",
            Accept: "application/json",
          },
        },
        "Local Linear": {
          command: "npx",
          args: ["-y", "@linear/mcp-server"],
          env: {
            LINEAR_API_KEY: "lin_api_secret_999",
            NODE_ENV: "production",
          },
        },
      },
    })
    const parsed = parseMcpServersJson(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.drafts).toHaveLength(3)

    // No raw secret survives anywhere in the parsed drafts!
    const serialized = JSON.stringify(parsed.drafts)
    expect(serialized).not.toContain("super-secret-ghp-12345")
    expect(serialized).not.toContain("sk_live_never_keep_me")
    expect(serialized).not.toContain("lin_api_secret_999")

    // 1. Bearer HTTP
    expect(parsed.drafts[0]).toMatchObject({
      serverId: "github-copilot",
      transport: "streamable-http",
      authKind: "bearer",
      url: "https://api.githubcopilot.com/mcp",
      headers: { "X-Custom-Tenant": "acme" },
    })
    expect(parsed.drafts[0]!.strippedSecrets.length).toBeGreaterThan(0)

    // 2. Secret headers HTTP
    expect(parsed.drafts[1]).toMatchObject({
      serverId: "stripe-api",
      transport: "streamable-http",
      authKind: "headers",
      headers: { Accept: "application/json" },
      secretHeaderNames: ["X-Api-Key"],
    })

    // 3. Stdio with secret env stripped
    expect(parsed.drafts[2]).toMatchObject({
      serverId: "local-linear",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@linear/mcp-server"],
      env: { NODE_ENV: "production" },
      secretEnvNames: ["LINEAR_API_KEY"],
    })
  })

  test("rejects malformed or empty JSON with an actionable error", () => {
    expect(parseMcpServersJson("{not json").ok).toBe(false)
    expect(parseMcpServersJson("{}").ok).toBe(false)
    expect(parseMcpServersJson(JSON.stringify({ mcpServers: { bad: { foo: 1 } } })).ok).toBe(false)
  })
})

describe("ExtensionsService", () => {
  test("reads library skill detail, agent skills, MCP servers, test results, and skill source hosts without leaking origins or paths", async () => {
    const { service } = makeFixture()
    expect(await service.inspectLibrarySkill("a2a-1", "demo")).toMatchObject({ status: "unsupported" })

    const skill = await service.inspectLibrarySkill("bot-1", "demo")
    expect(skill).toMatchObject({ status: "ok", skill: { name: "demo", level: "read", files: ["SKILL.md"] } })

    const agentSkills = await service.listAgentSkills("bot-1", { ownerAccountId: "u1", agentId: "a1" })
    expect(agentSkills).toMatchObject({
      status: "ok",
      detail: {
        ref: "u1/a1",
        installed: [expect.objectContaining({ name: "priv-1", shadowsLibrary: true, libraryDigestDiffers: true })],
      },
    })

    const mcp = await service.listMcpServers("bot-1")
    expect(mcp).toMatchObject({ status: "ok", allowStdio: true })
    if (mcp.status === "ok") expect(mcp.servers[0]).toMatchObject({ serverId: "gh", trusted: false })
    expect(JSON.stringify(mcp)).not.toContain("https://")

    const tested = await service.testMcpServer("bot-1", "gh")
    expect(tested).toMatchObject({ serverId: "gh", label: "GitHub", readOnly: true, tools: [expect.objectContaining({ name: "list_prs" })] })

    const hosts = await service.listSkillSourceHosts("bot-1")
    expect(hosts).toMatchObject({ status: "ok", canManage: true, hosts: ["github.com", "gitlab-sp.alibaba-inc.com"] })
  })

  test("installSkill targets library or specific Agent; pickLocalSkillFolder keeps the chosen path in the main process", async () => {
    let dialogResult: string | null = null
    const { service, calls } = makeFixture({}, async () => dialogResult)

    // Library install via source
    const r1 = await service.installSkill({
      botId: "bot-1",
      target: { scope: "library" },
      kind: "source",
      source: "git@gitlab-sp.alibaba-inc.com:luoti.mj/vivarium",
      subdirectory: "plugins/pstack/skills",
    })
    expect(r1.status).toBe("pending")
    expect(calls[0]).toEqual({
      tool: "install_library_skill",
      args: { source: "git@gitlab-sp.alibaba-inc.com:luoti.mj/vivarium", subdirectory: "plugins/pstack/skills" },
    })

    // Cross-agent install via fromAgent
    const r2 = await service.installSkill({
      botId: "bot-1",
      target: { scope: "agent", agentRef: "u1/a2", enable: true },
      kind: "fromAgent",
      fromAgent: { ref: "u1/a1", skill: "pstack-tdd" },
    })
    expect(r2.status).toBe("pending")
    expect(calls[1]).toEqual({
      tool: "install_agent_skill",
      args: { ref: "u1/a2", fromAgent: { ref: "u1/a1", skill: "pstack-tdd" }, enable: true },
    })

    // Local folder picker cancelled
    dialogResult = null
    expect(await service.pickLocalSkillFolder("bot-1", { scope: "library" })).toEqual({ status: "cancelled" })

    // Local folder picker selected -> path passed straight to VoxLoom without crossing IPC
    dialogResult = "/Users/owner/work/pstack-skills"
    const r3 = await service.pickLocalSkillFolder("bot-1", { scope: "agent", agentRef: "u1/a2", enable: true }, true)
    expect(r3.status).toBe("pending")
    expect(calls[2]).toEqual({
      tool: "install_agent_skill",
      args: { ref: "u1/a2", localPath: "/Users/owner/work/pstack-skills", enable: true, force: true },
    })
    // Returned ChangeView never carries tool name or raw path arguments
    expect(JSON.stringify(r3)).not.toContain("/Users/owner/work/pstack-skills")
  })

  test("addMcpServer & rotateMcpCredentials route secret-bearing Changes directly to SecureInput", async () => {
    const { service, calls, secureOpens } = makeFixture()

    // 1. Plain HTTP server (no secrets) -> stays inline pending, does NOT open secure window
    const plain = await service.addMcpServer({
      botId: "bot-1",
      transport: "streamable-http",
      authKind: "none",
      serverId: "docs",
      label: "Docs",
      url: "https://mcp.docs.example/sse",
      readOnly: true,
    })
    expect(plain.status).toBe("pending")
    expect(secureOpens).toHaveLength(0)

    // 2. Bearer HTTP server -> opens SecureInput window
    const bearer = await service.addMcpServer({
      botId: "bot-1",
      transport: "streamable-http",
      authKind: "bearer",
      serverId: "gh",
      label: "GitHub",
      url: "https://api.githubcopilot.com/mcp",
      readOnly: true,
    })
    expect(bearer.status).toBe("needs_secret")
    expect(calls.at(-1)?.tool).toBe("add_mcp_server_with_token")
    expect(secureOpens.at(-1)).toMatchObject({ botId: "bot-1", tool: "add_mcp_server_with_token", kind: "other" })

    // 3. Stdio server with secretEnvNames -> opens SecureInput window
    const stdio = await service.addMcpServer({
      botId: "bot-1",
      transport: "stdio",
      serverId: "linear",
      label: "Linear",
      command: "npx",
      args: ["-y", "@linear/mcp"],
      secretEnvNames: ["LINEAR_API_KEY"],
      readOnly: false,
    })
    expect(stdio.status).toBe("needs_secret")
    expect(calls.at(-1)?.tool).toBe("add_stdio_mcp_server")
    expect(secureOpens.at(-1)).toMatchObject({ botId: "bot-1", tool: "add_stdio_mcp_server", kind: "other" })

    // 4. Rotate credentials -> opens SecureInput window
    const rot = await service.rotateMcpCredentials("bot-1", "gh")
    expect(rot.status).toBe("opened")
    expect(secureOpens.at(-1)).toMatchObject({ botId: "bot-1", tool: "rotate_mcp_server_credentials", kind: "other" })
  })

  test("updateMcpServer forwards trusted and the mcpUpdate parser validates it", async () => {
    const { service, calls } = makeFixture()
    const res = await service.updateMcpServer({ botId: "bot-1", serverId: "gh", trusted: true })
    expect(res.status).toBe("pending")
    expect(calls.at(-1)).toEqual({ tool: "update_mcp_server", args: { serverId: "gh", trusted: true } })
    const off = await service.updateMcpServer({ botId: "bot-1", serverId: "gh", trusted: false })
    expect(off.status).toBe("pending")
    expect(calls.at(-1)).toEqual({ tool: "update_mcp_server", args: { serverId: "gh", trusted: false } })
    expect(parsers[CHANNELS.mcpUpdate]({ botId: "bot-1", serverId: "gh", trusted: true }))
      .toEqual({ botId: "bot-1", serverId: "gh", trusted: true })
    expect(() => parsers[CHANNELS.mcpUpdate]({ botId: "bot-1", serverId: "gh", trusted: "yes" })).toThrow()
  })

  test("setMcpAgentMounts adds on newly selected Agents and removes on deselected Agents", async () => {
    const { service, calls } = makeFixture()
    // Initially gh is mounted on u1/a1 only; we switch it to u1/a2 only!
    const res = await service.setMcpAgentMounts("bot-1", "gh", ["u1/a2"])
    expect(res.failed).toEqual([])
    expect(res.updated.sort()).toEqual(["u1/a1", "u1/a2"])
    expect(calls.find(c => c.tool === "update_agent" && c.args.ref === "u1/a1")?.args.mcpServers).toEqual([])
    expect(calls.find(c => c.tool === "update_agent" && c.args.ref === "u1/a2")?.args.mcpServers).toEqual(["gh"])
  })

  test("refuses a Change whose tool or items do not match what the caller requested", async () => {
    const decisions: Array<{ id: string; decision: string }> = []
    const { service } = makeFixture({
      createChange: async ({ tool }) => ({
        change: tool === "remove_library_skill"
          ? fakeChange("delete_agent") // mismatched tool
          : fakeChange(tool), // mismatched item key ("k" !== "skillSourceHosts")
      }),
      decideChange: async (id, input) => {
        decisions.push({ id, decision: input.decision })
        return fakeChange(id, { state: input.decision === "reject" ? "rejected" : "applied" })
      },
    })
    await expect(service.removeLibrarySkill("bot-1", "demo")).rejects.toThrow(/did not apply/i)
    await expect(service.setSkillSourceHosts("bot-1", ["github.com"])).rejects.toThrow(/proposed something other/i)
    expect(decisions).toEqual([{ id: "chg-set_skill_source_hosts", decision: "reject" }])
  })
})

describe("VivariumMarketplace library target & auto-sync", () => {
  test("routes ref='library' to library search/install and refreshes VoxLoom when revisions drift", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "flybots-market-lib-")))
    try {
      const source = join(root, "vivarium")
      mkdirSync(join(source, "p", "skills", "demo"), { recursive: true })
      writeFileSync(join(source, "p", "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: Demo\n---\nBody\n")
      writeFileSync(join(source, "catalog.json"), JSON.stringify({
        schemaVersion: 1,
        packages: [{
          packageId: "pack-1", kind: "plugin", version: "1.0.0", path: "p", description: "Pack 1", components: ["skills"],
          entries: [{ entryId: "demo", kind: "skill", installPath: "skills/demo/SKILL.md", path: "p/skills/demo/SKILL.md", description: "Demo", taskWords: ["demo"] }],
        }],
      }))
      const git = (...args: string[]) => execFileSync("git", ["-C", source, ...args], { stdio: "pipe", encoding: "utf8" }).trim()
      git("init")
      git("add", ".")
      git("-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "v1")
      const rev1 = git("rev-parse", "HEAD")

      const searchCalls: Array<{ ref: string; refresh?: boolean }> = []
      const installCalls: Array<{ ref: string; revision: string; packageId: string }> = []
      let remoteRev = "old-stale-rev"

      const backend: Partial<AgentBackend> = {
        meta: async () => FULL_META,
        searchMarketplaceSkills: async (input) => {
          searchCalls.push({ ref: input.ref, ...(input.refresh ? { refresh: true } : {}) })
          if (input.refresh) remoteRev = rev1
          return {
            revision: remoteRev,
            stale: false,
            packages: [{ packageId: "pack-1", version: "1.0.0", installable: true, enabled: false }],
          }
        },
        installMarketplaceSkill: async (input) => {
          installCalls.push({ ref: input.ref, revision: input.revision, packageId: input.packageId })
          return { installedVersion: "1.0.0", enabled: true }
        },
      }
      const registry = {
        get: () => ({ id: "bot-1", kind: "voxloom" as const }),
        call: async <T,>(_id: string, fn: (b: AgentBackend) => Promise<T>): Promise<T> => await fn(backend as AgentBackend),
      } as unknown as BackendRegistry

      const market = new VivariumMarketplace(join(root, "cache"), { FLYBOTS_VIVARIUM_SOURCE: source }, registry, {} as never)

      // Search with ref="library" -> detects remoteRev !== rev1 and automatically triggers a refresh!
      const result = await market.search({ target: { botId: "bot-1", ref: "library" }, query: "demo" })
      expect(result.revision).toBe(rev1)
      expect(result.entries[0]?.action).toBe("Install to skill library")
      expect(searchCalls).toEqual([
        { ref: "library" },
        { ref: "library", refresh: true },
      ])

      const applied = await market.apply({ target: { botId: "bot-1", ref: "library" }, revision: rev1, packageId: "pack-1", entryId: "demo", enable: true })
      expect(applied.message).toContain("skill library")
      expect(installCalls).toEqual([{ ref: "library", revision: rev1, packageId: "pack-1" }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("McpServerControls trust toggle", () => {
  const base = {
    serverId: "gh", label: "GitHub", transport: "streamable-http" as const, authKind: "bearer" as const,
    timeoutMs: 15_000, credentialConfigured: true, hasCredentials: true, mountedAgents: [], createdAt: "2026-12-06T00:00:00Z",
  }
  test("read-write server exposes the trusted chip and trust toggle", () => {
    const untrusted = renderToStaticMarkup(<McpServerControls server={{ ...base, readOnly: false, trusted: false }} busy={false} onToggleReadOnly={() => {}} onToggleTrusted={() => {}} />)
    expect(untrusted).toContain("Trust this server")
    expect(untrusted).not.toContain("Trusted")
    const trusted = renderToStaticMarkup(<McpServerControls server={{ ...base, readOnly: false, trusted: true }} busy={false} onToggleReadOnly={() => {}} onToggleTrusted={() => {}} />)
    expect(trusted).toContain("Trusted")
    expect(trusted).toContain("Revoke trust")
  })
  test("read-only server cannot be trusted: no trust toggle is offered", () => {
    const html = renderToStaticMarkup(<McpServerControls server={{ ...base, readOnly: true, trusted: false }} busy={false} onToggleReadOnly={() => {}} onToggleTrusted={() => {}} />)
    expect(html).not.toContain("Trust this server")
    expect(html).not.toContain("Revoke trust")
    expect(html).toContain("Allow writes")
  })
})

describe("ExtensionsPage SSR smoke test", () => {
  test("renders cleanly for a VoxLoom bot and for no bot", () => {
    const emptyHtml = renderToStaticMarkup(<ExtensionsPage bot={null} agents={[]} onChanged={() => {}} />)
    expect(emptyHtml).toContain("Skills &amp; MCP")
    expect(emptyHtml).toContain("Select a VoxLoom bot")

    const bot: BotView = {
      id: "bot-1",
      name: "Local VoxLoom",
      kind: "voxloom",
      local: true,
      state: "connected",
      capabilities: {
        conversations: true,
        approvals: true,
        streaming: true,
        taskGrouping: false,
        bundles: true,
        management: true,
        changes: true,
        hostApprovals: true,
        librarySkills: true,
        changeFields: true,
        activity: true,
        models: true,
        skillInspect: true,
        agentSkills: true,
        mcpManagement: true,
        skillSourceHosts: true,
      },
    }
    const html = renderToStaticMarkup(<ExtensionsPage bot={bot} agents={[]} onChanged={() => {}} />)
    expect(html).toContain("Skills &amp; MCP")
    expect(html).toContain("Install Skill")
    expect(html).toContain("Account Skill Library")
    expect(html).toContain("MCP Servers")
  })
})
