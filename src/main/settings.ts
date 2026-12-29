// The app's settings file (`settings.json` in the user-data directory) and how it combines with the environment.
// Refuse unreadable documents and validate individual preferences. Encrypted bot keys live in bot-keys.json.
// A settings update preserves unknown fields and uses the durable profile writer.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute } from "node:path"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { readProfileFile, writeProfileFile } from "./profile-file.ts"
import { parseAccountServer } from "../shared/account-server.ts"
import { HOME_BOT_PREFIX, VISIT_BOT_PREFIX } from "../shared/agent-thread.ts"
import { DEFAULT_SHORTCUT } from "../shared/accelerator.ts"
import { isAgentIcon } from "../shared/agent-icons.ts"
import { checkAgentUrl, isQcaCard } from "../shared/agent-url.ts"
import { AGENT_REF, CONVERSATION_ID, OPAQUE_ID } from "../shared/ipc.ts"
import { FRIEND_REQUEST_ID } from "../shared/friends.ts"
import { isTheme, type Theme } from "../shared/theme.ts"
import { parseRemoteHost } from "../shared/remote-host.ts"
import { checkA2aHost, checkA2aPort, checkP2pRelayCertPin, checkP2pRelayUrl, checkProxySettings } from "../shared/network-settings.ts"
import { isAcpPresetId, checkAcpCommand, type AcpPresetId } from "./acp.ts"
import { checkVoiceUrl, VOICE_ID, VOICE_LIMITS, VOICE_PROTOCOLS, type VoiceDefault, type VoiceProviderView } from "../shared/voice.ts"
import type { A2aSharingSettings, P2pRelaySettings, ProxySettings, QuickPrefs } from "../shared/model.ts"

/** agentUrl is the original SDK identity. Only old records hold a pin here.
 *  New pinned records keep the current address and pin with the key. */
export interface BotRecord { id: string; name: string; agentUrl: string; pinned?: true; pin?: string; managedQca?: true; qcaGroupOnly?: true; qcaHasOrdinaryHistory?: true; qcaLocalEpoch?: string }

/** A coding CLI on this machine speaking ACP. The preset fixes the arguments; `command` only overrides the program path. */
export interface AcpBotRecord { id: string; name: string; preset: AcpPresetId; command?: string }

/** A server the user added: bots created there run there (src/main/servers.ts). `host` is an ssh destination. */
import type { QcaPeerGrant } from "./qca-peers.ts"
import type { SshAgentCard } from "./ssh-agent-cards.ts"

export const SSH_A2A_PORT = 47824
export interface ServerRecord {
  id: string
  name: string
  host: string
  collaborationPort?: number
  /** Its engine stays when Flybots closes and is shared by every computer that adds it (the main computer, or one that was). */
  resident?: true
}

/** Native consent for exactly two enrolled server records. */
export interface ServerPeerPair { firstBotId: string; secondBotId: string }
export interface ServerPeerGrant extends ServerPeerPair {
  firstOwner: string
  secondOwner: string
  firstEngine?: string
  secondEngine?: string
}

/** Cleanup journal. No bearer key or certificate material is retained. */
export interface ServerPeerCard {
  sourceHost: string
  targetHost: string
  sourceOwner: string
  targetOwner: string
  sourceRef: string
  sourcePort: number
  marker: string
  lookupPending: boolean
  changeId?: string
  targetRef: string | null
  tokenId: string | null
  expiresAt: number
  revision: number
  name: string
}

export const MAX_SERVER_PEER_CARDS = 20_000
export function peerPair(firstBotId: string, secondBotId: string): ServerPeerPair {
  return firstBotId < secondBotId ? { firstBotId, secondBotId } : { firstBotId: secondBotId, secondBotId: firstBotId }
}
export const peerPairKey = ({ firstBotId, secondBotId }: ServerPeerPair): string => `${firstBotId}|${secondBotId}`
export const peerCardKey = (card: ServerPeerCard): string => JSON.stringify([card.sourceHost, card.targetHost, card.sourceOwner, card.targetOwner, card.sourceRef])

/** The account this computer is signed in to (src/main/account.ts). The sign-in itself is in the key store. */
export interface AccountRecord { id: string; serverId: string; origin: string; name: string; username: string; computerId: string }

