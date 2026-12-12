import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry, type Bot } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { CONVERSATION_STYLE_LABEL, CONVERSATION_STYLE_NOTE } from "../src/shared/conversation-style.ts"
import { HOUSE_RULES_LABEL, HOUSE_RULES_NOTE } from "../src/shared/house-rules.ts"
import type { RunStartView } from "../src/shared/model.ts"
import { secureDeps, FakeA2aBackend, FakeBackend, FakeBot } from "./fakes.ts"

function setup(backend: FakeBackend, kind: "voxloom" | "a2a" = "voxloom", clipboard = "") {
  const bot: Bot = kind === "voxloom" ? new FakeBot("voxloom", backend) : { id: "peer", kind: "a2a", name: "Peer", backend: async () => backend, refreshCredential: async () => false, describe: async () => ({ id: "peer", kind: "a2a", name: "Peer", capabilities: null, removable: true, hasKey: false }) }
  const registry = new BackendRegistry([bot])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, clipboard: { readText: async () => clipboard }, appVersion: "0.0.0", openExternal: () => undefined })
  const sink = { send: () => true }
  const botId = bot.id
  const input = { botId, agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c1" }
  return { store, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }), input, botId }
}

describe("runs carry no management flag (2026-11-22 permission model)", () => {
  test("a chat message never forwards management, whatever the page claims", async () => {
    const backend = new FakeBackend()
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsStart, { ...s.input, management: true })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    const result = await s.call(CHANNELS.runsStart, s.input) as { ok: true; value: RunStartView }
    expect(result.ok).toBe(true)
    expect("management" in result.value).toBe(false)
    expect(backend.starts.every((start) => !("management" in start))).toBe(true)
  })

  test("quick ask sends the clipboard item and the style note, and no management", async () => {
    const backend = new FakeBackend()
    const s = setup(backend, "voxloom", "some text")
    const clip = await s.call(CHANNELS.runsStart, { ...s.input, attachClipboard: true }, "quick")
    expect(clip).toMatchObject({ ok: true })
    expect(backend.starts[0]!.context).toEqual([{ kind: "selection", label: "clipboard", text: "some text" }, { kind: "note", label: CONVERSATION_STYLE_LABEL, text: CONVERSATION_STYLE_NOTE }, { kind: "note", label: HOUSE_RULES_LABEL, text: HOUSE_RULES_NOTE }])
    expect("management" in backend.starts[0]!).toBe(false)
  })

  test("an A2A bot run carries no management and never asks meta", async () => {
    const backend = new FakeA2aBackend()
    const s = setup(backend, "a2a")
    expect(await s.call(CHANNELS.runsStart, s.input)).toMatchObject({ ok: true })
    expect("management" in backend.starts[0]!).toBe(false)
    expect(backend.calls).not.toContain("meta")
  })

  test("a usage key (scope_required) keeps the server's own words", async () => {
    const backend = new FakeBackend()
    backend.failures.startRun = [new AgentApiError("scope_required", "server words", 403)]
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsStart, s.input)).toEqual({ ok: false, error: { code: "scope_required", message: "server words" } })
    expect(backend.calls.filter((call) => call === "startRun")).toHaveLength(1)
  })

  test("the result is a RunStartView without a management decision", async () => {
    const s = setup(new FakeBackend())
    const result = await s.call(CHANNELS.runsStart, s.input) as { ok: true; value: RunStartView }
    expect(Object.keys(result.value).sort()).toEqual(["approvals", "cancellationRequested", "changes", "conversation", "createdAt", "input", "onboarding", "question", "resultText", "revision", "runId", "status", "title"])
  })
})

describe("the setup interview note follows the server's self-management capability", () => {
  test("setup mode on a revision-4 server attaches the note; an old server does not", async () => {
    const backend = new FakeBackend()
    const s = setup(backend)
    s.store.update((raw) => { raw.onboarding = ["c1"] })
    const started = await s.call(CHANNELS.runsStart, s.input) as { ok: true; value: RunStartView }
    expect(started.value.onboarding).toBe(true)
    expect(backend.starts[0]!.context?.some((item) => item.kind === "note" && item.label !== CONVERSATION_STYLE_LABEL && item.label !== HOUSE_RULES_LABEL)).toBe(true)
    const old = new FakeBackend()
    old.metaValue = { backend: "agent-api", product: "voxloom", version: "1", api: { agent: { major: 1, revision: 3 } }, capabilities: { conversations: true } }
    const o = setup(old)
    o.store.update((raw) => { raw.onboarding = ["c1"] })
    const oldStart = await o.call(CHANNELS.runsStart, o.input) as { ok: true; value: RunStartView }
    expect(oldStart.value.onboarding).toBe(false)
  })
})

describe("the retired managementOff settings key is tolerated, never used", () => {
  test("a doctored settings file cannot hold anything but conversation ids", () => {
    const store = new SettingsStore(memorySettingsIo(JSON.stringify({ managementOff: ["ok-1", "bad id", 5, "ok-1", "x".repeat(65)] })))
    expect(store.read().managementOff).toEqual(["ok-1"])
    expect(new SettingsStore(memorySettingsIo(JSON.stringify({ managementOff: "garbage" }))).read().managementOff).toEqual([])
  })

  test("a damaged profile still gives recovery instructions before any preference is read", () => {
    expect(() => new SettingsStore(memorySettingsIo("garbage")).read()).toThrow("Restore a valid copy")
  })
})