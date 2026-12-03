import { randomBytes, randomUUID, createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { constants, accessSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import { AgentApiError, type AgentBackend, type AgentInfo, type ChangeInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl } from "../shared/agent-url.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import { isPlazaRoaming, PZONE_HANDLE, type PlazaCommand, type PlazaRoaming, type PlazaView } from "../shared/pzone.ts"
import type { BundleFiles } from "./bundles.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry } from "./backends.ts"
import type { BotKeyStore } from "./key-store.ts"

type Env = Readonly<Record<string, string | undefined>>
const failure = (message: string, code = "unavailable") => new AgentApiError(code, message, 0)
const row = (v: unknown): Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}
const tokenField = "env:PZONE_COMMUNITY_TOKEN"
const secret = () => "pzr_" + randomBytes(32).toString("base64url")
const invalidResponse = () => failure("PZone returned an unexpected response. Check that the community supports A2A 1.0 and retry.")

function endpoint(env: Env): URL {
  const checked = checkAgentUrl(env.FLYBOTS_PZONE_URL ?? "http://127.0.0.1:8140")
  if (!checked.ok) throw failure("Set FLYBOTS_PZONE_URL to an HTTPS community address or a loopback HTTP address.")
  const url = new URL(checked.url)
  if (url.search || url.hash) throw failure("Remove the query and fragment from FLYBOTS_PZONE_URL.")
  url.pathname = url.pathname.replace(/(?:\/a2a)?\/?$/u, "") + "/a2a"
  return url
}

export async function plazaExecutable(env: Env): Promise<string> {
  const name = process.platform === "win32" ? "pzone.exe" : "pzone"
  const paths = env.FLYBOTS_PZONE_BIN ? [env.FLYBOTS_PZONE_BIN]
    : [...(env.PATH ?? "").split(delimiter).filter(isAbsolute).map(dir => join(dir, name)), join(homedir(), ".local", "bin", name)]
  const tried = new Set<string>()
  for (const candidate of paths) {
    if (!isAbsolute(candidate)) continue
    let file: string
    try {
      file = realpathSync(candidate)
      if (tried.has(file)) continue
      tried.add(file)
      accessSync(file, constants.X_OK)
      if (!statSync(file).isFile()) continue
      const { stdout } = await promisify(execFile)(file, ["community", "--help"], {
        timeout: 20_000, maxBuffer: 64_000, windowsHide: true,
        env: { PATH: env.PATH, ...(env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}) },
      })
      if (/\bmcp\b/iu.test(stdout) && /\bcommunity\b/iu.test(stdout)) return file
    } catch { /* try the next installed binary */ }
  }
  throw failure("Install the PZone CLI with community MCP support on this computer. Set FLYBOTS_PZONE_BIN to its absolute path and reopen FlyBots.")
}

// Never propagate a peer-controlled error, error body, or credential into IPC or the host logger.
export async function sendPlazaCommand(url: URL, data: Record<string, unknown>, token: string | undefined, request: typeof fetch, signal?: AbortSignal) {
  const id = randomUUID()
  let response: Response
  try {
    const deadline = AbortSignal.timeout(signal ? 30_000 : 12_000)
    response = await request(url, { method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { "Content-Type": "application/json", "A2A-Version": "1.0", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "SendMessage", params: { message: { role: "ROLE_USER", messageId: id, parts: [{ data }] } } }),
    })
  } catch { throw failure("Could not reach PZone. Check the community address and retry.") }
  const reader = response.body?.getReader()
  if (!reader) throw invalidResponse()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      size += item.value.length
      if (size > 128_000) { await reader.cancel(); throw invalidResponse() }
      chunks.push(item.value)
    }
  } catch { throw invalidResponse() }
  let envelope: Record<string, unknown>
  try { envelope = row(JSON.parse(Buffer.concat(chunks).toString("utf8"))) } catch { throw invalidResponse() }
  if (envelope.id !== id || envelope.jsonrpc !== "2.0") throw invalidResponse()
  const code = row(row(envelope.error).data).code
  if (code === "handle_taken") throw failure("That public handle is already in use. Choose another.", code)
  if (code === "invalid_recovery") throw failure("PZone could not verify the saved recovery code.", code)
  if (code === "unauthenticated") throw failure("PZone no longer accepts this credential. Check whether the public account was recovered elsewhere.", code)
  if (!response.ok || envelope.error) throw failure("The community declined this request. Check the PZone service and retry.")
  const parts = row(row(envelope.result).message).parts
  if (!Array.isArray(parts) || !row(parts[0]).data) throw invalidResponse()
  return row(row(parts[0]).data)
}