/** `accountId`: whose copies these are; absent until the first pass. `away`: Agents here that were used while the account could not be. */
export interface AccountBackupRecord { botId: string; accountId?: string; off?: true; at?: number; copies: { there: string; here: string; copy: boolean }[]; away: string[] }

/** A realtime voice provider of this computer (src/main/voice.ts); its key is in the key store. */
export type VoiceProviderRecord = Omit<VoiceProviderView, "hasKey">

export interface Settings {
  voice?: { providers: VoiceProviderRecord[]; current: VoiceDefault }
  account?: AccountRecord
  /** The same for a server whose teams this person uses, beside their own account. */
  visit?: AccountRecord
  /** This computer's Agents that were brought into the account (by its bot id), by their ids here. */
  mergedAgents?: { botId: string; agentIds: string[] }
  /** The account's Agents that are kept on this computer too (src/main/account-backup.ts). */
  accountBackup?: AccountBackupRecord
  servers: ServerRecord[]
  /** The server that is the person's main computer: account, conversations and memory live there. Absent: this computer. Always a resident server or the account. */
  homeBotId?: string
  /** The main computer (by bot id) that may work on this one; it stops counting when another is chosen or the server is removed. */
  computerAccess?: string
  /** Agents may operate this computer's apps and browser (src/main/desktop-tools.ts). */
  desktopTools?: true
  /** The computer the person said they are on: `main` or a computer's id. Absent: the one Flybots runs on. */
  currentComputer?: string
  sshAgentCards: Record<string, SshAgentCard>
  serverPeerPairs: ServerPeerGrant[]
  serverPeerCards: ServerPeerCard[]
  /** Path (or command name) of the voxloom binary. */
  voxloomBin?: string
  /** Data directory handed to `voxloom --data-dir`. Absolute. */
  dataDir?: string
  /** Absolute path of the `dws` binary or executable wrapper script. */
  dwsBin?: string
  bots: BotRecord[]
  acpBots: AcpBotRecord[]
  /** The quick-ask accelerator; the empty string turns the global shortcut off. Absent: the default. */
  quickAskShortcut?: string
  quickAsk: QuickPrefs
  /** Conversations whose management switch the user turned off (the default is on). A per-viewer convenience: losing it only turns the switch back on. */
  managementOff: string[]
  /** Conversations in setup mode (design D8). Safe to lose: the interview note is simply no longer attached. */
  onboarding: string[]
  /** The icon picked for an Agent, by `botId|agentRef`. This app's own decoration: safe to lose (the default icon shows). */
  agentIcons: Record<string, string>
  /** Standing QCA <-> VoxLoom collaboration authorization (granted-at ms): one confirmation covers every managed Qoder connection and every local assistant, both directions, across restarts, until revoked. */
  qcaPeerGrants?: QcaPeerGrant[]
  collabGrantAt?: number
  /** Proxy preference for VoxLoom (`system` inherits launch/shell env, `direct` strips proxy vars, `manual` sets them). */
  proxy?: ProxySettings
  /** Local A2A TLS listener preference (`enabled`, optional LAN/custom host, optional port). */
  a2aSharing?: A2aSharingSettings
  /** C3 key-dialed P2P E2E relay preference (`enabled`, `url`, optional `certPin`). */
  p2pRelay?: P2pRelaySettings
  /** The bundled Open Artifacts skill in the packaged engine (absent: on). `FLYBOTS_OPEN_ARTIFACTS=0/1` overrides this per launch. */
  openArtifacts?: { enabled: boolean }
  /** The id of the person link that ties this person's accounts on all their engines together (design group-chat G2). Generated once; a name, not a secret. */
  personId?: string
  /** Friend requests accepted on this computer that are not connected yet (src/main/friends.ts). */
  friendAccepts?: string[]
  /** Remove location and camera data from JPEG and PNG pictures before they are sent. Absent: on. */
  stripImageMetadata?: boolean
  /** "Appear offline in groups": every engine is told to show this person as offline to the groups they are in. Absent: off. */
  appearOffline?: boolean
  /** The colour theme. Absent or unknown: `system`. */
  theme?: Theme
  /** The names (never the pictures) of the images sent with a run, by run id: the engine does not return them, so history can say "[image: name]". Safe to lose. */
  runImageNames: Record<string, string[]>
}

/** The shape the engine accepts for a person id (`[A-Za-z0-9_-]{8,64}`). */
export const PERSON_ID = /^[A-Za-z0-9_-]{8,64}$/u

