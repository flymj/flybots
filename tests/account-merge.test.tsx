// "并入账号": which Agents go, what happens when the connection drops or something is refused, and what the page shows.
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AccountMerge } from "../src/main/account-merge.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { AccountMergeSection } from "../src/renderer/components/AccountMerge.tsx"
import { BotRail } from "../src/renderer/components/BotRail.tsx"
import { appReducer as reducer, initialState } from "../src/renderer/state/app-state.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import type { AccountMergeView, AgentView, AppStatus, BotView } from "../src/shared/model.ts"
import { AgentApiError, type AgentInfo, type TransferRun, type TransferSource } from "../vendor/voxloom-agent-client/src/index.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const SERVER = "11111111-1111-4111-8111-111111111111", HOME = `home-${SERVER}`
const lost = () => new AgentApiError("unavailable", "down", 0)
const info = (agentId: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ ref: `local/${agentId}`, ownerAccountId: "local", agentId, revision: 2, name: agentId, access: "owner", serviceProfile: "p", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true }, ...over })
const turn = (runId: string, over: Partial<TransferRun> = {}): TransferRun => ({ runId, conversationId: "agent.a", createdAt: 1, status: "completed", files: [], artifacts: [], first: null, ...over })

class Engine extends FakeBackend {
  list: AgentInfo[] = []
  runs: Record<string, TransferRun[]> = {}
  unfinished: string | null = null
  memories = 0
  /** What this one took over, by where it came from. */
  taken = new Map<string, { bytes: Uint8Array; computer: string; runs: Array<{ run: TransferRun; files: string[]; artifacts: string[] }> }>()
  uploads: string[] = []
  constructor() { super(); this.metaValue = { ...this.metaValue, capabilities: { ...this.metaValue.capabilities, transfer: true } } }
  override async agents() { this.calls.push("agents"); this.fail("agents"); return this.list }
  async listPersonalMemories() { return { agent: Array.from({ length: this.memories }, () => ({}) as never), person: [], forgetEpoch: 0, personForgetEpoch: 0 } }
  async transferRuns(agentId: string, options?: { after?: string }) {
    this.fail("transferRuns")
    const all = this.runs[agentId] ?? [], at = options?.after === undefined ? 0 : Number(options.after)
    return { runs: all.slice(at, at + 2), next: at + 2 < all.length ? String(at + 2) : null, skipped: { unfinished: at === 0 && this.unfinished === agentId ? 1 : 0, silent: 0 } }
  }
  async transferRunFile(runId: string, index: number) { return new TextEncoder().encode(`${runId}#${index}`) }
  async getRunArtifactContent(runId: string, revisionId: string) { return { bytes: new TextEncoder().encode(`${runId}@${revisionId}`), mediaType: "text/plain" } }
  async uploadFile(input: { name: string; mediaType: string; bytes: Uint8Array }) { this.uploads.push(new TextDecoder().decode(input.bytes)); return { uploadId: `u${this.uploads.length}`, name: input.name, mediaType: input.mediaType, sizeBytes: input.bytes.length } as never }
  async transferAgent(bytes: Uint8Array, from: TransferSource & { computer: string }) {
    this.fail("transferAgent")
    const known = this.taken.get(from.agentId)
    if (known === undefined) this.taken.set(from.agentId, { bytes, computer: from.computer, runs: [] })
    return { state: known === undefined ? "created" as const : "existing" as const, agent: { ownerAccountId: "ann", agentId: `new-${from.agentId}`, name: from.agentId === "taken" ? "taken（Laptop）" : from.agentId }, model: null, memory: null, knowledge: [],
      warnings: known === undefined && from.agentId === "taken" ? [{ code: "credential_missing", serverId: "notion" }, { code: "knowledge_missing", index: 0, name: "手册" }] : [] }
  }
  async missingTransferRuns(from: TransferSource, runs: ReadonlyArray<Pick<TransferRun, "runId">>) { const has = new Set(this.taken.get(from.agentId)!.runs.map(({ run }) => run.runId)); return runs.map(({ runId }) => runId).filter(id => !has.has(id)) }
  async transferRun(from: TransferSource, run: TransferRun, uploads: { files: string[]; artifacts: string[] }) {
    this.fail("transferRun")
    this.taken.get(from.agentId)!.runs.push({ run, ...uploads })
    return { runId: `new-${run.runId}`, conversationId: "agent.new", state: "imported" as const }
  }
}

