import { describe, expect, test } from "bun:test"
import type { AgentBackend, ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { discoverProviderModels } from "../src/main/local-models.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"

function changeInfo(overrides: Partial<ChangeInfo> = {}): ChangeInfo {
  return {
    changeId: "chg-1",
    tool: "set_default_model",
    origin: "app",
    tier: "confirm",
    state: "pending",
    summary: "Change",
    items: [],
    digest: "dig-1",
    undoable: false,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    outcome: null,
    undoneAt: null,
    ...overrides,
  } as ChangeInfo
}

function setup(kind: "voxloom" | "a2a" = "voxloom") {
  const backend = new FakeBackend()
  backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true } }
  const bot = new FakeBot("voxloom", backend)
  if (kind === "a2a") (bot as { kind: string }).kind = "a2a"
  const registry = new BackendRegistry([bot])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const sec = secureDeps(registry)
  const handlers = createHandlers({
    ...sec,
    sidecar, keys, registry, runs, bots, bundles, settings, store,
    clipboard: { readText: async () => "" },
    appVersion: "0.0.0",
    openExternal: () => undefined,
  })
  const sink = { send: () => true }
  return {
    backend: backend as unknown as AgentBackend,
    shellCalls: sec.shell,
    call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" | "secure" = "main") => handlers[channel](payload, { sink, surface }),
  }
}

describe("config pages IPC validators and surfaces", () => {
  test("new channels are main-surface only", () => {
    for (const ch of [CHANNELS.modelsSetDefault, CHANNELS.modelsDiscoverProvider, CHANNELS.skillsInstall, CHANNELS.skillsRemove, CHANNELS.mcpAdd, CHANNELS.mcpRemove]) {
      expect(CHANNEL_SURFACES[ch]).toEqual(["main"])
    }
  })

  test("models.discoverProvider validates baseUrl and probes /models", async () => {
    expect(() => parsers[CHANNELS.modelsDiscoverProvider]({ baseUrl: "ftp://example.com" })).toThrow()
    expect(() => parsers[CHANNELS.modelsDiscoverProvider]({ baseUrl: "https://user:pass@example.com/v1" })).toThrow()
    expect(parsers[CHANNELS.modelsDiscoverProvider]({ baseUrl: "https://example.com/v1", apiFormat: "openai" })).toEqual({ baseUrl: "https://example.com/v1", apiFormat: "openai" })

    const listed = await discoverProviderModels("https://example.com/v1", "openai", async () =>
      new Response(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a" }] }), { status: 200 }))
    expect(listed).toEqual({ status: "listed", models: ["model-a", "model-b"] })

    const auth = await discoverProviderModels("https://example.com/v1", "openai", async () =>
      new Response("unauthorized", { status: 401 }))
    expect(auth.status).toBe("auth_required")
  })

  test("mcp.add validates URL scheme and forbids embedded credentials and extra keys", () => {
    expect(() => parsers[CHANNELS.mcpAdd]({ botId: "voxloom", serverId: "gh", label: "GH", url: "file:///etc/passwd" })).toThrow()
    expect(() => parsers[CHANNELS.mcpAdd]({ botId: "voxloom", serverId: "gh", label: "GH", url: "https://user:pass@example.com/mcp" })).toThrow()
    expect(() => parsers[CHANNELS.mcpAdd]({ botId: "voxloom", serverId: "gh", label: "GH", url: "https://example.com/mcp", token: "secret" })).toThrow()
    expect(parsers[CHANNELS.mcpAdd]({ botId: "voxloom", serverId: "gh", label: "GH", url: "https://example.com/mcp", readOnly: true, withToken: true })).toEqual({
      botId: "voxloom", serverId: "gh", label: "GH", url: "https://example.com/mcp", readOnly: true, withToken: true,
    })
  })
})

describe("models.setDefault", () => {
  test("sets default model when pending change matches and returns unchanged if already default", async () => {
    const { backend, call } = setup()
    backend.listModels = async () => [
      { modelId: "openai/gpt-4o", label: "GPT-4o", default: true },
      { modelId: "anthropic/claude-3-7", label: "Claude", default: false },
    ]
    expect(await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "openai/gpt-4o" })).toEqual({ ok: true, value: { status: "unchanged" } })

    const created: Array<{ tool: string; args?: Record<string, unknown> }> = []
    const decided: Array<{ id: string; decision: string }> = []
    backend.createChange = async (input) => {
      created.push(input)
      return { change: changeInfo({ tool: "set_default_model", items: [{ key: "defaultModel", field: "defaultModel", label: "Default", before: "openai/gpt-4o", after: "anthropic/claude-3-7", action: "set" }] }) }
    }
    backend.decideChange = async (id, input) => {
      decided.push({ id, decision: input.decision })
      return changeInfo({ state: "applied" })
    }
    expect(await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "anthropic/claude-3-7" })).toEqual({ ok: true, value: { status: "done" } })
    expect(created).toEqual([{ tool: "set_default_model", args: { providerId: "anthropic", model: "claude-3-7" } }])
    expect(decided).toEqual([{ id: "chg-1", decision: "approve" }])
  })

  test("rejects mismatched proposal", async () => {
    const { backend, call } = setup()
    backend.listModels = async () => [{ modelId: "openai/gpt-4o", label: "GPT-4o", default: false }]
    const decisions: string[] = []
    backend.createChange = async () => ({ change: changeInfo({ tool: "set_default_model", items: [{ key: "defaultModel", field: "defaultModel", label: "Default", before: "", after: "other/model", action: "set" }] }) })
    backend.decideChange = async (_id, input) => { decisions.push(input.decision); return changeInfo({ state: "rejected" }) }
    const res = await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "openai/gpt-4o" })
    expect(res).toMatchObject({ ok: false, error: { code: "proposal_changed" } })
    expect(decisions).toEqual(["reject"])
  })
})

