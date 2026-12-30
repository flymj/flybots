import { acceptPmClipboard } from "./pm-chat.ts"
// Main-process A2A export handles (.a2a.json save / clipboard copy) and symmetric A2A import preview/confirm handles.
// Keys and file paths never leave this process: the renderer only receives short-lived opaque handles and sanitized metadata.
import { peerReceiptMatches, sshPeerDescription, type SshPeerReceipt } from "./ssh-agent-cards.ts"
import { randomBytes } from "node:crypto"
import { isIPv4, isIPv6 } from "node:net"
import { basename } from "node:path"
import { create as createQr } from "qrcode"
import {
  AgentApiError,
  supportsA2aImport,
  supportsA2aInboundPolicy,
  supportsA2aInbox,
  supportsA2aInvites,
  supportsChangeFields,
  supportsChanges,
  type AgentBackend,
  type A2aInvite,
  type A2aPreviewInput,
  type ChangeInfo,
} from "../../vendor/voxloom-agent-client/src/index.ts"
import { checkAgentUrl, parseAbsoluteUrl } from "../shared/agent-url.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type {
  AgentView,
  A2aImportConfirmOutcome,
  A2aImportPreviewOutcome,
  A2aImportPreviewView,
  A2aImportSkillView,
  A2aImportSourcePayload,
  A2aInboundPolicyOutcome,
  A2aInboundPolicyPatchView,
  A2aInboundPolicyView,
  A2aInboxExchangeView,
  A2aInboxListOutcome,
  A2aInvitePatchView,
  A2aInvitesOutcome,
  A2aInviteView,
  A2aMigrateOutcome,
  A2aPublishOutcome,
  A2aShareFrame,
  A2aShareQrPixels,
  A2aShareSaveOutcome,
} from "../shared/model.ts"
import type { BotsService } from "./a2a-bots.ts"
import { isA2aIPv4, movableA2aUrl } from "./a2a-dial.ts"
import { readA2aCard, readConnection, wrongCardTypeError, type A2aLookup } from "./a2a-connection.ts"
import { a2aLanName, onLink, primaryLan } from "./a2a-lan.ts"
import type { BackendRegistry } from "./backends.ts"
import { noBundleFiles, type BundleFiles } from "./bundles.ts"
import type { ClipboardLike, DesktopHooks } from "./desktop.ts"
import { KeyStoreError } from "./key-store.ts"
import { toA2aInboundPolicyView, toA2aInboxExchangeView, toA2aInboxSummaryView, toA2aInviteView, toAgentView } from "./project.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SettingsStore } from "./settings.ts"
import { systemClock, type Clock, type SidecarManager } from "./sidecar.ts"
import type { KeyHolder } from "./voxloom-key.ts"

export const A2A_FILE_EXTENSION = ".a2a.json"
export const A2A_FILE_MAX_BYTES = 64 * 1024
export const A2A_HANDLE_TTL_MS = 10 * 60 * 1000
const MAX_PENDING = 8

export const IMPORT_A2A_TOOL = "import_a2a_agent"
export const IMPORT_A2A_WITH_KEY_TOOL = "import_a2a_agent_with_key"
export const REFRESH_A2A_TOOL = "refresh_a2a_agent"
const UPDATE_AGENT_TOOL = "update_agent"
const DELETE_AGENT_TOOL = "delete_agent"

const IMPORT_ALLOWED_ITEM_KEYS: ReadonlySet<string> = new Set(["agent", "cardUrl", "tlsPin", "allowPrivate", "bearerToken"])
const DELETE_ALLOWED_ITEM_KEYS: ReadonlySet<string> = new Set(["agent"])
const NEEDS_NEWER_A2A_IMPORT = "Importing first-class A2A Agents needs a newer VoxLoom (voxloom update)."
const NEEDS_NEWER_A2A_INVITES = "Managing A2A invites needs a newer VoxLoom (voxloom update)."
const NEEDS_NEWER_A2A_INBOX = "Inspecting inbound A2A activity needs a newer VoxLoom (voxloom update)."
const NEEDS_NEWER_A2A_INBOUND_POLICY = "Configuring inbound A2A routing policy needs a newer VoxLoom (voxloom update)."

export type A2aFiles = BundleFiles

export const noA2aFiles: A2aFiles = noBundleFiles

export function suggestedA2aFilename(agentName: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  let name = basename((agentName ?? "").replace(/\\/gu, "/")).replace(/[\u0000-\u001f\u007f<>:"|?*]/gu, "_").trim().replace(/^\.+/u, "")
  if (name === "") name = "agent"
  if (name.toLowerCase().endsWith(A2A_FILE_EXTENSION)) return name.slice(-120)
  if (name.toLowerCase().endsWith(".json")) name = name.slice(0, -5) || "agent"
  return `${name.slice(0, 100)}${A2A_FILE_EXTENSION}`
}

export function formatPinFingerprint(pin: string): string {
  const clean = pin.trim().toLowerCase()
  const prefix = clean.slice(0, 16)
  return prefix.match(/.{1,4}/gu)?.join(":") ?? prefix
}

const QR_QUIET_MODULES = 4
const QR_PIXELS_PER_MODULE = 4

/**
 * Encode the exact connection bytes `copyShare` writes as black-on-white RGBA pixels with a quiet zone,
 * entirely in the main process: the renderer paints these pixels but never holds the key, pin or
 * connection string. Null when there is nothing to encode or the payload does not fit a QR.
 */
export function shareQrPixels(payload: string): A2aShareQrPixels | null {
  if (payload.trim() === "") return null
  let modules: { size: number; data: Uint8Array }
  try {
    modules = createQr(payload, { errorCorrectionLevel: "M" }).modules
  } catch {
    return null
  }
  const size = (modules.size + QR_QUIET_MODULES * 2) * QR_PIXELS_PER_MODULE
  const data = new Uint8ClampedArray(size * size * 4).fill(255)
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (modules.data[row * modules.size + col] !== 1) continue
      for (let dy = 0; dy < QR_PIXELS_PER_MODULE; dy += 1) {
        const start = (((row + QR_QUIET_MODULES) * QR_PIXELS_PER_MODULE + dy) * size + (col + QR_QUIET_MODULES) * QR_PIXELS_PER_MODULE) * 4
        for (let dx = 0; dx < QR_PIXELS_PER_MODULE; dx += 1) {
          const at = start + dx * 4
          data[at] = 0
          data[at + 1] = 0
          data[at + 2] = 0
        }
      }
    }
  }
  return { size, data }
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = parts as [number, number, number, number]
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === "::1" || lower === "::") return true
  if (/^(?:fc|fd)/u.test(lower) || /^fe[89ab][0-9a-f]?:/u.test(lower)) return true
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/u)
  if (mapped?.[1] !== undefined) return isPrivateIpv4(mapped[1])
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u)
  if (hexMapped !== null) {
    const hi = Number.parseInt(hexMapped[1]!, 16)
    const lo = Number.parseInt(hexMapped[2]!, 16)
    return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
  }
  return false
}

