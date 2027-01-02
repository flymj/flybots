// View types that cross the IPC boundary. They are deliberately narrower than the SDK's types: the main process
// projects SDK objects into these (src/main/project.ts), so nothing the renderer must not hold (an origin it could
// call, a key, an executor entry point, unknown server fields) can reach it by accident.
import type { LoggedRunEvent } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { Theme } from "./theme.ts"

export type { LoggedRunEvent }

/** `{code, message}` is all an error shows across IPC: never a stack trace, a path or a key. */
export interface IpcError { code: string; message: string }
export type Result<T> = { ok: true; value: T } | { ok: false; error: IpcError }

export const SIDECAR_STATES = ["not_installed", "starting", "attached", "running", "already_running_elsewhere", "failed", "stopped"] as const
export type SidecarStateName = typeof SIDECAR_STATES[number]

/** What `voxloom up` reported when it was ready. Only known for a sidecar this app started. */
export interface ReadyInfo {
  executor: string
  model: "ready" | "missing"
  agent: string | null
}

export interface SidecarView {
  /** Set when the `voxloom` in use is the one packaged with this app (its checksum was verified before it was used). */
  bundled?: { version: string | null }
  state: SidecarStateName
  /** `failed`: why; `starting`: a restart note, when this is not the first start. */
  reason?: string
  /** `not_installed`: every place the binary was looked for. */
  searched?: string[]
  ready?: ReadyInfo
  /** Set when this VoxLoom runs on a server reached over ssh: the destination the user gave. */
  remote?: string
  /** `starting`: `installing` while the engine is being copied to its server (the first time, or after an update), `backup` while it copies the data an older version left. */
  step?: "installing" | "backup"
}

export interface AppStatus {
  sidecar: SidecarView
  /** The VoxLoom key: `ok`, `not_logged_in` (a state, not a crash), or `unknown` before the first attempt. */
  login: "ok" | "not_logged_in" | "unknown"
  /** Set when the user chose a data directory (setting or environment), so fix commands can name it. */
  dataDir: string | null
  /** The global quick-ask shortcut: whether the system accepted it (a failure is shown, never swallowed). */
  shortcut: ShortcutStatus
  versions: { app: string; sdk: string; apiMajor: number; apiRevision: number }
  /** The same facts for every server the user added, by bot id (absent: none). */
  servers?: Record<string, ServerStatus>
  /** The server chosen as the main computer, by bot id (absent: this computer). */
  homeBotId?: string
  /** The account this computer is signed in to; its engine is in `servers` too. */
  account?: AccountView
  /** The latest merge of this computer's Agents into the account, since Flybots was opened. */
  merge?: AccountMergeView
  /** What of the account is kept on this computer; absent without an account. */
  accountBackup?: AccountBackupView
  /** The Agents of this computer that are in the account too, by their ids here. */
  mergedAgents?: string[]
  /** The account server this build or the environment names. */
  defaultAccountServer?: string
  /** Once the main computer (this one or another) answered. */
  computers?: ComputersView
  /** The programs an Agent operates this computer's apps and browser with. */
  desktopTools?: DesktopToolsView
  /**
   * `VOXLOOM_*` variables of the user's environment the packaged engine was started without, because they wire another VoxLoom
   * install (names only, never values). Absent: none, or the engine is not the packaged one.
   */
  droppedEnv?: string[]
  /** The engine in use has its own `voxloom` command for Agents' shells (first on their PATH). */
  engineCommand?: boolean
}

/** Agents of this computer on their way into the account ({@link AppStatus.account}), or how the last time went. */
export interface AccountMergeView {
  /** The account they go to, by its bot. */
  botId: string
  state: "running" | "done"
  startedAt: number
  /** How many there are; null while that is being found out. */
  total: number | null
  /** The one that is being brought over. */
  current?: string | undefined
  /** Turns brought over this time. */
  turns: number
  agents: MergedAgentView[]
  /** Why it stopped before the end. */
  problem?: string
}
/** The account's Agents that this computer can go on with while the account's server is away. */
export interface AccountBackupView {
  on: boolean
  running: boolean
  /** When everything was last here. */
  at?: number
  problem?: string
  /** By their ids in the account and here. `copy`: the one here was made for this; otherwise it is this computer's own, which was merged into the account. */
  copies: { there: string; here: string; copy: boolean }[]
  /** The ones here (by their ids here) that were used while the account was away, and hold turns it does not have yet. */
  away: string[]
}
export interface MergedAgentView {
  name: string
  /** Its name in the account, where that one was taken. */
  nameThere?: string
  turns: number
  /** Turns the account did not take. */
  lost?: number
  /** Why it is not over there completely. */
  problem?: string
  notes: string[]
}
export interface AccountView { botId: string; origin: string; serverName: string; username: string }
/** This computer as the one others sign in to: the public address (null: not open), and the local port its https front passes requests to. */
/** A copy of this computer's Agents, conversations and settings from before an upgrade, or from before a restore replaced them. */
export interface UpgradeBackupView { id: string; at: number; reason: "upgrade" | "restore"; bytes: number }
export interface UpgradeBackupsView { backups: UpgradeBackupView[]; /** The last upgrade had no room for one. */ skipped?: { at: number; neededBytes: number } }

/** A code that signs one more computer or phone in: works once, until `expiresAt`. The page shows it and does not keep it. */
export interface SignInCodeView { code: string; expiresAt: number; qrPixels?: A2aShareQrPixels }
/** `computer`: the name of the one that signed in with it. */
export type SignInCodeState = { state: "open" } | { state: "used"; computer: string } | { state: "ended" }
export interface AccountHostView { origin: string | null; port: number; /** While it is not open, or when `moved`: this computer's address in the local network. */ suggested?: string; /** `origin` is an address this computer does not have any more. */ moved?: true; username?: string; /** The engine was not started by Flybots, so the person has to restart it. */ restartNeeded?: true; /** The engine runs without it: another program has the port. */ notListening?: true; /** A team code does not make an account here. */ noNewAccounts?: true }

/** Choices of {@link ComputersView} that are not a computer's id. */
export const THIS_COMPUTER_CHOICE = "self"
export const MAIN_COMPUTER = "main"
/** The computers the Agent on the main computer can work on, and which one the person is on. */
export interface ComputersView {
  /** False: the engine on the main computer is too old for this. */
  supported: boolean
  /** This computer: the main one itself, not shared, or its agent's state. */
  self: { state: "main" | "off" | "connecting" | "connected"; detail?: string }
  selfId?: string
  computers: { id: string; name: string; platform: string; connected: boolean; /** Its person lets the Agent work there. */ access: boolean; /** It signed in to the account itself. */ signedIn: boolean; lastSeenAt: number }[]
  /** What was picked here: `self`, `main` or an id. */
  choice: string
  /** Where the next message works: an id, or null for the main computer. */
  current: string | null
}

/** `missing`: this build of Flybots carries none. `needsPermission`: on, but macOS does not let Flybots operate other apps yet. */
export interface DesktopToolsView { state: "on" | "off" | "missing"; needsPermission?: true }