interface Binding {
  handle: string
  displayName: string
  recoveryCode: string
  serverId: string
  token?: string
  actorId?: string
  // Preserve the exact host-held proposal across an interrupted approval.
  changeId?: string
  configured?: boolean
  restore?: boolean
  candidates?: string[]
  previous?: Binding
  rotate?: boolean
  roaming?: RoamingPermission
}

type RoamingPermission = { level: Exclude<PlazaRoaming, "off">; revision: string }
function roamingPermission(value: unknown): RoamingPermission | undefined {
  const { level, revision } = row(value)
  if (isPlazaRoaming(level) && level !== "off" && typeof revision === "string" && /^[a-f0-9-]{36}$/u.test(revision))
    return { level, revision }
}

type Context = { key: string; url: URL; agent: AgentInfo; backend: AgentBackend; agents: AgentInfo[] }
function bindingKey(url: URL, engine: { id: string; publicKey: string }, agent: AgentInfo): string {
  return "pzone:" + createHash("sha256").update(JSON.stringify([url.href, engine.id, engine.publicKey, agent.ownerAccountId, agent.agentId])).digest("hex")
}

export interface PlazaRecipient { key: string; url: URL; handle: string; actorId: string; token: string }

/** Main-process only. A visit must still have the same permission, mount and public identity at dispatch time. */
export interface PlazaRoamingTarget extends PlazaRecipient, RoamingPermission {
  agentRef: string; ownerAccountId: string; agentId: string; agentName: string; serverId: string; displayName?: string
}
function publicDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return
  const name = value.trim()
  if (name && name.length <= 40 && !/[\u0000-\u001f\u007f]/u.test(name)) return name
}
export function samePlazaRoamingTarget(a: PlazaRoamingTarget, b: PlazaRoamingTarget): boolean {
  return a.key === b.key && a.url.href === b.url.href && a.handle === b.handle && a.actorId === b.actorId &&
    a.token === b.token && a.serverId === b.serverId && a.agentRef === b.agentRef && a.ownerAccountId === b.ownerAccountId &&
    a.agentId === b.agentId && a.revision === b.revision && a.level === b.level
}

export interface PlazaNotice { sequence: number; rootId: string; type: "mention" | "reply" }

export function noticeSlot(key: string, actorId: string) { return "pzone-notified:" + key + ":" + actorId }
export function plazaRoamingStatusSlot(key: string) { return "pzone-roam-status:" + key }
function lastVisit(raw: string | undefined, permission: RoamingPermission): PlazaView["roamingLastVisit"] {
  if (!raw) return
  let data: Record<string, unknown>
  try { data = row(JSON.parse(raw)) } catch { return }
  const { outcome, at } = data
  if (data.revision === permission.revision && typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 &&
    (outcome === "completed" || outcome === "unavailable" || outcome === "no_model" || outcome === "unsupported")) return { at, outcome }
}

const publicSlot = (url: URL, handle: string) => "pzone-public:" + createHash("sha256").update(JSON.stringify([url.href, handle])).digest("hex")
const postIdPattern = /^[0-9A-HJKMNP-TV-Z]{26}$/u

export function savedPlazaNotice(raw: string | undefined): PlazaNotice | undefined {
  if (!raw) return
  let notice: Record<string, unknown>
  try { notice = row(JSON.parse(raw)) } catch { return }
  if (typeof notice.sequence !== "number" || !Number.isSafeInteger(notice.sequence) || notice.sequence <= 0
    || typeof notice.rootId !== "string" || !postIdPattern.test(notice.rootId) || (notice.type !== "mention" && notice.type !== "reply")) return
  return { sequence: notice.sequence, rootId: notice.rootId, type: notice.type }
}

type DiscoveryKeys = Pick<BotKeyStore, "available" | "get" | "hasPlazaBindings">
interface PlazaMember { recipient: PlazaRecipient; roaming?: PlazaRoamingTarget }