export function isPrivateNetworkUrl(rawUrl: string): boolean {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { return false }
  const host = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase()
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) {
    if (!isIPv4(host) && !isIPv6(host)) return true
  }
  if (isIPv4(host)) return isPrivateIpv4(host)
  if (isIPv6(host)) return isPrivateIpv6(host)
  return false
}

export interface A2aTransferOptions {
  registry: BackendRegistry
  sidecar: SidecarManager
  keys: KeyHolder
  bots: BotsService
  clipboard: ClipboardLike
  importPmInvitation?: (text: string) => Promise<import("../../vendor/pm-link/contracts.ts").Snapshot>
  secure?: SecureInput
  store?: SettingsStore
  lookup?: A2aLookup
  files?: A2aFiles
  getSharing?: () => DesktopHooks["a2aSharing"]
  clock?: Clock
  ttlMs?: number
  newHandle?: () => string
}

interface PendingShare {
  tokenId: string | undefined
  agentName: string
  address?: URL
  key: string
  pin: string
  automatic: boolean
  p2pCard?: string
  validUntil: number
  current?: { origin: string | null; serialized: string | null; frame: A2aShareFrame }
  expiry: unknown
}

type Sharing = NonNullable<DesktopHooks["a2aSharing"]>

/** Only the interface's IPv4 address may move. Never take a scheme, port, path or credentials from discovery. */
function advertisedOrigin(sharing: Sharing, address: URL): string | null {
  if (!sharing.liveOrigin) return address.origin
  try {
    const raw = sharing.liveOrigin()
    if (raw === null) return null
    const url = new URL(raw)
    if (url.protocol !== "https:" || url.origin !== raw || url.port !== address.port || !isA2aIPv4(url.hostname)) return null
    return url.origin
  } catch {
    return null
  }
}

interface PendingImport {
  handle: string
  botId: string
  backendMode: "first_class" | "legacy_bot"
  cardUrl: string
  auth: "none" | "bearer"
  description: string
  skillNames: string[]
  key?: string
  pin?: string
  peerPublicKey?: string
  relayUrl?: string
  relayCertPin?: string
  p2p?: boolean
  isPrivateAddress: boolean
  requiresSecureKey: boolean
  expiry: unknown
}

const SHARE_GONE = "This A2A connection dialog has expired or closed. Share the Agent again."
const IMPORT_GONE = "This A2A import preview has expired or closed. Choose the source again."

function sanitizeSkills(raw: unknown): A2aImportSkillView[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 64).flatMap((item): A2aImportSkillView[] => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return []
    const s = item as Record<string, unknown>
    const id = typeof s.id === "string" ? s.id.trim().slice(0, 128) : ""
    const name = typeof s.name === "string" && s.name.trim() !== "" ? s.name.trim().slice(0, 128) : id
    if (name === "") return []
    const description = typeof s.description === "string" ? s.description.slice(0, 300) : ""
    return [{ id: id || name, name, description }]
  })
}

function skillNamesFrom(skills: readonly A2aImportSkillView[]): string[] {
  const out: string[] = []
  for (const skill of skills) {
    const label = (skill.name || skill.id).trim().slice(0, 200)
    if (label !== "" && !out.includes(label)) out.push(label)
  }
  return out.slice(0, 64)
}

async function resolveConfirmedChange(
  backend: AgentBackend,
  change: ChangeInfo,
  expectedTool: string,
  allowedItemKeys: ReadonlySet<string>,
  fields?: Record<string, string>,
): Promise<ChangeInfo> {
  if (change.tool !== expectedTool) {
    if (change.state === "pending") await backend.decideChange?.(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
    throw new AgentApiError("proposal_changed", "VoxLoom proposed a different operation than requested, so nothing was applied.", 0)
  }
  if (change.state === "applied") {
    if (fields !== undefined) throw new AgentApiError("proposal_changed", "VoxLoom applied a Change without waiting for its required key.", 0)
    return change
  }
  if (change.state !== "pending") {
    throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom could not apply this Change (state: ${change.state}).`, 0)
  }
  const hasUnexpectedItem = change.items.some((item) => !allowedItemKeys.has(item.key))
  const expectedFields = fields !== undefined
  const fieldsOk = expectedFields
    ? Array.isArray(change.fields) && change.fields.length === 1 && change.fields[0]?.name === "bearerToken" && change.fields[0].secret === true
    : !Array.isArray(change.fields) || change.fields.length === 0
  if (hasUnexpectedItem || !fieldsOk || backend.decideChange === undefined) {
    await backend.decideChange?.(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
    throw new AgentApiError("proposal_changed", "VoxLoom's proposal did not match what you confirmed, so nothing was applied.", 0)
  }
  const decided = await backend.decideChange(change.changeId, {
    decision: "approve",
    digest: change.digest,
    ...(fields === undefined ? {} : { fields }),
  })
  if (decided.state !== "applied") {
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not complete this Change (state: ${decided.state}).${why}`, 0)
  }
  return decided
}

export class A2aTransferService {
  readonly #deps: A2aTransferOptions
  readonly #files: A2aFiles
  readonly #clock: Clock
  readonly #ttl: number
  readonly #newHandle: () => string
  readonly #shares = new Map<string, PendingShare>()
  readonly #imports = new Map<string, PendingImport>()

  constructor(options: A2aTransferOptions) {
    this.#deps = options
    this.#files = options.files ?? noA2aFiles
    this.#clock = options.clock ?? systemClock
    this.#ttl = options.ttlMs ?? A2A_HANDLE_TTL_MS
    this.#newHandle = options.newHandle ?? (() => randomBytes(16).toString("hex"))
  }