export interface ServerPeerPairView {
  firstBotId: string
  secondBotId: string
  enabled: boolean
  state: "off" | "connecting" | "ready" | "failed"
  reason: string | null
}

export interface PeerConnectionsView {
  serverPairs: ServerPeerPairView[]
  qca: Array<{ botId: string; label: string; serverId: string | null; ready: boolean; reason?: string }>
}

/** A server's engine, as `AppStatus` tells it for the one on this machine. */
export interface ServerStatus { sidecar: SidecarView; login: "ok" | "not_logged_in" | "unknown"; collaboration?: boolean; cardsRevision?: number; collaborationProblem?: string; /** Its engine stays when Flybots closes, and other computers may be using it. */ resident?: true }

/** Changes whenever any engine (this machine's or a server's) changes state or login: what a list of all bots depends on. */
export const enginesKey = (status: AppStatus | null): string =>
  status === null ? "" : [`${status.sidecar.state}:${status.login}`, ...Object.entries(status.servers ?? {}).map(([id, server]) => `${id}:${server.sidecar.state}:${server.login}:${server.cardsRevision ?? 0}`)].join(",")

/** Whether the engine behind this bot can be called now. */
export function engineReady(status: AppStatus | null, botId: string | null): boolean {
  const own = statusFor(status, botId)
  return own !== null && (own.sidecar.state === "running" || own.sidecar.state === "attached") && own.login !== "not_logged_in"
}

/** The status as it reads for one bot: a bot on a server gets its server's engine, every other bot the one on this machine. */
export function statusFor(status: AppStatus | null, botId: string | null): AppStatus | null {
  const server = status === null || botId === null ? undefined : status.servers?.[botId]
  return status === null || server === undefined ? status : { ...status, ...server, dataDir: null }
}

/** `registered`: the system accepted it. `failed`: it was refused (usually taken by another app). `off`: not configured or turned off. */
export interface ShortcutStatus { accelerator: string; state: "registered" | "failed" | "off"; reason?: string }

export interface BotCapabilities {
  /** The backend keeps a shared Agent session and can list conversations. */
  conversations: boolean
  /** The backend has approvals the user can decide in the app. */
  approvals: boolean
  /** The backend streams token deltas (otherwise only committed bodies arrive). */
  streaming: boolean
  /** A conversation id only groups runs (A2A `contextId`); the peer keeps no history of its own. */
  taskGrouping: boolean
  /** The server can export and import portable Agent bundles (Agent API revision 3; `supportsBundles`). */
  bundles: boolean
  /** The server accepts `management` on a run (Agent API revision 4; `supportsManagement`). Always false for an A2A bot. */
  management: boolean
  /** The server holds Changes the owner can list, confirm and undo (`supportsChanges`). Always false for an A2A bot. */
  changes: boolean
  /** The owner door decides the Agent's own configuration proposals and held MCP calls (`supportsHostApprovals`). Always false for an A2A bot. */
  hostApprovals: boolean
  /** The server lists the owner's installed library skills (`supportsLibrarySkills`). Always false for an A2A bot. */
  librarySkills: boolean
  /** A Change can carry owner-typed secret fields and the server lists the tools an app may call (`supportsChangeFields`; Agent API 1.4.3). Always false for an A2A bot. */
  changeFields: boolean
  /** The server answers what a run did: thinking, tool calls and calls to other Agents (`supportsActivity`; Agent API 1.4.4). Always false for an A2A bot. */
  activity: boolean
  chatTimeline?: boolean
  steer?: boolean
  /** The server offers group chat (`supportsGroups`; Agent API capability `groups`). Absent for an A2A bot. */
  groups?: boolean
  /** The server lists the models an Agent can be given (`supportsModels`; Agent API capability `models`). Always false for an A2A bot. */
  models: boolean
  /** The server exposes model provider management over Agent API (`supportsProviders`). */
  providers?: boolean
  /** The server exposes Agent routine/schedule listing (`supportsSchedules`). */
  schedules?: boolean
  /** Owned Agent management of external DingTalk group duties. */
  dingTalkDuties?: boolean
  /** The engine runs DingTalk conversation robots and shows their chats (`supportsDingTalkRobots`). */
  dingTalkRobots?: boolean
  /** Owner-scoped Digital Twin pending reply draft approvals (`GET /twin-drafts`). */
  twinDrafts?: boolean
  /** The server supports generic background async monitors (`supportsWatches`). */
  watches?: boolean
  /** The server can preview/import first-class `kind: "a2a"` Agents (`supportsA2aImport`). */
  a2aImport?: boolean
  /** The server can list/revoke A2A invites (`supportsA2aInvites`). */
  a2aInvites?: boolean
  /** The server exposes per-Agent inbound A2A inbox ("Activity elsewhere") and invite labels/wake settings (SDK 1.5.2, `supportsA2aInbox`). */
  a2aInbox?: boolean
  /** The server exposes global + per-Agent three-tier inbound A2A routing policy (SDK 1.5.3, `supportsA2aInboundPolicy`). */
  a2aInboundPolicy?: boolean
  /** The server supports personal MCP OAuth browser loopback authorization (`supportsMcpOAuth`). */
  mcpOAuth?: boolean
  /** The server supports inspecting individual skills in the library (`supportsSkillInspect`). */
  skillInspect?: boolean
  /** The server supports inspecting an owned Agent's private & inherited skills (`supportsAgentSkills`). */
  agentSkills?: boolean
  /** The server supports listing and testing account MCP servers (`supportsMcpManagement`). */
  mcpManagement?: boolean
  /** The server supports listing/managing allowed skill source hostnames (`supportsSkillSourceHosts`). */
  skillSourceHosts?: boolean
  /** The server pushes account change hints (`supportsAccountEvents`): the page then reads on a hint and polls only as a slow safety net. */
  accountEvents?: boolean
  /** The server keeps group learning apart from the Agent's memory and offers pins and the Dream report's group sections (`supportsGroupMemory`). */
  groupMemory?: boolean
  /** The server exposes owner-door personal memory inspection and editing (`supportsPersonalMemory`). */
  personalMemory?: boolean
  /** The server takes files and pictures in groups (`supportsGroupFiles`). */
  groupFiles?: boolean
  /** Groups with other people (SDK 1.4.22): invitations, people, presence, the owner's controls and drafts. */
  groupInvitations?: boolean
  /** Free conversation (routing `open`, with `unbounded`), `@all` and Stop in groups (SDK 1.4.25, `supportsGroupOpenRouting`). */
  groupOpenRouting?: boolean
  /** The server takes an Agent its owner imported over A2A as a group member (SDK 1.4.26, `supportsGroupA2aMembers`). */
  groupA2aMembers?: boolean
  /** The server takes pictures in an ordinary conversation's run (`supportsRunImages`). */
  runImages?: boolean
  /** The server supports binary file uploads (`POST /uploads`, `fileRefs`) for runs up to 25 MiB (`supportsRunUploads`). */
  runUploads?: boolean
  /** The server supports operator-configured image generation providers (`supportsImagegen`). */
  imagegen?: boolean
  /** Image generation and realtime voice can use the key a chat provider already has (`supportsProviderKeyReuse`). */
  providerKeyReuse?: boolean
  /** Contacts with people on other computers (`supportsContacts`). */
  contacts?: boolean
  /** 1-click direct chat with active contacts (`supportsContactChat`). */
  contactChat?: boolean
  /** Per-contact Agent grants and A2A over the contact link (`supportsContactGrants`). */
  contactGrants?: boolean
  /** Group invitations from the contact list (`supportsContactGroups`). */
  contactGroups?: boolean
  /** Key-dialed P2P relay transport (`supportsP2pRelay`). */
  p2pRelay?: boolean
}