const MAX = 4_096
export const MAX_BOTS = 20
export const MAX_SERVERS = 8
export const MAX_MANAGEMENT_OFF = 200
export const MAX_ONBOARDING = 50
export const MAX_AGENT_ICONS = 500
export const MAX_RUN_IMAGE_RUNS = 300
export const emptyQuickPrefs = (): QuickPrefs => ({ selection: null, conversations: {} })

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

function parseBackup(value: unknown, botId: string): AccountBackupRecord | undefined {
  if (!isRecord(value) || value.botId !== botId) return undefined
  const id = (item: unknown): item is string => typeof item === "string" && OPAQUE_ID.test(item)
  return {
    botId, ...(id(value.accountId) ? { accountId: value.accountId } : {}), ...(value.off === true ? { off: true as const } : {}), ...(typeof value.at === "number" && Number.isFinite(value.at) ? { at: value.at } : {}),
    copies: Array.isArray(value.copies) ? value.copies.flatMap((item) => isRecord(item) && id(item.there) && id(item.here) ? [{ there: item.there, here: item.here, copy: item.copy === true }] : []).slice(0, 2_000) : [],
    away: Array.isArray(value.away) ? value.away.filter(id).slice(0, 2_000) : [],
  }
}

function parseAcpBots(value: unknown, takenIds: ReadonlySet<string>): AcpBotRecord[] {
  if (!Array.isArray(value)) return []
  const out: AcpBotRecord[] = []
  const taken = new Set(takenIds)
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !OPAQUE_ID.test(item.id) || taken.has(item.id)) continue
    if (typeof item.name !== "string" || item.name.trim() === "" || item.name.length > 80) continue
    if (!isAcpPresetId(item.preset)) continue
    const command = checkAcpCommand(item.command)
    if (!command.ok) continue // a doctored entry is dropped, not repaired
    taken.add(item.id)
    out.push({ id: item.id, name: item.name.trim(), preset: item.preset, ...(command.value === undefined ? {} : { command: command.value }) })
  }
  return out.slice(0, MAX_BOTS)
}

function parseBots(value: unknown): BotRecord[] {
  if (!Array.isArray(value)) return []
  const out: BotRecord[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !OPAQUE_ID.test(item.id) || typeof item.name !== "string" || item.name.trim() === "" || item.name.length > 80) continue
    const checked = checkAgentUrl(item.agentUrl)
    if (!checked.ok || out.some((bot) => bot.id === item.id || bot.agentUrl === checked.url)) continue // a doctored entry is dropped, not repaired
    if (item.pin !== undefined && (typeof item.pin !== "string" || !/^[a-f0-9]{64}$/u.test(item.pin) || !checked.url.startsWith("https:"))) continue
    if (item.pinned !== undefined && (item.pinned !== true || item.pin !== undefined || !checked.url.startsWith("https:"))) continue
    const managed = item.managedQca === true && isQcaCard(new URL(checked.url))
    out.push({ id: item.id, name: item.name.trim(), agentUrl: checked.url,
      ...(item.pinned === true ? { pinned: true } : {}),
      ...(managed ? { managedQca: true } : {}),
      ...(managed && item.qcaHasOrdinaryHistory === true ? { qcaHasOrdinaryHistory: true } : {}),
      ...(managed && item.qcaGroupOnly === true ? { qcaGroupOnly: true } : {}),
      ...(managed && typeof item.qcaLocalEpoch === "string" && OPAQUE_ID.test(item.qcaLocalEpoch) ? { qcaLocalEpoch: item.qcaLocalEpoch } : {}),
      ...(item.pin === undefined ? {} : { pin: item.pin }) })
    if (out.length >= MAX_BOTS) break
  }
  return out
}

function parseServers(value: unknown): ServerRecord[] {
  if (!Array.isArray(value)) return []
  const out: ServerRecord[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !OPAQUE_ID.test(item.id) || typeof item.name !== "string" || item.name.trim() === "" || item.name.length > 80) continue
    const host = parseRemoteHost(item.host)
    if (host === null || out.some((server) => server.id === item.id || server.host === host)) continue // a doctored entry is dropped, not repaired
    const port = item.collaborationPort
    const resident = item.resident === true
    const collaborationPort = !resident && typeof port === "number" && Number.isInteger(port) && port >= SSH_A2A_PORT && port < SSH_A2A_PORT + MAX_SERVERS &&
      !out.some(server => server.collaborationPort === port) ? port : undefined
    out.push({ id: item.id, name: item.name.trim(), host, ...(collaborationPort === undefined ? {} : { collaborationPort }), ...(resident ? { resident } : {}) })
    if (out.length >= MAX_SERVERS) break
  }
  return out
}