  get shareHandles(): number { return this.#shares.size }
  get importHandles(): number { return this.#imports.size }

  #matchingSharing(origin: string, pin: string, automatic: boolean): Sharing | undefined {
    const sharing = this.#deps.getSharing?.()
    return sharing && sharing.origin === origin && sharing.pin === pin && (sharing.liveOrigin !== undefined) === automatic &&
      this.#deps.sidecar.view.state !== "attached" ? sharing : undefined
  }

  async startShare(ref: AgentTarget & { rotate?: boolean }): Promise<A2aPublishOutcome> {
    if (this.#deps.sidecar.view.state === "attached" || !this.#deps.sidecar.hasChild) {
      throw new AgentApiError("unavailable", "Only Flybots' own VoxLoom can publish an A2A Agent. Stop any external VoxLoom and restart Flybots.", 0)
    }
    const sharing = this.#deps.getSharing?.()
    return await this.#deps.registry.call("voxloom", async (backend) => {
      const meta = await backend.meta()
      if (backend.createA2aInvite === undefined || meta.capabilities.a2aSharing !== true) {
        throw new AgentApiError("unavailable", "This VoxLoom does not support Agent sharing. Use the bundled VoxLoom and restart Flybots.", 0)
      }
      const agent = (await backend.agents()).find((row) => row.ownerAccountId === ref.ownerAccountId && row.agentId === ref.agentId)
      if (agent === undefined || agent.ownerAccountId !== this.#deps.keys.current()?.account.accountId || agent.kind !== "local" || !agent.enabled) {
        throw new AgentApiError("not_granted", "Only your own enabled local Agent can be shared.", 0)
      }
      const hasRelay = meta.engine?.relay?.configured === true
      if (!hasRelay && sharing === undefined) {
        throw new AgentApiError("unavailable", "请等待本机中转就绪，或在「网络设置」里配置中转服务器后再试。", 0)
      }
      if (!hasRelay && sharing !== undefined) {
        const automatic = sharing.liveOrigin !== undefined
        if (!await sharing.confirm(agent.name)) return { status: "cancelled" }
        const current = this.#matchingSharing(sharing.origin, sharing.pin, automatic)
        if (!current || !this.#deps.sidecar.hasChild || this.#deps.sidecar.view.state !== "running" ||
            this.#deps.keys.current()?.account.accountId !== ref.ownerAccountId) {
          throw new AgentApiError("unavailable", "A2A sharing changed during confirmation. Wait for the local VoxLoom to start and share this Agent again.", 0)
        }
        current.onIssuing?.()
      }
      const invite = await backend.createA2aInvite(ref, agent.revision, {
        reusable: true,
        ...(ref.rotate === true ? { rotate: true } : {}),
      })
      const agentName = agent.name.slice(0, 80)
      if (typeof invite.card === "string" && invite.card.startsWith("vxa1_")) {
        const handle = this.#newHandle()
        this.#trimOldest(this.#shares, (item) => this.#clock.clearTimeout(item.expiry))
        const now = this.#clock.now()
        const validUntil = Math.min(now + this.#ttl, invite.expiresAt)
        const expiry = this.#clock.setTimeout(() => this.cancelShare(handle), validUntil - now)
        const qrPixels = shareQrPixels(invite.card)
        const frame: A2aShareFrame = { revision: 1, online: true, ...(qrPixels === null ? {} : { qrPixels }) }
        this.#shares.set(handle, { tokenId: invite.tokenId, agentName, key: invite.key, pin: "", automatic: false, p2pCard: invite.card, validUntil, expiry, current: { origin: "p2p", serialized: invite.card, frame } })
        return {
          status: "ready",
          handle,
          ...(invite.tokenId === undefined ? {} : { tokenId: invite.tokenId }),
          agentName,
          automatic: false,
          p2p: true,
          pinFingerprint: "P2P",
          expiresAt: invite.expiresAt,
          ...frame,
        }
      }
      if (sharing === undefined) {
        throw new AgentApiError("unavailable", "A2A sharing is unavailable. Enable it in Network settings and wait for the local VoxLoom to start.", 0)
      }
      const automatic = sharing.liveOrigin !== undefined
      const address = parseAbsoluteUrl(invite.address)
      if (!address || address.origin !== sharing.origin || address.protocol !== "https:" ||
          address.href !== `${sharing.origin}/a2a/agents/${encodeURIComponent(ref.agentId)}` ||
          (invite.certPin !== undefined && invite.certPin !== sharing.pin)) {
        throw new AgentApiError(
          "unavailable",
          "The published address or certificate does not match this Flybots listener. Restart Flybots and try again.",
          0,
        )
      }
      const handle = this.#newHandle()
      this.#trimOldest(this.#shares, (item) => this.#clock.clearTimeout(item.expiry))
      const now = this.#clock.now()
      const validUntil = Math.min(now + this.#ttl, invite.expiresAt)
      const expiry = this.#clock.setTimeout(() => this.cancelShare(handle), validUntil - now)
      this.#shares.set(handle, { tokenId: invite.tokenId, agentName, address, key: invite.key, pin: sharing.pin, automatic, validUntil, expiry })
      return {
        status: "ready",
        handle,
        ...(invite.tokenId === undefined ? {} : { tokenId: invite.tokenId }),
        agentName,
        automatic,
        pinFingerprint: formatPinFingerprint(sharing.pin),
        expiresAt: invite.expiresAt,
        ...this.#currentShare(handle).frame,
      }
    })
  }

  #currentShare(handle: string) {
    const entry = this.#shares.get(handle)
    if (!entry || this.#clock.now() >= entry.validUntil) {
      this.cancelShare(handle)
      throw new AgentApiError("not_found", SHARE_GONE, 404)
    }
    if (entry.p2pCard !== undefined && entry.current !== undefined) {
      return { ...entry.current, sharing: this.#deps.getSharing?.(), agentName: entry.agentName }
    }
    const sharing = this.#matchingSharing(entry.address!.origin, entry.pin, entry.automatic)
    if (!sharing) {
      this.cancelShare(handle)
      throw new AgentApiError("not_found", "The A2A listener changed. Close this dialog and share the Agent again.", 404)
    }
    const origin = this.#deps.sidecar.hasChild && this.#deps.sidecar.view.state === "running"
      ? advertisedOrigin(sharing, entry.address!) : null
    if (entry.current?.origin !== origin) {
      const revision = (entry.current?.frame.revision ?? 0) + 1
      const endpoint = new URL(entry.address!)
      if (origin !== null) endpoint.hostname = new URL(origin).hostname
      const serialized = origin === null ? null : JSON.stringify({
        format: "flybots.a2a.v1", name: entry.agentName, agentUrl: endpoint.href, key: entry.key, pin: entry.pin,
      }, null, 2)
      const qrPixels = serialized === null ? null : shareQrPixels(serialized)
      entry.current = { origin, serialized, frame: { revision, online: origin !== null, ...(qrPixels === null ? {} : { qrPixels }) } }
    }
    return { ...entry.current, sharing, agentName: entry.agentName }
  }

  /** Compare the revision the caller has, even when a concurrent copy/save noticed the move first. */
  refreshShare(handle: string, revision: number): A2aShareFrame | null {
    const { frame } = this.#currentShare(handle)
    return frame.revision === revision ? null : frame
  }

  #exportShare(handle: string) {
    const { serialized, sharing, agentName } = this.#currentShare(handle)
    if (serialized === null) throw new AgentApiError("unavailable", "A2A sharing is offline. Check your network and local VoxLoom, then try again.", 0)
    return { serialized, sharing, agentName }
  }