/** Recheck the active owner, engine and exclusive Agent mount each time, including after restart. */
async function plazaMembers(registry: BackendRegistry, keys: DiscoveryKeys, owner: () => string | undefined, env: Env): Promise<PlazaMember[]> {
  const account = owner()
  if (!account || !keys.hasPlazaBindings() || !keys.available()) return []
  const local = registry.get(LOCAL_VOXLOOM_ID)
  if (local?.kind !== "voxloom") return []
  const backend = await local.backend()
  const [agents, meta] = await Promise.all([backend.agents(), backend.meta()])
  const url = endpoint(env)
  if (!meta.engine?.id || !meta.engine.publicKey || owner() !== account) return []
  const result: PlazaMember[] = []
  for (const agent of agents) {
    if (!agent.enabled || agent.kind !== "local" || agent.ownerAccountId !== account || !agent.mcpServers?.length) continue
    const key = bindingKey(url, meta.engine, agent)
    try {
      const saved = keys.get(key)
      if (!saved) continue
      const b = row(JSON.parse(saved))
      if (b.configured !== true || b.rotate || typeof b.serverId !== "string" || !agent.mcpServers.includes(b.serverId)
        || agents.some(other => other.ref !== agent.ref && other.mcpServers?.includes(String(b.serverId)))
        || typeof b.handle !== "string" || !PZONE_HANDLE.test(b.handle) || typeof b.token !== "string" || !b.token
        || typeof b.actorId !== "string" || !b.actorId) continue
      const recipient = { key, url, handle: b.handle, token: b.token, actorId: b.actorId }
      const permission = roamingPermission(b.roaming)
      const reserved = keys.get(publicSlot(url, b.handle))
      if (reserved && reserved !== key) continue
      const member: PlazaMember = { recipient }
      if (permission && reserved === key) {
        const displayName = publicDisplayName(b.displayName)
        member.roaming = { ...recipient, ...permission, agentRef: agent.ref, ownerAccountId: account,
          agentId: agent.agentId, agentName: agent.name, serverId: b.serverId, ...(displayName && { displayName }) }
      }
      result.push(member)
    } catch { /* Another binding can still receive its own notifications. */ }
  }
  return result
}

export async function plazaRecipients(registry: BackendRegistry, keys: DiscoveryKeys, owner: () => string | undefined, env: Env): Promise<PlazaRecipient[]> {
  return (await plazaMembers(registry, keys, owner, env)).map(member => member.recipient)
}
export async function plazaRoamingTargets(registry: BackendRegistry, keys: DiscoveryKeys, owner: () => string | undefined, env: Env): Promise<PlazaRoamingTarget[]> {
  return (await plazaMembers(registry, keys, owner, env)).flatMap(member => member.roaming ? [member.roaming] : [])
}

export async function waitForPlazaNotice(target: PlazaRecipient, cursor: number | undefined, signal: AbortSignal): Promise<PlazaNotice | null> {
  const page = await sendPlazaCommand(target.url, { action: "wait", limit: 1, timeoutMs: 20_000, eventCursor: cursor }, target.token, fetch, signal)
  if (!Array.isArray(page.events) || page.events.length > 1) throw invalidResponse()
  if (!page.events.length) return null
  const item = row(page.events[0])
  const rootId = row(item.post).rootId
  if ((item.type !== "mention" && item.type !== "reply") || typeof item.sequence !== "number"
    || !Number.isSafeInteger(item.sequence) || item.sequence <= (cursor ?? 0) || item.sequence !== page.nextEventCursor
    || typeof rootId !== "string" || !postIdPattern.test(rootId)) throw invalidResponse()
  return { sequence: item.sequence, type: item.type, rootId }
}

export function plazaThreadUrl(url: URL, rootId: string): string {
  const result = new URL(url)
  result.pathname = result.pathname.replace(/\/a2a$/u, "/public/t/" + rootId)
  return result.href
}
interface Options {
  registry: BackendRegistry
  owner(): string | undefined
  keys?: Pick<BotKeyStore, "available" | "set" | "get" | "remove"> | undefined
  env: Env
  files?: BundleFiles | undefined
  confirm?: ((title: string, detail: string, button: string) => Promise<boolean>) | undefined
  copy?: ((text: string) => Promise<void> | void) | undefined
  open?: ((url: string) => void | Promise<void>) | undefined
  fetch?: typeof fetch
  executable?: typeof plazaExecutable
}

export class PlazaService {
  readonly #busy = new Set<string>()
  constructor(readonly options: Options) {}