function parseAccount(value: unknown, prefix = HOME_BOT_PREFIX): AccountRecord | undefined {
  if (!isRecord(value)) return undefined
  const { serverId, name, username, computerId } = value, origin = parseAccountServer(value.origin)
  if (origin === null || typeof serverId !== "string" || !/^[a-f0-9-]{36}$/u.test(serverId) || value.id !== `${prefix}${serverId}`
    || typeof name !== "string" || name.trim() === "" || name.length > 80 || typeof username !== "string" || username === "" || username.length > 64
    || typeof computerId !== "string" || !/^pc-[a-z0-9]{8,40}$/u.test(computerId)) return undefined
  return { id: value.id as string, serverId, origin, name, username, computerId }
}

function parsePeerPairs(value: unknown, servers: readonly ServerRecord[]): ServerPeerGrant[] {
  const enrolled = new Set(servers.filter(server => server.collaborationPort !== undefined).map(server => server.id))
  const out = new Map<string, ServerPeerGrant>()
  if (Array.isArray(value)) for (const entry of value.slice(0, 200)) {
    if (!isRecord(entry) || typeof entry.firstBotId !== "string" || typeof entry.secondBotId !== "string"
      || entry.firstBotId === entry.secondBotId || !enrolled.has(entry.firstBotId) || !enrolled.has(entry.secondBotId)
      || typeof entry.firstOwner !== "string" || !OPAQUE_ID.test(entry.firstOwner)
      || typeof entry.secondOwner !== "string" || !OPAQUE_ID.test(entry.secondOwner)
      || (entry.firstEngine !== undefined && (typeof entry.firstEngine !== "string" || !/^[a-f0-9]{64}$/u.test(entry.firstEngine)))
      || (entry.secondEngine !== undefined && (typeof entry.secondEngine !== "string" || !/^[a-f0-9]{64}$/u.test(entry.secondEngine)))) continue
    const pair = peerPair(entry.firstBotId, entry.secondBotId)
    const reversed = pair.firstBotId !== entry.firstBotId
    const firstEngine = reversed ? entry.secondEngine : entry.firstEngine
    const secondEngine = reversed ? entry.firstEngine : entry.secondEngine
    out.set(peerPairKey(pair), {
      ...pair,
      firstOwner: reversed ? entry.secondOwner : entry.firstOwner,
      secondOwner: reversed ? entry.firstOwner : entry.secondOwner,
      ...(firstEngine === undefined ? {} : { firstEngine }),
      ...(secondEngine === undefined ? {} : { secondEngine }),
    })
  }
  return [...out.values()].sort((a, b) => peerPairKey(a).localeCompare(peerPairKey(b)))
}

function parsePeerCards(value: unknown): ServerPeerCard[] {
  const out = new Map<string, ServerPeerCard>()
  if (Array.isArray(value)) for (const entry of value.slice(0, MAX_SERVER_PEER_CARDS)) {
    if (!isRecord(entry) || typeof entry.sourceHost !== "string" || parseRemoteHost(entry.sourceHost) !== entry.sourceHost
      || typeof entry.targetHost !== "string" || parseRemoteHost(entry.targetHost) !== entry.targetHost || entry.sourceHost === entry.targetHost
      || typeof entry.sourceOwner !== "string" || !OPAQUE_ID.test(entry.sourceOwner)
      || typeof entry.targetOwner !== "string" || !OPAQUE_ID.test(entry.targetOwner)
      || typeof entry.sourceRef !== "string" || !AGENT_REF.test(entry.sourceRef)
      || typeof entry.sourcePort !== "number" || !Number.isInteger(entry.sourcePort) || entry.sourcePort < SSH_A2A_PORT || entry.sourcePort >= SSH_A2A_PORT + MAX_SERVERS
      || typeof entry.marker !== "string" || !/^[a-f0-9]{32}$/u.test(entry.marker) || typeof entry.lookupPending !== "boolean"
      || (entry.changeId !== undefined && (typeof entry.changeId !== "string" || !OPAQUE_ID.test(entry.changeId)))
      || (entry.targetRef !== null && (typeof entry.targetRef !== "string" || !AGENT_REF.test(entry.targetRef)))
      || (entry.tokenId !== null && (typeof entry.tokenId !== "string" || !OPAQUE_ID.test(entry.tokenId)))
      || typeof entry.expiresAt !== "number" || !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt < 0
      || typeof entry.revision !== "number" || !Number.isSafeInteger(entry.revision) || entry.revision < 0
      || typeof entry.name !== "string" || entry.name.length > 80) continue
    const card: ServerPeerCard = {
      sourceHost: entry.sourceHost, targetHost: entry.targetHost, sourceOwner: entry.sourceOwner, targetOwner: entry.targetOwner,
      sourceRef: entry.sourceRef, sourcePort: entry.sourcePort, marker: entry.marker, lookupPending: entry.lookupPending,
      ...(entry.changeId === undefined ? {} : { changeId: entry.changeId }),
      targetRef: entry.targetRef, tokenId: entry.tokenId, expiresAt: entry.expiresAt,
      revision: entry.revision, name: entry.name,
    }
    out.set(peerCardKey(card), card)
  }
  return [...out.values()]
}

