// Brings the Agents of this computer into the account it is signed in to, with their memory and conversations, in one go.
//
// The two engines never talk to each other: this app reads from the one here and writes to the account's (SDK `transfer`). Nothing here is
// changed, and nothing in the account is replaced. The account's engine recognises everything by where it came from, so a merge that was cut
// off, or is asked for again, goes on where it stopped and makes nothing twice. The page learns names and counts, never what was said.
import { AgentApiError, supportsTransfer, type AgentBackend, type AgentInfo, type TransferredAgent, type TransferRun, type TransferSource } from "../../vendor/voxloom-agent-client/src/index.ts"
import { agentIconKey } from "../shared/agent-icons.ts"
import type { AccountMergeView, MergedAgentView } from "../shared/model.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry } from "./backends.ts"
import type { SettingsStore } from "./settings.ts"

export interface AccountMergeDeps {
  registry: BackendRegistry
  store: SettingsStore
  /** The account this computer is signed in to: its bot, and the account id while the sign-in works. */
  account(): { botId: string; accountId: string | null } | undefined
  /** The account id of the engine here, once known. */
  localAccount(): string | null
  /** This computer's name, put behind an Agent's name that the account already uses. */
  computer: string
  onChange(): void
  /** The account's Agents and conversations are not what the page last read. */
  onMerged(botId: string): void
  log?: ((message: string, error: unknown) => void) | undefined
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

/** A lost connection is tried again after each of these. */
const RETRY_MS = [1_000, 3_000, 10_000, 20_000]
const PROGRESS_MS = 400
/** The Agent `voxloom up` makes in an account that has none (voxloom src/personal/up.ts). */
const STARTER_NAME = "Assistant"
/** Turns refused in a row before the rest of an Agent's are left for another time. */
const MAX_REFUSED = 5

const OLD_HERE = "这台电脑上的引擎版本太旧，还不能并入账号。请先更新 Flybots。"
const OLD_THERE = "账号所在电脑的引擎版本太旧，还不能接收 Agent。请先更新那台电脑上的 Flybots。"

const passing = (error: unknown): boolean => error instanceof AgentApiError && error.toolCode !== "memory_disabled" && (error.code === "unavailable" || error.code === "rate_limited" || error.status >= 500)
/** Ends the whole merge, not only the Agent it happened at. */
class Stopped extends Error {}

export class AccountMerge {
  readonly #deps: AccountMergeDeps
  #view: AccountMergeView | undefined
  #work: Promise<void> | null = null
  #quit = false
  #shownAt = 0

