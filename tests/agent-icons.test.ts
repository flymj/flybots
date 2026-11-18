// An Agent's icon: the app's own fixed list, kept in settings.json by the main process, shown with the Agent.
import { describe, expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { MAX_AGENT_ICONS, memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { newAgentReducer } from "../src/renderer/state/new-agent.ts"
import { AGENT_ICONS, DEFAULT_AGENT_ICON, builtinAgentIcon, isAgentIcon } from "../src/shared/agent-icons.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import type { AgentView, Result } from "../src/shared/model.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"

class AgentsBackend extends FakeBackend {
  override async agents() {
    return [{ ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1, name: "Scout", access: "private", serviceProfile: "general", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true } }] as never
  }
}

function setup() {
  const registry = new BackendRegistry([new FakeBot("voxloom", new AgentsBackend())])
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const handlers = createHandlers({
    ...secureDeps(registry), sidecar: { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never,
    keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never, registry, runs,
    bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }), settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }),
    bundles: new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } }),
    store, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined,
  })
  const call = (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink: { send: () => true }, surface })
  return { call, store }
}

describe("agent icons", () => {
  test("defaults are stable and varied and older choices resolve to built-in avatars", () => {
    const avatars = Array.from({ length: 32 }, (_, index) => builtinAgentIcon(undefined, `o/agent-${index}`))
    expect(new Set(avatars).size).toBeGreaterThan(5)
    expect(builtinAgentIcon(undefined, "o/agent-0")).toBe(avatars[0]!)
    expect(builtinAgentIcon("🤖", "o/agent-0")).toBe(avatars[0]!)
    expect(builtinAgentIcon("🦊", "o/agent-0")).toBe(builtinAgentIcon("🦊", "o/agent-1"))
    expect(AGENT_ICONS).toContain(builtinAgentIcon("🦊", "o/agent-0"))
  })
  test("the list is fixed and unique; only its members are icons", () => {
    expect(new Set(AGENT_ICONS).size).toBe(AGENT_ICONS.length)
    expect(isAgentIcon(DEFAULT_AGENT_ICON)).toBe(true)
    for (const bad of ["", "x", "<img src=x>", "https://example.com/a.png", 5, null, "🤖🤖"]) expect(isAgentIcon(bad)).toBe(false)
  })

  test("the payload names a bot, an Agent and one of the app's icons (or null); chat window only", () => {
    expect(parsers[CHANNELS.agentsSetIcon]({ botId: "voxloom", ref: "o/a", icon: "🦊" })).toEqual({ botId: "voxloom", ref: "o/a", icon: "🦊" })
    expect(parsers[CHANNELS.agentsSetIcon]({ botId: "voxloom", ref: "o/a", icon: null })).toEqual({ botId: "voxloom", ref: "o/a", icon: null })
    for (const bad of [{ botId: "voxloom", ref: "o/a" }, { botId: "voxloom", ref: "o/a", icon: "<b>" }, { botId: "voxloom", ref: "o/a", icon: "file:///x.png" }, { botId: "voxloom", ref: "a b", icon: "🦊" }, { botId: "voxloom", ref: "o/a", icon: "🦊", extra: 1 }]) {
      expect(() => parsers[CHANNELS.agentsSetIcon](bad)).toThrow()
    }
    expect(CHANNEL_SURFACES[CHANNELS.agentsSetIcon]).toEqual(["main"])
  })

  test("a picked icon is stored and comes back with the Agent; null removes it; an unknown bot is refused", async () => {
    const { call, store } = setup()
    const agents = async (): Promise<AgentView[]> => { const r = await call(CHANNELS.agentsList, { botId: "voxloom" }) as Result<AgentView[]>; if (!r.ok) throw new Error(r.error.message); return r.value }
    expect((await agents())[0]!.icon).toBeUndefined()
    expect(await call(CHANNELS.agentsSetIcon, { botId: "voxloom", ref: "o/a", icon: "🦊" })).toEqual({ ok: true, value: null })
    expect((await agents())[0]).toMatchObject({ name: "Scout", icon: "🦊" })
    expect(store.read().agentIcons).toEqual({ "voxloom|o/a": "🦊" })
    await call(CHANNELS.agentsSetIcon, { botId: "voxloom", ref: "o/a", icon: "🐼" })
    expect(store.read().agentIcons).toEqual({ "voxloom|o/a": "🐼" })
    await call(CHANNELS.agentsSetIcon, { botId: "voxloom", ref: "o/a", icon: null })
    expect((await agents())[0]!.icon).toBeUndefined()
    expect(await call(CHANNELS.agentsSetIcon, { botId: "other", ref: "o/a", icon: "🦊" })).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.agentsSetIcon, { botId: "voxloom", ref: "o/a", icon: "🦊" }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
  })

  test("settings keep only icons from the list, bounded", () => {
    const many = Object.fromEntries(Array.from({ length: MAX_AGENT_ICONS + 20 }, (_unused, index) => [`voxloom|o/a${index}`, "🦊"]))
    expect(Object.keys(parseSettings(JSON.stringify({ agentIcons: many })).agentIcons).length).toBe(MAX_AGENT_ICONS)
    expect(parseSettings(JSON.stringify({ agentIcons: { "voxloom|o/a": "<script>", "voxloom|o/b": "🐙", "voxloom|o/c": 5 } })).agentIcons).toEqual({ "voxloom|o/b": "🐙" })
    expect(parseSettings(JSON.stringify({ agentIcons: ["🦊"] })).agentIcons).toEqual({})
  })

  test("the dialog starts with the default icon; picking one keeps the submission; only the app's icons are taken", () => {
    const opened = newAgentReducer(null, { type: "open", botId: "voxloom", submission: "sub-00000001", dataDir: null, skills: false })!
    expect([opened.icon, opened.skills]).toEqual([DEFAULT_AGENT_ICON, { status: "unavailable", reason: "" }])
    const picked = newAgentReducer(opened, { type: "icon", value: "🦉" })!
    expect([picked.icon, picked.submission]).toEqual(["🦉", "sub-00000001"])
    expect(newAgentReducer(picked, { type: "icon", value: "<b>" })!.icon).toBe("🦉")
  })
})