function parseQuick(value: unknown): QuickPrefs {
  if (!isRecord(value)) return emptyQuickPrefs()
  const sel = value.selection
  const selection = isRecord(sel) && typeof sel.botId === "string" && OPAQUE_ID.test(sel.botId) && typeof sel.agentRef === "string" && AGENT_REF.test(sel.agentRef) ? { botId: sel.botId, agentRef: sel.agentRef } : null
  const conversations: Record<string, string> = {}
  if (isRecord(value.conversations)) {
    for (const [key, id] of Object.entries(value.conversations).slice(0, 200)) if (key.length <= 400 && typeof id === "string" && CONVERSATION_ID.test(id)) conversations[key] = id
  }
  return { selection, conversations }
}

function parseManagementOff(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids = value.filter((id): id is string => typeof id === "string" && CONVERSATION_ID.test(id))
  return [...new Set(ids)].slice(-MAX_MANAGEMENT_OFF)
}

function parseOnboarding(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids = value.filter((id): id is string => typeof id === "string" && CONVERSATION_ID.test(id))
  return [...new Set(ids)].slice(-MAX_ONBOARDING)
}

function parseAgentIcons(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  // Only icons from the app's own list are kept: a doctored entry is dropped, never shown.
  return Object.fromEntries(Object.entries(value).filter(([key, icon]) => key.length <= 400 && isAgentIcon(icon)).slice(-MAX_AGENT_ICONS)) as Record<string, string>
}

function parseRunImageNames(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {}
  const entries = Object.entries(value).flatMap(([runId, names]): Array<[string, string[]]> => {
    if (runId.length > 128 || !OPAQUE_ID.test(runId) || !Array.isArray(names)) return []
    const list = names.filter((name): name is string => typeof name === "string" && name.length > 0 && name.length <= 255 && !/[\u0000-\u001f\u007f]/u.test(name)).slice(0, 8)
    return list.length === 0 ? [] : [[runId, list]]
  })
  return Object.fromEntries(entries.slice(-MAX_RUN_IMAGE_RUNS))
}

function parseCollabGrant(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined
}

function parseProxy(value: unknown): ProxySettings | undefined {
  const checked = checkProxySettings(value)
  return checked.ok ? checked.value : undefined
}

function parseA2aSharing(value: unknown): A2aSharingSettings | undefined {
  if (!isRecord(value) || typeof value.enabled !== "boolean") return undefined
  const host = value.host === undefined ? { ok: true as const, value: undefined } : checkA2aHost(value.host)
  const port = value.port === undefined ? { ok: true as const, value: undefined } : checkA2aPort(value.port)
  return {
    enabled: value.enabled,
    ...(host.ok && host.value !== undefined ? { host: host.value } : {}),
    ...(port.ok && port.value !== undefined ? { port: port.value } : {}),
  }
}

function parseP2pRelay(value: unknown): P2pRelaySettings | undefined {
  if (!isRecord(value) || typeof value.enabled !== "boolean") return undefined
  const url = value.url === undefined ? { ok: true as const, value: undefined } : checkP2pRelayUrl(value.url)
  const certPin = value.certPin === undefined ? { ok: true as const, value: undefined } : checkP2pRelayCertPin(value.certPin)
  return {
    enabled: value.enabled,
    ...(url.ok && url.value !== undefined ? { url: url.value } : {}),
    ...(certPin.ok && certPin.value !== undefined ? { certPin: certPin.value } : {}),
  }
}