  constructor(deps: AccountMergeDeps) { this.#deps = deps }

  /** The merge that runs or was the last one; undefined before the first, and for another account. */
  view(): AccountMergeView | undefined { return this.#view !== undefined && this.#deps.account()?.botId === this.#view.botId ? this.#view : undefined }

  /** The Agents here that were brought into the account in use, by their ids here. */
  merged(): string[] {
    const { mergedAgents } = this.#deps.store.read()
    return mergedAgents !== undefined && mergedAgents.botId === this.#deps.account()?.botId ? mergedAgents.agentIds : []
  }

  /** What a merge would bring over, or why it cannot. */
  async plan(): Promise<{ agents: string[] }> { return { agents: (await this.#candidates(this.#ends())).map(agent => agent.name) } }

  /** Starts it, unless it already runs; {@link view} tells how it goes. */
  start(): void {
    if (this.#work !== null) return
    const ends = this.#ends()
    this.#quit = false
    this.#view = { botId: ends.botId, state: "running", startedAt: this.#now(), total: null, turns: 0, agents: [] }
    this.#show(true)
    this.#work = this.#merge(ends).catch((error: unknown) => {
      if (!(error instanceof Stopped)) this.#deps.log?.("account merge failed", error)
      this.#change({ problem: error instanceof Error ? error.message : "合并没有完成，请再试一次。" })
    }).finally(() => {
      this.#work = null
      this.#change({ state: "done", current: undefined })
      this.#show(true)
      this.#deps.onMerged(ends.botId)
    })
  }

  /** Flybots is closing. What is not over yet is brought over the next time. */
  stop(): void { this.#quit = true }
  /** Until the merge that runs is over (tests). */
  async settled(): Promise<void> { await this.#work }

  // ---------------------------------------------------------------- internals

  #now(): number { return (this.#deps.now ?? Date.now)() }
  #change(change: Partial<AccountMergeView>): void { this.#view = { ...this.#view!, ...change } }
  #show(now = false): void {
    if (!now && this.#now() - this.#shownAt < PROGRESS_MS) return
    this.#shownAt = this.#now()
    this.#deps.onChange()
  }

  #ends(): { botId: string; accountId: string } {
    const account = this.#deps.account()
    if (account === undefined) throw new AgentApiError("invalid_request", "请先登录账号。", 0)
    if (account.accountId === null) throw new AgentApiError("unavailable", "现在连不上账号所在的电脑，请稍后再试。", 0)
    return { botId: account.botId, accountId: account.accountId }
  }

  /** Calls an engine, again after a lost connection; everything asked of either can be asked twice. */
  async #call<T>(botId: string, ends: { botId: string; accountId: string }, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      if (this.#quit) throw new Stopped("合并停下了。再点一次会接着搬。")
      const account = this.#deps.account()
      if (account?.botId !== ends.botId || (account.accountId !== null && account.accountId !== ends.accountId)) throw new Stopped("登录的账号变了，合并已停下。")
      try { return await this.#deps.registry.call(botId, fn) } catch (error) {
        if (!passing(error)) throw error
        const delay = RETRY_MS[attempt]
        if (delay === undefined) throw new Stopped(`${botId === LOCAL_VOXLOOM_ID ? "这台电脑上的引擎没有响应" : "和账号所在电脑的连接断开了"}，合并停在了这里。已经搬过去的都在，再点一次会接着搬。`)
        await (this.#deps.wait ?? ((ms: number) => new Promise<void>(done => { setTimeout(done, ms).unref?.() })))(delay)
      }
    }
  }

  /** The person's own Agents here, without the one that every new installation starts with, as long as nobody used it. */
  async #candidates(ends: { botId: string; accountId: string }): Promise<AgentInfo[]> {
    const here = <T>(fn: (backend: AgentBackend) => Promise<T>): Promise<T> => this.#deps.registry.call(LOCAL_VOXLOOM_ID, fn)
    if (!supportsTransfer(await here(backend => backend.meta()))) throw new AgentApiError("unsupported", OLD_HERE, 0)
    if (!supportsTransfer(await this.#deps.registry.call(ends.botId, backend => backend.meta()))) throw new AgentApiError("unsupported", OLD_THERE, 0)
    const agents = await here(backend => backend.agents())
    const own = this.#deps.localAccount()
    if (own === null) throw new AgentApiError("unavailable", "这台电脑上的引擎还没有准备好，请稍后再试。", 0)
    if (own === ends.accountId) throw new AgentApiError("invalid_request", "这个账号就在这台电脑上，不需要合并。", 0)
    const out: AgentInfo[] = []
    for (const agent of agents) {
      if (agent.kind === "a2a" || agent.ownerAccountId !== own) continue
      if (agent.name === STARTER_NAME && agent.revision === 1 && await here(backend => unused(backend, agent))) continue
      out.push(agent)
    }
    return out
  }

  async #merge(ends: { botId: string; accountId: string }): Promise<void> {
    const agents = await this.#candidates(ends)
    this.#change({ total: agents.length })
    for (const agent of agents) {
      this.#change({ current: agent.name })
      this.#show(true)
      const result: MergedAgentView = { name: agent.name, turns: 0, notes: [] }
      try { await this.#bring(ends, agent, result) } catch (error) {
        if (error instanceof Stopped) { result.problem = "还没有搬完"; throw error }
        this.#deps.log?.("account merge: an Agent could not be brought over", error)
        result.problem = problemText(error)
      } finally { this.#change({ agents: [...this.#view!.agents, result] }) }
    }
  }

  async #bring(ends: { botId: string; accountId: string }, agent: AgentInfo, result: MergedAgentView): Promise<void> {
    const here = <T>(fn: (backend: AgentBackend) => Promise<T>): Promise<T> => this.#call(LOCAL_VOXLOOM_ID, ends, fn)
    const there = <T>(fn: (backend: AgentBackend) => Promise<T>): Promise<T> => this.#call(ends.botId, ends, fn)
    const from: TransferSource = { accountId: agent.ownerAccountId, agentId: agent.agentId }
    const file = await here(backend => backend.exportBundle!(agent, { memory: "agent+person", knowledge: "describe" }).catch((error: unknown) => {
      if (error instanceof AgentApiError && error.toolCode === "memory_disabled") return backend.exportBundle!(agent, { memory: "none", knowledge: "describe" })
      throw error
    }))
    const moved = await there(backend => backend.transferAgent!(file.bytes, { ...from, computer: this.#deps.computer }))
    if (moved.agent.name !== agent.name) result.nameThere = moved.agent.name
    result.notes.push(...notesOf(moved))

    let refused = 0, unfinished = 0
    for (let after: string | undefined; ;) {
      const page = await here(backend => backend.transferRuns!(agent.agentId, after === undefined ? {} : { after }))
      unfinished += page.skipped.unfinished
      const missing = page.runs.length === 0 ? new Set<string>() : new Set(await there(backend => backend.missingTransferRuns!(from, page.runs)))
      for (const run of page.runs) {
        if (!missing.has(run.runId)) continue
        try {
          await this.#bringRun(here, there, from, run)
          refused = 0
          result.turns += 1
          this.#change({ turns: this.#view!.turns + 1 })
          this.#show()
        } catch (error) {
          if (error instanceof Stopped || (refused += 1) >= MAX_REFUSED) throw error
          this.#deps.log?.("account merge: a turn could not be brought over", error)
          result.lost = (result.lost ?? 0) + 1
        }
      }
      if (page.next === null) break
      after = page.next
    }
    if (unfinished > 0) result.notes.push(`${unfinished} 轮对话还在进行，结束后再点一次就会补上`)
    this.#deps.store.update((raw) => {
      const { mergedAgents: before, agentIcons } = this.#deps.store.read()
      const icon = agentIcons[agentIconKey(LOCAL_VOXLOOM_ID, agent.ref)]
      if (icon !== undefined) raw.agentIcons = { [agentIconKey(ends.botId, `${moved.agent.ownerAccountId}/${moved.agent.agentId}`)]: icon, ...agentIcons }
      raw.mergedAgents = { botId: ends.botId, agentIds: [...new Set([...(before?.botId === ends.botId ? before.agentIds : []), agent.agentId])] }
    })
  }

  async #bringRun(here: Caller, there: Caller, from: TransferSource, run: TransferRun): Promise<void> {
    const upload = async (item: { name: string; mediaType: string; sizeBytes: number }, read: (backend: AgentBackend) => Promise<Uint8Array>): Promise<string> => {
      if (item.sizeBytes === 0) return ""
      const bytes = await here(read)
      return (await there(backend => backend.uploadFile!({ name: item.name, mediaType: item.mediaType, bytes }))).uploadId
    }
    const files: string[] = [], artifacts: string[] = []
    for (const [index, item] of run.files.entries()) files.push(await upload({ name: item.filename, mediaType: item.mime, sizeBytes: item.sizeBytes }, backend => backend.transferRunFile!(run.runId, index)))
    for (const item of run.artifacts) artifacts.push(await upload(item, async backend => (await backend.getRunArtifactContent!(run.runId, item.revisionId)).bytes))
    await there(backend => backend.transferRun!(from, run, { files, artifacts }))
  }
}
type Caller = <T>(fn: (backend: AgentBackend) => Promise<T>) => Promise<T>

async function unused(backend: AgentBackend, agent: AgentInfo): Promise<boolean> {
  const { runs, next, skipped } = await backend.transferRuns!(agent.agentId)
  if (runs.length > 0 || next !== null || skipped.unfinished > 0 || skipped.silent > 0) return false
  // An engine that cannot say what it remembers: rather one Agent too many.
  const memory = await backend.listPersonalMemories?.(agent, { status: "all" }).catch(() => undefined)
  return memory !== undefined && memory.agent.length === 0 && memory.person.length === 0
}

/** What the person has to know or do about an Agent that arrived. */
function notesOf(moved: TransferredAgent): string[] {
  const notes: string[] = [], logins: string[] = [], bases: string[] = []
  for (const warning of moved.warnings) {
    const { code, ...rest } = warning as { code: string } & Record<string, unknown>
    if (code === "credential_missing") logins.push(String(rest.serverId).slice(0, 80))
    else if (code === "knowledge_missing") bases.push(String(rest.name).slice(0, 80))
    else if (code === "model_substituted") notes.push(`账号里没有模型 ${String(rest.requested).slice(0, 80)}，已改用 ${String(rest.effective).slice(0, 80)}`)
    else if (code === "backup_model_dropped") notes.push(`账号里没有备用模型 ${String(rest.requested).slice(0, 80)}`)
  }
  if (logins.length > 0) notes.push(`需要在账号里重新登录的工具：${logins.slice(0, 20).join("、")}`)
  if (bases.length > 0) notes.push(`知识库没有搬过去，需要在账号里重新建：${bases.slice(0, 20).join("、")}`)
  const memory = moved.memory
  if (memory !== null && memory.state !== "imported") notes.push("记忆没有搬过去，请再点一次")
  else if (memory !== null && memory.refused.length > 0) notes.push(`${memory.refused.length} 条记忆没有被账号接受`)
  return notes
}

function problemText(error: unknown): string {
  if (error instanceof AgentApiError && error.toolCode === "model_missing") return "账号里还没有可用的模型。请先在账号的 Models 页面添加一个，再点一次。"
  return `没有搬完：${error instanceof Error ? error.message.slice(0, 200) : "未知原因"}`
}