function world(over: { account?: () => { botId: string; accountId: string | null } | undefined; localAccount?: string } = {}) {
  const here = new Engine(), there = new Engine()
  const io = memorySettingsIo(JSON.stringify({ account: { id: HOME, serverId: SERVER, origin: "https://bots.example.com", name: "Studio", username: "ann", computerId: "pc-0123456789" }, homeBotId: HOME }))
  const store = new SettingsStore(io), waits: number[] = [], told: string[] = [], shown: Array<AccountMergeView | undefined> = []
  const merge: AccountMerge = new AccountMerge({ registry: new BackendRegistry([new FakeBot("voxloom", here), new FakeBot(HOME, there)]), store, computer: "Laptop",
    account: over.account ?? (() => ({ botId: HOME, accountId: "ann" })), localAccount: () => over.localAccount ?? "local",
    onChange: () => { shown.push(merge.view()) }, onMerged: (botId) => { told.push(botId) }, wait: async (ms) => { waits.push(ms) } })
  const run = async () => { merge.start(); await merge.settled(); return merge.view()! }
  return { here, there, store, merge, waits, told, shown, run }
}

describe("AccountMerge", () => {
  test("brings over the person's own Agents with every turn and file; the page learns names and counts", async () => {
    const w = world()
    w.here.list = [info("a"), info("Starter", { name: "Assistant", revision: 1 }), info("remote", { kind: "a2a" }), info("other", { ownerAccountId: "someone" }), info("taken")]
    w.here.runs = { a: [turn("r1"), turn("r2", { files: [{ filename: "a.txt", mime: "text/plain", sizeBytes: 4, sha256: "x" }, { filename: "empty", mime: "text/plain", sizeBytes: 0, sha256: "y" }] }), turn("r3", { artifacts: [{ revisionId: "v1", name: "o.md", mediaType: "text/markdown", sizeBytes: 5, sha256: "z" }] })] }
    w.store.update((raw) => { raw.agentIcons = { "voxloom|local/a": "mint-kite" } })
    expect(await w.merge.plan()).toEqual({ agents: ["a", "taken"] })
    const view = await w.run()
    expect(view).toMatchObject({ botId: HOME, state: "done", total: 2, turns: 3, agents: [{ name: "a", turns: 3, notes: [] }, { name: "taken", nameThere: "taken（Laptop）", turns: 0, notes: ["需要在账号里重新登录的工具：notion", "知识库没有搬过去，需要在账号里重新建：手册"] }] })
    expect(view.problem).toBeUndefined()
    expect(w.here.exported.map(({ options }) => options)).toEqual([{ memory: "agent+person", knowledge: "describe" }, { memory: "agent+person", knowledge: "describe" }])
    const a = w.there.taken.get("a")!
    expect([a.bytes, a.computer]).toEqual([w.here.bundleBytes, "Laptop"])
    expect(a.runs.map(({ run, files, artifacts }) => [run.runId, files, artifacts])).toEqual([["r1", [], []], ["r2", ["u1", ""], []], ["r3", [], ["u2"]]])
    expect(w.there.uploads).toEqual(["r2#0", "r3@v1"])
    expect(w.merge.merged()).toEqual(["a", "taken"])
    expect(w.store.read().agentIcons[`${HOME}|ann/new-a`]).toBe(w.store.read().agentIcons["voxloom|local/a"]!)
    expect(w.told).toEqual([HOME])
    expect(w.shown[0]).toMatchObject({ state: "running", total: null })

    // Once more: only what is new.
    w.here.runs.a!.push(turn("r4"))
    w.here.unfinished = "a"
    expect(await w.run()).toMatchObject({ turns: 1, agents: [{ turns: 1, notes: ["1 轮对话还在进行，结束后再点一次就会补上"] }, { turns: 0 }] })
    expect(a.runs.map(({ run }) => run.runId)).toEqual(["r1", "r2", "r3", "r4"])
  })

  test("the Agent of a new installation counts as soon as it was used", async () => {
    const w = world()
    w.here.list = [info("s", { name: "Assistant", revision: 1 })]
    expect(await w.merge.plan()).toEqual({ agents: [] })
    w.here.memories = 1
    expect(await w.merge.plan()).toEqual({ agents: ["Assistant"] })
    w.here.memories = 0; w.here.runs = { s: [turn("r")] }
    expect(await w.merge.plan()).toEqual({ agents: ["Assistant"] })
  })

  test("a short interruption is waited out; a long one ends the merge, and the next one goes on from there", async () => {
    const w = world()
    w.here.list = [info("a"), info("b")]
    w.here.runs = { a: [turn("r1"), turn("r2")], b: [turn("r3")] }
    w.there.failures = { transferRun: [lost(), new AgentApiError("internal_error", "x", 502)] }
    expect(await w.run()).toMatchObject({ turns: 3 })
    expect(w.waits).toEqual([1_000, 3_000])

    w.here.runs.a!.push(turn("r4"), turn("r5"))
    w.there.failures = { transferRun: [undefined, lost(), lost(), lost(), lost(), lost()] }
    const stopped = await w.run()
    expect(stopped).toMatchObject({ state: "done", turns: 1, agents: [{ name: "a", turns: 1, problem: "还没有搬完" }] })
    expect(stopped.problem).toContain("再点一次会接着搬")
    expect(await w.run()).toMatchObject({ turns: 1, agents: [{ name: "a", turns: 1 }, { name: "b", turns: 0 }] })
    expect(w.there.taken.get("a")!.runs.map(({ run }) => run.runId)).toEqual(["r1", "r2", "r4", "r5"])
  })

  test("what the account refuses is named, and does not hold up the rest", async () => {
    const w = world()
    w.here.list = [info("a"), info("b")]
    w.here.runs = { b: [turn("r1"), turn("r2")] }
    w.there.failures = { transferAgent: [new AgentApiError("invalid_request", "no model", 400, "model_missing")], transferRun: [new AgentApiError("invalid_request", "bad", 400)] }
    const view = await w.run()
    expect(view.problem).toBeUndefined()
    expect(view.agents[0]!.problem).toContain("账号里还没有可用的模型")
    expect(view.agents[1]).toEqual({ name: "b", turns: 1, lost: 1, notes: [] })
    expect(w.merge.merged()).toEqual(["b"])
  })

  test("an engine without memory hands over the rest", async () => {
    const w = world()
    w.here.list = [info("a")]
    w.here.failures = { exportBundle: [new AgentApiError("unavailable", "off", 503, "memory_disabled")] }
    expect((await w.run()).agents).toEqual([{ name: "a", turns: 0, notes: [] }])
    expect(w.here.exported.map(({ options }) => options)).toEqual([{ memory: "none", knowledge: "describe" }])
  })

  test("nothing goes to another account, to an engine too old for it, or from an account to itself", async () => {
    let account = { botId: HOME, accountId: "ann" }
    const w = world({ account: () => account })
    w.here.list = [info("a"), info("b")]
    const { transferAgent } = w.there
    w.there.transferAgent = async function (this: Engine, bytes, from) { const moved = await transferAgent.call(w.there, bytes, from); account = { botId: HOME, accountId: "bob" }; return moved }
    expect((await w.run()).problem).toContain("登录的账号变了")
    expect([...w.there.taken.keys()]).toEqual(["a"])

    await expect(world({ localAccount: "ann" }).merge.plan()).rejects.toThrow("就在这台电脑上")
    await expect(world({ account: () => ({ botId: HOME, accountId: null }) }).merge.plan()).rejects.toThrow("连不上")
    expect(() => world({ account: () => undefined }).merge.start()).toThrow("请先登录账号")
    for (const side of ["here", "there"] as const) {
      const old = world()
      old[side].metaValue = { ...old[side].metaValue, capabilities: { ...old[side].metaValue.capabilities, transfer: false } }
      await expect(old.merge.plan()).rejects.toThrow(side === "here" ? "这台电脑上的引擎版本太旧" : "账号所在电脑的引擎版本太旧")
    }
  })

  test("a second click does not start a second merge, and only the main page can ask", async () => {
    const w = world()
    w.here.list = [info("a")]
    w.merge.start(); w.merge.start()
    await w.merge.settled()
    expect(w.told).toHaveLength(1)
    for (const channel of [CHANNELS.accountMerge, CHANNELS.accountMergePlan] as const) {
      expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
      expect(() => parsers[channel]({ botId: "x" })).toThrow()
    }
  })

  test("what was merged is forgotten with the account it went to", () => {
    const w = world(), merged = { botId: HOME, agentIds: ["a"] }
    w.store.update((raw) => { raw.mergedAgents = merged })
    expect(w.store.read().mergedAgents).toEqual(merged)
    w.store.update((raw) => { raw.mergedAgents = { ...merged, botId: "home-other" } })
    expect(w.store.read().mergedAgents).toBeUndefined()
  })
})

