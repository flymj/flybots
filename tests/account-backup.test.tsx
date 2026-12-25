// The account's Agents on this computer too: what is copied when, what stands in for the account while its server is away, and what goes back.
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AccountBackup, bringBack } from "../src/main/account-backup.ts"
import { AccountMerge } from "../src/main/account-merge.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { AccountAwayBanner, AccountBackupSection } from "../src/renderer/components/AccountAway.tsx"
import { appReducer, initialState } from "../src/renderer/state/app-state.ts"
import { awayNotice, hiddenCopies, newsWithoutCopies, withoutCopies } from "../src/shared/account-away.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import type { AccountBackupView, AgentView, AppStatus, BotView } from "../src/shared/model.ts"
import { AgentApiError, type AgentInfo, type TransferLink, type TransferRun, type TransferSource } from "../vendor/voxloom-agent-client/src/index.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const SERVER = "11111111-1111-4111-8111-111111111111", HOME = `home-${SERVER}`
const lost = () => new AgentApiError("unavailable", "down", 0)

/** Two of these know each other's Agents as the real engines do (voxloom tests/agent-transfer.test.ts has those). */
class Engine extends FakeBackend {
  list: AgentInfo[] = []
  runs: Record<string, TransferRun[]> = {}
  links: TransferLink[] = []
  updates: boolean[] = []
  asked: Array<string | undefined> = []
  constructor(readonly account: string) { super(); this.metaValue = { ...this.metaValue, capabilities: { ...this.metaValue.capabilities, transfer: true, transferLinks: true } } }
  add(agentId: string, inputs: string[] = [], over: Partial<AgentInfo> = {}) {
    this.list.push({ ref: `${this.account}/${agentId}`, ownerAccountId: this.account, agentId, revision: 2, name: agentId, access: "owner", serviceProfile: "p", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true }, ...over })
    for (const input of inputs) this.say(agentId, input)
  }
  say(agentId: string, runId: string) { (this.runs[agentId] ??= []).push({ runId, conversationId: `agent.${agentId}`, createdAt: 1, status: "completed", files: [], artifacts: [], first: null }) }
  has(agentId: string) { return (this.runs[agentId] ?? []).map(run => run.runId) }
  override async agents() { this.fail("agents"); return this.list }
  async transferLinks() { return this.links }
  async linkTransfer(from: TransferSource, to: string) { const link = { account: from.accountId, agent: from.agentId, to, linked: true }; this.links = [...this.links.filter(item => item.agent !== from.agentId), link]; return link }
  async transferRuns(agentId: string, options?: { after?: string }) {
    this.asked.push(options?.after)
    const all = this.runs[agentId] ?? [], at = Number(options?.after ?? 0)
    return { runs: all.slice(at, at + 2), next: at + 2 < all.length ? String(at + 2) : null, skipped: { unfinished: 0, silent: 0 } }
  }
  async transferAgent(_bytes: Uint8Array, from: TransferSource & { computer: string }, options?: { update?: boolean }) {
    this.fail("transferAgent")
    this.updates.push(options?.update === true)
    const known = this.links.find(link => link.account === from.accountId && link.agent === from.agentId)
    const to = known?.to ?? `${this.account}-${from.agentId}`
    if (known === undefined) { this.add(to); this.links.push({ account: from.accountId, agent: from.agentId, to, linked: false }) }
    return { state: known === undefined ? "created" as const : "existing" as const, agent: { ownerAccountId: this.account, agentId: to, name: to }, model: null, memory: null, knowledge: [], warnings: [] }
  }
  async missingTransferRuns(from: TransferSource, runs: ReadonlyArray<Pick<TransferRun, "runId">>) { const has = new Set(this.has(this.links.find(link => link.account === from.accountId && link.agent === from.agentId)!.to)); return runs.map(({ runId }) => runId).filter(id => !has.has(id)) }
  async transferRun(from: TransferSource, run: TransferRun) {
    this.fail("transferRun")
    const to = this.links.find(link => link.account === from.accountId && link.agent === from.agentId)!.to
    ;(this.runs[to] ??= []).push(run)
    return { runId: run.runId, conversationId: `agent.${to}`, state: "imported" as const }
  }
}