export interface HostEnvironmentToolView {
  id: string
  cli: string
  binary: string
}

export interface HostEnvironmentView {
  mode: "host" | "isolated"
  detectedTools: HostEnvironmentToolView[]
}

export interface BotView {
  qcaGroupOnly?: true
  id: string
  kind: "voxloom" | "a2a" | "acp"
  name: string
  /** Null until the backend could be asked (sidecar not ready, not logged in). */
  capabilities: BotCapabilities | null
  /** Read-only host CLI sharing status and detected tools reported by a VoxLoom backend. */
  hostEnvironment?: HostEnvironmentView
  /** Why the backend cannot be used now, in words. */
  problem?: string
  /** Only user-added bots can be removed; the local VoxLoom cannot. */
  removable: boolean
  /** A key is stored for this bot (the key itself never leaves the main process). */
  hasKey: boolean
  /** A standing collaboration authorization is held for this managed Qoder connection: both directions, until revoked. */
  collabGrant?: boolean
  /** The host of a user-added bot's address (never the address itself). */
  host?: string
  /** Set for bots that run on a server the user added: the ssh destination. Their state is in `AppStatus.servers`. */
  server?: string
}

/** Answer of `bots.test`: the agent card was read, or why not. */
export type BotTestResult =
  | { ok: true; name: string; description: string; streaming: boolean; /** The key was sent and the bot did not refuse it (false: no key given, or the bot cannot tell). */ keyVerified: boolean }
  | { ok: false; code: string; message: string }

export type ProxyMode = "system" | "direct" | "manual"

export interface ProxySettings {
  mode: ProxyMode
  httpProxy?: string
  httpsProxy?: string
  noProxy?: string
}

export interface A2aInterfaceOption {
  name: string
  address: string
}

export interface A2aSharingSettings {
  enabled: boolean
  host?: string
  port?: number
}

export interface A2aSharingView {
  enabled: boolean
  host: string | null
  port: number | null
  /** The automatic listener's canonical and live origins stay in main. */
  activePort: number | null
  discovery?: "off" | "offline" | "unavailable" | "active"
  /** Non-loopback local IPv4 interfaces detected on this machine. */
  interfaces: A2aInterfaceOption[]
}

export interface P2pRelaySettings {
  enabled: boolean
  url?: string
  certPin?: string
}

export interface P2pRelayView {
  enabled: boolean
  url: string | null
  certPin: string | null
  /** Live relay state reported by the local VoxLoom engine when running. */
  configured: boolean
  connected: boolean
  mode?: "external" | "local"
}

export interface ReleaseUpdateView {
  state: "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "downloaded" | "error"
  currentVersion: string
  currentCommit: string | null
  latestVersion: string | null
  latestCommit: string | null
  releasedAt: string | null
  notes: string | null
  filename: string | null
  sizeBytes: number | null
  downloadedBytes: number
  canInstallInPlace: boolean
  checkedAt: number | null
  message: string | null
}

export interface SettingsView {
  canCheckForUpdates?: true
  shortcut: ShortcutStatus
  /** The shortcut in use when none is configured. */
  defaultShortcut: string
  voxloomBin: string | null
  dataDir: string | null
  dwsBin: string | null
  /** Whether keys of added bots can be stored here (the system's secure storage is usable). */
  keyStorage: "available" | "unavailable"
  /** The system's actual state, read now (not a stored wish). */
  launchAtLogin: LaunchAtLoginView
  proxy: ProxySettings
  a2aSharing: A2aSharingView
  /** C3 key-dialed P2P E2E relay setting and live status. */
  p2pRelay?: P2pRelayView
  /** Remove location and camera data from JPEG and PNG pictures before they are sent (on by default). */
  stripImageMetadata: boolean
  /** "Appear offline in groups" (group chat G5): the people of a group see this person as offline whatever the app does. */
  appearOffline: boolean
  /** The colour theme (default `system`). */
  theme: Theme
}

/** `supported: false` carries the reason (running from source, no launcher, an unsupported session). */
export type LaunchAtLoginView = { supported: true; enabled: boolean; note?: string } | { supported: false; enabled: false; reason: string }

/** Where the quick-ask window's last selection and its conversations are remembered (settings.json). */
/** The conversations whose management switch is off (default on); a per-viewer convenience kept in settings.json, safe to lose. */

export interface QuickPrefs {
  selection: { botId: string; agentRef: string } | null
  /** `botId|agentRef` to the conversation id of that bot/Agent's quick-ask conversation. */
  conversations: Record<string, string>
}

/** A conversation the quick-ask window asks the main window to show. */
export interface OpenTarget { botId: string; agent: { ownerAccountId: string; agentId: string }; conversationId: string }

export interface AgentView {
  ref: string
  ownerAccountId: string
  agentId: string
  name: string
  ownerLabel?: string
  enabled: boolean
  /** The signed-in account owns this Agent (only an owner can export it). Always false for an A2A bot's Agent. */
  owned: boolean
  /** The icon the user picked for this Agent in this app (one of `AGENT_ICONS`); absent: none was picked. */
  icon?: string
  /** Which model it uses: only for the signed-in owner's own VoxLoom Agents, and only when the server says. */
  model?: AgentModelView
  /** The owner's thinking-effort override (`none` = off, `auto` = the runtime chooses, null = the model's default); owner rows only, when the server says. */
  thinkingEffort?: string | null
  /** The user may start runs on this Agent. */
  callable: boolean
  callableReason?: string
  /** Attached skill names (owned local Agents only; never includes filesystem paths). */
  skills?: string[]
  /** Mounted MCP server ids (owned local Agents only). */
  mcpServers?: string[]
  /** Configured workspace folder count (owned local Agents only; never includes paths). */
  workspaceCount?: number
  /** Whether the Agent runs locally on VoxLoom or proxies a remote A2A provider. */
  kind?: "local" | "a2a"
  /** Agent revision for optimistic concurrency on updates/refresh/delete. */
  revision?: number
  /** Sanitized remote provider summary when `kind === "a2a"` (never contains tokens). */
  publicProfile?: { description: string; skills: Array<{ id: string; name: string; description: string; tags: string[]; examples: string[] }> }
  a2aSummary?: AgentA2aSummaryView
}

export interface ConversationView {
  id: string
  agent: { ownerAccountId: string; agentId: string }
  title: string
  runCount: number
  createdAt: number
  lastActivityAt: number
  busy: boolean
}