describe("skills.install and skills.remove", () => {
  test("install returns pending change view for confirmation; remove approves matching change", async () => {
    const { backend, call } = setup()
    backend.createChange = async (input) => {
      if (input.tool === "install_library_skill") {
        return { change: changeInfo({ changeId: "chg-skill", tool: "install_library_skill", summary: "Install my-skill (read)", items: [{ key: "skill:my-skill", field: "skills", label: "my-skill", before: "", after: "read", action: "add" }] }) }
      }
      return { change: changeInfo({ changeId: "chg-rm", tool: "remove_library_skill", items: [{ key: "skill:my-skill", field: "skills", label: "my-skill", before: "read", after: "", action: "remove" }] }) }
    }
    backend.decideChange = async () => changeInfo({ state: "applied" })

    const installed = await call(CHANNELS.skillsInstall, { botId: "voxloom", source: "https://github.com/org/skill" })
    expect(installed).toMatchObject({ ok: true, value: { status: "pending", change: { changeId: "chg-skill", summary: "Install my-skill (read)" } } })

    const removed = await call(CHANNELS.skillsRemove, { botId: "voxloom", name: "my-skill" })
    expect(removed).toEqual({ ok: true, value: { status: "done" } })
  })
})

describe("mcp.add and mcp.remove", () => {
  test("add without token returns applied or pending; add with token opens secure window", async () => {
    const { backend, shellCalls, call } = setup()
    backend.createChange = async (input) => {
      if (input.tool === "add_mcp_server_with_token") {
        return { change: changeInfo({ changeId: "chg-mcp-tok", tool: "add_mcp_server_with_token", fields: [{ name: "bearerToken", label: "Bearer Token", secret: true }] }) }
      }
      if (input.tool === "remove_mcp_server") {
        return { change: changeInfo({ changeId: "chg-mcp-rm", tool: "remove_mcp_server", state: "applied" }) }
      }
      return { change: changeInfo({ changeId: "chg-mcp", tool: "add_mcp_server", state: "applied" }) }
    }

    backend.decideChange = async () => changeInfo({ state: "applied" })
    expect(await call(CHANNELS.mcpAdd, { botId: "voxloom", serverId: "gh", label: "GitHub", url: "https://example.com/mcp", readOnly: true })).toEqual({ ok: true, value: { status: "applied" } })
    expect(await call(CHANNELS.mcpAdd, { botId: "voxloom", serverId: "gh", label: "GitHub", url: "https://example.com/mcp", withToken: true })).toEqual({ ok: true, value: { status: "awaiting_token", changeId: "chg-mcp-tok" } })
    expect(shellCalls.shown).toBe(1)
    expect(await call(CHANNELS.mcpRemove, { botId: "voxloom", serverId: "gh" })).toEqual({ ok: true, value: { status: "done" } })
  })

  test("refuses A2A bots", async () => {
    const { call } = setup("a2a")
    expect(await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "a/b" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await call(CHANNELS.skillsInstall, { botId: "voxloom", source: "https://example.com/s" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await call(CHANNELS.mcpAdd, { botId: "voxloom", serverId: "gh", label: "GH", url: "https://example.com/mcp" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
  })
})