function world() {
  const here = new Engine("local"), there = new Engine("ann")
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ account: { id: HOME, serverId: SERVER, origin: "https://bots.example.com", name: "Studio", username: "ann", computerId: "pc-0123456789" }, homeBotId: HOME })))
  const registry = new BackendRegistry([new FakeBot("voxloom", here), new FakeBot(HOME, there)])
  const net = { up: true, now: 1_000 }, account = () => ({ botId: HOME, name: "Studio", accountId: net.up ? "ann" : null })
  let copied = 0
  const make = () => new AccountBackup({ registry, store, account, localAccount: () => "local", merging: () => merge.running, onChange: () => undefined, onCopied: () => { copied += 1 }, now: () => net.now, delays: { connected: 1e6, turn: 1e6, every: 1e6 } })
  const backup = make()
  const merge: AccountMerge = new AccountMerge({ registry, store, computer: "Laptop", account, localAccount: () => "local", isCopy: id => backup.isCopy(id), onBrought: id => backup.broughtBack(id), onChange: () => undefined, onMerged: () => undefined, wait: async () => undefined })
  backup.start()
  return { here, there, store, backup, merge, net, copied: () => copied }
}

describe("AccountBackup", () => {
  test("copies every Agent of the account once with its turns, then only what is new", async () => {
    const w = world()
    w.there.add("a", ["r1", "r2", "r3"]); w.there.add("peer", [], { kind: "a2a" })
    await w.backup.sync()
    expect(w.backup.view()).toEqual({ on: true, running: false, at: 1_000, copies: [{ there: "a", here: "local-a", copy: true }], away: [] })
    expect(w.here.has("local-a")).toEqual(["r1", "r2", "r3"])
    expect(w.there.links).toEqual([{ account: "local", agent: "local-a", to: "a", linked: true }])
    expect(w.copied()).toBe(1)

    w.there.asked = []; w.there.exported = []
    await w.backup.sync()
    expect(w.there.asked).toEqual(["2"]) // the last page only
    expect(w.there.exported).toHaveLength(0)
    w.there.say("a", "r4")
    await w.backup.sync()
    expect(w.here.has("local-a")).toEqual(["r1", "r2", "r3", "r4"])
    expect(w.here.updates).toEqual([true, true])
    // Once a day everything is looked through.
    w.net.now += 25 * 3_600_000; w.there.asked = []
    await w.backup.sync()
    expect(w.there.asked[0]).toBeUndefined()
    expect(w.copied()).toBe(1)
  })

  test("an Agent that was merged from here gets the turns itself, without a copy", async () => {
    const w = world()
    w.here.add("mine", ["r1"])
    w.merge.start(); await w.merge.settled()
    w.there.say("ann-mine", "r2")
    await w.backup.sync()
    expect(w.here.list.map(agent => agent.agentId)).toEqual(["mine"])
    expect(w.here.has("mine")).toEqual(["r1", "r2"])
    expect(w.backup.view()!.copies).toEqual([{ there: "ann-mine", here: "mine", copy: false }])
    expect(w.store.read().mergedAgents!.agentIds).toEqual(["mine"])
  })

  test("what is said to a copy while the account is away goes back into the account's Agent; nothing else does", async () => {
    const w = world()
    w.there.add("a", ["r1"]); w.there.add("b", ["r9"]); w.here.add("own", ["x"])
    await w.backup.sync()
    w.backup.turnStarted("voxloom", "local-a")
    expect(w.backup.view()!.away).toEqual([]) // the account can be used
    w.net.up = false
    w.backup.turnStarted("voxloom", "own"); w.backup.turnStarted(HOME, "a"); w.backup.turnStarted("voxloom", "local-a"); w.backup.turnStarted("voxloom", "local-a")
    w.here.say("local-a", "offline")
    expect(w.store.read().accountBackup!.away).toEqual(["local-a"]) // kept, should Flybots be closed meanwhile
    w.net.up = true
    expect((await w.merge.plan()).agents).toEqual(["own"])
    await bringBack(w.backup, w.merge)
    expect(w.there.has("a")).toEqual(["r1", "offline"])
    expect(w.there.list.map(agent => agent.agentId)).toEqual(["a", "b"])
    expect(w.backup.view()!.away).toEqual([])
    expect(w.store.read().mergedAgents).toBeUndefined()
  })

  test("a connection that breaks on the way back loses nothing, and says so", async () => {
    const w = world()
    w.there.add("a", ["r1"])
    await w.backup.sync()
    w.net.up = false; w.backup.turnStarted("voxloom", "local-a"); w.here.say("local-a", "offline"); w.net.up = true
    w.there.failures = { transferRun: Array.from({ length: 5 }, lost) }
    await expect(bringBack(w.backup, w.merge)).rejects.toThrow("连接断开了")
    expect(w.backup.view()!.away).toEqual(["local-a"])
    await bringBack(w.backup, w.merge)
    expect(w.there.has("a")).toEqual(["r1", "offline"])
  })

  test("signed out and in again: what never reached the account is found", async () => {
    const w = world()
    w.there.add("a", ["r1"]); w.there.add("b", ["r2"])
    await w.backup.sync()
    w.here.say("local-a", "offline")
    w.store.update((raw) => { delete raw.accountBackup })
    await w.backup.sync()
    expect(w.backup.view()).toMatchObject({ copies: [{ here: "local-a", copy: true }, { here: "local-b", copy: true }], away: ["local-a"] })
  })

  test("says what is missing: a model here, a newer engine; one Agent that is refused does not hold up the others", async () => {
    const w = world()
    w.there.add("a", ["r1"]); w.there.add("b", ["r2"])
    w.here.failures = { transferAgent: [new AgentApiError("invalid_request", "x", 400, "model_missing")] }
    await w.backup.sync()
    expect(w.backup.view()).toMatchObject({ copies: [], problem: expect.stringContaining("还没有可用的模型") })
    w.here.failures = { transferAgent: [new AgentApiError("invalid_request", "bad", 400)] }
    await w.backup.sync()
    expect(w.backup.view()).toMatchObject({ copies: [{ there: "b" }], problem: "a 没有备份完：bad" })
    expect(w.backup.view()!.at).toBeUndefined()
    w.there.metaValue = { ...w.there.metaValue, capabilities: { ...w.there.metaValue.capabilities, transferLinks: false } }
    await w.backup.sync()
    expect(w.backup.view()!.problem).toContain("请先更新服务器")
  })

  test("a lost connection is no problem of its own; turned off, nothing is copied and the setting stays", async () => {
    const w = world()
    w.there.add("a", ["r1", "r2"])
    w.here.failures = { transferRun: [undefined, lost()] }
    await w.backup.sync()
    expect(w.backup.view()!.problem).toBeUndefined()
    await w.backup.sync()
    expect(w.here.has("local-a")).toEqual(["r1", "r2"])
    w.backup.set(false)
    w.there.say("a", "r3")
    await w.backup.sync()
    expect(w.here.has("local-a")).toEqual(["r1", "r2"])
    expect(w.store.read().accountBackup).toMatchObject({ off: true, copies: [{ here: "local-a" }] })
    w.backup.set(true)
    expect(w.store.read().accountBackup!.off).toBeUndefined()
  })
})