// ---------------------------------------------------------------- the page

const ok = { state: "running" as const }
const status = (over: Partial<AppStatus> = {}): AppStatus => ({ sidecar: ok, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 4 }, homeBotId: HOME, account: { botId: HOME, origin: "https://bots.example.com", serverName: "Studio", username: "ann" }, servers: { [HOME]: { sidecar: { state: "attached" }, login: "ok", collaboration: false } }, ...over })
const page = (view: AppStatus, agents: string[] | null = ["日报", "代码审查"]) => renderToStaticMarkup(<AccountMergeSection status={view} busy={false} act={async () => true} initial={agents === null ? null : { ok: true, value: { agents } }} />)
const merge = (over: Partial<AccountMergeView>): AccountMergeView => ({ botId: HOME, state: "done", startedAt: 1_000, total: 2, turns: 12, agents: [], ...over })

test("the page offers it where there is something to bring over, and says what goes and what stays", () => {
  const html = page(status())
  expect(html).toContain("这台电脑上有 2 个 Agent")
  expect(html).toContain("日报、代码审查")
  expect(html).toContain("一键并入账号")
  expect(html).toContain("不会搬的")
  expect(page(status(), [])).toBe("")
  expect(page(status(), null)).toBe("")
  expect(renderToStaticMarkup(<AccountMergeSection status={status()} busy={false} act={async () => true} initial={{ ok: false, error: { code: "unsupported", message: "请先更新" } as never }} />)).toContain("请先更新")
})