function parseVoice(value: unknown): Settings["voice"] {
  if (!isRecord(value) || !Array.isArray(value.providers)) return undefined
  const line = (item: unknown, max: number): item is string => typeof item === "string" && item.trim() !== "" && item.length <= max
  const providers = value.providers.flatMap((item): VoiceProviderRecord[] => {
    const protocol = isRecord(item) ? VOICE_PROTOCOLS.find((name) => name === item.protocol) : undefined
    if (!isRecord(item) || protocol === undefined || typeof item.id !== "string" || !VOICE_ID.test(item.id) || !line(item.label, VOICE_LIMITS.label) || !line(item.voice, VOICE_LIMITS.voice) || typeof item.url !== "string") return []
    const checked = checkVoiceUrl(item.url, protocol)
    const models = Array.isArray(item.models) ? item.models.filter((model): model is string => line(model, VOICE_LIMITS.model)).slice(0, VOICE_LIMITS.models) : []
    const source = isRecord(item.from) && line(item.from.botId, 200) && line(item.from.providerId, 128) && line(item.from.label, 200) ? { botId: item.from.botId, providerId: item.from.providerId, label: item.from.label } : undefined
    return checked.ok && models.length > 0 ? [{ id: item.id, label: item.label, protocol, url: checked.url, models, voice: item.voice, ...(source === undefined ? {} : { from: source }) }] : []
  }).slice(0, VOICE_LIMITS.providers)
  const first = providers[0]
  if (first === undefined) return undefined
  const saved = isRecord(value.current) ? value.current : {}
  const chosen = providers.find((item) => item.id === saved.id && item.models.some((model) => model === saved.model))
  return { providers, current: chosen === undefined ? { id: first.id, model: first.models[0]! } : { id: chosen.id, model: saved.model as string } }
}

function settingsRecord(text: string | null): Record<string, unknown> {
  if (text === null) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch { /* never echo the file contents in a parse error */ }
  if (!isRecord(value)) throw new AgentApiError("unavailable", "settings.json is damaged or has an unexpected format. Restore a valid copy in the Flybots profile, then reopen Flybots.", 0)
  // This field selects the database. Falling back to the default could start an empty engine over a different directory.
  const path = value.dataDir
  if (path != null && path !== "" && !(typeof path === "string" && isAbsolute(path) && path.length <= MAX && !path.includes("\0"))) {
    throw new AgentApiError("unavailable", "The dataDir in settings.json is invalid. Restore the absolute path of your VoxLoom data directory and reopen Flybots.", 0)
  }
  return value
}

