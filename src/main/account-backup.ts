// Keeps a copy of the account's Agents on this computer, with their conversations and memory, so that the person can go on when the account's
// server cannot be reached; and knows which copies were used meanwhile, so that what was said can be brought back.
//
// The two engines know each other's Agents (SDK `transferLinks`), so nothing is doubled: an Agent that came from this computer gets the
// account's turns itself, every other one gets a copy, and what is said to either goes back into the Agent it belongs to. Bringing it back is
// a merge (account-merge.ts) of just those Agents. The page learns ids, names and times, never what was said.
import { AgentApiError, supportsTransferLinks, type AgentBackend, type AgentInfo, type TransferLink } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { AccountBackupView } from "../shared/model.ts"
import { bundleOf, carryRun, untouched, type Caller } from "./agent-carry.ts"
import type { AccountMerge } from "./account-merge.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry } from "./backends.ts"
import type { AccountBackupRecord, SettingsStore } from "./settings.ts"

export interface AccountBackupDeps {
  registry: BackendRegistry
  store: SettingsStore
  /** The account this computer is signed in to; `accountId` while its engine can be used. */
  account(): { botId: string; name: string; accountId: string | null } | undefined
  /** The account id of the engine here, while it can be used. */
  localAccount(): string | null
  /** This computer's Agents are on their way into the account. */
  merging(): boolean
  onChange(): void
  /** This computer's Agents are not what the page last read. */
  onCopied(): void
  log?: ((message: string, error: unknown) => void) | undefined
  now?: () => number
  delays?: Partial<typeof DELAYS>
}

/** After the account can be reached; after a turn there ended; and at least this often (another computer may have been used). */
const DELAYS = { connected: 5_000, turn: 15_000, every: 10 * 60_000 }
/** Everything is looked through this often. In between only what is newer than the last page seen, which misses turns that arrive late with an old time. */
const FULL_MS = 24 * 3_600_000

const OLD_HERE = "这台电脑上的引擎版本太旧，还不能备份账号。请先更新 Flybots。"
const OLD_THERE = "账号所在服务器的引擎版本太旧，还不能备份到这台电脑。请先更新服务器。"
const NO_MODEL = "这台电脑上还没有可用的模型，所以账号的 Agent 还没有备份过来。请先选中一个本机的 Agent，再到 Models 页面添加一个。"

const gone = (error: unknown): boolean => error instanceof AgentApiError && error.toolCode === undefined && (error.code === "unavailable" || error.code === "unauthorized" || error.code === "rate_limited" || error.status >= 500)
/** Ends the whole pass, not only the Agent it happened at. */
class Stopped extends Error {}
interface Ends { botId: string; name: string; accountId: string; local: string }

export class AccountBackup {
  readonly #deps: AccountBackupDeps
  readonly #delays: typeof DELAYS
  #work: Promise<void> | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #due = Infinity
  #running = false
  #ready = ""
  /** The two engines {@link #seen} is about. */
  #for = ""
  #problem: string | undefined
  /** By the account's Agent: where the last pass got to, and the definition it copied. */
  readonly #seen = new Map<string, { after?: string | undefined; revision: number; fullAt: number }>()