  async copyShare(handle: string): Promise<null> {
    const { serialized, sharing } = this.#exportShare(handle)
    if (sharing !== undefined) await sharing.copy(serialized)
    else await (this.#deps.clipboard as { writeText?(text: string): Promise<void> | void }).writeText?.(serialized)
    return null
  }

  async saveShareFile(handle: string): Promise<A2aShareSaveOutcome> {
    const name = suggestedA2aFilename(this.#exportShare(handle).agentName)
    const choice = await this.#files.chooseSavePath(name)
    if (choice === null) return { saved: false }
    // The address, active listener or handle lifetime may have changed while the native dialog was open.
    const { serialized } = this.#exportShare(handle)
    try {
      this.#files.write(choice.path, Buffer.from(`${serialized}\n`, "utf8"), { overwrite: choice.exists })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new AgentApiError("invalid_request", "A file with that name appeared while saving, so nothing was overwritten. Choose another name.", 0)
      }
      throw new AgentApiError("unavailable", `The file could not be written${(error as NodeJS.ErrnoException).code === undefined ? "" : ` (${(error as NodeJS.ErrnoException).code})`}. Choose another folder.`, 0)
    }
    return { saved: true, fileName: basename(choice.path) }
  }

  cancelShare(handle: string): void {
    const entry = this.#shares.get(handle)
    if (entry === undefined) return
    this.#clock.clearTimeout(entry.expiry)
    entry.key = ""
    delete entry.current
    this.#shares.delete(handle)
  }

  // The engine checks the RPC origin against the card origin and uses its OS resolver.
  // Only propose the pin-derived address of a responding peer, never a URL from a packet.
  // Old Flybots instances may still advertise an IP. Preview is read-only in both cases.
  async #previewEngine(botId: string, input: A2aPreviewInput) {
    const preview = (request: A2aPreviewInput) => this.#deps.registry.call(botId, backend => backend.previewA2a!(request))
    const url = new URL(input.cardUrl)
    if (this.#deps.lookup && botId === "voxloom" && input.allowPrivate && input.certPin && input.token && movableA2aUrl(url)) {
      const candidates = await this.#deps.lookup(input.certPin, AbortSignal.timeout(1500)).catch(() => [])
      if (candidates.length > 0) {
        url.hostname = a2aLanName(input.certPin)
        try {
          const result = await preview({ ...input, cardUrl: url.href })
          if (result.keyVerified) {
            const cardUrl = result.cardUrl || url.href
            if (cardUrl !== url.href && cardUrl !== url.href + "/.well-known/agent-card.json") {
              throw new AgentApiError("invalid_request", "The Agent Card changed its address. Ask the owner to share it again.", 0)
            }
            return { ...result, cardUrl, isPrivateAddress: true }
          }
        } catch (error) {
          if (!(error instanceof AgentApiError && error.code === "unavailable")) throw error
        }
      }
    }
    return await preview(input)
  }