export function parseSettings(text: string | null): Settings {
  const record = settingsRecord(text)
  const sshAgentCards: Record<string, SshAgentCard> = Object.create(null)
  if (isRecord(record.sshAgentCards)) {
    for (const [key, card] of Object.entries(record.sshAgentCards)) {
      if (isRecord(card) && typeof card.ref === "string" && typeof card.origin === "string" && typeof card.tokenId === "string" &&
          typeof card.expiresAt === "number" && typeof card.revision === "number") {
        sshAgentCards[key] = { ref: card.ref, origin: card.origin, tokenId: card.tokenId, expiresAt: card.expiresAt, revision: card.revision, ...(typeof card.profileDigest === "string" && /^[a-f0-9]{64}$/u.test(card.profileDigest) ? { profileDigest: card.profileDigest } : {}), ...(typeof card.name === "string" && card.name.length <= 120 ? { name: card.name } : {}) }
      }
    }
  }
  const servers = parseServers(record.servers)
  const bots = parseBots(record.bots)
  const out: Settings = { servers, sshAgentCards, serverPeerPairs: parsePeerPairs(record.serverPeerPairs, servers), serverPeerCards: parsePeerCards(record.serverPeerCards), bots, acpBots: parseAcpBots(record.acpBots, new Set(bots.map(bot => bot.id))), quickAsk: parseQuick(record.quickAsk), managementOff: parseManagementOff(record.managementOff), onboarding: parseOnboarding(record.onboarding), agentIcons: parseAgentIcons(record.agentIcons), runImageNames: parseRunImageNames(record.runImageNames) }
  const account = parseAccount(record.account)
  if (account !== undefined) out.account = account
  const merged = record.mergedAgents
  if (account !== undefined && isRecord(merged) && merged.botId === account.id && Array.isArray(merged.agentIds)) out.mergedAgents = { botId: account.id, agentIds: merged.agentIds.filter((id): id is string => typeof id === "string" && OPAQUE_ID.test(id)).slice(0, 2_000) }
  const backup = account === undefined ? undefined : parseBackup(record.accountBackup, account.id)
  if (backup !== undefined) out.accountBackup = backup
  const visit = parseAccount(record.visit, VISIT_BOT_PREFIX)
  if (visit !== undefined) out.visit = visit
  if ((account !== undefined && account.id === record.homeBotId) || servers.some((server) => server.id === record.homeBotId && server.resident)) out.homeBotId = record.homeBotId as string
  if (out.homeBotId !== undefined && record.computerAccess === out.homeBotId) out.computerAccess = out.homeBotId
  if (record.desktopTools === true) out.desktopTools = true
  if (typeof record.currentComputer === "string" && /^(?:main|pc-[a-z0-9]{8,40})$/u.test(record.currentComputer)) out.currentComputer = record.currentComputer
  if (Array.isArray(record.qcaPeerGrants)) {
    const grants: QcaPeerGrant[] = []
    for (const row of record.qcaPeerGrants) {
      if (!isRecord(row)) continue
      const { botId, serverId, ownerAccountId, engineId, grantId } = row
      if (typeof botId !== "string" || !out.bots.some(bot => bot.id === botId && bot.managedQca && !bot.qcaGroupOnly)
        || typeof serverId !== "string" || !out.servers.some(server => server.id === serverId)
        || typeof ownerAccountId !== "string" || !OPAQUE_ID.test(ownerAccountId)
        || typeof engineId !== "string" || !OPAQUE_ID.test(engineId)
        || typeof grantId !== "string" || !OPAQUE_ID.test(grantId) || grants.some(grant => grant.botId === botId)) continue
      grants.push({ botId, serverId, ownerAccountId, engineId, grantId })
    }
    if (grants.length) out.qcaPeerGrants = grants
  }
  const collabGrantAt = parseCollabGrant(record.collabGrantAt)
  if (collabGrantAt !== undefined) out.collabGrantAt = collabGrantAt
  if (typeof record.voxloomBin === "string" && record.voxloomBin.trim() !== "" && record.voxloomBin.length <= MAX && !record.voxloomBin.includes("\0")) out.voxloomBin = record.voxloomBin.trim()
  if (typeof record.dataDir === "string" && record.dataDir !== "") out.dataDir = record.dataDir
  if (typeof record.dwsBin === "string") {
    const trimmed = record.dwsBin.trim()
    if (trimmed !== "" && isAbsolute(trimmed) && trimmed.length <= MAX && !trimmed.includes("\0")) out.dwsBin = trimmed
  }
  if (typeof record.quickAskShortcut === "string" && record.quickAskShortcut.length <= 64) out.quickAskShortcut = record.quickAskShortcut
  const proxy = parseProxy(record.proxy)
  if (proxy !== undefined) out.proxy = proxy
  const a2aSharing = parseA2aSharing(record.a2aSharing)
  if (a2aSharing !== undefined) out.a2aSharing = a2aSharing
  const p2pRelay = parseP2pRelay(record.p2pRelay)
  if (p2pRelay !== undefined) out.p2pRelay = p2pRelay
  if (isRecord(record.openArtifacts) && typeof record.openArtifacts.enabled === "boolean") out.openArtifacts = { enabled: record.openArtifacts.enabled }
  if (typeof record.stripImageMetadata === "boolean") out.stripImageMetadata = record.stripImageMetadata
  if (typeof record.appearOffline === "boolean") out.appearOffline = record.appearOffline
  const voice = parseVoice(record.voice)
  if (voice !== undefined) out.voice = voice
  if (isTheme(record.theme)) out.theme = record.theme
  if (typeof record.personId === "string" && PERSON_ID.test(record.personId)) out.personId = record.personId
  if (Array.isArray(record.friendAccepts)) {
    const ids = record.friendAccepts.filter((id): id is string => typeof id === "string" && FRIEND_REQUEST_ID.test(id)).slice(-100)
    if (ids.length > 0) out.friendAccepts = ids
  }
  return out
}