  constructor(deps: AccountBackupDeps) { this.#deps = deps; this.#delays = { ...DELAYS, ...deps.delays } }

  // ---------------------------------------------------------------- what is known

  #record(): AccountBackupRecord | undefined {
    const record = this.#deps.store.read().accountBackup
    return record !== undefined && record.botId === this.#deps.account()?.botId ? record : undefined
  }
  get on(): boolean { return this.#record()?.off !== true }

  view(): AccountBackupView | undefined {
    if (this.#deps.account() === undefined) return undefined
    const record = this.#record()
    return { on: this.on, running: this.#work !== null, copies: (record?.copies ?? []).map(({ there, here, copy }) => ({ there, here, copy })), away: record?.away ?? [],
      ...(record?.at === undefined ? {} : { at: record.at }), ...(this.#problem === undefined || !this.on ? {} : { problem: this.#problem }) }
  }
  /** The Agents here that are only copies of the account's: a merge does not offer them as this computer's own. */
  isCopy(agentId: string): boolean { return this.#record()?.copies.some(copy => copy.copy && copy.here === agentId) === true }

  #write(change: (record: AccountBackupRecord) => AccountBackupRecord): void {
    const account = this.#deps.account()
    if (account === undefined) return
    const next = change(this.#record() ?? { botId: account.botId, copies: [], away: [] })
    this.#deps.store.update((raw) => { raw.accountBackup = next })
  }

  // ---------------------------------------------------------------- when

  start(): void { this.#running = true; this.changed() }
  stop(): void { this.#running = false; clearTimeout(this.#timer); this.#timer = undefined; this.#due = Infinity }
  /** The state of an engine or the sign-in may have changed. */
  changed(): void {
    const ends = this.#ends(), ready = ends === null ? "" : JSON.stringify(ends)
    if (ready === this.#ready) return
    this.#ready = ready
    if (ends === null) return
    if (ready !== this.#for) this.#seen.clear()
    this.#for = ready
    this.#soon(this.#delays.connected)
  }
  /** A turn started somewhere: one with an Agent that stands in for the account's, while that cannot be used, has to be brought back. */
  turnStarted(botId: string, agentId: string): void {
    const account = this.#deps.account()
    if (botId !== LOCAL_VOXLOOM_ID || account === undefined || account.accountId !== null) return
    const record = this.#record()
    if (record === undefined || record.away.includes(agentId) || !record.copies.some(copy => copy.here === agentId)) return
    this.#write(before => ({ ...before, away: [...before.away, agentId] }))
    this.#deps.onChange()
  }
  turnEnded(botId: string): void { if (this.on && botId === this.#deps.account()?.botId) this.#soon(this.#delays.turn) }
  /** What was said to this Agent here is in the account now. */
  broughtBack(agentId: string): void {
    if (this.#record()?.away.includes(agentId) === true) this.#write(before => ({ ...before, away: before.away.filter(id => id !== agentId) }))
  }

  set(on: boolean): void {
    if (this.#deps.account() === undefined) throw new AgentApiError("invalid_request", "请先登录账号。", 0)
    this.#write(({ off: _, ...before }) => on ? before : { ...before, off: true })
    this.#problem = undefined
    this.#deps.onChange()
    if (on) this.#soon(0)
  }

  #soon(ms: number): void {
    const due = this.#now() + ms
    if (!this.#running || due >= this.#due) return
    clearTimeout(this.#timer)
    this.#due = due
    this.#timer = setTimeout(() => { this.#due = Infinity; void this.sync() }, ms)
    this.#timer.unref?.()
  }

  // ---------------------------------------------------------------- the copying

  #now(): number { return (this.#deps.now ?? Date.now)() }
  #ends(): Ends | null {
    const account = this.#deps.account(), local = this.#deps.localAccount()
    return account === undefined || account.accountId === null || local === null || local === account.accountId ? null : { botId: account.botId, name: account.name, accountId: account.accountId, local }
  }

  /** One pass; a second call joins the one that runs. Never fails: {@link view} says what is wrong. */
  sync(): Promise<void> {
    if (this.#work !== null) return this.#work
    const ends = this.#ends()
    if (ends === null || !this.on) return Promise.resolve()
    if (this.#deps.merging()) { this.#soon(this.#delays.turn); return Promise.resolve() }
    this.#work = this.#pass(ends).then((problem) => { this.#problem = problem }, (error: unknown) => {
      // A lost connection is what this is for, and is shown as such; the next one starts another pass.
      if (error instanceof Stopped || gone(error)) return
      this.#deps.log?.("account backup failed", error)
      this.#problem = `备份没有完成：${words(error)}`
    }).finally(() => { this.#work = null; this.#deps.onChange(); this.#soon(this.#delays.every) })
    this.#deps.onChange()
    return this.#work
  }

  #caller(botId: string, ends: Ends): Caller {
    return async (fn) => {
      const now = this.#ends()
      if (!this.#running || !this.on || now === null || now.botId !== ends.botId || now.accountId !== ends.accountId || now.local !== ends.local) throw new Stopped()
      return await this.#deps.registry.call(botId, fn)
    }
  }

  async #pass(ends: Ends): Promise<string | undefined> {
    const here = this.#caller(LOCAL_VOXLOOM_ID, ends), there = this.#caller(ends.botId, ends)
    if (!supportsTransferLinks(await here(backend => backend.meta()))) return OLD_HERE
    if (!supportsTransferLinks(await there(backend => backend.meta()))) return OLD_THERE
    const own = (agents: AgentInfo[], accountId: string): AgentInfo[] => agents.filter(agent => agent.kind !== "a2a" && agent.ownerAccountId === accountId)
    const agents = own(await there(backend => backend.agents()), ends.accountId)
    const present = new Set(own(await here(backend => backend.agents()), ends.local).map(agent => agent.agentId))
    const linksHere = await here(backend => backend.transferLinks!()), linksThere = await there(backend => backend.transferLinks!())
    // Signed in again: what was said to a copy before that may never have reached the account.
    const known = this.#record()?.accountId === ends.accountId
    const before = known ? this.#record()!.copies : []
    if (!known) this.#write(record => ({ botId: ends.botId, accountId: ends.accountId, copies: [], away: [], ...(record.off === true ? { off: true as const } : {}) }))
    const all = new Set(agents.map(agent => agent.agentId))
    if (before.some(copy => !all.has(copy.there) || !present.has(copy.here))) {
      this.#write(record => ({ ...record, copies: record.copies.filter(copy => all.has(copy.there) && present.has(copy.here)), away: record.away.filter(id => present.has(id)) }))
    }
    let made = false
    const problems: string[] = []
    for (const agent of agents) {
      try { made = await this.#copy({ ends, here, there, agent, present, linksHere, linksThere, known }) || made } catch (error) {
        if (error instanceof Stopped || gone(error)) throw error
        if (error instanceof AgentApiError && error.toolCode === "model_missing") { problems.unshift(NO_MODEL); break }
        this.#deps.log?.("account backup: an Agent could not be copied", error)
        problems.push(`${agent.name} 没有备份完：${words(error)}`)
      }
    }
    if (made) this.#deps.onCopied()
    if (problems.length > 0) return problems[0]
    this.#write(record => ({ ...record, at: this.#now() }))
    return undefined
  }

  /** Brings one Agent's copy up to date; true when it was made now. */
  async #copy({ ends, here, there, agent, present, linksHere, linksThere, known }: { ends: Ends; here: Caller; there: Caller; agent: AgentInfo; present: ReadonlySet<string>; linksHere: TransferLink[]; linksThere: TransferLink[]; known: boolean }): Promise<boolean> {
    const from = { accountId: ends.accountId, agentId: agent.agentId }
    const seen = this.#seen.get(agent.agentId), full = seen === undefined || this.#now() - seen.fullAt >= FULL_MS
    const link = linksHere.find(item => item.account === ends.accountId && item.agent === agent.agentId && present.has(item.to))
    let id = link?.to, copy = link?.linked === false, made = false
    if (id === undefined) {
      // It came from this computer: the Agent it was made from goes on here.
      const origin = linksThere.find(item => item.account === ends.local && item.to === agent.agentId && !item.linked && present.has(item.agent))
      if (origin !== undefined) { await here(backend => backend.linkTransfer!(from, origin.agent)); id = origin.agent }
      else if (await untouched(there, agent)) return false
    }
    const bring = async (): Promise<string> => {
      const bytes = await bundleOf(there, agent)
      return (await here(backend => backend.transferAgent!(bytes, { ...from, computer: ends.name }, { update: true }))).agent.agentId
    }
    let fresh = false
    if (id === undefined) { id = await bring(); copy = made = fresh = true }
    const target = id
    if (!linksThere.some(item => item.account === ends.local && item.agent === target && item.to === agent.agentId)) await there(backend => backend.linkTransfer!({ accountId: ends.local, agentId: target }, agent.agentId))
    if (copy && !made && !known && await this.#unsent(here, there, ends, target)) this.#write(record => ({ ...record, away: [...new Set([...record.away, target])] }))

    let after = full ? undefined : seen!.after, carried = 0, settled = true
    for (let at = after; ;) {
      const page = await there(backend => backend.transferRuns!(agent.agentId, at === undefined ? {} : { after: at }))
      const missing = page.runs.length === 0 ? new Set<string>() : new Set(await here(backend => backend.missingTransferRuns!(from, page.runs)))
      for (const run of page.runs) if (missing.has(run.runId)) { await carryRun(there, here, from, run); carried += 1 }
      if (page.skipped.unfinished > 0) settled = false
      if (page.next === null) break
      at = page.next
      // A turn that still goes is looked for again.
      if (settled) after = at
    }
    // Memory and instructions change with what is said, or by hand, which a full pass finds.
    if (!fresh && (full || carried > 0 || seen?.revision !== agent.revision)) await bring()
    this.#seen.set(agent.agentId, { after, revision: agent.revision, fullAt: full ? this.#now() : seen!.fullAt })
    const entry = { there: agent.agentId, here: target, copy }
    if (!this.#record()?.copies.some(item => item.there === entry.there && item.here === entry.here && item.copy === copy)) this.#write(record => ({ ...record, copies: [...record.copies.filter(item => item.there !== entry.there && item.here !== entry.here), entry] }))
    return made
  }

  async #unsent(here: Caller, there: Caller, ends: Ends, agentId: string): Promise<boolean> {
    for (let after: string | undefined; ;) {
      const page = await here(backend => backend.transferRuns!(agentId, after === undefined ? {} : { after }))
      if (page.runs.length > 0 && (await there(backend => backend.missingTransferRuns!({ accountId: ends.local, agentId }, page.runs))).length > 0) return true
      if (page.next === null) return false
      after = page.next
    }
  }
}

const words = (error: unknown): string => error instanceof Error ? error.message.slice(0, 200) : "未知原因"

/** Brings what was said here while the account was away into it, and answers when that is over. */
export async function bringBack(backup: AccountBackup, merge: AccountMerge): Promise<void> {
  // The account has to know its Agents' copies first, which a pass that was cut off may have left undone.
  await backup.sync()
  const away = backup.view()?.away ?? []
  if (away.length === 0) return
  if (merge.running) await merge.settled()
  merge.start(away)
  await merge.settled()
  const left = backup.view()?.away ?? [], view = merge.view()
  if (left.length > 0) throw new AgentApiError("unavailable", view?.problem ?? view?.agents.find(agent => agent.problem !== undefined)?.problem ?? "有些对话还没有带回去：它们可能还在进行。请稍后再点一次。", 0)
}