  async previewImport(source: A2aImportSourcePayload): Promise<A2aImportPreviewOutcome> {
    let defaultName = ""
    let cardUrl = ""
    let key: string | undefined
    let pin: string | undefined
    let requiresSecureKey = false

    if (source.mode === "clipboard" || source.mode === "text") {
      const text = (source.mode === "clipboard" ? await this.#deps.clipboard.readText() : source.text).trim()
      if (text === "") {
        throw new AgentApiError("invalid_request", source.mode === "clipboard" ? "剪贴板是空的，请先复制 Agent 名片。" : "请粘贴 Agent 名片。", 0)
      }
      const wrong = wrongCardTypeError(text)
      if (wrong !== null) throw wrong
      if (text.startsWith("fly.pm.v1.")) {
        const contactId = await acceptPmClipboard(text, this.#deps.importPmInvitation)
        return { status: "pm_imported", contactId }
      }
      const p2pCard = readA2aCard(text)
      if (p2pCard !== null) {
        const res = await this.#deps.registry.call(source.botId, (backend) => {
          if (backend.previewA2a === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
          return backend.previewA2a({
            cardUrl: p2pCard.cardUrl,
            token: p2pCard.key,
            peerPublicKey: p2pCard.publicKey,
            relayUrl: p2pCard.relayUrl,
            ...(p2pCard.relayCertPin === undefined ? {} : { relayCertPin: p2pCard.relayCertPin }),
            allowPrivate: true,
          })
        })
        if (!res.keyVerified) throw new AgentApiError("not_granted", "对方没有接受这张 Agent 名片，可能已被撤销。", 0)
        const handle = this.#newHandle()
        this.#trimOldest(this.#imports, (item) => this.#clock.clearTimeout(item.expiry))
        const expiry = this.#clock.setTimeout(() => { this.cancelImport(handle) }, this.#ttl)
        const skills = sanitizeSkills(res.skills)
        const description = typeof res.description === "string" ? res.description.slice(0, 600) : ""
        this.#imports.set(handle, {
          handle,
          botId: source.botId,
          backendMode: "first_class",
          cardUrl: res.cardUrl || p2pCard.cardUrl,
          auth: "bearer",
          description,
          skillNames: skillNamesFrom(skills),
          key: p2pCard.key,
          peerPublicKey: p2pCard.publicKey,
          relayUrl: p2pCard.relayUrl,
          ...(p2pCard.relayCertPin === undefined ? {} : { relayCertPin: p2pCard.relayCertPin }),
          p2p: true,
          isPrivateAddress: false,
          requiresSecureKey: false,
          expiry,
        })
        return {
          status: "preview",
          preview: {
            handle,
            backendMode: "first_class",
            name: (p2pCard.name || res.name || "Agent").slice(0, 80),
            description,
            host: res.host || new URL(p2pCard.relayUrl).host,
            skills,
            streaming: res.streaming === true,
            auth: "bearer",
            keyVerified: true,
            hasKey: true,
            requiresSecureKey: false,
            isPrivateAddress: false,
            pinned: false,
            allowPrivate: true,
          },
        }
      }
      const parsed = readConnection(text)
      defaultName = parsed.name
      cardUrl = parsed.agentUrl
      key = parsed.key
      pin = parsed.pin
    } else if (source.mode === "file") {
      const path = await this.#files.chooseOpenPath()
      if (path === null) return { status: "cancelled" }
      const read = this.#files.read(path, A2A_FILE_MAX_BYTES)
      if (!read.ok) {
        if (read.reason === "too_large") throw new AgentApiError("payload_too_large", "This .a2a.json file is too large.", 0)
        throw new AgentApiError("invalid_request", read.reason === "not_a_file" ? "That is not a file." : "The file could not be read.", 0)
      }
      const parsed = readConnection(Buffer.from(read.bytes).toString("utf8"))
      defaultName = parsed.name
      cardUrl = parsed.agentUrl
      key = parsed.key
      pin = parsed.pin
    } else {
      const checked = checkAgentUrl(source.cardUrl)
      if (!checked.ok) throw new AgentApiError("invalid_request", checked.message, 0)
      cardUrl = checked.url
      requiresSecureKey = source.requiresKey
    }

