// The account this computer is signed in to: the person's voxloom on another computer, reached over https with a username and
// password (voxloom docs/account-server.md). It appears as one more VoxLoom bot, and signing in makes it the main computer.
//
// Rules:
//  - the password is typed in the secure-input window and used for one request; what stays is this computer's own sign-in, in the
//    system's secure storage (key-store.ts). Neither reaches the page;
//  - the sign-in is sent only to the origin it was made at, and only after that origin says it is the same server (`serverId`);
//  - a second one (`slot: "visit"`) is a server this person uses only for its teams: hidden from the bots, never the main computer;
//  - it is renewed while it is used. Signing out ends it on the server too, when the server can be reached.
import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { arch, homedir, hostname, userInfo } from "node:os"
import { join } from "node:path"
import { AgentApiError, createAgentClient } from "../../vendor/voxloom-agent-client/src/index.ts"
import { parseAccountServer } from "../shared/account-server.ts"
import { HOME_BOT_PREFIX, VISIT_BOT_PREFIX } from "../shared/agent-thread.ts"
import type { AccountView, SecureOpenOutcome, SidecarView } from "../shared/model.ts"
import { LocalVoxloomBot, type BackendRegistry, type EngineKeys, type EngineProcess } from "./backends.ts"
import { computerName } from "./computers.ts"
import { KEY_STORAGE_UNAVAILABLE, type BotKeyStore } from "./key-store.ts"
import type { Runs } from "./runs.ts"
import { parseSignInCode } from "./sign-in-code.ts"
import type { SecureInput } from "./secure-input.ts"
import type { AccountRecord, SettingsStore } from "./settings.ts"
import type { KeyResult, VoxloomKey } from "./voxloom-key.ts"

const TOKEN = /^vlu_[A-Za-z0-9_-]{43}$/u
const COMPUTER_ID = /^pc-[a-z0-9]{8,40}$/u
const RENEW_BEFORE_MS = 7 * 24 * 3_600_000

export interface AccountDeps {
  /** Which sign-in this is: the person's own account, or a server used only for its teams. */
  slot?: "account" | "visit"
  store: SettingsStore
  registry: BackendRegistry
  runs: Pick<Runs, "stopBot">
  keys: BotKeyStore
  secure: SecureInput
  /** Where this computer's id is kept, the same one `voxloom computer-agent` uses. */
  computerDir: string
  /** The server the publisher or the environment names; the person can type another. */
  defaultServer?: string | undefined
  onChange(): void
  fetch?: typeof fetch
  name?: string
  pollMs?: number
  retryMs?: number
}

interface SignIn { token: string; expiresAt: number; accountId: string }

/** This computer's id: made once, kept in `dir`. */
export function computerIdOf(dir: string): string {
  const file = join(dir, "computer-id")
  const read = (): string | null => { try { const id = readFileSync(file, "utf8").trim(); return COMPUTER_ID.test(id) ? id : null } catch { return null } }
  const known = read()
  if (known !== null) return known
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const id = `pc-${createHash("sha256").update(randomBytes(32)).digest("hex").slice(0, 16)}`
  try { writeFileSync(file, `${id}\n`, { flag: "wx", mode: 0o600 }) } catch { return read() ?? (() => { throw new AgentApiError("unavailable", "Flybots 无法在它的数据目录里保存这台电脑的编号。", 0) })() }
  return id
}

const WORDS: Readonly<Record<string, string>> = {
  unauthorized: "用户名或密码不对。",
  invalid_credentials: "用户名或密码不对。",
  code_invalid: "登录码不对、已经用过或已过期。请在已登录的电脑上换一个新的。",
  rate_limited: "尝试次数太多，请 15 分钟后再试。",
  registration_closed: "这台服务器不开放注册。",
  invite_invalid: "邀请码不对、已经用过或已过期。如果邀请是刚发的，可能是服务器上的 VoxLoom 版本太旧，请管理员更新它。",
  too_many_computers: "这个账号登录的电脑太多了，请先移除不用的电脑。",
  account_unavailable: "这个账号不能在这台服务器上使用。",
}

