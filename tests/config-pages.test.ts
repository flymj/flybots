import { describe, expect, test } from "bun:test"
import type { AgentBackend, ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry, LocalVoxloomBot } from "../src/main/backends.ts"
import { KeyHolder } from "../src/main/voxloom-key.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers, validateExternalOAuthUrl } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { toAgentView, toChangeView, toMcpOAuthStatusView, toScheduleView } from "../src/main/project.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { discoverProviderModels } from "../src/main/local-models.ts"
import { performMcpOAuthAuthorize, performMcpOAuthRefresh, stepOAuthPending, type EntriesUpdater, type McpOAuthClient } from "../src/renderer/state/mcp-oauth.ts"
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
  let sidecarNoted = 0
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, noteModelAdded: () => { sidecarNoted += 1 }, retry: async () => undefined } as never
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
    fake: backend,
    sidecarNoted: () => sidecarNoted,
    shellCalls: sec.shell,
    call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" | "secure" = "main") => handlers[channel](payload, { sink, surface }),
  }
}

describe("config pages IPC validators and surfaces", () => {
  test("config, provider, schedule, and restart channels are main-surface only", () => {
    for (const ch of [
      CHANNELS.modelsSetDefault,
      CHANNELS.modelsDiscoverProvider,
      CHANNELS.providersList,
      CHANNELS.providersDiscover,
      CHANNELS.providersUpdate,
      CHANNELS.providersRotateKey,
      CHANNELS.providersRemove,
      CHANNELS.schedulesList,
      CHANNELS.mcpOAuthStart,
      CHANNELS.mcpOAuthStatus,
      CHANNELS.sidecarRestart,
    ]) {
      expect(CHANNEL_SURFACES[ch]).toEqual(["main"])
    }
  })

  test("providers.update forbids plaintext apiKey across IPC", () => {
    expect(() =>
      parsers[CHANNELS.providersUpdate]({
        botId: "voxloom",
        providerId: "openai",
        label: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        apiFormat: "openai",
        models: ["gpt-4o"],
        apiKey: "sk-plaintext",
      }),
    ).toThrow()
    expect(
      parsers[CHANNELS.providersUpdate]({
        botId: "voxloom",
        providerId: "openai",
        label: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        apiFormat: "openai",
        models: ["gpt-4o"],
        revision: 2,
      }),
    ).toEqual({
      botId: "voxloom",
      providerId: "openai",
      label: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      apiFormat: "openai",
      models: ["gpt-4o"],
      revision: 2,
    })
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

  test("resolves real VoxLoom dot-separated model IDs via providers, approves slash-formatted Change, and clears sidecar missing-model flag", async () => {
    const { backend, fake, sidecarNoted, call } = setup()
    fake.metaValue = { ...fake.metaValue, capabilities: { ...fake.metaValue.capabilities, models: true, providers: true } }
    backend.listModels = async () => [
      { modelId: "bailian.deepseek-v4.1-flash-1017", label: "bailian deepseek-v4.1-flash-1017", default: false },
      { modelId: "bailian-mu.dtu-poc-qwen3.8-flash-ptg", label: "bailian-mu dtu-poc-qwen3.8-flash-ptg", default: false },
    ]
    backend.providers = async () => ({
      revision: 11,
      defaultModel: null,
      providers: [
        { providerId: "bailian", label: "bailian", baseUrl: "https://example.test/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["deepseek-v4.1-flash-1017"], sharedModels: ["deepseek-v4.1-flash-1017"] },
        { providerId: "bailian-mu", label: "bailian-mu", baseUrl: "https://example.test/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["dtu-poc-qwen3.8-flash-ptg"], sharedModels: ["dtu-poc-qwen3.8-flash-ptg"] },
      ],
    })
    // Listing models without a default does NOT falsely clear sidecar missing-model state.
    expect(await call(CHANNELS.modelsList, { botId: "voxloom" })).toMatchObject({ ok: true, value: { status: "listed" } })
    expect(sidecarNoted()).toBe(0)

    const created: Array<{ tool: string; args?: Record<string, unknown> }> = []
    backend.createChange = async (input) => {
      created.push(input)
      // VoxLoom's set_default_model formats item.after as `${providerId}/${model}`.
      return { change: changeInfo({ tool: "set_default_model", items: [{ key: "defaultModel", field: "defaultModel", label: "平台默认模型", before: "未设置", after: "bailian/deepseek-v4.1-flash-1017", action: "set" }] }) }
    }
    backend.decideChange = async () => changeInfo({ state: "applied" })

    expect(await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "bailian.deepseek-v4.1-flash-1017" })).toEqual({ ok: true, value: { status: "done" } })
    expect(created).toEqual([{ tool: "set_default_model", args: { providerId: "bailian", model: "deepseek-v4.1-flash-1017" } }])
    expect(sidecarNoted()).toBe(1)

    // Listing models once a default exists also notifies the sidecar.
    backend.listModels = async () => [{ modelId: "bailian.deepseek-v4.1-flash-1017", label: "bailian deepseek-v4.1-flash-1017", default: true }]
    expect(await call(CHANNELS.modelsList, { botId: "voxloom" })).toMatchObject({ ok: true, value: { status: "listed" } })
    expect(sidecarNoted()).toBe(2)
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

  test("refuses A2A bots", async () => {
    const { call } = setup("a2a")
    expect(await call(CHANNELS.modelsSetDefault, { botId: "voxloom", modelId: "a/b" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await call(CHANNELS.providersList, { botId: "voxloom" })).toMatchObject({ ok: true, value: { status: "unsupported" } })
    expect(await call(CHANNELS.schedulesList, { botId: "voxloom" })).toMatchObject({ ok: true, value: { status: "unsupported" } })
  })
})

describe("providers over Agent API (no console-token) and schedules/agent capabilities", () => {
  test("lists, discovers, updates via Change, rotates key in secure window, and removes providers for local or remote VoxLoom", async () => {
    const fake = new FakeBackend()
    fake.metaValue = {
      ...fake.metaValue,
      capabilities: { ...fake.metaValue.capabilities, models: true, providers: true, schedules: true },
    }
    const backend = fake as unknown as AgentBackend
    const created: Array<{ tool: string; args?: Record<string, unknown> }> = []
    const decided: Array<{ id: string; decision: string; fields?: Record<string, string> }> = []
    let providerRev = 3
    let currentProviders = [
      { providerId: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", apiFormat: "openai" as const, apiKeyConfigured: true, models: ["gpt-4o"], sharedModels: ["gpt-4o"] },
    ]
    backend.providers = async () => ({ revision: providerRev, defaultModel: { providerId: "openai", model: "gpt-4o" }, providers: currentProviders })
    backend.discoverProvider = async () => ({ status: "listed", models: ["gpt-4o", "gpt-4.1"] })
    backend.createChange = async (input) => {
      created.push(input)
      if (input.tool === "update_model_provider") {
        return {
          change: changeInfo({
            changeId: "chg-upd",
            tool: "update_model_provider",
            items: [{ key: "models", field: "models", label: "Models", before: "gpt-4o", after: "gpt-4o, gpt-4.1", action: "change" }],
          }),
        }
      }
      if (input.tool === "rotate_model_provider_key") {
        return {
          change: changeInfo({
            changeId: "chg-rot",
            tool: "rotate_model_provider_key",
            fields: [{ name: "apiKey", label: "API Key", secret: true }],
            items: [{ key: "apiKey", field: "apiKey", label: "API Key", before: "Configured", after: "New", action: "change" }],
          }),
        }
      }
      return {
        change: changeInfo({
          changeId: "chg-rm",
          tool: "remove_model_provider",
          items: [{ key: "provider", field: "provider", label: "Provider", before: "OpenAI", after: "Removed", action: "remove" }],
        }),
      }
    }
    backend.decideChange = async (id, input) => {
      decided.push({ id, decision: input.decision, ...(input.fields === undefined ? {} : { fields: input.fields }) })
      if (id === "chg-upd") {
        providerRev = 4
        currentProviders = [{ ...currentProviders[0]!, models: ["gpt-4o", "gpt-4.1"], sharedModels: ["gpt-4o", "gpt-4.1"] }]
      } else if (id === "chg-rm") {
        providerRev = 5
        currentProviders = []
      }
      return changeInfo({ changeId: id, state: "applied" })
    }

    // Use a remote-server FakeBot id ("srv-dev") to verify remote VoxLoom works without console-token or local filesystem access.
    const bot = new FakeBot("srv-dev", backend)
    const registry = new BackendRegistry([bot])
    const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, noteModelAdded: () => undefined, retry: async () => undefined } as never
    const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
    const store = new SettingsStore(memorySettingsIo())
    const runs = new Runs(registry)
    const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
    const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
    const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
    const sec = secureDeps(registry)
    const handlers = createHandlers({
      ...sec, sidecar, keys, registry, runs, bots, bundles, settings, store,
      clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined,
    })
    const call = (ch: keyof typeof handlers, payload?: unknown) => handlers[ch](payload, { sink: { send: () => true }, surface: "main" })

    expect(await call(CHANNELS.providersList, { botId: "srv-dev" })).toMatchObject({
      ok: true,
      value: { status: "ok", revision: 3, providers: [{ providerId: "openai", models: ["gpt-4o"] }] },
    })
    expect(await call(CHANNELS.providersDiscover, { botId: "srv-dev", providerId: "openai" })).toEqual({
      ok: true,
      value: { status: "listed", models: ["gpt-4o", "gpt-4.1"] },
    })
    expect(await call(CHANNELS.providersUpdate, {
      botId: "srv-dev", providerId: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", apiFormat: "openai", models: ["gpt-4o", "gpt-4.1"], revision: 3,
    })).toMatchObject({
      ok: true,
      value: { status: "ok", revision: 4, providers: [{ providerId: "openai", models: ["gpt-4o", "gpt-4.1"] }] },
    })
    expect(await call(CHANNELS.providersRotateKey, { botId: "srv-dev", providerId: "openai", revision: 4 })).toEqual({
      ok: true,
      value: { status: "awaiting_key", changeId: "chg-rot" },
    })
    expect(sec.shell.shown).toBe(1)
    const req = (await handlers[CHANNELS.secureRequest](undefined, { sink: { send: () => true }, surface: "secure" })) as { ok: true; value: { requestId: string } }
    await handlers[CHANNELS.secureSubmit]({ requestId: req.value.requestId, values: { apiKey: "sk-rotated" } }, { sink: { send: () => true }, surface: "secure" })
    expect(decided.at(-1)).toEqual({ id: "chg-rot", decision: "approve", fields: { apiKey: "sk-rotated" } })

    expect(await call(CHANNELS.providersRemove, { botId: "srv-dev", providerId: "openai", revision: 4 })).toMatchObject({
      ok: true,
      value: { status: "ok", revision: 5, providers: [] },
    })
    expect(created.map((c) => c.tool)).toEqual(["update_model_provider", "rotate_model_provider_key", "remove_model_provider"])
  })

  test("schedules.list, LocalVoxloomBot.describe, and toAgentView project S2 capability and schedule fields", async () => {
    const { backend, call } = setup()
    const raw = backend as unknown as FakeBackend
    raw.metaValue = {
      ...raw.metaValue,
      capabilities: { ...raw.metaValue.capabilities, providers: true, schedules: true },
    }
    backend.schedules = async (opts) => [
      {
        scheduleId: "sched-1",
        ownerAccountId: "o",
        agentId: opts?.agentId ?? "a",
        summary: "Every morning at 9am",
        enabled: true,
        revision: 2,
        nextRunAt: "2026-11-21T09:00:00Z",
        destination: { kind: "agent_thread", conversationId: "agent.a" },
        lastDeliveryOutcome: "sent",
      },
    ]
    expect(await call(CHANNELS.schedulesList, { botId: "voxloom", agentId: "a" })).toEqual({
      ok: true,
      value: {
        status: "ok",
        canManage: false,
        schedules: [
          {
            scheduleId: "sched-1",
            revision: 2,
            agentId: "a",
            summary: "Every morning at 9am",
            enabled: true,
            nextRunAt: "2026-11-21T09:00:00Z",
            destinationKind: "agent_thread",
            lastDeliveryOutcome: "sent",
          },
        ],
      },
    })

    const localBot = new LocalVoxloomBot({
      sidecar: { origin: "http://127.0.0.1:4000", view: { state: "running" }, onChange: () => () => undefined } as never,
      keys: new KeyHolder({ binary: () => null }),
      createClient: () => backend as unknown as AgentBackend,
    })
    // LocalVoxloomBot queries keys before client creation; supply a stubbed current key.
    ;(localBot as unknown as { backend(): Promise<AgentBackend> }).backend = async () => backend as unknown as AgentBackend
    expect((await localBot.describe()).capabilities).toMatchObject({ providers: true, schedules: true })

    const ownedView = toAgentView({
      ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1, name: "A", access: "off", serviceProfile: "x", kind: "local",
      enabled: true, callable: { submitTask: true, getTask: true, update: true },
      skills: ["pdf-reader", "  web-notes  "], mcpServers: ["github"], workspaceCount: 2,
    }, "o")
    expect(ownedView).toMatchObject({ owned: true, skills: ["pdf-reader", "web-notes"], mcpServers: ["github"], workspaceCount: 2 })

    const otherView = toAgentView({
      ref: "other/b", ownerAccountId: "other", agentId: "b", revision: 1, name: "B", access: "off", serviceProfile: "x", kind: "local",
      enabled: true, callable: { submitTask: true, getTask: true, update: true },
      skills: ["secret-skill"], mcpServers: ["secret-mcp"], workspaceCount: 5,
    }, "o")
    expect(otherView.skills).toBeUndefined()
    expect(otherView.mcpServers).toBeUndefined()
    expect(otherView.workspaceCount).toBeUndefined()
    expect(toScheduleView({
      scheduleId: "s", ownerAccountId: "o", agentId: "a", summary: "Daily", enabled: false, revision: 1, nextRunAt: null,
      destination: { kind: "task_page" }, lastDeliveryOutcome: "",
    }).destinationKind).toBe("task_page")
  })

  test("validateExternalOAuthUrl allows external https:// only and blocks http, credentials, loopback, and link-local", () => {
    expect(validateExternalOAuthUrl("https://auth.example.com/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcallback&state=abc"))
      .toBe("https://auth.example.com/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcallback&state=abc")
    for (const bad of [
      "",
      "   ",
      "http://auth.example.com/authorize",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@auth.example.com/authorize",
      "https://localhost:8443/authorize",
      "https://sub.localhost/authorize",
      "https://127.0.0.1/authorize",
      "https://127.0.1.9/authorize",
      "https://0.0.0.0/authorize",
      "https://[::1]/authorize",
      "https://[::]/authorize",
      "https://[::ffff:127.0.0.1]/authorize",
      "https://169.254.169.254/latest",
      "https://[fe80::1]/auth",
      "https://auth.example.com/\u0007",
      `https://auth.example.com/${"a".repeat(2_048)}`,
    ]) {
      expect(() => validateExternalOAuthUrl(bad)).toThrow()
    }
  })

  test("mcp.oauthStart and mcp.oauthStatus validate inputs, open only safe external URLs, gate on capability, and project oauthServerId", async () => {
    expect(parsers[CHANNELS.mcpOAuthStart]({ botId: "voxloom", serverId: "github.1_main" })).toEqual({ botId: "voxloom", serverId: "github.1_main" })
    expect(() => parsers[CHANNELS.mcpOAuthStart]({ botId: "voxloom", serverId: "../etc" })).toThrow()
    expect(() => parsers[CHANNELS.mcpOAuthStatus]({ botId: "voxloom", serverId: "has space", extra: true })).toThrow()

    const backend = new FakeBackend()
    backend.metaValue = {
      ...backend.metaValue,
      capabilities: { ...backend.metaValue.capabilities, mcpOAuth: true },
    }
    const opened: string[] = []
    let nextAuthUrl = "https://github.com/login/oauth/authorize?client_id=abc&state=secret_state"
    let oauthState: "pending" | "completed" = "pending"
    ;(backend as unknown as AgentBackend).startMcpOAuth = async (serverId) => ({
      serverId,
      authorizationUrl: nextAuthUrl,
      state: "secret_state",
      expiresAt: 9_999_999_999_999,
    })
    ;(backend as unknown as AgentBackend).mcpOAuthStatus = async (serverId) => ({
      serverId,
      status: oauthState,
      configured: oauthState === "completed",
      ...(oauthState === "pending" ? { expiresAt: 9_999_999_999_999 } : {}),
    })

    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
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
      ...sec, sidecar, keys, registry, runs, bots, bundles, settings, store,
      clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: (url) => { opened.push(url) },
    })
    const call = (ch: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") =>
      handlers[ch](payload, { sink: { send: () => true }, surface })

    // Quick-ask cannot call MCP OAuth channels.
    expect(await call(CHANNELS.mcpOAuthStart, { botId: "voxloom", serverId: "github" }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })

    // Loopback/malicious URL from backend is blocked before openExternal is ever called.
    nextAuthUrl = "https://127.0.0.1:4321/steal"
    expect(await call(CHANNELS.mcpOAuthStart, { botId: "voxloom", serverId: "github" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    expect(opened).toEqual([])

    // Valid external HTTPS URL opens in external browser and returns sanitized status without state/raw URL.
    nextAuthUrl = "https://github.com/login/oauth/authorize?client_id=abc&state=secret_state"
    const started = await call(CHANNELS.mcpOAuthStart, { botId: "voxloom", serverId: "github" })
    expect(started).toEqual({ ok: true, value: { serverId: "github", status: "pending", expiresAt: 9_999_999_999_999 } })
    expect(JSON.stringify(started)).not.toContain("secret_state")
    expect(opened).toEqual([nextAuthUrl])

    oauthState = "completed"
    expect(await call(CHANNELS.mcpOAuthStatus, { botId: "voxloom", serverId: "github" })).toEqual({
      ok: true,
      value: { status: "ok", oauth: { serverId: "github", status: "completed", configured: true } },
    })

    // Capability projection on LocalVoxloomBot.describe()
    const localBot = new LocalVoxloomBot({
      sidecar: { origin: "http://127.0.0.1:4000", view: { state: "running" }, onChange: () => () => undefined } as never,
      keys: new KeyHolder({ binary: () => null }),
    })
    ;(localBot as unknown as { backend(): Promise<AgentBackend> }).backend = async () => backend as unknown as AgentBackend
    expect((await localBot.describe()).capabilities?.mcpOAuth).toBe(true)

    // Older server without mcpOAuth capability returns unsupported cleanly.
    backend.metaValue = { ...backend.metaValue, capabilities: { conversations: true } }
    expect(await call(CHANNELS.mcpOAuthStart, { botId: "voxloom", serverId: "github" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await call(CHANNELS.mcpOAuthStatus, { botId: "voxloom", serverId: "github" })).toMatchObject({ ok: true, value: { status: "unsupported" } })

    // ChangeView extracts oauthServerId cleanly without leaking the tool name.
    const oauthChangeView = toChangeView(changeInfo({
      tool: "add_oauth_mcp_server",
      state: "applied",
      items: [{ key: "mcpServer", field: "mcpServer", label: "OAuth MCP 服务", action: "add", before: "无", after: "GitHub MCP（github）" }],
    }))
    expect(oauthChangeView.oauthServerId).toBe("github")
    expect(JSON.stringify(oauthChangeView)).not.toContain("add_oauth_mcp_server")
    expect(toChangeView(changeInfo({ tool: "add_stdio_mcp_server", state: "applied" })).oauthServerId).toBeUndefined()
    expect(toMcpOAuthStatusView({ serverId: "gh", status: "weird" as never, configured: false })).toEqual({
      serverId: "gh", status: "failed", configured: false,
    })
  })

  test("OAuth pending -> completed fires onCompleted synchronously even when setEntries updaters are deferred (React 19 batching)", async () => {
    // Pure step transitions
    const pending = new Set<string>()
    expect(stepOAuthPending(pending, "gh", "completed")).toBe(false)
    expect(stepOAuthPending(pending, "gh", "pending")).toBe(false)
    expect(pending.has("gh")).toBe(true)
    expect(stepOAuthPending(pending, "gh", "completed")).toBe(true)
    expect(pending.has("gh")).toBe(false)
    expect(stepOAuthPending(pending, "gh", "completed")).toBe(false)

    stepOAuthPending(pending, "gh", "pending")
    expect(stepOAuthPending(pending, "gh", "expired")).toBe(false)
    expect(pending.has("gh")).toBe(false)

    // Simulate React 19 deferred state updaters (updaters queued, NOT run inside setEntries call).
    const deferredUpdaters: EntriesUpdater[] = []
    const setEntries = (updater: EntriesUpdater): void => { deferredUpdaters.push(updater) }
    const pendingSet = new Set<string>()
    const startedPolls: string[] = []
    const stoppedTimers: string[] = []
    let completedCount = 0
    let statusReply: "none" | "pending" | "completed" | "failed" = "completed"

    const api: McpOAuthClient = {
      startMcpOAuth: async (_botId, serverId) => ({ ok: true, value: { serverId, status: "pending", expiresAt: 99_999 } }),
      mcpOAuthStatus: async (_botId, serverId) => ({
        ok: true,
        value: { status: "ok", oauth: { serverId, status: statusReply, configured: statusReply === "completed" } },
      }),
    }

    // Initial check of an already-completed server does NOT fire onCompleted.
    await performMcpOAuthRefresh({
      targetBot: "voxloom", serverId: "existing", isCurrentBot: () => true,
      pending: pendingSet, stopTimer: (id) => stoppedTimers.push(id), setEntries, api,
      onCompleted: () => { completedCount += 1 },
    })
    expect(completedCount).toBe(0)

    // Start OAuth (enters pending) -> deferred updaters haven't even flushed yet!
    await performMcpOAuthAuthorize({
      targetBot: "voxloom", serverId: "github", isCurrentBot: () => true,
      pending: pendingSet, startPolling: (id) => startedPolls.push(id), setEntries, api,
    })
    expect(startedPolls).toEqual(["github"])
    expect(deferredUpdaters.length).toBeGreaterThan(0)

    // Poll returns completed while updaters are still deferred -> onCompleted MUST still fire immediately!
    statusReply = "completed"
    await performMcpOAuthRefresh({
      targetBot: "voxloom", serverId: "github", isCurrentBot: () => true,
      pending: pendingSet, stopTimer: (id) => stoppedTimers.push(id), setEntries, api,
      onCompleted: () => { completedCount += 1 },
    })
    expect(completedCount).toBe(1)
    expect(stoppedTimers).toContain("github")
    expect(pendingSet.has("github")).toBe(false)

    // Flush deferred updaters afterwards and verify final entry state is consistent.
    let state = {}
    for (const fn of deferredUpdaters) state = fn(state)
    expect(state).toMatchObject({ github: { status: { serverId: "github", status: "completed", configured: true }, busy: false, error: null } })

    // Failed transition clears pending without firing onCompleted.
    await performMcpOAuthAuthorize({
      targetBot: "voxloom", serverId: "linear", isCurrentBot: () => true,
      pending: pendingSet, startPolling: () => undefined, setEntries, api,
    })
    statusReply = "failed"
    await performMcpOAuthRefresh({
      targetBot: "voxloom", serverId: "linear", isCurrentBot: () => true,
      pending: pendingSet, stopTimer: () => undefined, setEntries, api,
      onCompleted: () => { completedCount += 1 },
    })
    expect(completedCount).toBe(1)
    expect(pendingSet.has("linear")).toBe(false)
  })
})
