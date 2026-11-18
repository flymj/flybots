import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry, NO_FEATURES, type Bot } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { decideManagement } from "../src/main/management.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { CONVERSATION_STYLE_LABEL, CONVERSATION_STYLE_NOTE } from "../src/shared/conversation-style.ts"
import type { RunStartView } from "../src/shared/model.ts"
import { secureDeps, FakeA2aBackend, FakeBackend, FakeBot } from "./fakes.ts"

const FULL = { management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false }
const base = { surface: "main" as const, botKind: "voxloom" as const, switchOn: true, context: [], uploads: 0, features: async () => FULL }

describe("management policy (design D5)", () => {
  test("the chat window asks when the bot is VoxLoom, the server advertises it and the switch is on", async () => {
    expect(await decideManagement(base)).toEqual({ asked: true })
  })

  test("every reason to go without is reported with its own word", async () => {
    expect(await decideManagement({ ...base, surface: "quick" })).toEqual({ asked: false, reason: "quick_ask" })
    expect(await decideManagement({ ...base, switchOn: false })).toEqual({ asked: false, reason: "switch_off" })
    expect(await decideManagement({ ...base, context: [{ kind: "selection" }] })).toEqual({ asked: false, reason: "context" })
    expect(await decideManagement({ ...base, context: [{ kind: "note" }, { kind: "file" }] })).toEqual({ asked: false, reason: "context" })
    expect(await decideManagement({ ...base, uploads: 1 })).toEqual({ asked: false, reason: "upload" })
    expect(await decideManagement({ ...base, features: async () => NO_FEATURES })).toEqual({ asked: false, reason: "old_server" })
    expect(await decideManagement({ ...base, botKind: "a2a" })).toEqual({ asked: false, reason: "not_voxloom" })
  })

  test("a note is not outside text: it does not pause management", async () => {
    expect(await decideManagement({ ...base, context: [{ kind: "note" }] })).toEqual({ asked: true })
  })

  test("a reason that holds regardless never asks the server what it can do", async () => {
    let asked = 0
    const features = async () => { asked += 1; return FULL }
    await decideManagement({ ...base, surface: "quick", features })
    await decideManagement({ ...base, switchOn: false, features })
    await decideManagement({ ...base, botKind: "a2a", features })
    await decideManagement({ ...base, context: [{ kind: "selection" }], features })
    expect(asked).toBe(0)
  })
})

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