export function readSettings(file: string): Settings {
  return parseSettings(readProfileFile(file))
}

/** The engine switch for the bundled Open Artifacts skill: `FLYBOTS_OPEN_ARTIFACTS=0/1` wins over the setting;
 * absent both means the engine default (on), so no variable is set. */
export function openArtifactsEnv(prefs: Pick<Settings, "openArtifacts">, env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const fromEnv = env.FLYBOTS_OPEN_ARTIFACTS?.trim()
  if (fromEnv === "0" || fromEnv === "1") return { VOXLOOM_OPEN_ARTIFACTS: fromEnv }
  return prefs.openArtifacts === undefined ? {} : { VOXLOOM_OPEN_ARTIFACTS: prefs.openArtifacts.enabled ? "1" : "0" }
}

/** Setting first, then the environment variable (empty values do not count). */
export function resolveDataDir(settings: Pick<Settings, "dataDir">, env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (settings.dataDir !== undefined) return settings.dataDir
  const fromEnv = env.FLYBOTS_VOXLOOM_DATA_DIR?.trim()
  return fromEnv !== undefined && fromEnv !== "" && isAbsolute(fromEnv) ? fromEnv : undefined
}

/** Explicit DWS binary/script path: setting first, then `FLYBOTS_DWS_BIN` (must be absolute). */
export function resolveDwsBin(settings: Pick<Settings, "dwsBin">, env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (settings.dwsBin !== undefined) return settings.dwsBin
  const fromEnv = env.FLYBOTS_DWS_BIN?.trim()
  return fromEnv !== undefined && fromEnv !== "" && isAbsolute(fromEnv) && fromEnv.length <= MAX && !fromEnv.includes("\0") ? fromEnv : undefined
}

/** The accelerator to register: the setting, the default when unset, or null when the user turned the shortcut off. */
export const effectiveShortcut = (settings: Pick<Settings, "quickAskShortcut">): string | null => (settings.quickAskShortcut === undefined ? DEFAULT_SHORTCUT : settings.quickAskShortcut === "" ? null : settings.quickAskShortcut)

// ---------------------------------------------------------------- the store

export interface SettingsIo { read(): string | null; write(text: string): void }

export function fileSettingsIo(file: string): SettingsIo {
  return { read: () => readProfileFile(file), write: text => writeProfileFile(file, text) }
}

/** QCA projections are written during streaming. Keep their existing atomic cache writes off the durable settings path. */
export function fileCacheIo(file: string): SettingsIo {
  return {
    read() { try { return readFileSync(file, "utf8") } catch { return null } },
    write(text) {
      mkdirSync(dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      writeFileSync(temp, text, { mode: 0o600 })
      renameSync(temp, file)
      try { chmodSync(file, 0o600) } catch { /* best effort */ }
    },
  }
}

export function memorySettingsIo(initial: string | null = null): SettingsIo {
  let text = initial
  return { read: () => text, write: (next) => { text = next } }
}

export class SettingsStore {
  readonly #io: SettingsIo
  constructor(io: SettingsIo) { this.#io = io }

  read(): Settings { return parseSettings(this.#io.read()) }

  /** Applies `change` to the stored JSON object (keys this version does not know are kept) and writes it back. */
  update(change: (raw: Record<string, unknown>) => void): Settings {
    const record = settingsRecord(this.#io.read())
    change(record)
    const text = `${JSON.stringify(record, null, 2)}\n`
    const saved = parseSettings(text)
    this.#io.write(text)
    return saved
  }
}

/** Remember the port the A2A share listener actually bound, so a connection string exported to a phone stays
 * valid across restarts: the preferred port may be held by another engine on this machine, and the OS-assigned
 * fallback would otherwise change on every launch. Keeps any stored `enabled` intent; when none was stored,
 * records the effective default that made sharing run. Unknown fields and the host choice are preserved. */
export function rememberA2aPort(store: SettingsStore, port: number, enabled: boolean): void {
  if (store.read().a2aSharing?.port === port) return
  store.update(raw => {
    const sharing = isRecord(raw.a2aSharing) ? raw.a2aSharing : {}
    raw.a2aSharing = { ...sharing, enabled: typeof sharing.enabled === "boolean" ? sharing.enabled : enabled, port }
  })
}