    const original = new URL(cardUrl)
    const parsedHost = original.host
    const canDiscover = !!(this.#deps.lookup && source.botId === "voxloom" && key && pin && movableA2aUrl(original))
    const lan = canDiscover ? primaryLan() : null
    const detectedPrivate = isPrivateNetworkUrl(cardUrl) || (lan !== null && onLink(lan, original.hostname))
    if (source.mode === "url" && detectedPrivate && !source.allowPrivate) {
      throw new AgentApiError("invalid_request", "This looks like a private or LAN address. Enable \"Allow private / LAN address\" to connect.", 0)
    }

    const bot = this.#deps.registry.get(source.botId)
    let useFirstClass = false
    if (bot?.kind === "voxloom") {
      useFirstClass = await this.#deps.registry.call(source.botId, async (backend) => {
        const meta = await backend.meta()
        return supportsA2aImport(meta) && supportsChanges(meta) && supportsChangeFields(meta) && backend.previewA2a !== undefined
      })
    }

    let backendMode: "first_class" | "legacy_bot" = useFirstClass ? "first_class" : "legacy_bot"
    let name = defaultName || parsedHost
    let description = ""
    let host = parsedHost
    let skills: A2aImportSkillView[] = []
    let streaming = false
    let keyVerified = false
    let auth: "none" | "bearer" = key !== undefined || requiresSecureKey ? "bearer" : "none"
    let isPrivateAddress = detectedPrivate
    let pinned = pin !== undefined

    if (useFirstClass) {
      const previewAllowPrivate = source.mode === "url" ? source.allowPrivate : detectedPrivate
      try {
        const res = await this.#previewEngine(source.botId, {
          cardUrl, ...(key === undefined ? {} : { token: key }),
          ...(pin === undefined ? {} : { certPin: pin }), allowPrivate: previewAllowPrivate,
        })
        if (key !== undefined && !res.keyVerified) {
          throw new AgentApiError("not_granted", "The published Agent did not verify this key.", 0)
        }
        name = defaultName || res.name || parsedHost
        description = typeof res.description === "string" ? res.description.slice(0, 600) : ""
        if (source.mode === "url") host = typeof res.host === "string" && res.host !== "" ? res.host : parsedHost
        cardUrl = typeof res.cardUrl === "string" && res.cardUrl !== "" ? res.cardUrl : cardUrl
        skills = sanitizeSkills(res.skills)
        streaming = res.streaming === true
        auth = requiresSecureKey ? "bearer" : (res.auth === "bearer" ? "bearer" : "none")
        keyVerified = res.keyVerified === true
        isPrivateAddress = res.isPrivateAddress === true || detectedPrivate
        pinned = res.pinned === true || pin !== undefined
      } catch (error) {
        // Some Linux installations do not resolve .local. Offer a separate,
        // independently verified bot in the preview, never silently import it.
        if (canDiscover && error instanceof AgentApiError &&
            (error.code === "unavailable" || error.code === "not_granted" || error.code === "invalid_request")) {
          backendMode = "legacy_bot"
        } else if (source.mode === "url" && requiresSecureKey && error instanceof AgentApiError && (error.code === "unauthorized" || error.code === "not_granted")) {
          auth = "bearer"
          description = "Authentication required. You will enter the access key in the secure window when importing."
        } else {
          throw error
        }
      }
    }
    if (backendMode === "legacy_bot") {
      const testResult = await this.#deps.bots.test({
        agentUrl: cardUrl,
        ...(key === undefined ? {} : { key }),
        ...(pin === undefined ? {} : { pin }),
      })
      if (testResult.ok) {
        name = defaultName || testResult.name || parsedHost
        description = testResult.description
        streaming = testResult.streaming
        keyVerified = testResult.keyVerified
        if (key !== undefined && !keyVerified) {
          throw new AgentApiError("not_granted", "The published Agent did not verify this key.", 0)
        }
      } else if (source.mode === "url" && requiresSecureKey && (testResult.code === "unauthorized" || testResult.code === "not_granted")) {
        auth = "bearer"
        description = "Authentication required. You will enter the access key in the secure window when importing."
      } else {
        throw new AgentApiError(testResult.code, testResult.message, 0)
      }
    }

    const roaming = canDiscover && (backendMode === "legacy_bot" || (pin && new URL(cardUrl).hostname === a2aLanName(pin)))
    if (roaming) isPrivateAddress = true
    const handle = this.#newHandle()
    this.#trimOldest(this.#imports, (item) => this.#clock.clearTimeout(item.expiry))
    const expiry = this.#clock.setTimeout(() => { this.cancelImport(handle) }, this.#ttl)
    this.#imports.set(handle, {
      handle,
      botId: source.botId,
      backendMode,
      cardUrl,
      auth,
      description,
      skillNames: skillNamesFrom(skills),
      ...(key === undefined ? {} : { key }),
      ...(pin === undefined ? {} : { pin }),
      isPrivateAddress,
      requiresSecureKey,
      expiry,
    })

    const preview: A2aImportPreviewView = {
      handle,
      backendMode,
      name: name.slice(0, 80),
      description,
      host: roaming ? "" : host,
      ...(roaming ? { roaming: true } : {}),
      skills,
      ...(useFirstClass && backendMode === "legacy_bot" ? { directOnly: true } : {}),
      streaming,
      auth,
      keyVerified,
      hasKey: key !== undefined,
      requiresSecureKey,
      isPrivateAddress,
      pinned,
      ...(pin === undefined ? {} : { pinFingerprint: formatPinFingerprint(pin) }),
      allowPrivate: source.mode === "url" ? source.allowPrivate : false,
    }
    return { status: "preview", preview }
  }

  async confirmImport(input: { handle: string; name: string; allowPrivate: boolean }): Promise<A2aImportConfirmOutcome> {
    const pending = this.#imports.get(input.handle)
    if (pending === undefined) throw new AgentApiError("not_found", IMPORT_GONE, 404)
    if (pending.isPrivateAddress && !input.allowPrivate) {
      throw new AgentApiError("invalid_request", "Connecting to a private or LAN address requires your explicit confirmation.", 0)
    }
    const cleanName = input.name.trim().slice(0, 80)
    if (cleanName === "") throw new AgentApiError("invalid_request", "Enter a name for this Agent.", 0)
    try {
      if (pending.backendMode === "legacy_bot") {
        if (pending.requiresSecureKey && pending.key === undefined) {
          throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
        }
        const bot = pending.key !== undefined && pending.pin !== undefined
          ? this.#deps.bots.connectVerified({ name: cleanName, agentUrl: pending.cardUrl, key: pending.key, pin: pending.pin })
          : this.#deps.bots.add({ name: cleanName, agentUrl: pending.cardUrl, ...(pending.key === undefined ? {} : { key: pending.key }) })
        return { status: "imported_bot", bot }
      }

      const applied = await this.#applyFirstClassImport(pending.botId, {
        name: cleanName,
        cardUrl: pending.cardUrl,
        ...(pending.pin === undefined ? {} : { pin: pending.pin }),
        ...(pending.peerPublicKey === undefined ? {} : { peerPublicKey: pending.peerPublicKey }),
        ...(pending.relayUrl === undefined ? {} : { relayUrl: pending.relayUrl }),
        ...(pending.relayCertPin === undefined ? {} : { relayCertPin: pending.relayCertPin }),
        allowPrivate: pending.p2p === true ? true : (pending.isPrivateAddress ? input.allowPrivate : false),
        description: pending.description,
        skills: pending.skillNames,
        withKey: pending.auth === "bearer" || pending.requiresSecureKey || pending.key !== undefined,
        ...(pending.key === undefined ? {} : { key: pending.key }),
      })
      if (applied.kind === "secure") {
        if (this.#deps.secure === undefined) {
          throw new AgentApiError("unavailable", "Secure input window is not available here.", 0)
        }
        const opened = this.#deps.secure.open(pending.botId, applied.change, "other", { legacyLabels: false })
        return opened.status === "opened"
          ? { status: "awaiting_key", changeId: applied.change.changeId }
          : { status: "busy", changeId: applied.change.changeId, message: opened.message }
      }
      return { status: "imported_agent", agentRef: applied.agentRef, name: applied.name }
    } finally {
      this.cancelImport(input.handle)
    }
  }

  async importSshCard(botId: string, name: string, invite: A2aInvite, peerReceipt?: SshPeerReceipt): Promise<string> {
    if (invite.certPin === undefined) throw new AgentApiError("invalid_request", "An SSH Agent Card requires a certificate fingerprint.", 0)
    const result = await this.#applyFirstClassImport(botId, { name: name.slice(0, 80), cardUrl: invite.address, pin: invite.certPin, allowPrivate: false, withKey: true, key: invite.key, ...(peerReceipt === undefined ? {} : { peerReceipt, description: sshPeerDescription(peerReceipt.marker, peerReceipt.description) }) })
    if (result.kind !== "imported") throw new AgentApiError("not_applied", "VoxLoom did not import the SSH Agent Card.", 0)
    return result.agentRef
  }

  async #applyFirstClassImport(
    botId: string,
    params: {
      name: string
      cardUrl: string
      pin?: string
      peerPublicKey?: string
      relayUrl?: string
      relayCertPin?: string
      allowPrivate: boolean
      description?: string
      skills?: string[]
      withKey: boolean
      key?: string
      peerReceipt?: SshPeerReceipt
    },
  ): Promise<{ kind: "imported"; agentRef: string; name: string } | { kind: "secure"; change: ChangeInfo }> {
    return await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aImport(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
      }
      const beforeRefs = new Set((await backend.agents()).map((a) => a.ref))
      const tool = params.withKey ? IMPORT_A2A_WITH_KEY_TOOL : IMPORT_A2A_TOOL
      const args: Record<string, unknown> = {
        name: params.name,
        cardUrl: params.cardUrl,
        ...(params.pin === undefined ? {} : { certPin: params.pin }),
        ...(params.peerPublicKey === undefined ? {} : { peerPublicKey: params.peerPublicKey }),
        ...(params.relayUrl === undefined ? {} : { relayUrl: params.relayUrl }),
        ...(params.relayCertPin === undefined ? {} : { relayCertPin: params.relayCertPin }),
        ...(params.allowPrivate ? { allowPrivate: true } : {}),
        ...(params.description !== undefined && params.description !== "" ? { description: params.description.slice(0, 600) } : {}),
        ...(params.skills !== undefined && params.skills.length > 0 ? { skills: params.skills } : {}),
      }
      const { change } = await backend.createChange({ tool, args })
      if (params.withKey && params.key === undefined) {
        const hasTokenField = Array.isArray(change.fields) && change.fields.length === 1 && change.fields[0]?.name === "bearerToken" && change.fields[0].secret === true
        if (change.tool !== IMPORT_A2A_WITH_KEY_TOOL || change.state !== "pending" || !hasTokenField) {
          if (change.state === "pending") await backend.decideChange?.(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
          throw new AgentApiError("proposal_changed", "VoxLoom did not ask for the A2A access key securely.", 0)
        }
        return { kind: "secure", change }
      }
      params.peerReceipt?.onChangeId?.(change.changeId)
      const decided = await resolveConfirmedChange(
        backend,
        change,
        tool,
        IMPORT_ALLOWED_ITEM_KEYS,
        params.key === undefined ? undefined : { bearerToken: params.key },
      )
      const afterAgents = await backend.agents()
      const named = decided.agent === undefined ? undefined
        : afterAgents.find((a) => a.ownerAccountId === decided.agent!.ownerAccountId && a.agentId === decided.agent!.agentId)
      const receipt = params.peerReceipt
      const matching = receipt === undefined ? [] : afterAgents.filter(row => !beforeRefs.has(row.ref) && peerReceiptMatches(row, receipt))
      const created = receipt === undefined
        ? named ?? afterAgents.find((a) => !beforeRefs.has(a.ref) && a.kind === "a2a")
        : (matching.length === 1 ? matching[0] : undefined)
      if (created === undefined) {
        throw new AgentApiError("internal_error", "The A2A Agent was imported, but could not be located in the Agent list.", 0)
      }
      return { kind: "imported", agentRef: created.ref, name: created.name }
    })
  }

  async refreshA2aAgent(botId: string, ref: string, ownAccountId: string | null): Promise<AgentView> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "Refreshing an imported A2A Agent is only available on a VoxLoom bot.", 0)
    }
    return await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aImport(meta) || !supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
      }
      const current = (await backend.agents()).find((a) => a.ref === ref)
      if (current === undefined || current.kind !== "a2a") {
        throw new AgentApiError("not_found", "This A2A Agent no longer exists on VoxLoom.", 404)
      }
      const { change } = await backend.createChange({
        tool: REFRESH_A2A_TOOL,
        args: { ref, expectedRevision: current.revision },
      })
      if (change.state === "pending") {
        await resolveConfirmedChange(backend, change, REFRESH_A2A_TOOL, new Set(["agent", "skills", "description", "card"]))
      } else if (change.state !== "applied" || change.tool !== REFRESH_A2A_TOOL) {
        throw new AgentApiError(change.failure?.code ?? "not_applied", "Could not refresh this A2A Agent card.", 0)
      }
      const updated = (await backend.agents()).find((a) => a.ref === ref)
      if (updated === undefined) throw new AgentApiError("not_found", "This A2A Agent no longer exists on VoxLoom.", 404)
      return toAgentView(updated, ownAccountId)
    })
  }

  async removeA2aAgent(botId: string, ref: string): Promise<null> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "Removing an imported A2A Agent here is only available on a VoxLoom bot.", 0)
    }
    await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
      }
      let current = (await backend.agents()).find((a) => a.ref === ref)
      if (current === undefined || current.kind !== "a2a") {
        throw new AgentApiError("not_found", "This A2A Agent no longer exists on VoxLoom.", 404)
      }
      if (current.enabled) {
        const disabled = await backend.createChange({
          tool: UPDATE_AGENT_TOOL,
          args: { ref, expectedRevision: current.revision, enabled: false },
        })
        if (disabled.change.state === "pending") {
          await resolveConfirmedChange(backend, disabled.change, UPDATE_AGENT_TOOL, new Set(["enabled", "agent"]))
        } else if (disabled.change.state !== "applied" || disabled.change.tool !== UPDATE_AGENT_TOOL) {
          throw new AgentApiError(disabled.change.failure?.code ?? "not_applied", "Could not disable this A2A Agent before removing it.", 0)
        }
        current = (await backend.agents()).find((a) => a.ref === ref) ?? current
      }
      const deleted = await backend.createChange({
        tool: DELETE_AGENT_TOOL,
        args: { ref, expectedRevision: current.revision },
      })
      await resolveConfirmedChange(backend, deleted.change, DELETE_AGENT_TOOL, DELETE_ALLOWED_ITEM_KEYS)
    })
    return null
  }

  async listInvites(botId: string): Promise<A2aInvitesOutcome> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      return { status: "unsupported", reason: "A2A invites are only available on a VoxLoom bot." }
    }
    try {
      return await this.#deps.registry.call(botId, async (backend) => {
        const meta = await backend.meta()
        if (!supportsA2aInvites(meta) || backend.listA2aInvites === undefined) {
          return { status: "unsupported", reason: NEEDS_NEWER_A2A_INVITES }
        }
        const rows = await backend.listA2aInvites()
        return { status: "ok", invites: rows.map(toA2aInviteView) }
      })
    } catch (error) {
      if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
        return { status: "unsupported", reason: error.message }
      }
      throw error
    }
  }

  async updateInvite(botId: string, tokenId: string, patch: A2aInvitePatchView): Promise<A2aInviteView> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "A2A invites are only available on a VoxLoom bot.", 0)
    }
    return await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aInbox(meta) || backend.updateA2aInvite === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_INBOX, 0)
      }
      const updated = await backend.updateA2aInvite(tokenId, patch)
      return toA2aInviteView(updated)
    })
  }

  async revokeInvite(botId: string, tokenId: string): Promise<null> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "A2A invites are only available on a VoxLoom bot.", 0)
    }
    await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aInvites(meta) || backend.revokeA2aInvite === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_INVITES, 0)
      }
      await backend.revokeA2aInvite(tokenId)
    })
    if (botId === "voxloom") {
      for (const [handle, entry] of this.#shares) if (entry.tokenId === tokenId) this.cancelShare(handle)
    }
    return null
  }

  async listInbox(
    botId: string,
    agent: AgentTarget,
    options: { limit?: number; after?: string; caller?: string } = {},
  ): Promise<A2aInboxListOutcome> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      return { status: "unsupported", reason: "Inbound A2A activity is only available on a VoxLoom bot." }
    }
    try {
      return await this.#deps.registry.call(botId, async (backend) => {
        const meta = await backend.meta()
        if (!supportsA2aInbox(meta) || backend.listA2aInbox === undefined) {
          return { status: "unsupported", reason: NEEDS_NEWER_A2A_INBOX }
        }
        const result = await backend.listA2aInbox(agent, options)
        return {
          status: "ok",
          items: result.items.slice(0, 100).map(toA2aInboxSummaryView),
          nextCursor: typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor.slice(0, 256) : null,
        }
      })
    } catch (error) {
      if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
        return { status: "unsupported", reason: error.message }
      }
      throw error
    }
  }

  async getInboxExchange(botId: string, agent: AgentTarget, taskId: string): Promise<A2aInboxExchangeView> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "Inbound A2A activity is only available on a VoxLoom bot.", 0)
    }
    return await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aInbox(meta) || backend.getA2aInboxExchange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_INBOX, 0)
      }
      const exchange = await backend.getA2aInboxExchange(agent, taskId)
      return toA2aInboxExchangeView(exchange)
    })
  }

  async getInboundPolicy(botId: string): Promise<A2aInboundPolicyOutcome> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      return { status: "unsupported", reason: "Inbound A2A routing policy is only available on a VoxLoom bot." }
    }
    try {
      return await this.#deps.registry.call(botId, async (backend) => {
        const meta = await backend.meta()
        if (!supportsA2aInboundPolicy(meta) || backend.getA2aInboundPolicy === undefined) {
          return { status: "unsupported", reason: NEEDS_NEWER_A2A_INBOUND_POLICY }
        }
        return { status: "ok", policy: toA2aInboundPolicyView(await backend.getA2aInboundPolicy()) }
      })
    } catch (error) {
      if (error instanceof AgentApiError && (error.code === "unsupported" || error.code === "scope_required" || error.code === "forbidden" || error.status === 403)) {
        return { status: "unsupported", reason: error.message }
      }
      throw error
    }
  }

  async setInboundPolicy(botId: string, patch: A2aInboundPolicyPatchView): Promise<A2aInboundPolicyView> {
    if (this.#deps.registry.get(botId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "Inbound A2A routing policy is only available on a VoxLoom bot.", 0)
    }
    return await this.#deps.registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aInboundPolicy(meta) || backend.setA2aInboundPolicy === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_INBOUND_POLICY, 0)
      }
      return toA2aInboundPolicyView(await backend.setA2aInboundPolicy(patch))
    })
  }

  async migrateLegacyBots(targetBotId: string): Promise<A2aMigrateOutcome> {
    if (this.#deps.registry.get(targetBotId)?.kind !== "voxloom") {
      throw new AgentApiError("unsupported", "Select a VoxLoom bot to migrate legacy A2A bots into.", 0)
    }
    const records = [...(this.#deps.store?.read().bots ?? [])]
    if (records.length === 0) return { migrated: 0, failed: [] }

    await this.#deps.registry.call(targetBotId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsA2aImport(meta) || !supportsChanges(meta) || !supportsChangeFields(meta) || backend.previewA2a === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER_A2A_IMPORT, 0)
      }
    })

    let migrated = 0
    const failed: Array<{ botId: string; name: string; reason: string }> = []

    for (const record of records) {
      let connection: ReturnType<BotsService["connectionFor"]>
      try {
        connection = this.#deps.bots.connectionFor(record)
      } catch (error) {
        failed.push({
          botId: record.id,
          name: record.name,
          reason: error instanceof KeyStoreError ? error.message : "Could not read the stored encrypted key.",
        })
        continue
      }
      try {
        const { agentUrl, key, pin } = connection
        const preview = await this.#previewEngine(targetBotId, {
          cardUrl: agentUrl,
          ...(key === undefined ? {} : { token: key }),
          ...(pin === undefined ? {} : { certPin: pin }),
          allowPrivate: isPrivateNetworkUrl(agentUrl),
        })
        const allowPrivate = isPrivateNetworkUrl(agentUrl)
        if (preview.isPrivateAddress && !allowPrivate) {
          failed.push({ botId: record.id, name: record.name, reason: "Import this Agent separately to confirm access to its LAN address." })
          continue
        }
        if (key !== undefined && !preview.keyVerified) {
          failed.push({ botId: record.id, name: record.name, reason: "The remote peer did not verify the stored key." })
          continue
        }
        const skills = skillNamesFrom(sanitizeSkills(preview.skills))
        const outcome = await this.#applyFirstClassImport(targetBotId, {
          name: record.name,
          cardUrl: preview.cardUrl || agentUrl,
          ...(pin === undefined ? {} : { pin }),
          allowPrivate,
          description: preview.description,
          skills,
          withKey: key !== undefined || preview.auth === "bearer",
          ...(key === undefined ? {} : { key }),
        })
        if (outcome.kind === "secure") {
          failed.push({ botId: record.id, name: record.name, reason: "This legacy bot requires an access key." })
          continue
        }
        this.#deps.bots.remove(record.id)
        migrated += 1
      } catch (error) {
        failed.push({
          botId: record.id,
          name: record.name,
          reason: error instanceof Error ? error.message : "Migration failed.",
        })
      }
    }

    return { migrated, failed }
  }

  cancelImport(handle: string): void {
    const entry = this.#imports.get(handle)
    if (entry === undefined) return
    this.#clock.clearTimeout(entry.expiry)
    delete entry.key
    this.#imports.delete(handle)
  }

  dispose(): void {
    for (const handle of [...this.#shares.keys()]) this.cancelShare(handle)
    for (const handle of [...this.#imports.keys()]) this.cancelImport(handle)
  }

  #trimOldest<T extends { expiry: unknown }>(map: Map<string, T>, clear: (entry: T) => void): void {
    while (map.size >= MAX_PENDING) {
      const oldest = map.entries().next().value
      if (oldest === undefined) break
      clear(oldest[1])
      map.delete(oldest[0])
    }
  }
}