/** What a host approval is about, from the server's typed fields (revision 4). Shown as text, never as markup. */
export type ApprovalDetail =
  | { kind: "mcp_tool"; agentName: string; server: string; tool: string; args: string; level: "write" | "high"; reason?: "destructive" | "external_send"; expiresAt: number }
  | { kind: "agent_config" | "agent_skills" | "control_tool" | "agent_create" | "agent_delete"; items: ChangeItemView[]; expiresAt: number }

export interface ApprovalView {
  approvalId: string
  target?: string
  effect?: string
  /** Only an older VoxLoom may refuse it (the server answers `confirmation_required`). */
  consoleOnly: boolean
  /** The approval's own CAS revision: a host approval is decided with it, not with the run's (`hostApprovals`). */
  revision?: number
  detail?: ApprovalDetail
  /** The server marked this kind standing-eligible (design D5); the scope says exactly what "always" would cover. Absent: no standing offer. */
  standingEligible?: true
  standingScope?: StandingScopeView
  /** An Agent's own proposal to create an Agent on a named machine (`agentPlacement`): see PlacementView. */
  placement?: PlacementView
}

// ---------------------------------------------------------------- standing approvals (design D5)

/** `approve_always` approves this one item AND asks the backend for a standing approval of its (agent, tool-class) scope. */
export type ApprovalDecision = "approve" | "reject" | "approve_always"

/** Exactly what a standing approval covers: one Agent and one class of tool. Shown on the card before the owner chooses "always". */
export interface StandingScopeView {
  ownerAccountId: string
  agentId: string
  agentName: string | null
  toolClass: string
  label: string
}

/** A standing approval as Settings lists it: who, what class, when it was granted, and when it lapses (null: until revoked). */
export interface StandingApprovalView {
  approvalId: string
  ownerAccountId: string
  agentId: string
  agentName: string | null
  toolClass: string
  label: string
  createdAt: number
  expiresAt: number | null
  /** When the owner revoked it; null while active. Revoked rows are history, never re-granted by an expiry edit. */
  revokedAt: number | null
}

export type StandingListOutcome =
  | { status: "ok"; approvals: StandingApprovalView[] }
  | { status: "unsupported"; reason: string }

/** What asking the backend for the standing rule did. A failure never hides the change that was already approved. */
export type StandingSetOutcome =
  | { status: "created"; scope: StandingScopeView }
  | { status: "failed"; message: string }

/** Classes that must never become standing approvals (design D5), whatever a server marks. One-off installs stay one-off too. */
const STANDING_DENIED = new Set(["delete_agent", "forget_memory", "remove_library_skill", "install_library_skill", "revoke_a2a_invite", "connect_account", "disconnect_account", "update_model_provider", "rotate_model_provider_key", "remove_model_provider"])
export function standingClassDenied(toolClass: string): boolean {
  const name = toolClass.startsWith("voxloom_admin.") ? toolClass.slice("voxloom_admin.".length) : toolClass
  return STANDING_DENIED.has(name) || /(^|[_\-.])(delete|remove|revoke|forget|publish|credential|audience|disconnect)([_\-.]|$)/.test(name)
}

/**
 * The standing fields a view may carry, from the server's own record. Integration point (D5): VoxLoom writes
 * `standingEligible: true` and `standingScope: { toolClass, label?, agentName? }` on eligible Change/approval records;
 * without both, and without an Agent to scope to, nothing crosses. Destructive classes never cross.
 */
export function standingViewOf(raw: Record<string, unknown>, agent: { ownerAccountId: string; agentId: string } | null): { standingEligible?: true; standingScope?: StandingScopeView } {
  if (raw.standingEligible !== true || agent === null) return {}
  // Physical DWS outbound gate and external_send/destructive MCP approvals never become standing approvals.
  if (raw.serverId === "dws" || raw.reason === "external_send" || raw.reason === "destructive") return {}
  // The record's own tool is checked too: a destructive action never crosses as eligible, whatever its scope claims.
  if (typeof raw.tool === "string" && standingClassDenied(raw.tool)) return {}
  const scope = raw.standingScope
  if (typeof scope !== "object" || scope === null) return {}
  const record = scope as Record<string, unknown>
  const toolClass = typeof record.toolClass === "string" ? record.toolClass.trim() : ""
  if (toolClass === "" || toolClass.length > 120 || standingClassDenied(toolClass)) return {}
  // The canonical scope also carries the record's own tool; check it too so a destructive tool never crosses via scope alone.
  if (typeof record.tool === "string" && standingClassDenied(record.tool)) return {}
  const named = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 200) : null)
  return { standingEligible: true, standingScope: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, agentName: named(record.agentName) ?? named(raw.agentName), toolClass, label: named(record.label) ?? toolClass } }
}

// ---------------------------------------------------------------- Changes (Agent API revision 4)

export type ChangeStateName = "pending" | "approved" | "applied" | "rejected" | "expired" | "stale" | "failed"
/** `unknown`: a state a newer server adds; the card says so instead of guessing. */
export type ChangeStateView = ChangeStateName | "unknown"
export const CHANGE_STATES: readonly ChangeStateName[] = ["pending", "approved", "applied", "rejected", "expired", "stale", "failed"]

export interface ChangeItemView { label: string; action: "set" | "add" | "change" | "remove"; before: string; after: string; /** The full value where `after` was clipped. */ text?: string }
/** What only the owner can supply: collected in the secure-input window, never in the chat window. */
/** `kind: "file"`: the value is the content of a credential file (multi-line, up to 64 KiB). Only the name, label and kind cross; never a value. */
export interface ChangeFieldView { name: string; label: string; secret: boolean; kind?: "file" }

/** A Change as the card needs it: host-written fields only, whitelisted and bounded. It carries no tool name and no arguments. */
export interface ChangeView {
  changeId: string
  /**
   * What the Change is about, as far as the app acts on it (decided in the main process from the tool; the page never sees the tool):
   * `instructions` is a change of an Agent's instructions (it ends setup mode), `agents` changes the Agent list or its displayed configuration,
   * `models` changes the model catalog (providers, their models, the default).
   */
  affects: "instructions" | "agents" | "models" | null
  origin: "model" | "app"
  runId?: string
  summary: string
  items: ChangeItemView[]
  /** Non-empty: the Change needs a value only the owner can type. */
  fields: ChangeFieldView[]
  tier: "direct" | "confirm"
  state: ChangeStateView
  /** The decision must quote it; the page passes it back unchanged. */
  digest: string
  createdAt: number
  expiresAt: number
  undoable: boolean
  undoneAt: number | null
  outcome: string | null
  failureCode?: string
  /** Set in main process when this Change created or references an OAuth MCP server that can be authorized in browser. */
  oauthServerId?: string
  /**
   * The secure window opens by itself when this Change arrives in the conversation on screen (decided in the main process from the tool):
   * the user asked for the connection in this very message, and the values are the next step. The card stays as the way back to it.
   */
  opensInput?: true
  /** The server marked this kind standing-eligible (design D5); the scope says exactly what "always" would cover. Absent: no standing offer. */
  standingEligible?: true
  standingScope?: StandingScopeView
  /** A proposal to create an Agent on a named machine (`agentPlacement`), resolved in the main process: see PlacementView. Absent: the Change names no machine. */
  placement?: PlacementView
}