test("the page shows how far it is, how it went, and that it can be done again", () => {
  const running = page(status({ merge: merge({ state: "running", current: "代码审查", agents: [{ name: "日报", turns: 12, notes: [] }] }) }))
  expect(running).toContain("正在搬第 2 个，共 2 个：代码审查。已搬 12 轮对话。")
  expect(running).toMatch(/<button[^>]*disabled=""[^>]*>正在合并…/u)
  const done = page(status({ mergedAgents: ["a"], merge: merge({ agents: [{ name: "日报", nameThere: "日报（Laptop）", turns: 12, notes: ["需要在账号里重新登录的工具：notion"] }, { name: "代码审查", turns: 0, notes: [] }] }) }))
  expect(done).toContain("并好了：2 个 Agent，这次搬了 12 轮对话。")
  expect(done).toContain("在账号里叫“日报（Laptop）”")
  expect(done).toContain("notion")
  expect(done).toContain("再合并一次")
  expect(page(status({ merge: merge({ agents: [{ name: "日报", turns: 1, lost: 2, notes: [] }] }) }))).toContain("有些内容没有搬完")
  expect(page(status({ merge: merge({ problem: "连接断开了" }) }))).toContain("连接断开了")
})

const agent = (ref: string, agentId: string): AgentView => ({ ref, ownerAccountId: ref.split("/")[0]!, agentId, name: agentId, enabled: true, owned: true, kind: "local", callable: true }) as AgentView
const bot = (id: string, server?: string): BotView => ({ id, kind: "voxloom", name: server ?? "VoxLoom", capabilities: null, removable: false, ...(server === undefined ? {} : { server }) })

test("the list of Agents tells the one here from its copy in the account", () => {
  const html = renderToStaticMarkup(<BotRail bots={[bot("voxloom"), bot(HOME, "Studio")]} selectedBotId="voxloom" selectedRef={null} status={status({ mergedAgents: ["a"] })}
    groups={{ voxloom: { agents: [agent("local/a", "a"), agent("local/b", "b")], error: null }, [HOME]: { agents: [agent("ann/a", "a")], error: null } } as never}
    sharing={null} onSelectBot={() => undefined} onReadGroup={async () => undefined} onSelect={() => undefined} onExport={() => undefined} onPublish={() => undefined} onImport={() => undefined} onNewAgent={() => undefined} />)
  expect(html.split("已并入账号</span>")).toHaveLength(2)
  expect(html.indexOf("已并入账号")).toBeLessThan(html.indexOf(">b</span>"))
})

test("conversations that were brought over are not news; what is said after that is", () => {
  const conversation = (lastActivityAt: number, runCount: number) => ({ id: "agent.a", agent: { ownerAccountId: "ann", agentId: "a" }, title: "t", lastActivityAt, runCount, busy: false }) as never
  let state = reducer(initialState, { type: "status", status: status({ merge: merge({ startedAt: 1_000 }) }) })
  state = { ...state, railGroups: { [HOME]: { agents: [agent("ann/a", "a")], error: null } as never }, threadActivityByBot: { [HOME]: {} } }
  state = reducer(state, { type: "conversations", botId: HOME, conversations: [conversation(500, 3)] })
  expect(state.unreadByBot[HOME]).toEqual([])
  state = reducer(state, { type: "conversations", botId: HOME, conversations: [conversation(2_000, 4)] })
  expect(state.unreadByBot[HOME]).toEqual(["ann/a"])
})