test("only the main page can ask, with these payloads", () => {
  for (const channel of [CHANNELS.accountBackup, CHANNELS.accountBackupNow, CHANNELS.accountBringBack] as const) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  expect(parsers[CHANNELS.accountBackup]({ on: false })).toEqual({ on: false })
  expect(() => parsers[CHANNELS.accountBackup]({ on: "no" })).toThrow()
  expect(() => parsers[CHANNELS.accountBringBack]({ agents: ["a"] })).toThrow()
})

// ---------------------------------------------------------------- the page

const copies: AccountBackupView["copies"] = [{ there: "a", here: "copy-a", copy: true }, { there: "m", here: "mine", copy: false }]
const view = (up: boolean, over: Partial<AccountBackupView> = {}): AppStatus => ({ sidecar: { state: "running" }, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 4 }, homeBotId: HOME,
  account: { botId: HOME, origin: "https://bots.example.com", serverName: "Studio", username: "ann" }, servers: { [HOME]: { sidecar: up ? { state: "attached" } : { state: "starting", reason: "连不上" }, login: "ok", collaboration: false } }, accountBackup: { on: true, running: false, copies, away: [], ...over } })
const banner = (status: AppStatus, botId: string | null, agentId: string | null) => renderToStaticMarkup(<AccountAwayBanner status={status} selected={{ botId, agentId }} onOpen={() => undefined} onChanged={async () => undefined} />)