/**
 * The machine a proposed new Agent is meant for. `name` is what the proposer wrote (data: one line, at most 80 characters).
 * `target` is decided in the main process from the machines Flybots runs bots on (this computer is "desktop"; a server is named as the
 * user named it; case does not matter): `here` is the machine the proposal already lives on, `{ botId, name }` another machine Flybots knows
 * (`name` is the user's name for it), `unknown` a name no machine of Flybots has.
 */
export interface PlacementView { name: string; target: "here" | { botId: string; name: string } | "unknown" }

/** An Agent created on another machine for a placed proposal, and what became of the proposal on the engine it was made on. */
export interface PlacedView {
  /** The bot (machine) the Agent now lives on, and its name for the user. */
  botId: string
  machine: string
  agent: NewAgentRef
  /** The proposal on the proposing engine was rejected (the Agent exists only there). False: the Agent exists, the rejection failed; `message` says what to do. */
  rejected: boolean
  message?: string
}

/** What a decision or an undo did. `refreshed`: the server refused it because the Change had moved on; here is its current state, nothing was applied. */
export type ChangeActionOutcome =
  | { status: "done"; change: ChangeView; /** Present only for `approve_always`: what creating the standing rule did. */ standing?: StandingSetOutcome }
  /** "Create on <machine>": the Agent was created on the other machine and the proposal here was rejected (see PlacedView). `change` is the proposal as it stands now. */
  | { status: "placed"; placed: PlacedView; change: ChangeView }
  | { status: "refreshed"; reason: "confirmation_mismatch" | "revision_conflict"; change: ChangeView }

// ---------------------------------------------------------------- management

/** Why a message went without the control plane. `scope_required` is not here: that run is refused, with the reason in the error. */

export type RunOutcomeKind = "notify" | "silent" | "needs_decision" | "failed" | "uncertain"
/** `wake`: a turn the engine started to wake the Agent when background work it launched finished (no user message; `TurnView.wake` says what). */
export type TurnOrigin = "user" | "routine" | "wake"
/** What a wake turn is about: a background task, a Watch, or an inbound A2A exchange, by its own short title. */
export interface WakeView { kind: "background" | "watch" | "a2a"; title: string }

/** A run as the UI needs it. `status` is the server's, unknown values included. */
export interface RunFailureView {
  reasonCode?: string
  modelFailureLine?: string
}

export interface RunViewModel {
  runId: string
  status: string
  /** Send it back unchanged as `expectedRevision`. */
  revision: number
  title: string
  input: string
  question: string | null
  resultText: string | null
  approvals: ApprovalView[]
  cancellationRequested: boolean
  conversation: string | null
  createdAt: number
  /** The Changes this run's model proposed (revision 4). Empty on an older server. */
  changes: ChangeView[]
  completedAt?: number
  /** What the run came to once final or waiting (`silent` means proactive work with nothing to show). */
  outcomeKind?: RunOutcomeKind
  /** Durable failure reason and content-free failure detail for a failed run. */
  failure?: RunFailureView
  /** Present after an `approve_always` decision: what creating the standing rule did (design D5). */
  standing?: StandingSetOutcome
  /** Present after "Create on <machine>" decided an approval: where the Agent was created (see PlacedView). */
  placed?: PlacedView
  /** Inbound files attached to this run (name, mediaType, sizeBytes). */
  files?: RunFileView[]
  /** Output file artifacts published by this run (images, SVGs, PDFs, reports), each with a window-scoped handle. */
  artifacts?: RunArtifactView[]
  /** Other Agents' answers shown as their own messages in this run, oldest first (`peerReplies`, engine 1.4.28); absent when there are none. */
  peerReplies?: PeerReplyView[]
}

export interface RunArtifactView {
  /** Window-scoped opaque handle (`flybots-blob://<handle>` for images/SVG previews, and for Save as / Open). */
  handle: string
  artifactId: string
  revisionId: string
  name: string
  description?: string
  mediaType: string
  sizeBytes: number
  kind: "image" | "svg" | "file"
  typeWords: string
  source?: { kind?: string; model?: string; provider?: string }
}

/** The answer of `runs.start`: the run, and whether main asked the server for the control plane for it (decided there, never by the page). */
export type RunStartView = RunViewModel & {
  /** Main attached the setup-interview note to this run (the conversation is in setup mode and the run asks for management). */
  onboarding: boolean
  /** The pictures main sent with this run, for the user's bubble (a preview handle each; the engine does not return them later). */
  images?: RunImageView[]
  /** Non-image files sent with this run, for the user's bubble. */
  files?: RunFileView[]
}

export interface ChatProgressNote { id: string; at: number; text: string }
/** A picture sent with a run: its name, and a preview handle while this window still holds it (the engine does not return pictures: later, only the name is known). */
export interface RunImageView { name: string; previewHandle?: string }
export interface RunFileView { name: string; mediaType: string; sizeBytes: number }
/**
 * Another Agent's answer shown in this turn as that Agent's own message (the user asked the Agent of the turn to ask or talk to it; the Agent does not repeat it).
 * `agent` is the pair the page already holds from the Agent list; `remote`: an imported (A2A / Qoder) Agent. `callId` de-duplicates a live event against the run view.
 */
export interface PeerReplyView { callId: string; agent: { ownerAccountId: string; agentId: string }; name: string; remote: boolean; text: string; at: number }
export interface TurnView { input: string; run: RunViewModel; origin?: TurnOrigin; wake?: WakeView; progress?: ChatProgressNote[]; steers?: ChatProgressNote[]; images?: RunImageView[]; files?: RunFileView[] }

export interface AgentExchangeView {
  id: string
  direction: "outgoing" | "incoming"
  conversationId: string | null
  peerRef: string
  peerName: string | null
  firstAt: number
  lastAt: number
  count: number
  state: string
  /** Incoming, newest ones: what this Agent was asked, what it answered or asked back, and its own run (`runActivity`). Null on an older engine. */
  request: string | null
  result: string | null
  question: string | null
  childRunId: string | null
}

// ---------------------------------------------------------------- run activity (what a run did)

export const ACTIVITY_TOOL_PHASES = ["called", "completed", "failed", "cancelled", "waiting_approval"] as const
export type ActivityToolPhase = typeof ACTIVITY_TOOL_PHASES[number]
/** One step of a run, whitelisted and bounded by the main process: shown as text, never as markup. `seq` orders the steps of one run; `at` is Unix milliseconds. */
export type ActivityItemView =
  | { seq: number; at: number; kind: "thinking"; text: string }
  | { seq: number; at: number; kind: "tool"; phase: ActivityToolPhase; name: string; callId?: string; input?: string; summary?: string; output?: string; errorCode?: string }
  | { seq: number; at: number; kind: "notice"; code: "model_failover" | "model_retry" }

/** A call the run made to another Agent. `childRunId`: that Agent's own run, whose activity can be asked for the same way. */
export interface AgentCallView {
  callId: string
  agentName: string | null
  /** The other Agent runs somewhere else (A2A): there is no run of it here to look into. */
  remote: boolean
  state: string
  detached: boolean
  childRunId: string | null
  createdAt: number
  updatedAt: number
  reason: string | null
  request: string
  result: string | null
  question: string | null
}

