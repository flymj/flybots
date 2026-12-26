import { describe, expect, test } from "bun:test"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import { addImagegenProvider, listImagegenProviders, removeImagegenProvider, rotateImagegenProviderKey, setDefaultImagegen, updateImagegenProvider } from "../src/main/imagegen-admin.ts"
import type { BackendRegistry } from "../src/main/backends.ts"
import type { SecureInput } from "../src/main/secure-input.ts"
import type { AgentBackend, ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"

function mockRegistry(backend: Partial<AgentBackend>): BackendRegistry {
  return {
    get: () => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom" }),
    call: async (_botId: string, fn: (b: AgentBackend) => Promise<unknown>) => await fn(backend as AgentBackend),
  } as unknown as BackendRegistry
}

const pendingKeyChange = (tool: string): ChangeInfo => ({
  changeId: "chg-1",
  origin: "app",
  tool,
  tier: "confirm",
  state: "pending",
  digest: "dig-1",
  summary: "Add imagegen",
  items: [{ key: "apiKey", label: "API 密钥", action: "set", field: "apiKey", before: "—", after: "secret" }],
  fields: [{ name: "apiKey", label: "API 密钥", secret: true }],
  createdAt: 1,
  expiresAt: 1000,
  undoable: false,
  undoneAt: null,
  outcome: null,
})

describe("imagegen IPC validators & main-process admin (P3)", () => {
  test("IPC validators accept valid OpenAI/Bailian/Gemini args and reject unexpected apiKey field", () => {
    const parsed = parsers[CHANNELS.imagegenAdd]({
      botId: "voxloom",
      providerId: "bailian-img",
      label: "百炼生图",
      adapter: "bailian",
      baseUrl: "https://dashscope.aliyuncs.com",
      models: ["qwen-image-3.0-pro", "wan2.7-image"],
      defaultModel: "qwen-image-3.0-pro",
      size: "1024x1024",
      quality: "standard",
      watermark: false,
      setDefault: true,
    })
    expect(parsed.adapter).toBe("bailian")
    expect(parsed.models).toEqual(["qwen-image-3.0-pro", "wan2.7-image"])

    expect(() => parsers[CHANNELS.imagegenAdd]({
      botId: "voxloom",
      providerId: "openai-img",
      label: "OpenAI",
      adapter: "openai",
      baseUrl: "https://api.openai.com/v1",
      models: ["gpt-image-1"],
      apiKey: "sk-must-not-pass-over-ipc",
    })).toThrow()
  })

  test("addImagegenProvider & rotateImagegenProviderKey open the secure-input window without touching keys", async () => {
    const opened: Array<{ botId: string; tool: string }> = []
    const secure = {
      open: (botId: string, change: ChangeInfo) => {
        opened.push({ botId, tool: change.tool })
        return { status: "opened" as const, requestId: "req-sec-1" }
      },
    } as unknown as SecureInput

    const registry = mockRegistry({
      meta: async () => ({ product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { imagegen: true, changes: true, changeFields: true } }),
      createChange: async ({ tool }) => ({ change: pendingKeyChange(tool) }),
    })

    const addRes = await addImagegenProvider(registry, secure, {
      botId: "voxloom",
      providerId: "gemini-img",
      label: "Gemini",
      adapter: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      models: ["gemini-2.5-flash-image"],
    })
    expect(addRes).toEqual({ status: "awaiting_key", changeId: "chg-1" })

    const rotRes = await rotateImagegenProviderKey(registry, secure, "voxloom", "gemini-img", 2)
    expect(rotRes).toEqual({ status: "awaiting_key", changeId: "chg-1" })
    expect(opened).toEqual([
      { botId: "voxloom", tool: "add_imagegen_provider" },
      { botId: "voxloom", tool: "rotate_imagegen_provider_key" },
    ])
  })

  test("list, update, setDefault, remove imagegen providers work over Changes and return updated list", async () => {
    let providers = [
      {
        providerId: "openai-img",
        label: "OpenAI",
        adapter: "openai" as const,
        baseUrl: "https://api.openai.com/v1",
        apiKeyConfigured: true,
        models: ["gpt-image-1"],
        defaultModel: "gpt-image-1",
        defaults: { size: "1024x1024", quality: "standard" as const },
      },
    ]
    let defaultImagegen: { providerId: string; model: string } | null = { providerId: "openai-img", model: "gpt-image-1" }
    const registry = mockRegistry({
      meta: async () => ({ product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { imagegen: true, changes: true, changeFields: true } }),
      imagegenProviders: async () => ({ revision: 3, defaultImagegen, providers, canManage: true }),
      createChange: async ({ tool }) => ({
        change: {
          changeId: `chg-${tool}`,
          origin: "app",
          tool,
          tier: "confirm",
          state: "pending",
          digest: "d1",
          summary: tool,
          items: [{ key: tool === "set_default_imagegen" ? "defaultImagegen" : "provider", label: "item", action: "set", field: "f", before: "a", after: "b" }],
          fields: [],
          createdAt: 1,
          expiresAt: 1000,
          undoable: false,
          undoneAt: null,
          outcome: null,
        },
      }),
      decideChange: async (id, input) => {
        expect(input.decision).toBe("approve")
        if (id === "chg-remove_imagegen_provider") { providers = []; defaultImagegen = null }
        return {
          changeId: id, origin: "app", tool: id.replace(/^chg-/, ""), tier: "confirm", state: "applied",
          digest: "d1", summary: id, items: [], fields: [], createdAt: 1, expiresAt: 1000, undoable: false, undoneAt: null, outcome: "ok",
        }
      },
    })

    const listed = await listImagegenProviders(registry, "voxloom")
    expect(listed.status).toBe("ok")
    if (listed.status === "ok") expect(listed.providers).toHaveLength(1)

    const updated = await updateImagegenProvider(registry, { botId: "voxloom", providerId: "openai-img", label: "OpenAI Pro" })
    expect(updated.status).toBe("ok")

    const def = await setDefaultImagegen(registry, "voxloom", "openai-img", "gpt-image-1")
    expect(def.status).toBe("ok")

    const removed = await removeImagegenProvider(registry, "voxloom", "openai-img", 3)
    expect(removed.status).toBe("ok")
    if (removed.status === "ok") expect(removed.providers).toHaveLength(0)
  })

  test("a provider with a chat provider's key is added without a key window, and only then may the key line change", async () => {
    const sent: unknown[] = []
    const change = { ...pendingKeyChange("update_imagegen_provider"), fields: [] }
    let reuse = true
    const backend = {
      meta: async () => ({ capabilities: { imagegen: true, changes: true, ...(reuse ? { providerKeyReuse: true } : {}) } }),
      createChange: async (input: unknown) => { sent.push(input); return { change } },
      decideChange: async (_id: string, input: { decision: string }) => { sent.push(input.decision); return { ...change, state: "applied" } },
      imagegenProviders: async () => ({ revision: 2, defaultImagegen: null, providers: [{ providerId: "p-image", label: "P", adapter: "openai", apiKeyConfigured: true, keyProviderId: "p", models: ["m"], defaultModel: "m", defaults: { size: "auto", quality: "auto" } }] }),
    } as unknown as Partial<AgentBackend>
    const input = parsers[CHANNELS.imagegenUpdate]({ botId: "voxloom", providerId: "p-image", keyProviderId: "p", label: "P", adapter: "openai", baseUrl: "https://gateway.example/v1", models: ["m"] })
    expect(await updateImagegenProvider(mockRegistry(backend), input)).toMatchObject({ status: "ok", providers: [{ keyProviderId: "p" }] })
    expect(sent).toMatchObject([{ args: { keyProviderId: "p" } }, "approve"])
    await expect(updateImagegenProvider(mockRegistry(backend), { botId: "voxloom", providerId: "p-image", label: "Q" })).rejects.toThrow("nothing was applied")
    reuse = false
    expect(await updateImagegenProvider(mockRegistry(backend), input)).toMatchObject({ status: "unsupported" })
  })
})