describe("runs.start and management", () => {
  test("a chat message with the switch on is sent with management: true, and the answer says so", async () => {
    const backend = new FakeBackend()
    const s = setup(backend)
    const result = await s.call(CHANNELS.runsStart, { ...s.input, management: true })
    expect(result).toMatchObject({ ok: true, value: { runId: "run-1", management: { asked: true } } })
    expect(backend.starts[0]).toMatchObject({ management: true })
  })

  test("the switch off, or no switch, sends no management flag at all", async () => {
    const backend = new FakeBackend()
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsStart, { ...s.input, management: false })).toMatchObject({ ok: true, value: { management: { asked: false, reason: "switch_off" } } })
    expect(await s.call(CHANNELS.runsStart, s.input)).toMatchObject({ ok: true, value: { management: { asked: false, reason: "switch_off" } } })
    expect(backend.starts.every((start) => !("management" in start))).toBe(true)
  })

  test("quick ask never asks, even when its page claims the switch is on; the clipboard item is still sent", async () => {
    const backend = new FakeBackend()
    const s = setup(backend, "voxloom", "some text")
    const plain = await s.call(CHANNELS.runsStart, { ...s.input, management: true }, "quick")
    expect(plain).toMatchObject({ ok: true, value: { management: { asked: false, reason: "quick_ask" } } })
    const clip = await s.call(CHANNELS.runsStart, { ...s.input, management: true, attachClipboard: true }, "quick")
    expect(clip).toMatchObject({ ok: true, value: { management: { asked: false, reason: "quick_ask" } } })
    expect(backend.starts.map((start) => "management" in start)).toEqual([false, false])
    expect(backend.starts[1]!.context).toEqual([{ kind: "selection", label: "clipboard", text: "some text" }, { kind: "note", label: CONVERSATION_STYLE_LABEL, text: CONVERSATION_STYLE_NOTE }])
  })

  test("a server without the capability says so and the run goes without", async () => {
    const backend = new FakeBackend()
    backend.metaValue = { backend: "agent-api", product: "voxloom", version: "1", api: { agent: { major: 1, revision: 3 } }, capabilities: { conversations: true } }
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsStart, { ...s.input, management: true })).toMatchObject({ ok: true, value: { management: { asked: false, reason: "old_server" } } })
    expect("management" in backend.starts[0]!).toBe(false)
  })

  test("an A2A bot is never asked for management and its flag is not forwarded", async () => {
    const backend = new FakeA2aBackend()
    const s = setup(backend, "a2a")
    expect(await s.call(CHANNELS.runsStart, { ...s.input, management: true })).toMatchObject({ ok: true, value: { management: { asked: false, reason: "not_voxloom" } } })
    expect("management" in backend.starts[0]!).toBe(false)
    expect(backend.calls).not.toContain("meta")
  })

  test("a usage key (scope_required) is refused with the reason and what to do, and is not retried without management", async () => {
    const backend = new FakeBackend()
    backend.failures.startRun = [new AgentApiError("scope_required", "This key's preset does not allow it.", 403)]
    const s = setup(backend)
    const result = await s.call(CHANNELS.runsStart, { ...s.input, management: true }) as { ok: false; error: { code: string; message: string } }
    expect(result.ok).toBe(false)
    expect(result.error.code).toBe("scope_required")
    expect(result.error.message).toContain("usage key")
    expect(result.error.message).toContain("turn management off")
    expect(backend.calls.filter((call) => call === "startRun")).toHaveLength(1)
  })

  test("scope_required on a run that did not ask keeps the server's own words", async () => {
    const backend = new FakeBackend()
    backend.failures.startRun = [new AgentApiError("scope_required", "server words", 403)]
    const s = setup(backend)
    expect(await s.call(CHANNELS.runsStart, { ...s.input, management: false })).toEqual({ ok: false, error: { code: "scope_required", message: "server words" } })
  })

  test("the result is a RunStartView: the run plus the decision", async () => {
    const s = setup(new FakeBackend())
    const result = await s.call(CHANNELS.runsStart, { ...s.input, management: true }) as { ok: true; value: RunStartView }
    expect(Object.keys(result.value).sort()).toEqual(["approvals", "cancellationRequested", "changes", "conversation", "createdAt", "input", "management", "onboarding", "question", "resultText", "revision", "runId", "status", "title"])
  })
})

describe("the management switch is a per-viewer convenience in settings", () => {
  test("set, list, turn back on; bounded and de-duplicated", async () => {
    const s = setup(new FakeBackend())
    expect(await s.call(CHANNELS.managementSwitches)).toEqual({ ok: true, value: { off: [] } })
    expect(await s.call(CHANNELS.managementSet, { conversationId: "c1", on: false })).toEqual({ ok: true, value: { off: ["c1"] } })
    expect(await s.call(CHANNELS.managementSet, { conversationId: "c1", on: false })).toEqual({ ok: true, value: { off: ["c1"] } })
    expect(await s.call(CHANNELS.managementSet, { conversationId: "c2", on: false })).toEqual({ ok: true, value: { off: ["c1", "c2"] } })
    expect(await s.call(CHANNELS.managementSet, { conversationId: "c1", on: true })).toEqual({ ok: true, value: { off: ["c2"] } })
    expect(s.store.read().managementOff).toEqual(["c2"])
  })

  test("a doctored settings file cannot hold anything but conversation ids", () => {
    const store = new SettingsStore(memorySettingsIo(JSON.stringify({ managementOff: ["ok-1", "bad id", 5, "ok-1", "x".repeat(65)] })))
    expect(store.read().managementOff).toEqual(["ok-1"])
    expect(new SettingsStore(memorySettingsIo("garbage")).read().managementOff).toEqual([])
  })
})