/** A page of a run's activity. `nextAfter` goes back as `after`; `agentCalls` is always the whole current list. */
export interface RunActivityView { items: ActivityItemView[]; agentCalls: AgentCallView[]; nextAfter: number; hasMore: boolean }

/** One observed model turn's usage and timing counters (pure numbers only; never text, paths or secrets). */
export interface RunTurnMetricsView {
  inputTokens: number
  outputTokens: number
  contextTokens: number
  cacheHitRatio: number | null
  cacheReadTokens: number | null
  cacheDenominatorTokens: number | null
  cacheMissTokens: number | null
  modelMs: number | null
  inputTokPerSec: number | null
  outputTokPerSec: number | null
  at: number
}

/** Compact runtime telemetry summary for the active conversation's inspected runs. */
export interface RunMetricsView {
  status: "observed" | "unavailable"
  calls: number
  latest: RunTurnMetricsView | null
  totals: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheDenominatorTokens: number
    cacheHitRatio: number | null
    modelMs: number
    inputTokPerSec: number | null
    outputTokPerSec: number | null
  } | null
}

/** Messages on a run's channel. `end` is last: the final run view, or why the stream broke. */
export type RunStreamMessage =
  | { type: "event"; event: LoggedRunEvent }
  | { type: "end"; run: RunViewModel | null; error: IpcError | null }

export const isTerminalStatus = (status: string): boolean => status === "completed" || status === "failed" || status === "cancelled"

// ---------------------------------------------------------------- Agent bundles (.vxagent)

export type BundleMemoryChoice = "none" | "agent" | "agent+person"
export type BundleKnowledgeChoice = "none" | "describe"

/** What export did. The renderer learns the file's name and size, never its path or its bytes. */
export type BundleExportOutcome =
  | { saved: true; fileName: string; size: number; sha256: string }
  | { saved: false }

/** The server's import plan, whitelisted and size-bounded: nothing in it is trusted as markup, it is shown as text. */
export interface BundlePlanView {
  agentName: string
  skills: Array<{ name: string }>
  mcpServers: Array<{ serverId: string; url: string; readOnly: boolean; credentialState: "none" | "credential_missing"; action: "create" | "reuse" | "rename"; localServerId: string }>
  model: { requested: string; effective: string; resolution: "same" | "substituted" | "override"; backup: string | null }
  memory: { records: number; agent: number; person: number } | null
  knowledge: Array<{ index: number; name: string; source: string }>
  warnings: Array<{ code: string; detail: string }>
  integrity: string
  /** The digest of exactly this plan; the dialog sends it back with the handle. */
  confirm: string
}

export type BundlePreviewOutcome =
  | { status: "cancelled" }
  | { status: "ready"; handle: string; fileName: string; size: number; plan: BundlePlanView }

export interface BundleImportView {
  agent: { ownerAccountId: string; agentId: string; ref: string; name: string }
  skills: number
  mcpServersWithoutCredential: string[]
  memory: { state: "imported" | "skipped_feature_disabled" | "failed"; created: number; alreadyPresent: number; refused: number } | null
  knowledgeToBind: number
  warnings: Array<{ code: string; detail: string }>
}

export type BundleConfirmOutcome =
  | { status: "imported"; result: BundleImportView }
  /** The plan the server computes now differs from the previewed one (the file or this installation changed): here is the new plan, nothing was imported. */
  | { status: "plan_changed"; handle: string; fileName: string; size: number; plan: BundlePlanView }

// ---------------------------------------------------------------- New Agent (design D1, D7)

/** A skill of the owner's library as the dialog lists it. */
export interface LibrarySkillView { name: string; description: string; level: "read" | "write" | "high" }
export type SkillsListOutcome = { status: "listed"; skills: LibrarySkillView[] } | { status: "unsupported"; reason: string }

export interface NewAgentRef { ref: string; ownerAccountId: string; agentId: string; name: string }

/**
 * What creating an Agent did once the Agent exists. `done`: it exists and has exactly the skills that were ticked (none when none were).
 * `half`: it exists WITHOUT its skills; nothing was rolled back. `failed`: the attach step went wrong (`error`: why);
 * `list_changed`: the library or the proposal no longer matches what the dialog showed, nothing was approved: the page shows the list again.
 * A failure before the Agent exists is an error of the call, never an outcome: nothing was created.
 */
export type NewAgentOutcome =
  | { status: "done"; agent: NewAgentRef; attached: string[] }
  | { status: "half"; agent: NewAgentRef; reason: "failed"; error: IpcError }
  | { status: "half"; agent: NewAgentRef; reason: "list_changed" }

/** The conversations in setup mode (a per-viewer convenience kept in settings.json, safe to lose). */
export interface OnboardingState { conversations: string[] }

// ---------------------------------------------------------------- secure input and Add a model (design D4, slice F5)

/**
 * What the secure-input window shows for the one Change it was opened for: host-written facts only (the Change's summary and items,
 * the field labels). No chat content, no tool name, no arguments, no secret. `requestId` is minted by the main process.
 */
export interface SecureRequestView {
  requestId: string; summary: string; items: ChangeItemView[]; fields: ChangeFieldView[]; expiresAt: number; purpose?: "qoder_pat" | "qca_connection" | "account" | "voice_key"
  /** File fields whose content the main process holds (read from a file the user chose): the file's name and size only. */
  loaded?: Record<string, LoadedFileView>
}
/** What the page may know of a file main read: its base name (no path) and its size in bytes. */
export interface LoadedFileView { name: string; bytes: number }

/** What choosing a file for a `file` field did. The content stays in the main process. */
export type SecureChooseFileOutcome =
  | { status: "loaded"; name: string; bytes: number }
  | { status: "cancelled" }
  | { status: "too_large"; message: string }
  | { status: "not_text"; message: string }
  | { status: "unreadable"; message: string }

/**
 * What a submit did, when the call itself succeeded. `done`: applied (the window clears and closes). `changed`: the Change was re-frozen
 * since the window opened; here is what it says now, nothing was applied, the typed values are still in the window. `not_applied`: the
 * server settled it without applying (failed, stale, rejected, expired...): nothing to retry. `expired`: it timed out here.
 * A failure of the call itself (network, a value the server refused) is an error Result, and the window lets the user retry.
 */
export type SecureSubmitOutcome =
  | { status: "done" }
  | { status: "changed"; request: SecureRequestView }
  | { status: "not_applied"; state: ChangeStateView; message: string }
  | { status: "expired"; message: string }

/** Asking for the secure window for a pending Change from a card. `busy`: another secure window is open (it is brought forward); nothing was opened. */
export type SecureOpenOutcome = { status: "opened" } | { status: "busy"; message: string }