/** One request to an account server. Redirects are refused: a password or sign-in goes to the named server only. */
async function ask(doFetch: typeof fetch, origin: string, path: string, init: { method?: string; token?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await doFetch(`${origin}${path}`, {
      method: init.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
  } catch { throw new AgentApiError("unavailable", `连不上 ${new URL(origin).host}。请检查地址和网络。`, 0) }
  let body: unknown = {}
  try { const text = (await response.text()).slice(0, 65_536); body = text === "" ? {} : JSON.parse(text) } catch { body = null }
  const record = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
  if (!response.ok) {
    const code = typeof record?.code === "string" ? record.code : ""
    if (response.status === 401) throw new AgentApiError("unauthorized", init.token === undefined ? WORDS.unauthorized! : "这台电脑的登录已失效，请重新登录。", 401)
    if (response.status >= 500) throw new AgentApiError("unavailable", "服务器暂时不可用，请稍后再试。", response.status)
    const words = WORDS[code] ?? (response.status === 409 ? "这个用户名已经有人用了。" : response.status === 404 ? "这个地址不是 Flybots 的登录服务器。" : "服务器没有接受这次请求。用户名需要 3 到 64 个字符，密码需要 10 到 256 个字符。")
    throw new AgentApiError("invalid_request", words, response.status)
  }
  if (record === null) throw new AgentApiError("unavailable", "这个地址不是 Flybots 的登录服务器。", 0)
  return record
}

export interface ServerInfo { serverId: string; name: string; registration: "closed" | "code"; /** It takes sign-in codes. */ codes: boolean }
const NO_CODES = "账号所在的电脑还不支持登录码。请先更新那台电脑上的 Flybots，或者用地址和密码登录。"
async function serverInfo(doFetch: typeof fetch, origin: string): Promise<ServerInfo> {
  const { serverId, name, registration, codes } = await ask(doFetch, origin, "/api/auth/v1/server")
  if (typeof serverId !== "string" || !/^[a-f0-9-]{36}$/u.test(serverId) || typeof name !== "string") throw new AgentApiError("unavailable", "这个地址不是 Flybots 的登录服务器。", 0)
  return { serverId, name: name.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim().slice(0, 80) || new URL(origin).host, registration: registration === "code" ? "code" : "closed", codes: codes === true }
}

/** The signed-in account's voxloom, as the app sees an engine: a state, and a key to call it with. */
class AccountEngine {
  readonly record: AccountRecord
  readonly #deps: AccountDeps
  readonly #fetch: typeof fetch
  readonly #views = new Set<(view: SidecarView) => void>()
  readonly #logins = new Set<() => void>()
  #view: SidecarView
  #login: "ok" | "not_logged_in" | "unknown" = "unknown"
  #signIn: SignIn | null = null
  #running = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #checking: Promise<void> | null = null

  constructor(record: AccountRecord, deps: AccountDeps) {
    this.record = record
    this.#deps = deps
    this.#fetch = deps.fetch ?? fetch
    this.#view = { state: "starting", remote: new URL(record.origin).host }
  }

  readonly sidecar: EngineProcess = ((self: AccountEngine): EngineProcess => ({
    get view() { return self.#view },
    get origin() { return self.#view.state === "attached" ? self.record.origin : null },
    hasChild: false,
    onChange: (listener) => { self.#views.add(listener); return () => { self.#views.delete(listener) } },
    retry: async () => { await self.check(); return self.#view },
    restart: async () => { await self.check(); return self.#view },
    cliCommand: () => null,
    isThisComputer: async () => false,
    noteModelAdded: () => undefined,
  }))(this)

  readonly keys: EngineKeys = ((self: AccountEngine): EngineKeys => ({
    current: () => self.#key(),
    get login() { return self.#login },
    onChange: (listener) => { self.#logins.add(listener); return () => { self.#logins.delete(listener) } },
    // The sign-in is not the engine's to forget: it lasts until it ends on the server.
    clear: () => undefined,
    refresh: async (): Promise<KeyResult> => {
      await self.check()
      const key = self.#key()
      return key === null ? { ok: false, reason: self.#login === "not_logged_in" ? "not_logged_in" : "unavailable", message: self.#login === "not_logged_in" ? "这台电脑的登录已失效，请重新登录。" : self.#view.reason ?? "正在连接账号所在的电脑。" } : { ok: true, key }
    },
  }))(this)

  /** The sign-in, for this account's server only and only once it proved to be the same one. */
  get token(): string | null { return this.#view.state === "attached" && this.#login === "ok" ? this.#signIn?.token ?? null : null }

  #key(): VoxloomKey | null {
    const token = this.token
    return token === null ? null : { origin: this.record.origin, token, audience: this.record.origin, account: { accountId: this.#signIn!.accountId, username: this.record.username } }
  }

  start(): void { this.#running = true; void this.check() }
  stop(): void { this.#running = false; clearTimeout(this.#timer); this.#timer = undefined }

  check(): Promise<void> {
    return this.#checking ??= this.#check().finally(() => {
      this.#checking = null
      clearTimeout(this.#timer)
      if (!this.#running) return
      this.#timer = setTimeout(() => { void this.check() }, this.#view.state === "attached" ? this.#deps.pollMs ?? 20_000 : this.#deps.retryMs ?? 5_000)
      this.#timer.unref?.()
    })
  }

  async #check(): Promise<void> {
    const { origin, serverId, id } = this.record
    try {
      if ((await serverInfo(this.#fetch, origin)).serverId !== serverId) {
        this.#set({ state: "failed", reason: "这个地址现在是另一台服务器，所以没有把登录凭据发给它。如果是你换了服务器，请退出后重新登录。" }, this.#login)
        return
      }
      this.#signIn ??= readSignIn(this.#deps.keys, id)
      const signIn = this.#signIn
      if (signIn === null) { this.#set({ state: "attached" }, "not_logged_in"); return }
      await ask(this.#fetch, origin, "/api/agent/v1/meta", { token: signIn.token })
      if (signIn.expiresAt - Date.now() < RENEW_BEFORE_MS) {
        const renewed = await ask(this.#fetch, origin, "/api/auth/v1/devices/renew", { method: "POST", token: signIn.token })
        if (typeof renewed.token === "string" && TOKEN.test(renewed.token) && typeof renewed.expiresAt === "number" && this.#signIn === signIn) {
          const next = { ...signIn, token: renewed.token, expiresAt: renewed.expiresAt }
          this.#deps.keys.set(id, JSON.stringify(next))
          this.#signIn = next
        }
      }
      this.#set({ state: "attached" }, "ok")
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 401) this.#set({ state: "attached" }, "not_logged_in")
      else this.#set({ state: "starting", reason: error instanceof AgentApiError ? error.message : "无法读取保存的登录，请重新登录。" }, this.#login)
    }
  }

  #set(view: Pick<SidecarView, "state" | "reason">, login: "ok" | "not_logged_in" | "unknown"): void {
    const next: SidecarView = { ...view, remote: new URL(this.record.origin).host }
    const before = JSON.stringify([this.#view, this.#login]), token = this.#shown
    this.#view = next
    this.#login = login
    this.#shown = this.token
    if (JSON.stringify([next, login]) !== before) for (const listener of [...this.#views]) listener(next)
    if (this.#shown !== token) for (const listener of [...this.#logins]) listener()
  }
  #shown: string | null = null
}

function readSignIn(keys: BotKeyStore, id: string): SignIn | null {
  const stored = keys.get(id)
  if (stored === undefined) return null
  try {
    const value = JSON.parse(stored) as Record<string, unknown>
    return typeof value.token === "string" && TOKEN.test(value.token) && typeof value.expiresAt === "number" && typeof value.accountId === "string" ? { token: value.token, expiresAt: value.expiresAt, accountId: value.accountId } : null
  } catch { return null }
}

export class AccountService {
  readonly #deps: AccountDeps
  readonly #fetch: typeof fetch
  #engine: AccountEngine | null = null
  #running = false
  get #slot(): "account" | "visit" { return this.#deps.slot ?? "account" }

  constructor(deps: AccountDeps) {
    this.#deps = deps
    this.#fetch = deps.fetch ?? fetch
    const account = deps.store.read()[this.#slot]
    if (account !== undefined) this.#open(account)
  }

  #open(record: AccountRecord): AccountEngine {
    const engine = new AccountEngine(record, this.#deps)
    engine.sidecar.onChange(() => this.#deps.onChange())
    engine.keys.onChange(() => this.#deps.onChange())
    this.#deps.registry.add(new LocalVoxloomBot({ sidecar: engine.sidecar, keys: engine.keys, server: { id: record.id, name: record.name, host: new URL(record.origin).host },
      ...(this.#slot === "visit" ? { hidden: true as const } : {}),
      // The account server answers nobody without a sign-in, `meta` included, for which the client sends none.
      createClient: (options) => createAgentClient({ ...options, fetch: ((input, init) => this.#fetch(input as string, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string> | undefined), authorization: `Bearer ${options.token}` } })) as typeof fetch }) }))
    this.#engine = engine
    if (this.#running) engine.start()
    return engine
  }

  start(): void { this.#running = true; this.#engine?.start() }
  stop(): void { this.#running = false; this.#engine?.stop() }

  /** The engine behind the account's bot; undefined for every other bot. */
  engine(botId: string): { record: AccountRecord; sidecar: EngineProcess; keys: EngineKeys } | undefined { return this.#engine?.record.id === botId ? this.#engine : undefined }
  get current(): { record: AccountRecord; sidecar: EngineProcess; keys: EngineKeys; token: string | null } | undefined { return this.#engine ?? undefined }
  /** Where the sign-in form starts. */
  get defaultServer(): string | null { return parseAccountServer(this.#deps.defaultServer) }

  view(): AccountView | undefined {
    const engine = this.#engine
    return engine === null ? undefined : { botId: engine.record.id, origin: engine.record.origin, serverName: engine.record.name, username: engine.record.username }
  }

  /**
   * Asks for the password in the secure window. With `register`, an invitation makes a new account; a team code (`code`) is one too, and is
   * not asked for again. `after` runs once signed in; its failure is shown in that window, and the sign-in stays.
   */
  async signIn(input: { origin?: string; username: string; register?: true; code?: string; after?: () => Promise<void> }): Promise<SecureOpenOutcome> {
    const origin = input.origin === undefined ? this.defaultServer : parseAccountServer(input.origin)
    if (origin === null) throw new AgentApiError("invalid_request", "请填写服务器地址。", 0)
    if (!this.#deps.keys.available()) throw new AgentApiError("unavailable", KEY_STORAGE_UNAVAILABLE, 0)
    const server = await serverInfo(this.#fetch, origin)
    if (input.register === true && server.registration === "closed") throw new AgentApiError("invalid_request", WORDS.registration_closed!, 0)
    return this.#deps.secure.openPassword({
      id: `account-${server.serverId}`, done: "已登录。",
      summary: `${input.register === true ? "注册并登录" : "登录"}：${server.name}（${origin}），用户名 ${input.username}`,
      fields: [{ name: "password", label: input.register === true ? "设置密码（10 到 256 个字符）" : "密码" }, ...(input.register === true && input.code === undefined ? [{ name: "code", label: "邀请码" }] : [])],
      submit: async (values, active) => { await this.#finishSignIn(origin, server, { username: input.username, password: values.password!, ...(input.register === true ? { register: { code: input.code ?? values.code!.trim() } } : {}) }, active); await input.after?.() },
    })
  }

  /** Signs in with a code from a computer of the account: it says where, and as whom. */
  async signInWithCode(text: string): Promise<void> {
    const code = parseSignInCode(text)
    if (code === null) throw new AgentApiError("invalid_request", "登录码不完整或有错字。请对照已登录的电脑上显示的登录码再输入一次。", 0)
    if (!this.#deps.keys.available()) throw new AgentApiError("unavailable", KEY_STORAGE_UNAVAILABLE, 0)
    const server = await serverInfo(this.#fetch, code.origin)
    if (!server.codes) throw new AgentApiError("unavailable", NO_CODES, 0)
    await this.#finishSignIn(code.origin, server, { code: code.secret }, () => true)
  }

  /** A code that signs one more computer or phone in to this account. */
  async newCode(): Promise<Record<string, unknown>> {
    const engine = this.#engine
    if (engine?.token == null) throw new AgentApiError("unavailable", "这台电脑现在没有连上账号，不能显示登录码。", 0)
    if (!(await serverInfo(this.#fetch, engine.record.origin)).codes) throw new AgentApiError("unavailable", NO_CODES, 0)
    return await ask(this.#fetch, engine.record.origin, "/api/auth/v1/codes", { method: "POST", token: engine.token })
  }

  async #finishSignIn(origin: string, server: ServerInfo, proof: { username: string; password: string; register?: { code: string } } | { code: string }, active: () => boolean): Promise<void> {
    const { store, keys, registry, computerDir } = this.#deps
    if ((await serverInfo(this.#fetch, origin)).serverId !== server.serverId) throw new AgentApiError("invalid_request", "这个地址现在是另一台服务器，请重新登录。", 0)
    const id = computerIdOf(computerDir)
    const host = hostname().slice(0, 253) || "computer"
    const answer = await ask(this.#fetch, origin, "/api/auth/v1/devices", { method: "POST", body: {
      ...proof,
      computer: { id, name: this.#deps.name ?? computerName(host), platform: process.platform, arch: arch(), hostname: host, user: userInfo().username.slice(0, 64) || "user", home: homedir() },
    } })
    const user = answer.user as { userId?: unknown; username?: unknown } | undefined
    if (typeof answer.token !== "string" || !TOKEN.test(answer.token) || typeof answer.expiresAt !== "number" || typeof user?.userId !== "string") throw new AgentApiError("unavailable", "服务器的回答无法识别。请更新 Flybots 或服务器上的引擎。", 0)
    const undo = async (): Promise<void> => { await ask(this.#fetch, origin, "/api/auth/v1/devices/current", { method: "DELETE", token: answer.token as string }).catch(() => undefined) }
    if (!active()) { await undo(); throw new AgentApiError("invalid_request", "登录已取消。", 0) }
    if (answer.visitor === true && this.#slot === "account") { await undo(); throw new AgentApiError("invalid_request", "这是访客账号，没有自己的 Agent。请在“联系人”的 Team 页面里粘贴 team 号来使用它。", 0) }
    const record: AccountRecord = { id: `${this.#slot === "visit" ? VISIT_BOT_PREFIX : HOME_BOT_PREFIX}${server.serverId}`, serverId: server.serverId, origin, name: server.name, username: typeof user.username === "string" ? user.username.slice(0, 64) : "username" in proof ? proof.username : "", computerId: id }
    // A sign-in to another server, or as somebody else, ends the one before; the same account just gets its new sign-in.
    const before = this.#engine
    if (before !== null) {
      const same = before.record.serverId === record.serverId && readAccountId(keys, before.record.id) === user.userId
      if (same) { before.stop(); this.#deps.runs.stopBot(before.record.id); registry.remove(before.record.id); this.#engine = null } else await this.#forget(before)
    }
    try { keys.set(record.id, JSON.stringify({ token: answer.token, expiresAt: answer.expiresAt, accountId: user.userId } satisfies SignIn)) } catch (error) { await undo(); throw error }
    if (this.#slot === "visit") store.update((raw) => { raw.visit = record })
    else store.update((raw) => { if (raw.homeBotId !== record.id) { delete raw.computerAccess; delete raw.currentComputer } raw.account = record; raw.homeBotId = record.id })
    await this.#open(record).check()
    this.#deps.onChange()
  }

  /** Ends the sign-in here and on the server. The account and its Agents stay there. */
  async signOut(): Promise<void> {
    if (this.#engine === null) return
    await this.#forget(this.#engine)
    this.#deps.onChange()
  }

  /** Tells the server that this computer is not to be worked on any more. The connection has ended by then; this keeps the list right. */
  async endAccess(): Promise<void> {
    const engine = this.#engine
    if (engine?.token == null) return
    await ask(this.#fetch, engine.record.origin, "/api/auth/v1/devices/current", { method: "PATCH", token: engine.token, body: { access: false } }).catch(() => undefined)
  }

  async #forget(engine: AccountEngine): Promise<void> {
    const { store, registry, runs, keys } = this.#deps
    const { id, origin } = engine.record, token = engine.token
    engine.stop()
    this.#engine = null
    runs.stopBot(id)
    registry.remove(id)
    store.update((raw) => {
      const { quickAsk, agentIcons } = store.read()
      delete raw[this.#slot]
      if (this.#slot === "account") { delete raw.mergedAgents; delete raw.accountBackup }
      if (raw.homeBotId === id) { delete raw.homeBotId; delete raw.computerAccess; delete raw.currentComputer }
      raw.quickAsk = { selection: quickAsk.selection?.botId === id ? null : quickAsk.selection, conversations: Object.fromEntries(Object.entries(quickAsk.conversations).filter(([key]) => !key.startsWith(`${id}|`))) }
      raw.agentIcons = Object.fromEntries(Object.entries(agentIcons).filter(([key]) => !key.startsWith(`${id}|`)))
    })
    keys.remove(id)
    if (token !== null) await ask(this.#fetch, origin, "/api/auth/v1/devices/current", { method: "DELETE", token }).catch(() => undefined)
  }
}

const readAccountId = (keys: BotKeyStore, id: string): string | null => { try { return readSignIn(keys, id)?.accountId ?? null } catch { return null } }