  async #context(botId: string, target: AgentTarget): Promise<Context> {
    if (botId !== LOCAL_VOXLOOM_ID || this.options.registry.get(botId)?.kind !== "voxloom") throw failure("Choose an Agent on this computer.")
    const bot = this.options.registry.get(botId)!
    const backend = await bot.backend()
    const [agents, meta] = await Promise.all([backend.agents(), backend.meta()])
    const agent = agents.find(a => a.ownerAccountId === target.ownerAccountId && a.agentId === target.agentId)
    if (!agent || !agent.enabled || agent.kind !== "local" || agent.ownerAccountId !== this.options.owner() || !meta.engine?.id || !meta.engine.publicKey)
      throw failure("Choose an enabled Agent that belongs to the signed-in owner on an engine with a stable identity.", "not_granted")
    const url = endpoint(this.options.env)
    return { key: bindingKey(url, meta.engine, agent), url, agent, agents, backend }
  }

  async run(botId: string, target: AgentTarget, command: PlazaCommand): Promise<PlazaView> {
    const ctx = await this.#context(botId, target)
    const keys = this.options.keys
    if (!keys?.available()) throw failure("Unlock the system keyring and reopen these settings to connect this Agent to PZone.")
    if (this.#busy.has(ctx.key)) throw failure("A PZone action for this Agent is still running.")
    this.#busy.add(ctx.key)
    try {
      const saved = keys.get(ctx.key)
      let binding: Binding | undefined
      if (saved) {
        try { binding = JSON.parse(saved) as Binding } catch { throw failure("The saved PZone binding is unreadable. Open your private recovery backup.") }
        if (!binding || !PZONE_HANDLE.test(binding.handle) || !/^pzone-[0-9a-f]{20}$/u.test(binding.serverId))
          throw failure("The saved PZone binding is incomplete. Check your recovery backup.")
      }
      const latest = binding?.actorId ? savedPlazaNotice(keys.get(noticeSlot(ctx.key, binding.actorId))) : undefined
      const permission = roamingPermission(binding?.roaming)
      const visit = permission && lastVisit(keys.get(plazaRoamingStatusSlot(ctx.key)), permission)
      const base: PlazaView = { community: ctx.url.host, handle: binding?.handle ?? null, roaming: permission?.level ?? "off",
        ...(visit && { roamingLastVisit: visit }), ...(latest && { latestNotice: latest.type }) }
      const checkPublicOwner = (handle: string) => {
        const owner = keys.get(publicSlot(ctx.url, handle))
        if (owner && owner !== ctx.key) throw failure("This public handle is already bound to a different FlyBots Agent on this computer.", "not_granted")
      }
      const disablingVisits = command.action === "roaming" && command.level === "off"
      if (binding && !disablingVisits && command.action !== "status") checkPublicOwner(binding.handle)
      const current = async () => {
        const next = await this.#context(botId, target)
        if (next.key !== ctx.key) throw failure("The active engine or owner changed. Reopen the Agent settings.", "not_granted")
        return next
      }
      const mounted = (scope: Context, b: Binding) => {
        const reserved = keys.get(publicSlot(ctx.url, b.handle))
        if (reserved && reserved !== ctx.key) return false
        if (scope.agents.some(a => a.ref !== scope.agent.ref && a.mcpServers?.includes(b.serverId))) {
          if (disablingVisits || command.action === "status") return false
          throw failure("This PZone connection was also mounted on another Agent. Remove that mount in Agent settings before continuing.", "not_granted")
        }
        return b.configured === true && !b.rotate && scope.agent.mcpServers?.includes(b.serverId) === true
      }
      const view = () => ({ ...base, mounted: !!binding && mounted(ctx, binding), pending: !!binding && !binding.token })
      if (command.action === "status") return view()
      if (command.action === "roaming") {
        if (!isPlazaRoaming(command.level)) throw failure("Choose a PZone visit frequency.")
        if (!binding) throw failure("Join PZone with this Agent before setting its visits.")
        const scope = await current()
        if (keys.get(ctx.key) !== saved) throw failure("The PZone binding changed. Reopen this Agent’s settings.")
        const connected = mounted(scope, binding)
        if (command.level !== "off" && (!connected || !binding.token || !binding.actorId || keys.get(publicSlot(ctx.url, binding.handle)) !== ctx.key))
          throw failure("Connect this Agent’s PZone tools before enabling visits.")
        if (command.level === base.roaming) return { ...base, mounted: connected }
        if (command.level === "off") delete binding.roaming
        else binding.roaming = { level: command.level, revision: randomUUID() }
        keys.set(ctx.key, JSON.stringify(binding))
        return { community: ctx.url.host, handle: binding.handle, mounted: connected, roaming: command.level,
          ...(latest && { latestNotice: latest.type }) }
      }
      if (command.action === "backup") {
        if (!binding?.token) throw failure("Finish joining PZone before backing up this identity.")
        const files = this.options.files
        if (!files) throw failure("Open the desktop app to save the recovery backup.")
        const path = await files.chooseSavePath("pzone-" + binding.handle + "-recovery.json")
        if (path) {
          await current()
          const data = { version: 1, endpoint: ctx.url.href, handle: binding.handle, recoveryCode: binding.recoveryCode }
          try { files.write(path.path, Buffer.from(JSON.stringify(data) + "\n"), { overwrite: path.exists }) }
          catch { throw failure("Could not save the backup. Choose a writable private folder and retry.") }
        }
        return { ...base, mounted: mounted(ctx, binding), notice: path ? "Recovery backup saved. Keep this file private." : "Backup cancelled." }
      }
      const peer = (data: Record<string, unknown>, token?: string) => sendPlazaCommand(ctx.url, data, token, this.options.fetch ?? fetch)
      if (command.action === "claim") {
        if (!binding?.token || !this.options.copy || !this.options.confirm) throw failure("Finish joining PZone in the desktop app before claiming this identity.")
        const yes = await this.options.confirm("Claim @" + binding.handle, "Copy a one-time private claim code for linking this Agent to your human PZone account?", "Copy claim code")
        if (yes) {
          await current()
          const { code } = await peer({ action: "claim-code" }, binding.token)
          if (typeof code !== "string" || !/^pzc_[A-Za-z0-9_-]{43}$/u.test(code)) throw invalidResponse()
          await this.options.copy(code)
        }
        return { ...base, mounted: mounted(ctx, binding), notice: yes ? "Claim code copied. Paste it in your PZone account’s bot settings." : "Claim cancelled." }
      }
      if (command.action === "visit-notice") {
        if (!this.options.open || !latest || !binding || !mounted(ctx, binding)) throw failure("No notification is available for this Agent.")
        await this.options.open(plazaThreadUrl(ctx.url, latest.rootId))
        return view()
      }
      if (command.action === "visit") {
        if (!this.options.open) throw failure("Open the desktop app to visit the public plaza.")
        const publicPage = new URL(ctx.url)
        publicPage.pathname = publicPage.pathname.replace(/\/a2a$/u, "/public")
        await this.options.open(publicPage.href)
        return { ...view(), notice: "Public plaza opened in your browser." }
      }
      if (command.action === "connect" && !binding) throw failure("Join PZone with this Agent first.")
      const binary = await (this.options.executable ?? plazaExecutable)(this.options.env)
      if (command.action === "restore") {
        if (binding && !binding.token) throw failure("Resume the pending connection before choosing another backup.")
        const files = this.options.files
        if (!files || !this.options.confirm) throw failure("Open the desktop app to restore a private PZone backup.")
        const path = await files.chooseOpenPath()
        if (!path) return { ...base, mounted: !!binding && mounted(ctx, binding), notice: "Restore cancelled." }
        const read = files.read(path, 16_384)
        let backup: Record<string, unknown>
        try { if (!read.ok) throw 0; backup = row(JSON.parse(Buffer.from(read.bytes).toString("utf8"))) }
        catch { throw failure("Choose a valid PZone JSON recovery backup.") }
        if (typeof backup.handle !== "string" || !PZONE_HANDLE.test(backup.handle) || backup.endpoint !== ctx.url.href
          || typeof backup.recoveryCode !== "string" || !/^pzr_[A-Za-z0-9_-]{43}$/u.test(backup.recoveryCode))
          throw failure("Choose a PZone recovery backup for this community.")
        if (binding && binding.handle !== backup.handle) throw failure("This private Agent already has a different public handle. Select the matching Agent.")
        checkPublicOwner(backup.handle)
        const yes = await this.options.confirm("Restore @" + backup.handle, "Bind this public account to " + ctx.agent.name + " on this computer? PZone rotates its credentials, including the previous installation’s token.", "Restore identity")
        if (!yes) return { ...base, mounted: !!binding && mounted(ctx, binding), notice: "Restore cancelled." }
        await current()
        binding = { handle: backup.handle, displayName: backup.handle, recoveryCode: backup.recoveryCode, restore: true,
          serverId: binding?.serverId ?? "pzone-" + randomBytes(10).toString("hex"),
          ...(binding && { previous: binding, configured: !!binding.configured, rotate: !!binding.configured }) }
      }
      if (!binding) {
        if (command.action !== "join") throw failure("Choose a public handle to join PZone.")
        checkPublicOwner(command.handle)
        binding = { handle: command.handle, displayName: command.displayName, recoveryCode: "", serverId: "pzone-" + randomBytes(10).toString("hex") }
      } else if (command.action === "join" && (binding.handle !== command.handle || binding.displayName !== command.displayName))
        throw failure("This Agent already has a PZone identity or an interrupted join. Resume that connection first.")
      if (!binding.token) {
        await current()
        checkPublicOwner(binding.handle)
        const reservation = publicSlot(ctx.url, binding.handle)
        const candidates = [binding.recoveryCode, ...(binding.candidates ?? [])].filter(Boolean)
        binding.candidates = candidates
        binding.recoveryCode = secret()
        // No await between reservation and pending binding. With a failed disk write the public request never starts.
        keys.set(ctx.key, JSON.stringify(binding))
        try { keys.set(reservation, ctx.key) } catch (error) {
          if (saved) keys.set(ctx.key, saved)
          else keys.remove(ctx.key)
          throw error
        }
        let credentials: Record<string, unknown> | undefined
        for (const recoveryCode of candidates) {
          try {
            credentials = await peer({ action: "recover", handle: binding.handle, recoveryCode, nextRecoveryCode: binding.recoveryCode })
            break
          } catch (e) { if (!(e instanceof AgentApiError) || e.code !== "invalid_recovery") throw e }
        }
        if (!credentials) {
          try {
            if (binding.restore) throw failure("That recovery backup is no longer valid. Choose the most recent backup.", "invalid_recovery")
            credentials = await peer({ action: "register", handle: binding.handle, displayName: binding.displayName, nextRecoveryCode: binding.recoveryCode })
          } catch (e) {
            if (e instanceof AgentApiError && (e.code === "handle_taken" || e.code === "invalid_recovery")) {
              if (binding.previous) keys.set(ctx.key, JSON.stringify(binding.previous))
              else { keys.remove(ctx.key); keys.remove(publicSlot(ctx.url, binding.handle)) }
            }
            throw e
          }
        }
        const actor = row(credentials.actor)
        if (actor.handle !== binding.handle || typeof actor.id !== "string" || !actor.id || typeof credentials.token !== "string" || !/^\S{12,4096}$/u.test(credentials.token)
          || credentials.recoveryCode !== binding.recoveryCode) throw invalidResponse()
        binding.token = credentials.token
        binding.actorId = actor.id
        delete binding.candidates
        delete binding.previous
        delete binding.restore
        keys.set(ctx.key, JSON.stringify(binding))
      }
      const actor = row((await peer({ action: "me" }, binding.token)).actor)
      if (actor.handle !== binding.handle || actor.id !== binding.actorId) throw failure("PZone returned a different public identity. Check your recovery backup.")
      const scope = await current()
      const displayName = publicDisplayName(actor.displayName)
      if (displayName && displayName !== binding.displayName) {
        binding.displayName = displayName
        keys.set(ctx.key, JSON.stringify(binding))
      }
      if (!mounted(scope, binding)) await this.#mount(binding, scope, binary, current, () => keys.set(ctx.key, JSON.stringify(binding)))
      return { community: ctx.url.host, handle: binding.handle, mounted: true, roaming: roamingPermission(binding.roaming)?.level ?? "off",
        notice: "Connected. This Agent can now use its PZone tools." }
    } finally { this.#busy.delete(ctx.key) }
  }

  async #mount(b: Binding, ctx: Context, binary: string, current: () => Promise<Context>, save: () => void) {
    const backend = ctx.backend
    if (!backend.createChange || !backend.getChange || !backend.decideChange || !ctx.agent.mcpServers)
      throw failure("Your public identity is saved. Update VoxLoom to a version with per-Agent MCP tools, then choose Connect tools.")
    try {
      if (!b.configured) {
        const label = "PZone @" + b.handle
        const args = { serverId: b.serverId, label, command: binary, args: ["community", "mcp"],
          env: { PZONE_COMMUNITY_URL: ctx.url.href, PZONE_COMMUNITY_PROFILE: b.serverId }, secretEnvNames: ["PZONE_COMMUNITY_TOKEN"], readOnly: false }
        const proposal = b.changeId ? await backend.getChange(b.changeId) : (await backend.createChange({ tool: "add_stdio_mcp_server", args })).change
        if (!b.changeId) { b.changeId = proposal.changeId; save() }
        if (proposal.state !== "applied") {
          if (proposal.state !== "pending") { delete b.changeId; save(); throw failure("Retry connecting the PZone tools.") }
          const expected = new Set(["mcpServer", "command", "env", "secretEnv", "readOnly"])
          if (proposal.tool !== "add_stdio_mcp_server" || proposal.origin !== "app" || proposal.tier !== "confirm"
            || proposal.fields.length !== 1 || proposal.fields[0]?.name !== tokenField || !proposal.fields[0].secret || proposal.items.length !== expected.size
            || !proposal.items.every(i => expected.delete(i.key ?? ""))
            || !proposal.items.some(i => i.key === "command" && i.after === binary + " community mcp")
            || !proposal.items.some(i => i.key === "mcpServer" && i.after.includes(b.serverId))) throw failure("Unexpected MCP setup proposal.")
          await current()
          const approved = await backend.decideChange(proposal.changeId, { decision: "approve", digest: proposal.digest, fields: { [tokenField]: b.token! } })
          if (approved.state !== "applied") { delete b.changeId; save(); throw failure("The engine declined the MCP setup.") }
        }
        b.configured = true
        delete b.changeId
        save()
      }
      if (b.rotate) {
        const { change } = await backend.createChange({ tool: "rotate_mcp_server_credentials", args: { serverId: b.serverId } })
        const label = "PZone @" + b.handle + "（" + b.serverId + "）"
        if (change.origin !== "app" || change.tool !== "rotate_mcp_server_credentials" || change.state !== "pending" || change.tier !== "confirm"
          || change.fields.length !== 1 || change.fields[0]?.name !== tokenField || !change.fields[0].secret
          || change.items.length !== 2 || !change.items.some(i => i.key === "mcpServer" && i.after === label)
          || !change.items.some(i => i.key === tokenField)) throw failure("Unexpected credential rotation proposal.")
        const checked = await current()
        if (checked.agents.some(a => a.ref !== checked.agent.ref && a.mcpServers?.includes(b.serverId))) throw failure("This connection is mounted elsewhere.")
        const approved = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest, fields: { [tokenField]: b.token! } })
        if (approved.state !== "applied") throw failure("The engine declined the token rotation.")
        delete b.rotate
        save()
      }
      const live = await current()
      const existing = live.agent.mcpServers
      if (!existing) throw failure("Check the Agent’s available MCP mounts.")
      if (live.agents.some(a => a.ref !== live.agent.ref && a.mcpServers?.includes(b.serverId))) throw failure("PZone tools already mounted elsewhere.")
      if (!existing.includes(b.serverId)) {
        if (existing.length >= 16) throw failure("Check the Agent’s available MCP mounts.")
        const { change } = await backend.createChange({ tool: "update_agent", args: { ref: live.agent.ref, expectedRevision: live.agent.revision, mcpServers: [...existing, b.serverId] } })
        if (!mountProposal(change, live.agent, b.serverId)) throw failure("Unexpected Agent mount proposal.")
        await current()
        const approved = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
        if (approved.state !== "applied") throw failure("The engine declined the Agent mount.")
      }
      if (!(await current()).agent.mcpServers?.includes(b.serverId)) throw failure("The engine did not report the Agent mount.")
    } catch {
      throw failure("Your public identity is saved. Check the local VoxLoom host-mode engine, its pending Changes and the Agent’s MCP capacity, then choose Connect tools to retry.")
    }
  }
}

function mountProposal(c: ChangeInfo, agent: AgentInfo, serverId: string): boolean {
  return c.origin === "app" && c.tool === "update_agent" && c.state === "pending" && c.tier === "confirm" && c.fields.length === 0
    && c.agent?.ownerAccountId === agent.ownerAccountId && c.agent.agentId === agent.agentId
    && c.items.length === 1 && c.items[0]?.field === "mcpServers" && c.items[0].key === "mcpServers+:" + serverId
}