/** One argument of a tool as the Add a model dialog draws it, projected from the server's own JSON schema (`GET /changes/tools`). */
export interface ModelFieldSpec {
  name: string
  label: string
  kind: "text" | "list" | "choice"
  required: boolean
  description: string
  choices?: string[]
  maxLength?: number
  maxItems?: number
}
/** The Add a model form, or why this server cannot offer it. `secretLabel`: what the server calls the key it will ask for in the secure window. */
export type ModelSpecOutcome = { status: "ready"; fields: ModelFieldSpec[]; secretLabel: string } | { status: "unsupported"; reason: string }
export type LocalModelService = "ollama" | "lm-studio"
export interface LocalModelChoice { service: LocalModelService; model: string }
export type ProviderDiscoveryOutcome =
  | { status: "listed"; models: string[]; contextWindows?: Record<string, number> }
  | { status: "auth_required"; message: string }
  | { status: "unreachable"; message: string }
/** The thinking-depth control one model offers: the effort levels the Runtime accepts, the model's own default, and whether thinking may be turned off at all (`offAllowed: false` forbids it). */
export interface ModelReasoningView { levels: string[]; default?: string; offAllowed?: boolean }
export interface ModelCapabilitiesView { imageInput: boolean; pdfInput: boolean; source: "user" | "probed" | "inferred" }
export type ModelContextWindowSource = "explicit" | "provider" | "default" | "family_default" | "fallback"
export const CONTEXT_WINDOW_MIN_TOKENS = 4_096
export const CONTEXT_WINDOW_MAX_TOKENS = 10_000_000
export type DeclaredModelCapabilities = Record<string, { imageInput?: boolean; pdfInput?: boolean; contextWindow?: number }>
/** One model a new Agent can use, as the main process projects VoxLoom's model list: an id, the label to show, and whether it is the default. Never an endpoint or a key. */
export interface ModelChoiceView {
  id: string
  label: string
  isDefault: boolean
  reasoning?: ModelReasoningView
  capabilities?: ModelCapabilitiesView
  contextWindow?: number
  contextWindowSource?: ModelContextWindowSource
}
/**
 * The models a new Agent can be given (`models.list`), or why this server cannot say. `listed` with no models: none was added yet.
 * `unsupported`: the server is older than the model list (Agent API capability `models`); a new Agent then gets the default model.
 */
export type ModelListOutcome = { status: "listed"; models: ModelChoiceView[]; /** Only where the engine says (capability `modelExecutorState`): false while the executor has not read the model configuration that is current now (a run may wait or be refused `executor_model_pending`), true once it has. Absent: not known. */ executorCurrent?: boolean } | { status: "unsupported"; reason: string }
/** `done`: the Agent now uses the chosen model (or follows the default again). `unchanged`: it already did; nothing was written. */
export type AgentModelOutcome = { status: "done" } | { status: "unchanged" }
/** `done`: the platform default model is now the chosen model. `unchanged`: it already was. */
export type DefaultModelOutcome = { status: "done" } | { status: "unchanged" }
/** The effort levels a reasoning profile may name, in the order VoxLoom's enum defines them (`none` = thinking off). */
export const THINKING_EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const
export type ThinkingEffortLevel = (typeof THINKING_EFFORT_LEVELS)[number]
/** `done`: the Agent now thinks at the chosen effort (or follows the model default again). `unchanged`: it already did. */
export type AgentEffortOutcome = { status: "done" } | { status: "unchanged" }

// ---------------------------------------------------------------- Agent model choices & overrides
/** Which model an owned VoxLoom Agent uses: one it pinned (an id `models.list` gives), or the default (it follows the default when that changes). */
export type AgentModelView = { kind: "pinned"; id: string } | { kind: "default" }
/** The non-secret arguments: text, or a list of ids. */
export type ModelAddValues = Record<string, string | string[]>
/** `awaiting_key`: the Change exists and the secure window is open for the key. `invalid`: the server refused the arguments (its sentence, shown inline). `busy`: another secure window is open; the Change waits in the inbox. */
export type ModelAddOutcome =
  | { status: "awaiting_key"; changeId: string }
  | { status: "invalid"; message: string }
  | { status: "busy"; changeId: string; message: string }

/** What happened to VoxLoom's executor after a model was added. `restarted`: this app restarted the sidecar it started. `manual`: the user must (message says what). */
export interface ModelAddedView { restart: "not_needed" | "restarted" | "manual"; message: string }
/** Main to the chat window: the secure window ended for a Change. `model` is set when it was an applied Add a model. */
export interface SecureEndedView {
  botId: string
  changeId: string
  status: "applied" | "cancelled" | "expired" | "not_applied"
  message: string
  model?: ModelAddedView
}

/** The bytes of one built-in input-method asset and their SHA-256; read in the main process because the page may not read files. */
export interface ImeAssetView {
  bytes: Uint8Array
  sha256: string
}

export interface ProviderView {
  providerId: string
  label: string
  baseUrl: string
  apiFormat: "openai" | "openai-responses" | "anthropic"
  apiKeyConfigured: boolean
  models: string[]
  sharedModels: string[]
  modelCapabilities?: DeclaredModelCapabilities
}

export type ProvidersListOutcome =
  | { status: "ok"; revision: number; providers: ProviderView[] }
  | { status: "unsupported"; reason: string }

export type ProviderRotateKeyOutcome =
  | { status: "awaiting_key"; changeId: string }
  | { status: "busy"; changeId: string; message: string }

export type ImagegenAdapterKind = "openai" | "bailian" | "gemini" | "qwen-image-chat"
export type ImagegenQuality = "auto" | "fast" | "standard" | "high"

export interface ImagegenDefaultView {
  providerId: string
  model: string
}

export interface ImagegenProviderView {
  providerId: string
  label: string
  adapter: ImagegenAdapterKind
  baseUrl?: string
  apiKeyConfigured: boolean
  /** The chat provider whose key it uses; absent when it has one of its own. */
  keyProviderId?: string
  models: string[]
  defaultModel: string
  defaults: {
    size: string
    quality: ImagegenQuality
    watermark?: boolean
  }
}

export type ImagegenProvidersListOutcome =
  | { status: "ok"; revision: number; defaultImagegen: ImagegenDefaultView | null; providers: ImagegenProviderView[]; canManage: boolean }
  | { status: "unsupported"; reason: string }

export type ImagegenKeyOutcome =
  | { status: "awaiting_key"; changeId: string }
  | { status: "busy"; changeId: string; message: string }

import type { ScheduleTiming } from "../../vendor/voxloom-agent-client/src/types.ts"
export type { ScheduleTiming }

export type ScheduleRequest = { botId: string; agentId: string } & (
  | { operation: "get"; scheduleId: string }
  | { operation: "create"; idempotencyKey: string; message: string; schedule: ScheduleTiming }
  | { operation: "update"; scheduleId: string; revision: number; message: string; schedule?: ScheduleTiming }
  | { operation: "set_enabled"; scheduleId: string; revision: number; enabled: boolean }
  | { operation: "delete"; scheduleId: string; revision: number })

export interface ScheduleDetailView extends ScheduleView {
  message: string
  schedule: ScheduleTiming
}

export interface ScheduleView {
  scheduleId: string
  revision: number
  agentId: string
  title?: string
  summary: string
  enabled: boolean
  nextRunAt: string | null
  destinationKind: "task_page" | "agent_thread" | "conversation" | "unknown"
  lastDeliveryOutcome: string
}

export type SchedulesListOutcome =
  | { status: "ok"; schedules: ScheduleView[]; canManage?: boolean }
  | { status: "unsupported"; reason: string }