test("the banner offers what can be done now, and is silent where nothing is wrong", () => {
  expect(banner(view(true), HOME, "a")).toBe("")
  expect(banner(view(true), "voxloom", "mine")).toBe("")
  expect(banner(view(false), HOME, "a")).toContain("用本机继续")
  expect(banner(view(false), HOME, "m")).toContain("用本机继续")
  expect(banner(view(false), HOME, "z")).not.toContain("用本机继续")
  expect(banner(view(false, { copies: [] }), HOME, "a")).toContain("还没有备份到这台电脑")
  expect(banner(view(false), "voxloom", "copy-a")).toContain("现在用的是这台电脑上的备份")
  expect(banner(view(false), "voxloom", "other")).toBe("")
  expect(banner(view(true, { away: ["copy-a"] }), HOME, "a")).toContain("带回账号")
  expect(banner(view(true), "voxloom", "copy-a")).toContain("回到账号")
  const starting = view(false); starting.servers![HOME]!.sidecar = { state: "starting" }
  expect(awayNotice(starting, { botId: HOME, agentId: "a" })).toBeNull() // Flybots was only just opened
  const out = view(true); out.servers![HOME]!.login = "not_logged_in"
  expect(banner(out, HOME, "a")).toContain("登录已失效")
})

const agent = (agentId: string): AgentView => ({ ref: `local/${agentId}`, ownerAccountId: "local", agentId, name: agentId, enabled: true, owned: true, kind: "local", callable: true }) as AgentView

test("copies are out of the way while the account answers, unless they are open or hold something new", () => {
  expect([...hiddenCopies(view(true))]).toEqual(["copy-a"])
  for (const shown of [view(false), view(true, { away: ["copy-a"] }), view(true, { on: false }), null]) expect(hiddenCopies(shown).size).toBe(0)
  const groups = { voxloom: { agents: [agent("copy-a"), agent("mine")] } }, hidden = hiddenCopies(view(true))
  expect(withoutCopies(groups, hidden).voxloom!.agents.map(item => item.agentId)).toEqual(["mine"])
  expect(withoutCopies(groups, hidden, "local/copy-a")).toBe(groups)
  expect(newsWithoutCopies({ voxloom: ["local/copy-a", "local/mine"], [HOME]: ["ann/a"] }, view(false))).toEqual({ voxloom: ["local/mine"], [HOME]: ["ann/a"] })
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false } as BotView
  const read = (status: AppStatus) => appReducer({ ...initialState, status, bots: [bot], selectedBotId: "voxloom" }, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent("copy-a"), agent("mine")] } }).selectedAgentRef
  expect(read(view(true))).toBe("local/mine")
  expect(read(view(false))).toBe("local/copy-a")
})

test("the page says how fresh the copies are, what is not in them, and lets them be turned off", () => {
  const section = (status: AppStatus) => renderToStaticMarkup(<AccountBackupSection status={status} busy={false} act={async () => true} />)
  expect(section(view(true, { at: 1_000 }))).toContain("已备份 2 个 Agent")
  expect(section(view(true))).toContain("不会备份的")
  expect(section(view(true, { problem: "没有模型" }))).toContain("没有模型")
  expect(section(view(true, { on: false }))).not.toContain("立即备份")
  expect(section({ ...view(true), accountBackup: undefined } as never)).toBe("")
})