/** QR pixels encoded in the main process; the renderer only paints them, never sees the connection string. */
export interface A2aShareQrPixels {
  size: number
  data: Uint8ClampedArray
}

/** Address changes stay in main. The revision only identifies which QR the dialog has painted. */
export interface A2aShareFrame {
  revision: number
  online: boolean
  qrPixels?: A2aShareQrPixels
}

export type A2aPublishOutcome =
  | { status: "cancelled" }
  | ({ status: "ready"; handle: string; tokenId?: string; agentName: string; automatic: boolean; p2p?: boolean; pinFingerprint: string; expiresAt: number } & A2aShareFrame)

export type A2aShareSaveOutcome = { saved: false } | { saved: true; fileName: string }

export type A2aImportSourcePayload =
  | { botId: string; mode: "clipboard" }
  | { botId: string; mode: "file" }
  | { botId: string; mode: "text"; text: string }
  | { botId: string; mode: "url"; cardUrl: string; allowPrivate: boolean; requiresKey: boolean }

export interface A2aImportSkillView {
  id: string
  name: string
  description: string
}

export interface AgentA2aSummaryView {
  host: string
  auth: "none" | "bearer"
  pinned: boolean
  allowPrivate: boolean
  skills: A2aImportSkillView[]
}

export interface A2aInviteView {
  tokenId: string
  agentRef: string
  agentName: string | null
  label: string | null
  wakeOnInbound: boolean
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

export interface A2aInvitePatchView {
  label?: string | null
  wakeOnInbound?: boolean
}

export type A2aInboundModeView = "inbox_only" | "context" | "thread"

export interface A2aInboundPolicyView {
  defaultMode: A2aInboundModeView
  overrides: Record<string, A2aInboundModeView>
}

export interface A2aInboundPolicyPatchView {
  defaultMode?: A2aInboundModeView
  agentId?: string
  mode?: A2aInboundModeView | null
}

export type A2aInboundPolicyOutcome =
  | { status: "ok"; policy: A2aInboundPolicyView }
  | { status: "unsupported"; reason: string }

export type A2aInvitesOutcome =
  | { status: "ok"; invites: A2aInviteView[] }
  | { status: "unsupported"; reason: string }

export type A2aInboxExchangeStateView =
  | "submitted"
  | "working"
  | "waiting_for_input"
  | "waiting_for_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected"
  | "unknown"

export interface A2aInboxSummaryView {
  taskId: string
  contextId: string
  tokenId: string
  callerLabel: string | null
  state: A2aInboxExchangeStateView
  createdAt: number
  updatedAt: number
  requestExcerpt: string
  answerExcerpt: string
  requestChars: number
  answerChars: number
}

export interface A2aInboxExchangeView extends A2aInboxSummaryView {
  requestText: string
  answerText: string
  truncated: boolean
}

export type A2aInboxListOutcome =
  | { status: "ok"; items: A2aInboxSummaryView[]; nextCursor: string | null }
  | { status: "unsupported"; reason: string }

export interface A2aMigrateOutcome {
  migrated: number
  failed: Array<{ botId: string; name: string; reason: string }>
}

export interface A2aImportPreviewView {
  handle: string
  backendMode: "first_class" | "legacy_bot"
  name: string
  description: string
  host: string
  directOnly?: true
  roaming?: true
  skills: A2aImportSkillView[]
  streaming: boolean
  auth: "none" | "bearer"
  keyVerified: boolean
  hasKey: boolean
  requiresSecureKey: boolean
  isPrivateAddress: boolean
  pinned: boolean
  pinFingerprint?: string
  allowPrivate: boolean
}

export type A2aImportPreviewOutcome =
  | { status: "cancelled" }
  | { status: "pm_imported"; contactId: string }
  | { status: "preview"; preview: A2aImportPreviewView }

export type A2aImportConfirmOutcome =
  | { status: "imported_agent"; agentRef: string; name: string }
  | { status: "awaiting_key"; changeId: string }
  | { status: "busy"; changeId: string; message: string }
  | { status: "imported_bot"; bot: BotView }

// ---------------------------------------------------------------- MCP OAuth loopback handoff

export type McpOAuthStateView = "none" | "pending" | "completed" | "expired" | "failed"

export interface McpOAuthStatusView {
  serverId: string
  status: McpOAuthStateView
  configured: boolean
  expiresAt?: number
  error?: string
}

export interface McpOAuthStartOutcome {
  serverId: string
  status: "pending"
  expiresAt: number
}

export type McpOAuthStatusOutcome =
  | { status: "ok"; oauth: McpOAuthStatusView }
  | { status: "unsupported"; reason: string }

// ---------------------------------------------------------------- Generic async Watches

export type WatchModeView = "mcp_tool" | "agent_check" | "mcp_task" | "event"
export type WatchStatusView = "active" | "triggered" | "completed" | "expired" | "cancelled" | "failed"

export interface WatchViewModel {
  watchId: string
  ownerAccountId: string
  agentId: string
  conversationId: string | null
  title: string
  mode: WatchModeView
  status: WatchStatusView
  checksRun: number
  maxChecks: number
  lastProbeAt: number | null
  lastProbeSummary: string | null
  lastError: string | null
  nextCheckAt: number | null
  expiresAt: number
  createdAt: number
  updatedAt: number
}

export type WatchesListOutcome =
  | { status: "ok"; watches: WatchViewModel[] }
  | { status: "unsupported"; reason: string }

/** A wake turn started in a conversation (main process only, for the native notification): which conversation of which Agent. */
export interface WakeStartedNotice {
  botId: string
  ownerAccountId: string
  agentId: string
  conversationId: string
}

export interface WatchTriggeredNotice {
  botId: string
  watchId: string
  status: WatchStatusView
  title: string
  ownerAccountId: string
  agentId: string
  conversationId: string | null
}

/** An inbound A2A task parked for the owner's approval (main process only, for the native notification): the task, its owner, and how many calls are held. The approval payloads never leave main. */
export interface A2aApprovalNotice {
  botId: string
  ownerAccountId: string
  taskId: string
  count: number
}

export type TwinDraftStatusView = "pending" | "awaiting_approval" | "sending" | "accepted" | "sent" | "rejected" | "cancelled" | "expired" | "failed" | "unknown"

export interface TwinDraftViewModel {
  id: string
  kind: "task" | "resource_notice"
  taskId: string | null
  twinId: string | null
  twinName: string
  agentId: string
  agentName: string
  groupId: string
  groupName: string
  text: string
  digest: string
  revision: number
  status: TwinDraftStatusView
  createdAt: number
  updatedAt: number
  expiresAt: number
}

export interface TwinActiveRunViewModel {
  taskId: string
  twinId: string
  twinName: string
  agentId: string
  agentName: string
  groupId: string
  groupName: string
  replyMode: "approval" | "automatic"
  stage: string
  startedAt: number | null
}

export type TwinDraftsListOutcome =
  | { status: "ok"; drafts: TwinDraftViewModel[]; active: TwinActiveRunViewModel[] }
  | { status: "unsupported"; reason: string }
